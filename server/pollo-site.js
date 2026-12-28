// Geração de vídeo com Wan 3.0 pelo site da Pollo (pollo.ai). Quem preenche e envia o formulário é o navegador
// (a janela do Electron); aqui se corta cada parte, se manda uma por vez, se confere o histórico do site e se junta
// o que voltou. Os jobs ficam em arquivo, como os da API, para sobreviver ao app ser fechado.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const ffmpeg = require('./ffmpeg');
const { erro, lerJson, gravarJson } = require('./base');
const { calcularPartes, duracaoPollo, MAX_FOTOS } = require('./public/partes-wan');
const { traduzirMotivoPollo, argumentosCorte, argumentosAudio, juntarPartes, alinharAosQuadros, CREDITOS_POR_SEGUNDO, PROMPT_PADRAO } = require('./pollo-video');
const { lerRegistro, acharPorMarca } = require('./pollo-site-historico');
const { linhaDasFotos } = require('./papeis-fotos');
const { extensaoDaFoto } = require('./pollo-imagem');
const { criarVagas, VAGAS } = require('./pollo-vagas');

const ATIVOS = ['aguardando', 'processando', 'decidir'];
const PAPEIS_ENVIO = ['enviada', 'incerta', 'enviando'];
const DIAS_GUARDAR_JOBS = 7;
const OCUPADO = /concurrent|too many|busy|in progress|limit/i;
const CREDITO = /credit|insufficient|balance/i;
const PESO = { processando: 0, aguardando: 1, erro: 2, concluido: 3 };
const TEXTO_LOGIN = 'Entre na sua conta da Pollo na janela que abriu. Depois disso, o envio continua sozinho.';
const TEXTO_DECISAO = (n) => `Não deu para confirmar se a parte ${n} foi enviada à Pollo. Confira no histórico do site antes de reenviar, para não pagar duas vezes.`;
const plural = (n, um, varios) => (n === 1 ? um : varios);
const numero = (x) => {
  if (x === null || x === undefined || x === '') return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
const FALTA_NAVEGADOR = 'O site da Pollo só funciona dentro do app (janela do Electron).';
const TEXTO_FILA = 'Na fila: esperando vaga na Pollo...';
const MSG_DO_ZERO_LONGO = 'Do zero, o trecho precisa ter até 15 s (uma geração só). Escolha um trecho menor.';
const TEXTO_DEMORA = 'Está demorando mais que o normal na Pollo. Continuo conferindo; os créditos já foram gastos.';
const INTERVALO_DEMORA_MS = 60 * 1000; // parte demorando: a conferência passa a ser de 1 em 1 min
const PROCURAR_INCERTA_MS = 10 * 60 * 1000; // parte "não sei se foi": procura no histórico por 10 min (depois, só se a pessoa pedir)

// Dois navegadores (vagas "1" e "2"): só a vaga em uso envia; a outra fica logada e parada (ver pollo-vagas.js).
// `navegador` (um só) vale como a vaga "1". `vagas` já pronto vem do servidor; senão se monta aqui.
function criarPolloSite({ navegador = null, navegadores = null, vagas = null, arquivoVaga = null, polloVideo, videos, originais, pastaTemp, arquivoJobs = null, quadroDaModelo = null,
  intervaloMs = 15000, limiteDesistirMs = 4 * 60 * 60 * 1000, intervaloContaMs = 5 * 60 * 1000,
  intervaloConferirMs = 6000, limiteEsperaMs = 40 * 60 * 1000, atividade = null, limiteFotoBytes = 10 * 1024 * 1024 }) {
  vagas ??= criarVagas({ navegadores: navegadores ?? (navegador ? { 1: navegador } : {}), arquivo: arquivoVaga });
  const temNavegador = vagas.temNavegador();
  const navDe = (vaga) => vagas.navegador(vaga);
  // A vaga de um envio: jobs antigos não têm o campo e valem como "1".
  const vagaDe = (envio) => envio?.vaga ?? '1';
  const navDoEnvio = (envio) => navDe(vagaDe(envio));
  // Lista de atividade (painel "Atividade da Pollo"): quem registra nunca trava por ela.
  const registrar = (dados) => { try { atividade?.registrar(dados); } catch {} };
  const tituloWan = (job) => `Wan · ${job.titulo || 'Vídeo'}`;
  const tituloParte = (job, i) => `${tituloWan(job)} · parte ${i + 1}/${job.envios.length}`;
  const jobs = new Map(); // taskId -> job
  const preparandoRoupa = new Map(); // taskId -> preparo do quadro da roupa em andamento (Roupa pelo Seedream)
  let relogio = null; // a cada intervaloMs
  let relogioJa = null; // passo logo após agendar()
  let rodando = false;
  let deNovo = false;
  const pediuLogin = { 1: false, 2: false }; // por vaga: a janela de login abre uma vez só
  let ultimaConferencia = 0;
  // Conta de cada vaga do site (sessão e saldo), em memória: a tela lê por GET /api/pollo/site.
  const contaVazia = () => ({ logado: false, nome: null, email: null, creditos: null, verificadoEm: null, erro: null });
  const estadoContas = { 1: contaVazia(), 2: contaVazia() };
  const conferindoConta = { 1: null, 2: null }; // leitura em andamento: quem pede no meio dela reaproveita
  let relogioConta = null;
  let relogioContaJa = null;

  // ---- Arquivo dos jobs ----
  function gravar() {
    if (!arquivoJobs) return;
    try {
      const agora = new Date().toISOString();
      const limite = Date.now() - DIAS_GUARDAR_JOBS * 86_400_000;
      for (const [taskId, j] of jobs) {
        j.atualizadoEm = agora;
        if (!ATIVOS.includes(j.status) && Date.parse(j.iniciadoEm) < limite) jobs.delete(taskId);
      }
      gravarJson(arquivoJobs, { jobs: [...jobs.values()] });
    } catch {}
  }

  // Ao reabrir: envio que estava no meio vira "não sei se foi" e pede decisão (nunca reenvia sozinho).
  function carregar() {
    if (!arquivoJobs) return;
    let lista = [];
    try {
      const j = lerJson(arquivoJobs, null);
      if (Array.isArray(j?.jobs)) lista = j.jobs;
    } catch {}
    for (const job of lista) {
      if (!job || typeof job.taskId !== 'string' || typeof job.id !== 'string' || !Array.isArray(job.envios)) continue;
      const enviando = job.envios.find((e) => e.estado === 'enviando');
      if (enviando) {
        enviando.estado = 'incerta';
        enviando.motivo = 'O app fechou no momento de enviar ao site da Pollo.';
        enviando.procurarAte = new Date(Date.now() + PROCURAR_INCERTA_MS).toISOString();
        const parte = job.envios.indexOf(enviando) + 1;
        job.status = 'decidir';
        job.etapa = 'decidir';
        job.decisao = { parte, texto: TEXTO_DECISAO(parte) };
        job.progresso = job.decisao.texto;
      }
      jobs.set(job.taskId, job);
    }
    gravar();
  }

  // ---- Relógio ----
  function agendar() {
    if (!relogio) {
      // Com envio em andamento, o relógio gira mais rápido (a conferência fica de 6 em 6 s)
      relogio = setInterval(() => passo(), Math.min(intervaloMs, intervaloConferirMs));
      relogio.unref?.();
    }
    clearTimeout(relogioJa);
    relogioJa = setTimeout(() => passo(), 0);
  }

  function parar() {
    clearTimeout(relogioJa);
    clearInterval(relogio);
    clearTimeout(relogioContaJa);
    clearInterval(relogioConta);
    relogioJa = null;
    relogio = null;
    relogioContaJa = null;
    relogioConta = null;
  }

  // ---- Conta do site (sessão e saldo), uma por vaga ----
  const vagasComNavegador = () => VAGAS.filter((v) => navDe(v));

  async function atualizarConta(vaga) {
    const nav = navDe(vaga);
    if (!nav) return;
    const agora = new Date().toISOString();
    try {
      const c = await nav.conta();
      estadoContas[vaga] = { logado: Boolean(c?.logado), nome: c?.nome ?? null, email: c?.email ?? null, creditos: numero(c?.creditos), verificadoEm: agora, erro: null };
    } catch (e) {
      // Erro mantém o nome e o e-mail de antes; a conta fica como não logada até a próxima leitura dar certo.
      estadoContas[vaga] = { ...estadoContas[vaga], logado: false, verificadoEm: agora, erro: e.message || 'Não consegui ler a conta do site.' };
    }
  }

  // Uma leitura por vez em cada vaga: quem pede no meio dela recebe a que já está andando.
  function lerConta(vaga) {
    conferindoConta[vaga] ??= atualizarConta(vaga).finally(() => { conferindoConta[vaga] = null; });
    return conferindoConta[vaga];
  }

  // Com atualizar, espera a leitura. Sem ele, uma leitura vencida (mais de 60 s) roda em segundo plano:
  // a tela não fica presa na fila do site enquanto uma parte está sendo enviada.
  // Lida com a conta da vaga há mais que `limiteMs` (ou nunca lida).
  const contaVencida = (limiteMs = 60_000, vaga = vagas.emUso()) => !estadoContas[vaga].verificadoEm || Date.now() - Date.parse(estadoContas[vaga].verificadoEm) >= limiteMs;

  // Conta de uma vaga só (a em uso, se não disser qual).
  async function contaDaVaga(vaga = vagas.emUso(), { atualizar = false } = {}) {
    if (!navDe(vaga)) return estadoContas[vaga];
    if (atualizar) await lerConta(vaga);
    else if (contaVencida(60_000, vaga)) lerConta(vaga);
    return estadoContas[vaga];
  }

  // Os campos de cima são da conta em uso (a tela antiga continua igual); `contas` traz as duas vagas.
  async function situacaoConta({ atualizar = false } = {}) {
    if (!temNavegador) return { disponivel: false };
    const lidas = vagasComNavegador();
    if (atualizar) await Promise.all(lidas.map((v) => lerConta(v)));
    else for (const v of lidas) if (contaVencida(60_000, v)) lerConta(v);
    const uso = vagas.emUso();
    return { disponivel: true, ...estadoContas[uso], vaga: uso, contas: VAGAS.map((v) => ({ vaga: v, emUso: v === uso, ...estadoContas[v] })) };
  }

  // Depois de enviar uma parte ou fechar um job: atualiza a conta sem esperar; erro só vai para o console.
  // Sem vaga, lê as duas (ler o saldo não gasta nada).
  function atualizarContaSemEsperar(vaga = null) {
    const alvo = vaga ? [vaga] : vagasComNavegador();
    for (const v of alvo) contaDaVaga(v, { atualizar: true }).catch((e) => console.error('Pollo (conta):', e));
  }

  // Relógio da conta: a primeira leitura logo depois de criar (20 s), depois a cada intervaloContaMs.
  // Mantém o login vivo e o saldo em dia. unref: não segura o processo.
  function agendarConta() {
    relogioContaJa = setTimeout(() => {
      atualizarContaSemEsperar();
      relogioConta = setInterval(atualizarContaSemEsperar, intervaloContaMs);
      relogioConta.unref?.();
    }, Math.min(20_000, intervaloContaMs));
    relogioContaJa.unref?.();
  }

  // Nunca roda duas vezes ao mesmo tempo: se chegar outra chamada, roda de novo ao terminar.
  async function passo() {
    if (rodando) {
      deNovo = true;
      return;
    }
    rodando = true;
    try {
      do {
        deNovo = false;
        try {
          await rodarPasso();
        } catch (e) {
          console.error('Pollo (site):', e);
        }
      } while (deNovo);
    } finally {
      rodando = false;
    }
  }

  // O job espera esta vaga: tem parte enviada nela (a conferir) ou tem parte nova a enviar e ela é a em uso.
  const esperaVaga = (job, vaga) => job.envios.some((e) => PAPEIS_ENVIO.includes(e.estado) && vagaDe(e) === vaga)
    || (vaga === vagas.emUso() && job.envios.some((e) => e.estado === 'pendente'));

  // Pede o login só da vaga que precisa (a em uso, ou a de um job que já tem parte nela). A pausada fora de uso não pede nada.
  async function pedirLogin(vaga = vagas.emUso()) {
    for (const j of jobs.values()) {
      if (j.status === 'processando' && esperaVaga(j, vaga)) {
        j.etapa = 'login';
        j.vagaLogin = vaga;
        j.progresso = vagasComNavegador().length > 1 ? `Entre na sua conta da Pollo (Conta ${vaga}) na janela que abriu. Depois disso, o envio continua sozinho.` : TEXTO_LOGIN;
      }
    }
    if (!pediuLogin[vaga]) {
      pediuLogin[vaga] = true;
      await navDe(vaga)?.mostrar();
    }
    gravar();
  }

  // ---- Fila: o site divide o limite com a API (cada parte conta 1) ----
  // Com continuidade, só uma parte gera por vez: o job ocupa 1 vaga.
  const pesoDe = (job) => (job.continuidade ? 1 : job.envios.length);

  // Tarefas que o site ocupa agora: as partes dos jobs admitidos (processando ou decidindo).
  function tarefasOcupadas() {
    let total = 0;
    for (const j of jobs.values()) if (j.status === 'processando' || j.status === 'decidir') total += pesoDe(j);
    return total;
  }

  // Admite quem espera, na ordem de chegada, enquanto couber no limite (ou se nada roda).
  // Se o primeiro não cabe, para: ninguém passa na frente.
  function admitir() {
    const fila = [...jobs.values()].filter((j) => j.status === 'aguardando').sort((a, b) => String(a.naFilaDesde).localeCompare(String(b.naFilaDesde)));
    if (!fila.length) return;
    const limite = polloVideo.limite();
    let ocupadas = tarefasOcupadas() + polloVideo.listarGeracoes().tarefasOcupadas;
    for (const j of fila) {
      const peso = pesoDe(j);
      if (ocupadas !== 0 && ocupadas + peso > limite) break;
      j.status = 'processando';
      j.etapa = 'iniciando';
      j.progresso = 'Iniciando geração pelo site da Pollo...';
      ocupadas += peso;
    }
  }

  // Posição de quem espera, juntando a fila da API e a do site pela hora em que entraram.
  function posicaoDe(job) {
    const fila = [
      ...polloVideo.naFila(),
      ...[...jobs.values()].filter((j) => j.status === 'aguardando').map((j) => ({ taskId: j.taskId, naFilaDesde: j.naFilaDesde })),
    ].sort((a, b) => String(a.naFilaDesde).localeCompare(String(b.naFilaDesde)));
    return fila.findIndex((x) => x.taskId === job.taskId) + 1;
  }

  // Roupa pelo Seedream: o quadro da modelo já está no disco (sem ele, nenhuma parte vai).
  function quadroPronto(job) {
    return Boolean(job.quadroModelo) && fs.existsSync(job.quadroModelo);
  }

  // Índice da próxima parte a enviar, ou -1. Com continuidade, a parte só vai quando a anterior ficou 'pronta'
  // (o quadro do fim dela entra como referência). Jobs antigos (sem continuidade) seguem como antes.
  function parteDaVez(job) {
    if (job.roupaSeedream && !quadroPronto(job)) return -1;
    const i = job.envios.findIndex((e) => e.estado === 'pendente');
    if (i < 0) return -1;
    if (job.continuidade && i > 0 && job.envios[i - 1].estado !== 'pronta') return -1;
    return i;
  }

  async function rodarPasso() {
    admitir();
    const ativos = [...jobs.values()].filter((j) => j.status === 'processando' || j.status === 'decidir');
    if (!ativos.length) return;
    // Com geração ativa, o saldo do site é lido de 1 em 1 min (além do relógio de 5 min)
    const vaga = vagas.emUso(); // só esta vaga recebe envios novos neste passo
    if (contaVencida(60_000, vaga)) atualizarContaSemEsperar(vaga);

    // 2. Login: sem ele nada é enviado; o envio volta sozinho quando a conta estiver conectada de novo.
    const nav = navDe(vaga);
    if (!nav) {
      // Sem janela para esta vaga (não deveria acontecer no app): não envia e não deixa o job sem aviso
      for (const j of ativos) if (j.status === 'processando') j.progresso = FALTA_NAVEGADOR;
      return;
    }
    const situacao = await nav.situacao();
    if (!situacao?.logado) {
      await pedirLogin(vaga);
      // O que já foi enviado em outra vaga continua sendo conferido lá (a conferência não gasta nada)
      await conferir(false, { pular: vaga });
      gravar();
      return;
    }
    pediuLogin[vaga] = false;

    // Roupa pelo Seedream: o quadro da modelo sai em segundo plano, uma vez por job (quem espera por ele não trava as outras partes)
    for (const j of jobs.values()) {
      if (j.status === 'processando' && j.roupaSeedream && !quadroPronto(j) && !preparandoRoupa.has(j.taskId)) {
        const preparo = prepararRoupa(j).catch((e) => console.error('Pollo (roupa):', e)).finally(() => preparandoRoupa.delete(j.taskId));
        preparandoRoupa.set(j.taskId, preparo);
      }
    }

    // 3. Envio: uma parte por passo, do primeiro job na fila que tem parte pronta para ir.
    const agora = Date.now();
    const vez = [...jobs.values()]
      .filter((j) => j.status === 'processando' && !(j.esperarAte && Date.parse(j.esperarAte) > agora) && parteDaVez(j) >= 0)
      .sort((a, b) => String(a.naFilaDesde).localeCompare(String(b.naFilaDesde)))[0];
    if (vez) await enviarParte(vez, parteDaVez(vez), vaga);

    // 4. Conferência no histórico do site
    await conferir();

    // 5. Junção: só quando todas as partes ficaram prontas
    for (const j of [...jobs.values()]) {
      if (j.status === 'processando' && j.envios.length && j.envios.every((e) => e.estado === 'pronta')) await juntar(j);
    }
    gravar();
  }

  // ---- Envio de uma parte ----
  // Guarda no cartão do vídeo o prompt enviado; nunca derruba a geração (os testes usam cartões de mentira).
  function guardarPromptNoCartao(taskId, prompt) {
    return Promise.resolve().then(() => videos.guardarPrompt?.({ taskId, prompt })).catch(() => {});
  }

  function setErro(job, mensagem) {
    guardarPromptNoCartao(job.taskId, job.pedido?.prompt || PROMPT_PADRAO); // com erro o prompt também fica no cartão
    job.status = 'erro';
    job.erro = mensagem;
    job.progresso = mensagem;
    atualizarContaSemEsperar();
    polloVideo.agendar(); // saiu do limite: quem espera na fila da API já pode começar
  }

  // Antes de enviar uma parte: se o saldo do site não cobre o preço dela, para aqui (nenhum crédito gasto).
  // Sem saldo lido ou sem preço, segue sem conferir.
  async function conferirSaldo(parte, pedido, vaga) {
    const conta = await contaDaVaga(vaga, { atualizar: contaVencida(2 * 60_000, vaga) });
    if (typeof conta.creditos !== 'number') return;
    let preco = null;
    try {
      const r = await navDe(vaga).estimar({ modelo: pedido.modelo, resolucao: pedido.resolucao, formato: pedido.formato, duracoes: [duracaoPollo(parte)], audioIA: pedido.audio === 'gerado' });
      if (typeof r?.creditos === 'number') preco = r.creditos;
    } catch {
      preco = null;
    }
    if (preco !== null && conta.creditos < preco) {
      throw erro(`Créditos insuficientes no site da Pollo (saldo ${conta.creditos}, esta parte custa ${preco}). Nenhum crédito foi gasto nesta parte.`);
    }
  }

  // Ids de foto que existem no disco, com o caminho de cada uma.
  const caminhoDeId = (id) => {
    const o = originais.obter(id);
    const c = o ? originais.caminho(o) : null;
    return c && fs.existsSync(c) ? c : null;
  };
  // Hash curto da foto do cadastro: vira o nome fixo dela na Pollo (a mesma foto tem o mesmo nome em todo envio).
  // Sem hash no cadastro, usa o sha1 dos bytes do arquivo.
  const hashDaFoto = (id, caminho) => {
    const h = originais.obter(id)?.hash;
    if (typeof h === 'string' && h.length >= 12) return h.slice(0, 12);
    return crypto.createHash('sha1').update(fs.readFileSync(caminho)).digest('hex').slice(0, 12);
  };
  const fotosDeIds = (ids) => ids
    .map((id) => {
      const caminho = caminhoDeId(id);
      return { id, caminho, hash: caminho ? hashDaFoto(id, caminho) : null };
    })
    .filter((f) => f.caminho);

  // Fotos de referência com o papel de cada uma ('rosto' se marcada como rosto, senão 'corpo'): as do pedido que existem
  // no disco; sem nenhuma, as da lista do Wan da modelo (rosto = marcada com f.rosto).
  function fotosComPapel(job) {
    const pedido = job.pedido || {};
    const rostosDoPedido = new Set(Array.isArray(pedido.rostosIds) ? pedido.rostosIds : []);
    let lista = fotosDeIds(Array.isArray(pedido.fotosIds) ? pedido.fotosIds : [])
      .map((f) => ({ caminho: f.caminho, hash: f.hash, papel: rostosDoPedido.has(f.id) ? 'rosto' : 'corpo' }));
    if (!lista.length && job.modeloId) {
      const wan = polloVideo.fotosWan(job.modeloId);
      const rostosWan = new Set(wan.filter((f) => f.rosto === true).map((f) => f.id));
      lista = fotosDeIds(wan.map((f) => f.id)).map((f) => ({ caminho: f.caminho, hash: f.hash, papel: rostosWan.has(f.id) ? 'rosto' : 'corpo' }));
    }
    return lista.slice(0, MAX_FOTOS);
  }

  // Só os caminhos (quem só precisa do arquivo).

  // Parte 2 em diante (com continuidade): só as fotos de rosto; se nenhuma estiver marcada, as escolhidas. O quadro entra depois.
  function fotosDaContinuidade(job) {
    const rostos = fotosDeIds(Array.isArray(job.pedido?.rostosIds) ? job.pedido.rostosIds : []).map((f) => ({ caminho: f.caminho, hash: f.hash, papel: 'rosto' }));
    return (rostos.length ? rostos : fotosComPapel(job)).slice(0, MAX_FOTOS - 1);
  }

  // Nome do quadro da roupa na Pollo: "r" + 11 letras e números do id do job (começa com "r", nunca bate com o do cadastro).
  const hashDoQuadro = (job) => `r${String(job.id).replace(/[^a-z0-9]/gi, '').slice(0, 11)}`;

  // Roupa pelo Seedream: o quadro da modelo com a roupa vem primeiro (Image1) e só as fotos de rosto depois. Fotos de corpo não vão.
  // O quadro tem hash fixo por job: as partes seguintes reaproveitam o que já subiu.
  function fotosDaRoupa(job, limite = MAX_FOTOS) {
    const rostos = fotosDeIds(Array.isArray(job.pedido?.rostosIds) ? job.pedido.rostosIds : []).map((f) => ({ caminho: f.caminho, hash: f.hash, papel: 'rosto' }));
    const hashQuadro = hashDoQuadro(job);
    return [{ caminho: job.quadroModelo, hash: hashQuadro, papel: 'roupa' }, ...rostos].slice(0, limite);
  }

  // Tempos dos quadros do original, guardados por caminho (o original não muda). Se a leitura falhar (lista vazia),
  // não guarda: a próxima parte tenta de novo.
  const temposDoOriginal = new Map();
  async function temposDe(caminho) {
    if (temposDoOriginal.has(caminho)) return temposDoOriginal.get(caminho);
    const tempos = await ffmpeg.temposDosQuadros(caminho);
    if (tempos.length) temposDoOriginal.set(caminho, tempos);
    return tempos;
  }

  // Roupa pelo Seedream: tira um quadro do vídeo original (com a roupa à mostra) e pede ao RealSnap a modelo nessa pose e roupa.
  // O quadro vira a primeira foto de cada parte. Roda em segundo plano; quem para no meio dele não recebe o resultado.
  async function prepararRoupa(job) {
    const pasta = path.join(pastaTemp, 'pollo-site', job.id);
    const quadroVideo = path.join(pasta, 'quadro-video.jpg');
    const aindaNoJob = () => jobs.get(job.taskId) === job && job.status === 'processando';
    job.etapa = 'roupa';
    job.progresso = 'Preparando a roupa: tirando um quadro do vídeo...';
    gravar();
    try {
      await fsp.mkdir(pasta, { recursive: true });
      const { caminho: original } = polloVideo.acharCaminhoOriginal(job.taskId);
      await ffmpeg.gravar(['-loglevel', 'error', '-y', '-ss', String(job.quadroEm), '-i', original, '-frames:v', '1', '-q:v', '2', quadroVideo], quadroVideo,
        { prazo: 30_000, mensagem: 'O FFmpeg não conseguiu tirar o quadro do vídeo.' });
      job.progresso = 'Preparando a roupa: a modelo com a roupa deste vídeo (Seedream)...';
      gravar();
      registrar({ tipo: 'wan', titulo: tituloWan(job), texto: 'Seedream desenhando a roupa...' });
      const { dados } = await quadroDaModelo({
        modeloId: job.modeloId,
        caminhoReferencia: quadroVideo,
        aoPasso: (texto) => {
          if (!aindaNoJob()) return;
          job.progresso = `Preparando a roupa: ${texto}...`;
          gravar();
        },
      });
      if (!aindaNoJob()) return; // parado ou dispensado enquanto o Seedream desenhava: não guarda nada
      const destino = path.join(pasta, `quadro-modelo.${extensaoDaFoto(dados)}`);
      await fsp.writeFile(destino, dados);
      job.quadroModelo = destino;
      gravar();
      registrar({ tipo: 'wan', titulo: tituloWan(job), texto: 'Roupa pronta.' });
      agendar(); // a primeira parte já pode ir
    } catch (e) {
      if (aindaNoJob()) {
        const msg = e.message || 'falha desconhecida.';
        setErro(job, `Não consegui preparar a roupa: ${msg} Nenhum crédito do Wan foi gasto.`);
        registrar({ tipo: 'wan', titulo: tituloWan(job), texto: `Não consegui preparar a roupa: ${msg}`, fim: true });
      }
      gravar();
    }
  }

  // A Pollo trava ao confirmar uma foto pesada na biblioteca (visto em 01/12: PNG de 25 MB travou, 11 MB passou).
  // Foto acima do limite vai numa cópia JPG menor; o hash muda para o nome fixo na Pollo ser outro (Foto-l….jpg).
  async function fotosLeves(fotos, pasta) {
    const saida = [];
    for (let k = 0; k < fotos.length; k++) {
      const f = fotos[k];
      const tamanho = await fsp.stat(f.caminho).then((s) => s.size, () => null);
      if (tamanho === null || tamanho <= limiteFotoBytes) { saida.push(f); continue; }
      const leve = path.join(pasta, `leve-${f.hash ?? k}.jpg`);
      // Maior qualidade que cabe (pedido dele em 01/12): primeiro o tamanho original em JPG no máximo (sem perder cor);
      // só se ainda passar do limite cai um degrau de qualidade e, por último, reduz o tamanho.
      const reduzir = ({ lado = null, qualidade, corCheia = false }) => ffmpeg.gravar(['-loglevel', 'error', '-y', '-i', f.caminho,
        ...(lado ? ['-vf', `scale='min(${lado},iw)':'min(${lado},ih)':force_original_aspect_ratio=decrease`] : []),
        '-frames:v', '1', ...(corCheia ? ['-pix_fmt', 'yuvj444p'] : []), '-q:v', qualidade, leve], leve,
      { prazo: 60_000, mensagem: 'O FFmpeg não conseguiu reduzir a foto de referência, que é pesada demais para a Pollo.' });
      const tamanhoDa = () => fsp.stat(leve).then((s) => s.size, () => 0);
      if (!(await tamanhoDa())) await reduzir({ qualidade: '1', corCheia: true });
      if ((await tamanhoDa()) > limiteFotoBytes) await reduzir({ qualidade: '2' });
      if ((await tamanhoDa()) > limiteFotoBytes) await reduzir({ lado: 4096, qualidade: '2' });
      saida.push({ ...f, caminho: leve, hash: f.hash ? `l${String(f.hash).slice(0, 11)}` : f.hash });
    }
    return saida;
  }

  async function enviarParte(job, i, vaga) {
    const envio = job.envios[i];
    const n = job.envios.length;
    const pedido = job.pedido || {};
    const parte = job.partes[i];
    const pasta = path.join(pastaTemp, 'pollo-site', job.id);
    const destino = path.join(pasta, `parte-${i}.mp4`);

    // Antes de clicar em Enviar: se falhar aqui, nada foi enviado e nenhum crédito foi gasto.
    let fotos;
    try {
      if (!navDe(vaga)) throw erro(FALTA_NAVEGADOR);
      await conferirSaldo(parte, pedido, vaga);
      await fsp.mkdir(pasta, { recursive: true });
      const { caminho: original } = polloVideo.acharCaminhoOriginal(job.taskId);
      const alinhado = alinharAosQuadros(await temposDe(original), job.inicio, job.fim, job.partes);
      // Do zero: o trecho original não vai como referência (ele só fixa a duração e o som, na junção)
      if (!job.semVideo) {
        await ffmpeg.gravar(argumentosCorte(original, destino, 0, { inicio: alinhado.cortes[i].ss, duracao: alinhado.cortes[i].duracao }), destino,
          { prazo: 60_000, mensagem: 'O FFmpeg não conseguiu cortar o vídeo desta parte.' });
      }
      if (job.continuidade && i > 0) {
        // Quadro 0,2 s antes do fim da parte anterior: é a referência que mantém a roupa igual entre as partes
        const anterior = job.envios[i - 1];
        const quadro = path.join(pasta, `quadro-${i}.jpg`);
        const cache = path.join(pasta, `gerada-${i - 1}-${anterior.id ?? 'x'}.mp4`);
        job.progresso = `Parte ${i + 1} de ${n}: tirando um quadro do fim da parte ${i}...`;
        gravar();
        // A parte anterior já baixada (para o quadro ou para a junção) não é baixada de novo
        const emCache = await fsp.stat(cache).then((s) => s.size > 0, () => false);
        if (!emCache) await navDoEnvio(anterior).baixar({ url: anterior.url ?? null, id: anterior.id, videoId: anterior.videoId ?? null }, cache);
        const t = Math.max(0, Math.min(alinhado.cortes[i - 1].outpoint, await ffmpeg.duracao(cache)) - 0.2);
        await ffmpeg.gravar(['-loglevel', 'error', '-y', '-ss', String(Math.round(t * 1000) / 1000), '-i', cache, '-frames:v', '1', '-q:v', '2', quadro], quadro,
          { prazo: 30_000, mensagem: 'O FFmpeg não conseguiu tirar o quadro do fim da parte anterior.' });
        const base = job.roupaSeedream ? fotosDaRoupa(job, MAX_FOTOS - 1) : fotosDaContinuidade(job);
        if (!base.length) throw erro('Selecione pelo menos uma foto de referência da modelo. Nenhum crédito foi gasto.');
        fotos = [...base, { caminho: quadro, papel: 'continuidade' }];
      } else {
        fotos = job.roupaSeedream ? fotosDaRoupa(job) : fotosComPapel(job);
        if (!fotos.length) throw erro('Selecione pelo menos uma foto de referência da modelo. Nenhum crédito foi gasto.');
      }
      fotos = await fotosLeves(fotos, pasta);
    } catch (e) {
      const msg = e.message || 'Falha ao preparar a parte.';
      setErro(job, /Nenhum crédito/.test(msg) ? msg : `${msg} Nenhum crédito foi gasto.`);
      registrar({ tipo: 'wan', titulo: tituloParte(job, i), texto: `Parou antes de enviar: ${msg}`, fim: true });
      gravar();
      return;
    }
    // Parado ou dispensado enquanto preparava: não clica em Enviar (nada foi gasto)
    if (jobs.get(job.taskId) !== job || job.status !== 'processando') return;
    // A pessoa trocou de conta enquanto preparava: esta parte não sai pela vaga que acabou de ficar pausada.
    // Ela volta para a fila e o próximo passo envia pela vaga nova.
    if (vagas.emUso() !== vaga) {
      agendar();
      return;
    }

    // A marca muda a cada tentativa: é ela que acha o arquivo no histórico do site.
    envio.tentativas = (envio.tentativas || 0) + 1;
    envio.marca = `${job.id.slice(0, 6)}p${i + 1}t${envio.tentativas}`;
    envio.estado = 'enviando';
    envio.vaga = vaga; // acompanhar e baixar esta parte seguem esta conta, mesmo que a vaga em uso mude depois
    envio.enviadoEm = new Date().toISOString();
    job.etapa = 'enviando';
    job.progresso = `Enviando a parte ${i + 1} de ${n} pelo site da Pollo...`;
    gravar(); // antes de clicar: se o app fechar agora, ao reabrir a parte fica como "não sei se foi"

    const marca = envio.marca;
    // Foto do cadastro leva nome fixo: a Pollo reaproveita a que já está na biblioteca (não sobe cópia). Quadro gerado
    // (sem hash) leva a marca.
    // A marca precisa estar no nome de algum arquivo (é por ela que o pedido é achado no histórico). Com o trecho do vídeo
    // ou um quadro gerado (sem hash) no envio, ela já está lá: as fotos com hash vão todas com o nome fixo.
    const marcaJaVai = !job.semVideo || fotos.some((f) => !f.hash);
    const nomesFotos = fotos.map((f, k) => {
      const ext = path.extname(f.caminho).toLowerCase();
      if (f.hash && (marcaJaVai || k !== 0)) return { nome: `Foto-${f.hash}${ext}`, fixo: true };
      return { nome: `Image${k + 1}-${marca}${ext}` };
    });
    const arquivos = [
      // Do zero: sem o trecho do vídeo, só as fotos vão ao site
      ...(job.semVideo ? [] : [{ caminho: destino, nome: `Video1-${marca}.mp4` }]),
      ...fotos.map((f, k) => ({ caminho: f.caminho, ...nomesFotos[k] })),
    ];
    // Linha no fim do prompt: diz para que serve cada foto e cita cada uma pelo nome do arquivo. Sem fotos, só o prompt.
    const linha = linhaDasFotos(fotos.map((f) => f.papel), nomesFotos.map((n) => n.nome));
    const promptDoSite = linha ? [pedido.prompt, linha].filter(Boolean).join('\n\n') : pedido.prompt;
    // Cada etapa do envio (o piloto avisa) vira o progresso da parte; no máximo uma gravação por segundo
    let gravouEm = 0;
    const aoAndamento = (texto) => {
      registrar({ tipo: 'wan', titulo: tituloParte(job, i), texto: String(texto) });
      if (job.status !== 'processando') return;
      job.progresso = `Parte ${i + 1} de ${n}: ${texto}`;
      if (Date.now() - gravouEm >= 1000) {
        gravouEm = Date.now();
        gravar();
      }
    };
    let r;
    try {
      r = await navDe(vaga).enviar({
        arquivos,
        prompt: promptDoSite,
        marca,
        aoAndamento,
        opcoes: { modelo: pedido.modelo, formato: pedido.formato, resolucao: pedido.resolucao, duracao: duracaoPollo(parte), audioIA: pedido.audio === 'gerado' },
      });
    } catch (e) {
      r = { resultado: 'incerta', motivo: e.message };
    }

    const ativo = job.status === 'processando'; // cancelado durante o envio não muda o status de novo
    const tituloDaParte = tituloParte(job, i);
    if (r?.resultado === 'enviada') {
      envio.estado = 'enviada';
      envio.id = r.id != null ? String(r.id) : null;
      if (typeof r.creditos === 'number') job.creditosSite = (job.creditosSite || 0) + r.creditos;
      job.gerandoDesde ??= new Date().toISOString();
      job.etapa = 'gerando';
      job.progresso = `Parte ${i + 1} de ${n} enviada. Esperando o site da Pollo gerar...`;
      atualizarContaSemEsperar(vaga);
      if (job.envios.some((e) => e.estado === 'pendente')) agendar();
      registrar({ tipo: 'wan', titulo: tituloDaParte, texto: `Enviada${typeof r.creditos === 'number' ? ` (${r.creditos} créditos)` : ''}. Esperando a Pollo gerar.` });
    } else if (r?.resultado === 'recusada') {
      const motivo = String(r.motivo || 'motivo não informado');
      if (OCUPADO.test(motivo) && !CREDITO.test(motivo)) {
        // Site cheio depois do clique: pode ter entrado, então não reenvia sozinho (pagaria duas vezes); pede decisão
        envio.estado = 'incerta';
        envio.motivo = motivo;
        envio.procurarAte = new Date(Date.now() + PROCURAR_INCERTA_MS).toISOString();
        registrar({ tipo: 'wan', titulo: tituloDaParte, texto: `Não deu para confirmar o envio: ${motivo}`, fim: true });
        if (ativo) {
          job.status = 'decidir';
          job.etapa = 'decidir';
          job.decisao = { parte: i + 1, texto: TEXTO_DECISAO(i + 1) };
          job.progresso = job.decisao.texto;
        }
      } else {
        envio.estado = 'recusada';
        envio.motivo = motivo;
        registrar({ tipo: 'wan', titulo: tituloDaParte, texto: `Recusada: ${motivo}`, fim: true });
        if (ativo) {
          job.motivoOriginal = motivo;
          const algumaPaga = job.envios.some((e) => e.estado === 'enviada' || e.estado === 'pronta');
          setErro(job, traduzirMotivoPollo(motivo, i + 1) + (algumaPaga ? ' As partes já enviadas continuam guardadas para Tentar de novo.' : ''));
        }
      }
    } else if (r?.resultado === 'login') {
      envio.estado = 'pendente';
      registrar({ tipo: 'wan', titulo: tituloDaParte, texto: 'Esperando você entrar na Pollo.' });
      await pedirLogin(vaga);
    } else if (r?.resultado === 'erro') {
      // Falhou antes de clicar em Enviar: nada foi enviado
      envio.estado = 'pendente';
      registrar({ tipo: 'wan', titulo: tituloDaParte, texto: `Não enviada: ${r.motivo || 'motivo não informado'}`, fim: true });
      if (ativo) setErro(job, `${r.motivo || 'Não consegui enviar a parte pelo site da Pollo.'} Nenhum crédito foi gasto nesta parte.`);
    } else {
      // 'incerta', exceção ou resposta que não se entende: pode ter clicado, então não reenvia sozinho
      envio.estado = 'incerta';
      envio.motivo = r?.motivo || 'Não deu para confirmar o envio.';
      envio.procurarAte = new Date(Date.now() + PROCURAR_INCERTA_MS).toISOString();
      registrar({ tipo: 'wan', titulo: tituloDaParte, texto: `Não deu para confirmar o envio: ${envio.motivo}`, fim: true });
      if (ativo) {
        job.status = 'decidir';
        job.etapa = 'decidir';
        job.decisao = { parte: i + 1, texto: TEXTO_DECISAO(i + 1) };
        job.progresso = job.decisao.texto;
      }
    }
    gravar();
  }

  // ---- Conferência no histórico do site ----
  // Aplica o que o histórico diz a um envio (pronta, falhou ou ainda gerando).
  function aplicarRegistro(envio, reg) {
    if (reg.videoId) envio.videoId = reg.videoId; // o link "Ver no Pollo" de uma parte recusada usa este id
    if (reg.estado === 'pronta') {
      envio.estado = 'pronta';
      envio.url = reg.url;
    } else if (reg.estado === 'falhou') {
      envio.estado = 'recusada';
      envio.motivo = reg.motivo;
    } else {
      envio.estado = 'enviada';
    }
  }

  // `pular`: vaga que não se confere agora (ela está sem login e já pediu entrada).
  async function conferir(forcar = false, { pular = null } = {}) {
    const ativos = [...jobs.values()].filter((j) => ATIVOS.includes(j.status));
    // A "não sei se foi" só entra na procura enquanto o prazo dela não vence (ou quando a pessoa pede procurar)
    const procurando = (envio) => envio.estado !== 'incerta' || forcar || (envio.procurarAte && Date.parse(envio.procurarAte) > Date.now());
    const pares = ativos.flatMap((job) => job.envios
      .filter((envio) => PAPEIS_ENVIO.includes(envio.estado) && procurando(envio) && vagaDe(envio) !== pular)
      .map((envio) => ({ job, envio })));
    if (!pares.length) return;
    // Intervalo da conferência: 1 min se alguma parte está demorando; 6 s com envio em andamento; senão o padrão
    const demorando = pares.some(({ job }) => job.etapa === 'demorando');
    const emEnvio = pares.some(({ envio }) => envio.estado === 'enviada');
    const espera = demorando ? INTERVALO_DEMORA_MS : emEnvio ? Math.min(intervaloMs, intervaloConferirMs) : intervaloMs;
    if (!forcar && Date.now() - ultimaConferencia < espera) return;
    ultimaConferencia = Date.now();

    // Cada parte é conferida no histórico da vaga em que foi enviada (a conta pode ter trocado depois)
    const registrosDaVaga = {};
    for (const vaga of new Set(pares.map(({ envio }) => vagaDe(envio)))) {
      const delaVaga = pares.filter(({ envio }) => vagaDe(envio) === vaga);
      try {
        const brutos = await navDe(vaga).historico(delaVaga.map(({ envio }) => envio.marca).filter(Boolean));
        registrosDaVaga[vaga] = (Array.isArray(brutos) ? brutos : []).map((r) => lerRegistro(r)).filter(Boolean);
      } catch (e) {
        if (e?.login === true) {
          await pedirLogin(vaga);
          continue;
        }
        for (const job of new Set(delaVaga.map((p) => p.job))) {
          if (job.status === 'processando') job.progresso = 'Não consegui ler o histórico da Pollo agora; tento de novo.';
        }
        gravar();
      }
    }
    // Só segue com o que foi lido; a vaga que falhou fica para a próxima volta
    const lidos = pares.filter(({ envio }) => registrosDaVaga[vagaDe(envio)]);
    if (!lidos.length) return;

    for (const { job, envio } of lidos) {
      const registros = registrosDaVaga[vagaDe(envio)];
      const achados = acharPorMarca(registros, envio.marca);
      const antes = envio.estado;
      if (envio.estado === 'enviada') {
        const reg = envio.id ? registros.find((r) => r.id === envio.id) : achados[0];
        if (reg) {
          envio.id ??= reg.id;
          aplicarRegistro(envio, reg);
        }
      } else if (achados.length) {
        // Tinha dúvida e o site mostra o pedido com a marca: o envio aconteceu, então segue sem reenviar
        envio.estado = 'enviada';
        envio.id = achados[0].id;
        aplicarRegistro(envio, achados[0]);
      }
      // Só o que mudou de verdade aparece na atividade: a parte ficou pronta ou foi recusada
      if (envio.estado !== antes && (envio.estado === 'pronta' || envio.estado === 'recusada')) {
        const titulo = tituloParte(job, job.envios.indexOf(envio));
        if (envio.estado === 'pronta') registrar({ tipo: 'wan', titulo, texto: 'Pronta na Pollo.' });
        else registrar({ tipo: 'wan', titulo, texto: `A Pollo recusou: ${envio.motivo}`, fim: true });
      }
    }

    for (const job of new Set(lidos.map((p) => p.job))) {
      if (job.status === 'decidir' && !job.envios.some((e) => e.estado === 'incerta')) {
        job.decisao = null;
        job.status = 'processando';
        job.etapa = 'gerando';
      }
      if (job.status !== 'processando') continue;
      const n = job.envios.length;
      const prontas = job.envios.filter((e) => e.estado === 'pronta').length;
      const recusadas = job.envios.filter((e) => e.estado === 'recusada');
      const geram = job.envios.some((e) => e.estado === 'enviada');
      if (recusadas.length && !geram) {
        const motivo = recusadas[0].motivo;
        const resumo = prontas > 0
          ? ` ${prontas} de ${n} ${plural(prontas, 'parte ficou pronta', 'partes ficaram prontas')}; as prontas foram cobradas e ficam guardadas para Tentar de novo.`
          : ` Nenhuma das ${n} partes ficou pronta.`;
        job.motivoOriginal = motivo;
        // Parte recusada que o histórico mostra: o link "Ver no Pollo" usa o videoId dela
        job.linkPollo = recusadas[0].videoId ? `https://pollo.ai/v/${recusadas[0].videoId}` : null;
        setErro(job, traduzirMotivoPollo(motivo, job.envios.indexOf(recusadas[0]) + 1) + resumo);
        continue;
      }
      if (geram) {
        if (job.gerandoDesde && Date.now() - Date.parse(job.gerandoDesde) > limiteDesistirMs) {
          setErro(job, 'Passou de 4 horas sem resposta do site da Pollo. Veja no histórico do site; as partes ficam guardadas para Tentar de novo.');
          continue;
        }
        // Parte enviada há mais que o limite de espera: segue conferindo, mas avisa que está demorando
        const demora = job.envios.some((e) => e.estado === 'enviada' && e.enviadoEm && Date.now() - Date.parse(e.enviadoEm) > limiteEsperaMs);
        job.etapa = demora ? 'demorando' : 'gerando';
        if (demora) {
          job.progresso = TEXTO_DEMORA;
        } else if (job.continuidade && job.envios.some((e) => e.estado === 'pendente')) {
          const k = job.envios.findIndex((e) => e.estado === 'enviada') + 1;
          job.progresso = `Gerando a parte ${k} de ${n} no site da Pollo. A parte ${k + 1} vai quando ela ficar pronta (leva um quadro do fim dela para manter a roupa).`;
        } else {
          job.progresso = `Gerando no site da Pollo: ${prontas}/${n} parte(s) pronta(s)...`;
        }
      }
    }
    gravar();
  }

  // Vídeo guardado: pede à Pollo para apagar dos Uploads o que o job subiu (trecho e quadros com a marca dele; quadro da roupa).
  // Não espera e nunca lança. Em erro não apaga, porque "Tentar de novo" pode precisar dos arquivos.
  function limparUploads(job) {
    // Cada vaga que recebeu envios deste job limpa os dela (o job pode ter partes nas duas contas)
    const navegadoresDoJob = [...new Set(job.envios.filter((e) => e.marca).map(vagaDe))].map((v) => navDe(v)).filter((n) => typeof n?.apagarEnvios === 'function');
    if (!navegadoresDoJob.length) return;
    const marcaJob = job.id.slice(0, 6); // a mesma marca que vai nos nomes dos envios (ver envio.marca)
    const extras = job.roupaSeedream && job.quadroModelo ? [`Foto-${hashDoQuadro(job)}${path.extname(job.quadroModelo).toLowerCase()}`] : [];
    Promise.all(navegadoresDoJob.map((n) => Promise.resolve().then(() => n.apagarEnvios({ marcaJob, extras })))).then((rs) => {
      const apagados = rs.reduce((soma, r) => soma + (r?.apagados ?? 0), 0);
      job.limpeza = { apagados, em: new Date().toISOString() };
      gravar();
      registrar({ tipo: 'limpeza', titulo: tituloWan(job), texto: `Apaguei ${apagados} arquivo(s) deste vídeo dos Uploads da Pollo.`, fim: true });
    }).catch((e) => {
      job.limpeza = { erro: e?.message || 'falhou', em: new Date().toISOString() };
      gravar();
      registrar({ tipo: 'limpeza', titulo: tituloWan(job), texto: `Não consegui limpar os Uploads: ${e?.message || 'falhou'}`, fim: true });
    });
  }

  // ---- Junção: baixa as partes prontas, junta e guarda no cartão ----
  async function juntar(job) {
    const pedido = job.pedido || {};
    const pastaDoJob = path.join(pastaTemp, 'pollo-site', job.id);
    const pasta = path.join(pastaTemp, 'pollo-site', `${job.id}-juntar-${crypto.randomUUID().slice(0, 8)}`);
    const final = path.join(pasta, 'video-final.mp4');
    job.etapa = 'juntando';
    job.progresso = 'Baixando e juntando as partes...';
    gravar();
    registrar({ tipo: 'wan', titulo: tituloWan(job), texto: 'Baixando e juntando as partes...' });
    try {
      await fsp.mkdir(pasta, { recursive: true });
      const gerados = [];
      for (let i = 0; i < job.envios.length; i++) {
        const destino = path.join(pasta, `gerada-${i}.mp4`);
        // Parte já baixada para o quadro de continuidade (na pasta do job): copia, não baixa de novo
        const cache = path.join(pastaDoJob, `gerada-${i}-${job.envios[i].id ?? 'x'}.mp4`);
        if (await fsp.stat(cache).then((s) => s.size > 0, () => false)) {
          await fsp.copyFile(cache, destino);
        } else {
          await navDoEnvio(job.envios[i]).baixar({ url: job.envios[i].url ?? null, id: job.envios[i].id, videoId: job.envios[i].videoId ?? null }, destino);
        }
        gerados.push(destino);
      }
      const { caminho: original } = polloVideo.acharCaminhoOriginal(job.taskId);
      const alinhado = alinharAosQuadros(await temposDe(original), job.inicio, job.fim, job.partes);
      const duracao = alinhado.duracao;
      const caminhoAudio = path.join(pasta, 'audio-original.m4a');
      if (pedido.audio === 'original' && await ffmpeg.temAudio(original)) {
        try {
          await ffmpeg.rodar(argumentosAudio(original, caminhoAudio, alinhado.inicio, duracao), { prazo: 30_000 });
        } catch {
          // Se falhar a extração do áudio, segue sem som
        }
      }
      await juntarPartes({ caminhosGerados: gerados, partes: alinhado.cortes.map((k) => ({ duracao: k.outpoint })), duracao, audio: pedido.audio, caminhoAudioOriginal: caminhoAudio, pastaTrabalho: pasta, destino: final });
      if (job.status !== 'processando') return; // cancelado enquanto juntava: não guarda
      await videos.adicionarVersao({ taskId: job.taskId, papel: 'swap', origem: final, nome: 'wan-3.0-site.mp4', prompt: pedido.prompt || PROMPT_PADRAO });
      // Guardado: apaga os cortes e as partes baixadas do job antes de marcar como pronto (quem vê "pronto" já não acha sobras)
      await fsp.rm(pastaDoJob, { recursive: true, force: true }).catch(() => {});
      job.status = 'concluido';
      job.etapa = 'pronto';
      job.progresso = 'Vídeo do site da Pollo pronto e salvo no cartão!';
      job.concluidoEm = new Date().toISOString();
      atualizarContaSemEsperar();
      if (job.pedido) {
        delete job.pedido.prompt; // o prompt e as fotos não precisam mais ficar no arquivo
        delete job.pedido.fotosIds;
        delete job.pedido.rostosIds;
      }
      gravar();
      registrar({ tipo: 'wan', titulo: tituloWan(job), texto: 'Vídeo pronto e salvo no cartão.' });
      limparUploads(job);
      polloVideo.agendar(); // saiu do limite: quem espera na fila da API já pode começar
    } catch (e) {
      setErro(job, `${e.message || 'Falha ao juntar o vídeo.'} As partes prontas continuam guardadas para Tentar de novo.`);
      registrar({ tipo: 'wan', titulo: tituloWan(job), texto: `Falhou ao juntar: ${e.message || 'Falha ao juntar o vídeo.'}`, fim: true });
      gravar();
    } finally {
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- Funções públicas ----
  // Formato da tela: o mesmo dos itens da API, com `via: 'site'` e a decisão quando há uma.
  function item(job) {
    let status = job.status;
    let etapa = job.etapa || null;
    let progresso = job.progresso || null;
    if (status === 'decidir') {
      status = 'processando';
      etapa = 'decidir';
      progresso = job.decisao?.texto ?? progresso;
    }
    return {
      taskId: job.taskId,
      titulo: job.titulo || 'Vídeo',
      modeloId: job.modeloId ?? null,
      roupaSeedream: !!job.roupaSeedream,
      status,
      etapa,
      progresso,
      partesProntas: job.envios.filter((e) => e.estado === 'pronta').length,
      partesTotal: job.envios.length,
      iniciadoEm: job.iniciadoEm || null,
      naFilaDesde: job.naFilaDesde || null,
      gerandoDesde: job.gerandoDesde || null,
      creditos: job.creditos ?? null,
      posicao: job.status === 'aguardando' ? posicaoDe(job) : null,
      vagaLogin: etapa === 'login' ? job.vagaLogin ?? null : null,
      erro: status === 'erro' ? job.erro || null : null,
      linkPollo: job.linkPollo ?? null,
      via: 'site',
      decisao: job.status === 'decidir' && job.decisao ? { parte: job.decisao.parte, texto: job.decisao.texto } : null,
    };
  }

  function obterStatus(taskId) {
    const job = jobs.get(taskId);
    return job ? item(job) : { status: 'ocioso' };
  }

  // Lista para a tela (mesma regra de listarGeracoes: concluído só nos últimos 2 min).
  function listar() {
    const agora = Date.now();
    const itens = [];
    for (const job of jobs.values()) {
      if (job.status === 'concluido' && !(agora - Date.parse(job.concluidoEm || 0) < 120_000)) continue;
      itens.push(item(job));
    }
    return itens.sort((a, b) => PESO[a.status] - PESO[b.status]
      || String(a.naFilaDesde || a.iniciadoEm).localeCompare(String(b.naFilaDesde || b.iniciadoEm)));
  }

  function temJob(taskId) {
    return jobs.has(taskId);
  }

  function temGeracaoAtiva(taskId) {
    const job = jobs.get(taskId);
    return !!job && ATIVOS.includes(job.status);
  }

  async function iniciarGeracao(pedido = {}) {
    if (!temNavegador) throw erro(FALTA_NAVEGADOR, 400);
    const { taskId, prompt, fotosIds = [] } = pedido;
    const semVideo = pedido.semVideo === true;
    const { c, caminho } = polloVideo.acharCaminhoOriginal(taskId);
    const op = polloVideo.opcoesValidas(pedido);
    const duracao = await ffmpeg.duracao(caminho);
    const trecho = polloVideo.calcularTrecho(duracao, op);
    const partes = calcularPartes(trecho.usada, op.tempoPorParte, op.cortes);
    if (semVideo && partes.length > 1) throw erro(MSG_DO_ZERO_LONGO, 400);

    // Confere de novo depois da espera acima: dois pedidos seguidos não podem criar dois jobs.
    if (polloVideo.temGeracaoAtiva(taskId)) throw erro('Este vídeo já está gerando pela conta conectada (API).', 409);
    const atual = jobs.get(taskId);
    if (atual && ATIVOS.includes(atual.status)) throw erro('Este vídeo já está gerando pelo site da Pollo.', 409);
    if (atual?.status === 'erro' && atual.envios.some((e) => ['enviada', 'pronta', 'incerta'].includes(e.estado))) {
      throw erro('Este vídeo tem partes já enviadas pelo site. Toque em Tentar de novo para reaproveitá-las (ou Dispensar para começar do zero).', 409);
    }

    const agora = new Date().toISOString();
    const creditos = numero(pedido.creditos);
    const fotosDoPedido = Array.isArray(fotosIds) ? fotosIds.filter((x) => typeof x === 'string') : [];
    const rostosDoPedido = Array.isArray(pedido.rostosIds) ? pedido.rostosIds.filter((x) => typeof x === 'string') : [];
    // Roupa pelo Seedream: o quadro (segundo do original, dentro do trecho; senão o meio) vira a modelo com a roupa. Confere antes de criar o job.
    const roupa = pedido.roupaSeedream === true;
    const quadroPedido = numero(pedido.quadroEm);
    const quadroEm = quadroPedido !== null && quadroPedido >= trecho.inicio && quadroPedido <= trecho.fim ? quadroPedido : (trecho.inicio + trecho.fim) / 2;
    if (roupa) {
      if (!quadroDaModelo) throw erro('Esta versão não sabe preparar a roupa pelo Seedream.', 400);
      if (!c?.modeloId) throw erro('O modo Roupa pelo Seedream precisa de uma modelo no vídeo.', 400);
      if (semVideo) throw erro('O modo Roupa pelo Seedream não serve para o Do zero. Desligue o modo ou use o vídeo.', 400);
      if (!fotosDoPedido.some((id) => rostosDoPedido.includes(id))) throw erro('No modo Roupa pelo Seedream, marque Rosto em pelo menos uma foto. Nenhum crédito foi gasto.', 400);
    }
    jobs.set(taskId, {
      id: crypto.randomUUID(),
      taskId,
      // Mais de 1 parte: a parte 2 em diante espera a anterior ficar pronta e leva o quadro dela
      continuidade: partes.length > 1,
      // Do zero: o Wan cria o vídeo só com as fotos e o texto (ver enviarParte)
      semVideo,
      // Roupa pelo Seedream: o quadro da modelo (quadroModelo) sai antes da primeira parte (prepararRoupa)
      roupaSeedream: roupa,
      quadroEm: roupa ? quadroEm : null,
      quadroModelo: null,
      status: 'aguardando',
      etapa: 'fila',
      progresso: TEXTO_FILA,
      erro: null,
      titulo: c?.titulo || 'Vídeo',
      modeloId: c?.modeloId ?? null,
      creditos,
      iniciadoEm: agora,
      naFilaDesde: agora,
      gerandoDesde: null,
      concluidoEm: null,
      esperarAte: null,
      decisao: null,
      envios: partes.map(() => ({ estado: 'pendente', marca: null, tentativas: 0, id: null, enviadoEm: null, url: null, motivo: null })),
      partes,
      inicio: trecho.inicio,
      fim: trecho.fim,
      pedido: {
        prompt: typeof prompt === 'string' && prompt.trim() ? prompt : op.prompt,
        fotosIds: fotosDoPedido,
        // Rostos marcados que estão entre as fotos escolhidas (na mesma ordem delas)
        rostosIds: fotosDoPedido.filter((id) => rostosDoPedido.includes(id)),
        modelo: op.modelo,
        resolucao: op.resolucao,
        formato: op.formato,
        audio: op.audio,
        inicio: op.inicio,
        fim: op.fim,
        cortes: op.cortes,
        tempoPorParte: op.tempoPorParte,
      },
    });
    gravar();
    guardarPromptNoCartao(taskId, jobs.get(taskId).pedido.prompt || PROMPT_PADRAO);
    agendar();
    return { ok: true };
  }

  // Preço e saldo de um pedido (a tela confere antes de gerar). Sem o site, o preço sai da tabela e vem marcado como aproximado.
  async function estimar(pedido = {}) {
    const info = await polloVideo.obterInfoVideo(pedido.taskId, pedido);
    const op = polloVideo.opcoesValidas(pedido);
    if (pedido.semVideo === true && info.partes.length > 1) throw erro(MSG_DO_ZERO_LONGO, 400);
    const duracoes = info.partes.map((p) => duracaoPollo(p));
    let creditosTotal;
    let aproximado = false;
    try {
      const nav = navDe(vagas.emUso());
      if (!nav) throw new Error('sem navegador');
      const r = await nav.estimar({ modelo: op.modelo, resolucao: op.resolucao, formato: op.formato, duracoes, audioIA: op.audio === 'gerado' });
      if (typeof r?.creditos !== 'number') throw new Error('sem preço');
      creditosTotal = r.creditos;
    } catch {
      aproximado = true;
      creditosTotal = duracoes.reduce((soma, d) => soma + d, 0) * CREDITOS_POR_SEGUNDO[op.modelo][op.resolucao];
    }
    // Sem leitura, ou com a leitura velha, espera a nova: o saldo da tela não pode vir vazio na primeira vez.
    const conta = await contaDaVaga(vagas.emUso(), { atualizar: contaVencida() });
    const creditosDisponiveis = conta.creditos ?? null;
    return {
      creditosTotal,
      creditosDisponiveis,
      suficiente: creditosDisponiveis != null ? creditosDisponiveis >= creditosTotal : true,
      aproximado,
      partes: info.partes,
      duracaoUsada: info.duracaoUsada,
      conta: { nome: conta.nome ?? null, email: conta.email ?? null },
    };
  }

  // Decisão sobre uma parte que não se sabe se foi enviada: 'reenviar' ou 'procurar' no histórico.
  async function decidir(taskId, acao) {
    if (acao !== 'reenviar' && acao !== 'procurar') throw erro('Ação inválida.', 400);
    const job = jobs.get(taskId);
    if (!job || job.status !== 'decidir') throw erro('Não há decisão pendente para este vídeo.', 404);
    if (acao === 'reenviar') {
      for (const e of job.envios) {
        if (e.estado !== 'incerta') continue;
        e.estado = 'pendente';
        e.id = null;
        e.url = null;
        e.motivo = null;
      }
      job.decisao = null;
      job.status = 'processando';
      job.etapa = 'iniciando';
      job.progresso = 'Reenviando a parte pelo site da Pollo...';
      gravar();
      agendar();
      return obterStatus(taskId);
    }
    await conferir(true);
    gravar();
    return obterStatus(taskId);
  }

  // Tenta de novo: só o que não foi enviado (ou foi recusado) volta para a fila; o que já foi pago fica.
  function tentarDeNovo(taskId) {
    const job = jobs.get(taskId);
    if (!job || job.status !== 'erro') throw erro('Não há geração com erro para tentar de novo neste vídeo.', 404);
    if (polloVideo.temGeracaoAtiva(taskId)) throw erro('Este vídeo já está gerando pela conta conectada (API).', 409);
    const agora = new Date().toISOString();
    for (const e of job.envios) {
      if (e.estado === 'recusada' || e.estado === 'pendente') e.estado = 'pendente';
    }
    const incerta = job.envios.findIndex((e) => e.estado === 'incerta');
    job.erro = null;
    job.motivoOriginal = null;
    job.esperarAte = null;
    delete job.linkPollo; // como na API: o link de uma recusa antiga não fica no cartão depois do Tentar de novo
    // A espera de 4 horas começa de novo quando voltam partes em andamento no site
    if (job.envios.some((e) => e.estado === 'enviada')) job.gerandoDesde = agora;
    if (incerta >= 0) {
      job.status = 'decidir';
      job.etapa = 'decidir';
      job.decisao = { parte: incerta + 1, texto: TEXTO_DECISAO(incerta + 1) };
      job.progresso = job.decisao.texto;
    } else if (job.envios.some((e) => e.estado === 'enviada' || e.estado === 'pronta')) {
      // Já pago no site: continua sempre, como a API faz com o que já foi aceito
      job.status = 'processando';
      job.etapa = 'iniciando';
      job.progresso = 'Retomando a geração pelo site da Pollo...';
    } else {
      // Nada pago ainda: volta para a fila e respeita o limite de tarefas ao mesmo tempo
      job.status = 'aguardando';
      job.etapa = 'fila';
      job.naFilaDesde = agora;
      job.progresso = 'Na fila...';
    }
    gravar();
    guardarPromptNoCartao(taskId, job.pedido?.prompt || PROMPT_PADRAO);
    agendar();
    return { ok: true };
  }

  // Sem parte enviada: apaga o job. Com parte enviada: para, avisa que os créditos já foram gastos.
  function cancelar(taskId) {
    const job = jobs.get(taskId);
    if (!job || !ATIVOS.includes(job.status)) return { ok: true };
    if (job.envios.every((e) => e.estado === 'pendente')) {
      jobs.delete(taskId);
      gravar();
      polloVideo.agendar(); // saiu do limite: quem espera na fila da API já pode começar
      return { ok: true };
    }
    setErro(job, 'Geração parada. As partes já enviadas ao site foram cobradas.');
    gravar();
    return { ok: true, aviso: 'Os créditos já foram gastos.' };
  }

  // Tira o aviso de erro (ou o registro de um job concluído); não mexe em geração em andamento.
  function dispensar(taskId) {
    const job = jobs.get(taskId);
    if (job && !ATIVOS.includes(job.status)) {
      jobs.delete(taskId);
      gravar();
    }
    return { ok: true };
  }

  // Abre o navegador de uma vaga (sem vaga, o da conta em uso).
  async function abrirSite({ vaga = null } = {}) {
    if (!temNavegador) throw erro(FALTA_NAVEGADOR, 400);
    const v = vaga == null || vaga === '' ? vagas.emUso() : vagas.valida(vaga);
    if (!v) throw erro('Escolha a Conta 1 ou a Conta 2.', 400);
    const nav = navDe(v);
    if (!nav) throw erro(FALTA_NAVEGADOR, 400);
    await nav.mostrar();
    return { ok: true };
  }

  // Troca a conta em uso. O que já foi enviado continua sendo acompanhado na conta de origem; só o envio novo muda.
  function usarVaga(vaga) {
    const antes = vagas.emUso();
    const v = vagas.usar(vaga);
    if (v !== antes) {
      atualizarContaSemEsperar(v);
      if ([...jobs.values()].some((j) => ATIVOS.includes(j.status))) agendar(); // quem esperava login ou vaga recomeça agora
    }
    return { ok: true, emUso: v };
  }

  // Abre um endereço da Pollo (ex.: o de autorização da conta da API) no navegador de uma vaga.
  // Só pollo.ai: outro endereço, ou sem navegador no app, dá erro e a tela cai no comportamento de antes.
  async function abrirLink({ vaga, url } = {}) {
    const v = vagas.valida(vaga);
    const nav = v ? navDe(v) : null;
    if (!nav || typeof nav.abrirLink !== 'function') throw erro(FALTA_NAVEGADOR, 400);
    let alvo;
    try {
      alvo = new URL(String(url ?? ''));
    } catch {
      throw erro('Endereço inválido.', 400);
    }
    if (alvo.protocol !== 'https:' || !/(^|\.)pollo\.ai$/.test(alvo.hostname)) throw erro('Só endereços do pollo.ai abrem aqui.', 400);
    await nav.abrirLink(alvo.toString());
    return { ok: true };
  }

  // Confere os ajustes e o prompt no formulário do site (o da conta em uso), sem enviar nada.
  async function conferirSite() {
    if (!temNavegador) throw erro(FALTA_NAVEGADOR, 400);
    const nav = navDe(vagas.emUso());
    if (!nav) throw erro(FALTA_NAVEGADOR, 400);
    if (typeof nav.conferirFormulario !== 'function') throw erro('Esta versão não confere o site.', 400);
    await nav.mostrar();
    const prefs = polloVideo.lerPreferencias();
    return nav.conferirFormulario({ modelo: prefs.modelo, formato: prefs.formato, resolucao: prefs.resolucao, duracao: 2, audioIA: false });
  }

  carregar();
  if (temNavegador && [...jobs.values()].some((j) => ATIVOS.includes(j.status))) agendar();
  if (temNavegador) agendarConta();

  return { iniciarGeracao, obterStatus, listar, temJob, temGeracaoAtiva, decidir, tentarDeNovo, cancelar, dispensar, abrirSite, abrirLink, usarVaga, conferirSite, situacaoConta, estimar, parar, tarefasOcupadas, vagas };
}

module.exports = { criarPolloSite };
