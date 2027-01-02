// Servidor local do Controle de Modelos: junta os módulos do app (cada um com seu assunto), monta a tabela de
// rotas e escuta a porta do app. A regra de cada assunto mora no seu módulo; aqui só se liga uma coisa na outra.
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const DESTINOS_APP = require('./public/destinos');
const { criarOriginais } = require('./cadastros');
const { criarLotes } = require('./lotes');
const { criarModelos } = require('./organizacao');
const { criarTelegram } = require('./telegram');
const { criarVideos } = require('./videos');
const { criarEspelho } = require('./espelho');
const { criarGrupos } = require('./grupos');
const { criarNuvem } = require('./nuvem');
const { criarRotina } = require('./rotina');
const { criarRealsnap } = require('./realsnap-sheet');
const { criarModeladorImagem } = require('./modelador-imagem');
const { criarIdeias } = require('./ideias');
const { criarCenaFixa } = require('./cena-fixa');
const { criarEntregaveis } = require('./entregaveis');
const { criarMiniaturas } = require('./miniaturas');
const ffmpeg = require('./ffmpeg');
const { criarBotPrevias } = require('./botprevias');
const { criarPreviasEstrelas } = require('./previas-estrelas');
const { criarBotVip } = require('./botvip');
const { rotasVip } = require('./rotas/vip');
const { criarCarrosseis } = require('./carrosseis');
const { criarVagasCodex } = require('./codex-vagas');
const codex = require('./codex');
const { criarGptImage } = require('./gpt-image');
const { criarFlow } = require('./flow');
const claude = require('./claude');
const { criarEscritor, escritorFalso } = require('./semana-previas');
const { criarPrimeirosPassos } = require('./primeiros-passos');
const { criarPollo } = require('./pollo');
const { criarPolloVideo } = require('./pollo-video');
const { criarPolloSite } = require('./pollo-site');
const { criarVagas } = require('./pollo-vagas');
const { criarAtividade } = require('./pollo-atividade');
const { criarKieImagem } = require('./kie-imagem');
const { abrirNoExplorador, mostrarNoExplorador, mandarParaLixeira } = require('./explorador');
const { criarCapturas } = require('./capturas');
const { criarFeed } = require('./feed');
const { criarCarrosselNoFeed } = require('./carrossel-feed');
const { criarEntrega } = require('./entrega');
const { criarPonteNuvem } = require('./ponte-nuvem');
const { criarMidiaDePrevias } = require('./midia-previas');
const { criarItens } = require('./itens');
const { criarVideoCurto } = require('./video-curto');
const { criarDespacho, juntarRotas } = require('./despacho');
const { rotasPrevias } = require('./rotas/previas');
const { rotasLotes } = require('./rotas/lotes');
const { rotasBiblioteca } = require('./rotas/biblioteca');
const { rotasTelegram } = require('./rotas/telegram');
const { rotasCarrosseis, urlFotoCarrossel } = require('./rotas/carrosseis');
const { rotasVideos, urlFotoWan } = require('./rotas/videos');
const { criarCamuflagem } = require('./camuflagem');
const { rotasCamuflagem } = require('./rotas/camuflagem');
const { rotasKie } = require('./rotas/kie');
const { rotasCadastros, urlDoOriginal } = require('./rotas/cadastros');
const { rotasEntregaveis } = require('./rotas/entregaveis');
const { rotasInsta } = require('./rotas/insta');
const { criarInsta } = require('./insta');
const { rotasCodex } = require('./rotas/codex');
const { erro } = require('./base');
const { aplicarImportacaoPendente, criarImportacaoBiblioteca } = require('./importar-biblioteca');

const PORTA = 4877;

// Marca (sha1) do código do app: todos os .js de server/ (sem server/public/), extension/ e desktop/.
// Se mudar depois do início, o app aberto é velho: a tela avisa para fechar e abrir de novo.
async function listarJs(pasta, ignorar = []) {
  const achados = [];
  for (const e of await fsp.readdir(pasta, { withFileTypes: true }).catch(() => [])) {
    const caminho = path.join(pasta, e.name);
    if (ignorar.includes(caminho)) continue;
    if (e.isDirectory()) achados.push(...await listarJs(caminho, ignorar));
    else if (e.name.endsWith('.js')) achados.push(caminho);
  }
  return achados;
}
// Ler e somar todos os .js custa; a tela só precisa saber de app desatualizado de tempos em tempos.
const MARCA_VALE_MS = 5 * 60 * 1000;
async function marcaDoCodigo(raiz = path.join(__dirname, '..')) {
  const arquivos = [];
  for (const pasta of ['server', 'extension', 'desktop']) {
    arquivos.push(...await listarJs(path.join(raiz, pasta), [path.join(raiz, 'server', 'public'), path.join(raiz, 'server', 'node_modules')]));
  }
  const hash = crypto.createHash('sha1');
  for (const caminho of arquivos.sort()) {
    hash.update(path.relative(raiz, caminho)).update('\0').update(await fsp.readFile(caminho).catch(() => ''));
  }
  return hash.digest('hex');
}

// Sem o app de desktop não há janela para escolher pasta: a tela pede o caminho no campo.
const semEscolhaDePasta = async () => { throw erro('Cole o caminho da pasta no campo.', 501); };
const semEscolhaDeArquivos = async () => { throw erro('Escolher arquivos do PC só funciona no app. Use o botão Do computador.', 501); };

// agora: função que devolve a data de agora (os testes podem trocar); vale para as regras de dia e hora do servidor.
async function iniciar({ raiz, porta = PORTA, agora = () => new Date(), abrirCodexCarrossel, abrirCodexGptImage, telegramApi, telegram: opcoesTelegram = {}, vip: opcoesVip = {}, abrirPasta = abrirNoExplorador, mostrarArquivo = mostrarNoExplorador, lixeira = mandarParaLixeira, videos: opcoesVideos = {}, nuvem: opcoesNuvem = {}, ffmpeg: opcoesFfmpeg = {}, comandoPrimeirosPassos, pollo: opcoesPollo = {}, polloSite: opcoesPolloSite = {}, gerarImagem, escritorRealsnap, escolherPasta = semEscolhaDePasta, escolherArquivos = semEscolhaDeArquivos, limiteCodex, sorteioPrevias, escritorPrevias } = {}) {
  // Os programas do FFmpeg são do PC; só os testes passam outros (opcoesFfmpeg).
  const biblioteca = raiz ?? process.env.CONTROLE_BIBLIOTECA ?? path.join(__dirname, '..', 'biblioteca');
  aplicarImportacaoPendente(biblioteca);
  ffmpeg.configurar(opcoesFfmpeg);
  const temporarios = path.join(biblioteca, '.tmp');
  await fsp.rm(temporarios, { recursive: true, force: true });
  await fsp.mkdir(temporarios, { recursive: true });
  // Criado vazio já aqui: o retorno do login do Pollo precisa saber a porta em que ele escuta de fato.
  const servidor = http.createServer();
  // Marca do código ao iniciar; "agora" é recalculada (refeita a cada 5 min) para a tela avisar de app desatualizado.
  const marcaInicial = await marcaDoCodigo();
  let marcaCache = { marca: marcaInicial, ate: Date.now() + MARCA_VALE_MS };
  const rotasVersao = {
    'GET /api/versao': async () => {
      if (Date.now() > marcaCache.ate) marcaCache = { marca: await marcaDoCodigo(), ate: Date.now() + MARCA_VALE_MS };
      return { inicio: marcaInicial, agora: marcaCache.marca, desatualizado: marcaInicial !== marcaCache.marca };
    },
  };

  // ---------- Cadastros e dados ----------
  const pollo = criarPollo({ arquivo: path.join(biblioteca, 'pollo.json'), portaRetorno: () => servidor.address().port, ...opcoesPollo });
  // A KIE atende RealSnap e carrosséis; Pollo continua separado nos fluxos de vídeo.
  const kieImagem = criarKieImagem({ arquivo: path.join(biblioteca, 'kie.json') });
  const atividadePollo = criarAtividade();
  // Os dois navegadores do site da Pollo (conta 1 e conta 2): só a conta em uso gasta; a escolha fica em biblioteca/pollo-site.json.
  const vagasPollo = criarVagas({ navegadores: opcoesPolloSite.navegadores ?? (opcoesPolloSite.navegador ? { 1: opcoesPolloSite.navegador } : {}), arquivo: path.join(biblioteca, 'pollo-site.json') });
  // O `realsnap` é criado mais abaixo; aqui ele só é usado na hora de gerar, quando já existe.
  const gerarFoto = gerarImagem ?? ((o) => kieImagem.gerar(o));
  const miniaturas = criarMiniaturas({ pasta: path.join(biblioteca, '.miniaturas') });
  const originais = criarOriginais(path.join(biblioteca, 'originais'), path.join(biblioteca, 'originais.json'));
  const insta = criarInsta({ arquivo: path.join(biblioteca, 'insta.json'), originais });
  const existeOriginal = (id) => !!originais.obter(id);
  const modelos = criarModelos(path.join(biblioteca, 'modelos.json'), existeOriginal,
    (id) => originais.obter(id)?.tipo === 'identidade-carrossel');
  const existeModelo = (id) => !!modelos.obter(id);
  // Vagas do Codex (quantos trabalhos rodam ao mesmo tempo): só na memória, sem arquivo. Com limiteCodex (testes), outro limite.
  const vagasCodex = criarVagasCodex(limiteCodex === undefined
    ? { limitePadrao: Infinity } // sem limite: tudo o que ele pede começa na hora (pedido dele, 2026-11-22)
    : { limitePadrao: limiteCodex });
  const rotina = criarRotina(path.join(biblioteca, 'rotina.json'), { existeModelo, arquivoFeitos: path.join(biblioteca, 'dias-feitos.json'), arquivoExtras: path.join(biblioteca, 'dias-extras.json'), arquivoConfirmados: path.join(biblioteca, 'dias-confirmados.json'), arquivoModo: path.join(biblioteca, 'modo-semana.json') });
  const lotes = criarLotes(path.join(biblioteca, 'lotes.json'));
  const grupos = criarGrupos(path.join(biblioteca, 'grupos-sheets.json'), existeModelo);
  const grupoExiste = (id) => !!grupos.obter(id);

  // ---------- Capturas (capture.json) e o que depende só delas ----------
  const capturas = criarCapturas({
    biblioteca,
    temporarios,
    relogio: agora,
    formatosValidos: DESTINOS_APP.IDS,
    modeloUnica: () => (modelos.listar().length === 1 ? modelos.listar()[0].id : null),
    existeModelo,
    existeOriginal,
    grupoExiste,
  });
  await capturas.carregar();
  const camuflagem = criarCamuflagem({ biblioteca, originais, capturas, existeModelo, formatosValidos: DESTINOS_APP.IDS, ffmpeg });
  // RealSnap antes do carrossel: a identidade (o Sheet) que o carrossel usa vem dele.
  // Ideias salvas: cada foto de referência escrita pelo RealSnap, com o prompt (biblioteca/ideias.json).
  const ideias = criarIdeias({ arquivo: path.join(biblioteca, 'ideias.json'), originais, urlDoOriginal, relogio: agora });
  const modelador = criarModeladorImagem({ arquivo: path.join(biblioteca, 'gpt-image-modelador.json') });
  const realsnap = criarRealsnap({ arquivo: path.join(biblioteca, 'realsnap.json'), arquivoLote: path.join(biblioteca, 'realsnap-lote.json'), vagas: vagasCodex, relogio: agora, originais, existeModelo, escritor: escritorRealsnap, gerarImagem: gerarFoto, registrarFoto: capturas.registrarFotoGerada, urlDoOriginal, ideias, modelador, abrirCodexGpt: abrirCodexGptImage });
  const flow = criarFlow({ pasta: process.env.CONTROLE_FLOW_INBOX, referencias: process.env.CONTROLE_FLOW_REFERENCIAS, arquivo: path.join(biblioteca, 'flow-importados.json'),
    capturas, originais, sheetDe: realsnap.sheetDe, definirSheet: realsnap.definirSheet, existeModelo, grupoExiste, formatosValidos: DESTINOS_APP.IDS });
  const gptImage = criarGptImage({ capturas, originais, existeModelo, sheetDe: realsnap.sheetDe, vagas: vagasCodex, abrirCodex: abrirCodexGptImage, gerarImagem: gerarFoto,
    relogio: agora, modelador });
  // Cenário fixo (foto de um lugar + Sheet da modelo): usa o mesmo gerador e o mesmo Revisar do RealSnap.
  const cenaFixa = criarCenaFixa({ originais, realsnap, gerarImagem: gerarFoto, registrarFoto: capturas.registrarFotoGerada });
  const carrosseis = criarCarrosseis(path.join(biblioteca, '.carrosseis'), { abrirCodex: abrirCodexCarrossel, abrirCodexGpt: abrirCodexGptImage, urlDaFoto: urlFotoCarrossel, vagas: vagasCodex,
    gerarImagem: gerarFoto, caminhosIdentidade: (id) => realsnap.caminhosIdentidade(id), lixeira });
  const feed = criarFeed({ capturas, carrosseis });

  // ---------- Telegram, nuvem e as pontes ----------
  // O Telegram e a nuvem chamam de volta a entrega e a ponte da nuvem, que só existem depois deles (elas precisam
  // dos dois). Esses retornos só rodam quando o app já está de pé, por isso podem apontar para o que vem abaixo.
  const telegram = criarTelegram(path.join(biblioteca, 'telegram.json'), {
    ...(telegramApi ? { api: telegramApi } : {}),
    ...opcoesTelegram,
    aoPostado: (msg) => entrega.postadoNoTelegram(msg),
    aoMigrar: (antigo, novo) => ponteNuvem.grupoMigrou(antigo, novo),
    // "Nuvem ligada" é um fato só, guardado pela nuvem: com ela ligada o app não escuta o bot.
    usaNuvem: () => nuvem.ligada(),
  });
  const midiaDePrevias = criarMidiaDePrevias({ capturas, modelos });
  const botPrevias = criarBotPrevias(path.join(biblioteca, 'bot-previas.json'), telegramApi ? { api: telegramApi } : {});
  // Prévias gringas com Estrelas: fila simples por modelo (biblioteca/previas-estrelas.json).
  // Quem escreve a semana das prévias: Claude ou Codex de verdade. Os testes passam outro (escritorPrevias), e com
  // PREVIAS_ESCRITOR_FALSO=1 sobe um de mentira (legendas fixas, enquetes do banco, ~1,5 s de espera).
  const escritorDaSemana = escritorPrevias ?? (process.env.PREVIAS_ESCRITOR_FALSO === '1' ? escritorFalso() : criarEscritor({ claude, codex }));
  const previasEstrelas = criarPreviasEstrelas({ arquivo: path.join(biblioteca, 'previas-estrelas.json'), existeModelo, midiaDePrevias, botPrevias, escritor: escritorDaSemana, nomeDaModelo: (id) => modelos.obter(id)?.nome ?? id, linkDoBot: (id) => modelos.obter(id)?.linkBot ?? '', relogio: agora, ...(sorteioPrevias ? { sorteio: sorteioPrevias } : {}) });
  const nuvem = criarNuvem({
    arquivo: path.join(biblioteca, 'nuvem.json'),
    local: process.env.CONTROLE_AGENDADOR_VPS === '1',
    telegram,
    // Os tokens vão só ao publicar da nuvem (segredos do worker); a nuvem não lê os arquivos dos bots.
    tokenControle: () => telegram.token(),
    tokenPrevias: () => botPrevias.token(),
    estado: () => ponteNuvem.estado(),
    base: () => ponteNuvem.baseDasMetas(),
    pendentes: () => ponteNuvem.mensagensParaRegistrar(),
    registrados: (lista) => ponteNuvem.marcarRegistrados(lista),
    aplicar: (e) => ponteNuvem.aplicarDaNuvem(e),
    previas: () => previasEstrelas.paraNuvem(),
    ...opcoesNuvem,
  });
  const entrega = criarEntrega({ capturas, telegram, nuvem, carrosseis, feed, rotina, modelos, prepararReservas: previasEstrelas.prepararReservas, relogio: agora });
  const ponteNuvem = criarPonteNuvem({ capturas, telegram, modelos, entrega, previaDaNuvem: (e) => previasEstrelas.daNuvem(e), relogio: agora });

  // ---------- Operações sobre as mídias ----------
  const itens = criarItens({ capturas, grupos, feed, entrega, nuvem, existeModelo, relogio: agora });
  const carrosselFeed = criarCarrosselNoFeed({ capturas, carrosseis, feed, modelos, entrega, relogio: agora, lixeira });
  const videoCurto = criarVideoCurto({ temporarios, capturas, feed, atualizarItem: itens.atualizar });

  // ---------- Pastas por modelo, vídeos, Pollo e RealSnap ----------
  const espelho = criarEspelho({ biblioteca, capturas, modelos, originais, grupos,
    album: (c, a) => {
      const conjunto = feed.carrosselNoFeed(c, a);
      return conjunto ? carrosseis.arquivosFeed(conjunto) : null;
    } });
  // Cada gravação de captura avisa o espelho para atualizar as pastas.
  capturas.aoSalvar(() => espelho.agendar());
  const videos = criarVideos({
    arquivo: path.join(biblioteca, 'videos.json'),
    capturas,
    formatosValidos: DESTINOS_APP.IDS,
    existeModelo,
    originais,
    // Tirar do Telegram antes de apagar o vídeo: a entrega sabe fazer isso.
    antesDeRemover: (c, a) => entrega.tirarDoTelegram(c, a),
    // O Wan gera no polloVideo (criado logo abaixo): a checagem roda só depois, por isso a função preguiçosa.
    geracaoAtiva: (id) => !!polloVideo?.temGeracaoAtiva(id) || !!polloSite?.temGeracaoAtiva(id),
    ...opcoesVideos,
  });
  // O site da Pollo é criado depois do vídeo (ele usa o vídeo): até lá, a função abaixo ainda não ocupa nada.
  let polloSite = null;
  const polloVideo = criarPolloVideo({
    pollo,
    originais,
    modelos,
    videos,
    pastaTemp: temporarios,
    arquivoPreferencias: path.join(biblioteca, 'pollo-video.json'),
    arquivoJobs: path.join(biblioteca, 'pollo-video-jobs.json'),
    urlDaFoto: urlFotoWan,
    // O limite "Tarefas ao mesmo tempo" é da conta: o que o site ocupa conta aqui também
    outrasOcupadas: () => polloSite?.tarefasOcupadas() ?? 0,
  });
  // Gerar pelo site da Pollo: o navegador (janela do Electron) é que preenche e envia o formulário.
  polloSite = criarPolloSite({ vagas: vagasPollo, polloVideo, videos, originais, quadroDaModelo: (args) => realsnap.fotoComoRealsnap(args), pastaTemp: temporarios,
    arquivoJobs: path.join(biblioteca, 'pollo-site-jobs.json'), atividade: atividadePollo, ...(opcoesPolloSite.intervaloMs ? { intervaloMs: opcoesPolloSite.intervaloMs } : {}) });
  // Os jobs do site já estão carregados: a fila da API confere de novo o que ocupa o limite
  polloVideo.agendar();
  const primeirosPassos = criarPrimeirosPassos({ modelos, telegram, nuvem, pollo, realsnap, polloVideo, rotina, ...(comandoPrimeirosPassos ? { comando: comandoPrimeirosPassos } : {}) });
  // Entregáveis: pastas por modelo fora de posts (não entram em espelho, Telegram nem nuvem).
  const entregaveis = criarEntregaveis({ raiz: path.join(biblioteca, 'Entregáveis'), arquivo: path.join(biblioteca, 'entregaveis.json'), modelos, lixeira, capturas });
  // Bot do VIP: tópicos dos grupos pagos ligados às pastas de Entregáveis (token só em biblioteca/bot-vip.json).
  const botVip = criarBotVip(path.join(biblioteca, 'bot-vip.json'), { ...(telegramApi ? { api: telegramApi } : {}), ...opcoesVip, telegram, entregaveis, modelos, ffmpeg });

  // Um original está em uso se alguma captura, item do lote do RealSnap ou ideia ainda aponta para ele.
  const emUsoOriginal = (id) => capturas.todas().some((c) => c.origem?.referencia === id || c.origem?.rosto === id || c.origem?.video === id)
    || realsnap.listar().some((i) => JSON.stringify(i).includes(id))
    || ideias.listar().some((i) => JSON.stringify(i).includes(id));

  // ---------- Rotas e servidor ----------
  // Muda a cada gravação de captura e a cada POST: as respostas prontas de /api/capturas e /api/semana se refazem depois disso.
  let versaoPosts = 0;
  const versaoDados = () => capturas.versao() + versaoPosts;
  const importarBiblioteca = criarImportacaoBiblioteca(biblioteca);
  const rotas = juntarRotas(
    {
      'POST /api/biblioteca/importar-zip': async ({ req }) => importarBiblioteca(req),
      'GET /api/biblioteca/importacao': async () => {
        try {
          const { fase, enviados, total, atualizadoEm } = JSON.parse(await fsp.readFile(biblioteca + '.importacao-status.json', 'utf8'));
          if (!['enviando', 'validando', 'mesclando', 'concluida', 'erro'].includes(fase)) return { fase: 'inativa' };
          return { fase, enviados, total, atualizadoEm };
        } catch (e) {
          if (e.code === 'ENOENT') return { fase: 'inativa' };
          throw e;
        }
      },
    },
    rotasVersao,
    rotasPrevias({ previasEstrelas, botPrevias, nuvem, entrega, capturas, existeModelo }),
    rotasLotes({ lotes }),
    rotasBiblioteca({ capturas, itens, videoCurto, miniaturas, originais, espelho, grupos, biblioteca, abrirPasta, mostrarArquivo, relogio: agora, escolherPasta, escolherArquivos, versao: versaoDados }),
    rotasTelegram({ telegram, nuvem, entrega, rotina, capturas, existeModelo, versao: versaoDados, relogio: agora }),
    rotasCarrosseis({ carrosseis, feed, carrosselFeed, mostrarArquivo }),
    rotasVideos({ videos, capturas, originais, pollo, polloVideo, polloSite, miniaturas }),
    rotasCamuflagem({ camuflagem }),
    rotasKie({ kieImagem }),
    rotasCadastros({ modelos, grupos, itens, originais, realsnap, ideias, cenaFixa, capturas, primeirosPassos, rotina, previasEstrelas }),
    rotasEntregaveis({ entregaveis, vip: botVip, miniaturas, abrirPasta, mostrarArquivo }),
    rotasVip({ botVip }),
    rotasInsta({ insta, originais, capturas, existeModelo, emUso: emUsoOriginal, aLixeira: (caminho) => lixeira(caminho, false) }),
    rotasCodex({ codex, vagas: vagasCodex, carrosseis, realsnap, gptImage }),
    flow.rotas,
  );
  const despachar = criarDespacho({ rotas, espelho, nuvem, biblioteca, aoTerminarPost: () => { versaoPosts++; } });
  servidor.on('request', (req, res) => { if (!flow.httpFlow(req, res)) despachar(req, res); });
  servidor.on('upgrade', flow.upgrade);

  // Para tudo o que roda sozinho e espera o que for assíncrono terminar. Pode ser chamado mais de uma vez.
  let relogioPreviasLocal = null;
  let postagemLocal = null;
  function cuidarPreviasLocal() {
    if (nuvem.ligada() || postagemLocal) return;
    postagemLocal = previasEstrelas.postarLocal()
      .catch((e) => console.error('Agendador VPS:', e.message))
      .finally(() => { postagemLocal = null; });
  }
  let parando = null;
  const pararTudo = () => (parando ??= (async () => {
    capturas.parar();
    videos.parar();
    polloSite.parar();
    nuvem.parar();
    flow.parar();
    clearInterval(relogioPreviasLocal);
    await postagemLocal;
    telegram.parar();
    carrosseis.fechar();
    await Promise.all([entrega.parar(), espelho.parar(), botVip.parar(), gptImage.parar()]);
  })());
  // Quem só fecha o servidor (servidor.close()) também para os relógios, sem esperar.
  servidor.on('close', () => { pararTudo().catch((e) => console.error(e)); });

  // Para os relógios, espera o que estava em andamento e fecha o servidor.
  async function fechar() {
    const fechado = new Promise((resolve) => servidor.close(() => resolve()));
    await pararTudo();
    await fechado;
  }

  await new Promise((resolve, reject) => {
    servidor.once('error', reject);
    servidor.listen(porta, '127.0.0.1', resolve);
  });
  capturas.iniciar();
  // Antes de o Estoque começar a andar: prende nos dias o que o encaixe automático tinha colocado (só na primeira subida).
  await entrega.passarSemanaParaManual().catch((e) => console.error('Semana:', e.message));
  entrega.iniciar();
  // Monta as pastas por modelo e começa a escutar o botão ✅ Postado.
  espelho.sincronizar();
  nuvem.iniciar();
  if (process.env.CONTROLE_AGENDADOR_VPS === '1') {
    cuidarPreviasLocal();
    relogioPreviasLocal = setInterval(cuidarPreviasLocal, 60 * 1000);
    relogioPreviasLocal.unref?.();
  }
  carrosselFeed.consertarAntigos();
  telegram.escutar();
  // Escuta o bot de cada modelo no VIP (grupos novos e mensagens no privado) enquanto o app está aberto.
  botVip.iniciar();
  telegram.prepararAbas().catch((e) => console.error('Telegram:', e.message)).finally(() => entrega.cuidar());
  return { servidor, porta: servidor.address().port, biblioteca, capturas: capturas.mapa, videos, espelho, nuvem, pollo, polloVideo, polloSite, kieImagem, vagasPollo, fechar };
}

if (require.main === module) {
  iniciar()
    .then(({ porta, biblioteca }) => {
      console.log(`Galeria: http://127.0.0.1:${porta}`);
      console.log(`Arquivos: ${path.resolve(biblioteca)}`);
    })
    .catch((e) => {
      if (e.code === 'EADDRINUSE') console.error(`A porta ${PORTA} já está em uso; o servidor talvez já esteja aberto.`);
      else console.error(e);
      process.exit(1);
    });
}

module.exports = { iniciar, marcaDoCodigo };
