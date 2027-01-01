const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { criarZip } = require('./zip');
const { abrirCodexImagem } = require('./codex-imagem');
const { criarVagasCodex, PARADA_DE_CONTA } = require('./codex-vagas');
const { extensaoDaFoto, fraseDoCabelo, LUZ_SEM_GUIA, LUZ_CARROSSEL, FECHO_SHEET_FOTO } = require('./pollo-imagem');
const ffmpeg = require('./ffmpeg');

const { EXT_FOTO: EXT_CARROSSEL } = require('./public/destinos');
// Modelador do carrossel: as regras (RealSnap_Carrossel_v1.md) e o modelador de qualidade de celular (v41), lidos uma vez.
const regras = fs.readFileSync(path.join(__dirname, 'prompts', 'RealSnap_Carrossel_v1.md'), 'utf8');
const v41 = fs.readFileSync(path.join(__dirname, 'prompts', 'RealSnap_v41_Seedream.md'), 'utf8');
// Tira o borrão e o movimento que o Codex às vezes põe no prompt: o carrossel precisa de foto nítida e parada.
const retirarBorrao = (texto) => texto
  .replace(/,\s*(imperfect focus|slight motion softness)(?![a-z])/gi, '')
  .replace(/^\s*(imperfect focus|slight motion softness)\s*,\s*/i, '');
// Vai antes do prompt de cada foto. Sem Sheet, o Seedream vê só a foto base e segura a mulher dela; com o Sheet (n ≥ 1), a identidade também vai.
const PREFIXO_SEEDREAM_SEM_SHEET = 'Image 1 is a photo of the woman herself. Keep her exactly as in Image 1: the same face, hair colour and texture, skin tone and body, the same outfit and accessories, the same place, objects and light. This is a new photo of her from the same moment; only her pose, expression and the camera position follow the description below.';
// n = quantas imagens de identidade vão junto da foto base (Image 2 em diante). Muda só pose, expressão e câmera.
function prefixoSeedream(n) {
  if (n === 0) return PREFIXO_SEEDREAM_SEM_SHEET; // o "sem texto por cima" e o "sem tatuagem" vêm no fim (FECHO_SHEET_FOTO)
  const quem = n === 1
    ? 'Image 2 is an identity sheet of the same woman with several views of her face and body'
    : `Images 2 to ${n + 1} are photos of the same woman's face and body`;
  const ref = n === 1 ? 'Image 2' : `Images 2 to ${n + 1}`;
  return `Image 1 is a photo of the woman herself: keep the same outfit, accessories, hair arrangement, place, objects and light. ${quem}: her face must match ${ref} exactly (face shape, eyes, eyebrows, nose, lips and skin tone), and her hair keeps the colour, length and curl texture shown in ${ref}; her skin comes only from ${ref}, and no tattoo from Image 1 carries over; take nothing else from ${ref} (not its outfit, shoes, background or panel layout).${LUZ_CARROSSEL} This is a new photo of her from the same moment; only her pose, expression and the camera position follow the description below.`;
}
// Jeito 'sheet' (Só Sheet): a foto base não vai; só o Sheet vai ao Seedream, então o prefixo descreve só a identidade.
// A frase da luz (LUZ_*) diz que o rosto e o corpo pegam a luz da cena, não a do Sheet.
const PREFIXO_SO_SHEET = `The woman is the one shown in Image 1, a multi-view identity reference. Take only her face, facial proportions, skin tone and hair from Image 1; her body shape follows the description below.${LUZ_SEM_GUIA} ${fraseDoCabelo('')}`;
const { erro, gravarJson } = require('./base');

// Foto reduzida em JPEG (o lado maior de 1600). A capa vai também no corte 4:5 do Feed, centralizado na horizontal e com 1/4 da sobra em cima (a cabeça de foto alta não some).
const CORTE_CAPA = "crop='8*trunc(min(iw/4,ih/5)/2)':'10*trunc(min(iw/4,ih/5)/2)':'(iw-ow)/2':'(ih-oh)/4'";
const jpeg = (caminho, { capa = false } = {}) => ffmpeg.quadroJpeg(caminho, capa ? { cortar: CORTE_CAPA } : {});

// Plano do Codex: uma mudança curta e o prompt de cada uma das n fotos (nem a mais, nem a menos).
function esquemaDoPlano(n) {
  return {
    type: 'object', additionalProperties: false, required: ['fotos'],
    properties: {
      fotos: {
        type: 'array', minItems: n, maxItems: n, items: {
          type: 'object', additionalProperties: false, required: ['mudanca', 'prompt'],
          properties: { mudanca: { type: 'string' }, prompt: { type: 'string' } },
        },
      },
    },
  };
}

const segundosDesde = (inicio) => Math.round((Date.now() - inicio) / 1000);

// Histórico do andamento: o que aconteceu, com hora. Guarda só os últimos 40.
function registrar(c, texto) {
  c.historico = [...(c.historico ?? []), { em: new Date().toISOString(), texto }].slice(-40);
}

// Troca o passo atual e marca quando ele começou (a tela mostra há quanto tempo está assim).
function mudarEtapa(c, texto) {
  c.etapa = texto;
  c.etapaDesde = new Date().toISOString();
  c.detalhe = '';
}

// urlDaFoto(id, foto, versao): endereço da foto para a tela (a camada de rotas monta; a versão evita cache antigo).
// gerarImagem: o Seedream 5.5 da KIE, que recebe a foto base e a identidade da modelo. caminhosIdentidade(modeloId): as fotos da identidade (o Sheet), ou lista vazia.
function criarCarrosseis(pasta, { abrirCodex = abrirCodexImagem, abrirCodexGpt = abrirCodexImagem, urlDaFoto = () => null, vagas = criarVagasCodex({ limitePadrao: 1 }),
  gerarImagem, caminhosIdentidade = async () => [], lixeira = async () => { throw erro('A Lixeira do Windows não está disponível.'); } } = {}) {
  fs.mkdirSync(pasta, { recursive: true });
  const itens = new Map();
  const emCriacao = new Set(); // bases (taskId + nome) cujo carrossel está sendo criado agora
  // Carrosséis gerando (id → { controle, pedido }) e esperando uma vaga do Codex (id → pedido).
  const ativos = new Map();
  const esperas = new Map();
  const excluindo = new Set();
  let fechando = false;
  const dir = (c) => path.join(pasta, c.id);
  const arquivo = (c, nome) => path.join(dir(c), nome);
  function salvar(c) {
    const caminho = arquivo(c, 'carrossel.json');
    gravarJson(caminho, c);
  }
  function detalhe(c, texto) {
    c.detalhe = texto;
    salvar(c);
  }
  const retomar = [];
  for (const entrada of fs.readdirSync(pasta, { withFileTypes: true })) {
    if (!entrada.isDirectory() || !/^[a-f0-9-]{36}$/.test(entrada.name)) continue;
    try {
      const c = JSON.parse(fs.readFileSync(path.join(pasta, entrada.name, 'carrossel.json'), 'utf8'));
      if (c.id !== entrada.name) continue;
      if (c.status === 'gerando') {
        c.status = 'pausado';
        c.erro = 'O app fechou durante a geração. Você pode continuar de onde parou.';
        salvar(c);
      }
      // Fila e rascunho (pedido que não chegou a começar) voltam para a fila depois de carregar tudo.
      if (c.status === 'fila' || c.status === 'rascunho') retomar.push(c);
      itens.set(c.id, c);
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('Carrossel:', e.message);
    }
  }
  // Na mesma ordem em que pediram (rascunho usa a data de criação). Quem não couber numa vaga fica esperando.
  const chaveDeFila = (c) => (c.status === 'rascunho' ? c.criadoEm : (c.filaEm ?? c.criadoEm));
  setImmediate(() => {
    for (const c of retomar.sort((a, b) => chaveDeFila(a).localeCompare(chaveDeFila(b)))) {
      c.status = 'pausado';
      try {
        iniciar(c.id, c.filaQuadro);
      } catch (e) {
        console.error('Carrossel:', e.message);
        c.erro = e.message;
        salvar(c);
      }
    }
  });

  function obter(id) {
    if (excluindo.has(id)) throw erro('Este carrossel está sendo excluído.', 409);
    const c = itens.get(id);
    if (!c) throw erro('Carrossel não encontrado.', 404);
    return c;
  }
  function daBase(taskId, nome) {
    return [...itens.values()].find((c) => c.status !== 'cancelado' && c.base.taskId === taskId && c.base.nome === nome);
  }
  // Texto que vai ao Seedream para a foto idFoto: o prefixo que segura a mulher (foto base e, se houver, a identidade; no Só Sheet, só a identidade) e o prompt que o Codex escreveu.
  // No Sheet + foto, termina dizendo que ela não tem tatuagem (a foto base pode ter vindo com tatuagem da referência).
  function promptDaFoto(c, idFoto, n = 0) {
    const plano = retirarBorrao(c.plano.fotos[idFoto - 1].prompt);
    if (c.jeito === 'sheet') return `${PREFIXO_SO_SHEET} ${plano}`;
    return `${prefixoSeedream(n)} ${plano}\n\n${FECHO_SHEET_FOTO}`;
  }
  function publico(c) {
    const posicaoFila = vagas.posicao('carrossel', c.id);
    return {
      id: c.id, modeloId: c.modeloId, modelo: c.modelo, criadoEm: c.criadoEm, quantidade: c.quantidade, jeito: c.jeito ?? 'foto', motor: c.motor ?? 'seedream',
      status: c.status, erro: c.erro ?? '', ordem: [...c.ordem], base: { ...c.base, url: urlDaFoto(c.id, 'base') },
      fotos: c.fotos.map((f) => ({ id: f.id, url: urlDaFoto(c.id, f.id, f.versao), prompt: f.prompt ?? '', mudanca: f.mudanca ?? '', segundos: f.segundos ?? null })),
      etapa: c.etapa ?? '', etapaDesde: c.etapaDesde ?? '', detalhe: c.detalhe ?? '',
      historico: [...(c.historico ?? [])], posicaoFila,
    };
  }

  async function criar({ base, modelo, quantidade, jeito = 'foto', motor = 'seedream' }) {
    if (!Number.isInteger(quantidade) || quantidade < 3 || quantidade > 5) throw erro('Escolha de 3 a 5 fotos.');
    if (jeito !== 'foto' && jeito !== 'sheet') throw erro('Escolha Sheet + foto ou Só Sheet.');
    if (!['seedream', 'gpt-image'].includes(motor)) throw erro('Escolha Seedream ou GPT Image.');
    const chave = `${base.taskId}\u0000${base.nome}`;
    // Clique duplo: a checagem acontece antes dos awaits, então a base fica marcada "em criação" até terminar.
    if (daBase(base.taskId, base.nome) || emCriacao.has(chave)) throw erro('Esta foto já tem um carrossel.', 409);
    emCriacao.add(chave);
    try {
      // A foto original entra como capa; as fotos novas vão sendo somadas atrás dela.
      const c = {
        id: randomUUID(), base: { taskId: base.taskId, nome: base.nome }, modeloId: modelo.id, modelo: modelo.nome,
        quantidade, jeito, criadoEm: new Date().toISOString(), motor,
        status: 'rascunho', fotos: [], ordem: ['base'],
      };
      await fsp.mkdir(dir(c));
      // A cena (a foto de Feed) fica copiada no carrossel: se a foto de origem mudar depois, o conjunto não muda.
      await fsp.writeFile(arquivo(c, 'cena.jpg'), await jpeg(base.caminho), { flag: 'wx' });
      await fsp.writeFile(arquivo(c, 'base.jpg'), await jpeg(base.caminho, { capa: true }), { flag: 'wx' });
      salvar(c);
      itens.set(c.id, c);
      return c;
    } finally {
      emCriacao.delete(chave);
    }
  }

  // Fotos que ainda faltam (ou só a que foi pedida). Calculado na hora de começar, porque as fotos podem ter mudado.
  const restantesDe = (c, quadro) => (quadro === undefined
    ? Array.from({ length: c.quantidade }, (_, i) => i + 1).filter((i) => !c.fotos.some((f) => f.id === i))
    : [quadro]);

  function iniciar(id, quadro) {
    const c = obter(id);
    if (excluindo.has(id)) throw erro('Este carrossel está sendo excluído.', 409);
    if (c.status === 'gerando' || c.status === 'fila') return publico(c);
    if (c.status === 'aprovado' || c.status === 'cancelado') throw erro('Este carrossel já foi encerrado.', 409);
    if (fechando) throw erro('O app está fechando.', 409);
    if (quadro !== undefined && !c.fotos.some((f) => f.id === quadro)) throw erro('Foto do carrossel não encontrada.');
    if (!restantesDe(c, quadro).length) return publico(c);
    // Vaga do Codex: se houver, começa já; senão entra na fila (a ordem de chegada) e começa quando a vez chegar.
    const pedido = vagas.pedir({ tipo: 'carrossel', id, titulo: `Carrossel · ${c.modelo}` });
    if (pedido.imediato) {
      comecar();
      return publico(c);
    }
    c.status = 'fila';
    c.filaEm = new Date().toISOString();
    if (quadro === undefined) delete c.filaQuadro;
    else c.filaQuadro = quadro;
    delete c.erro;
    registrar(c, 'Entrou na fila');
    salvar(c);
    esperas.set(id, pedido);
    pedido.pronto.then(() => {
      esperas.delete(id);
      // Se foi pausado ou tirado da fila enquanto esperava, a vaga volta para quem espera.
      if (fechando || excluindo.has(id) || c.status !== 'fila') return pedido.soltar();
      comecar();
    }, (e) => {
      esperas.delete(id);
      if (e.cancelado || excluindo.has(id)) return;
      c.status = 'pausado';
      c.erro = e.message;
      delete c.filaEm;
      delete c.filaQuadro;
      registrar(c, `Saiu da fila: ${e.message}`);
      salvar(c);
    }).catch((e) => console.error('Carrossel:', e.message));
    return publico(c);

    // Com a vaga na mão, o carrossel começa a gerar (o mesmo para o pedido imediato e o que esperou).
    function comecar() {
      const controle = new AbortController();
      c.status = 'gerando';
      delete c.filaEm;
      delete c.filaQuadro;
      mudarEtapa(c, c.plano?.fotos ? 'Preparando a foto base' : 'Planejando as fotos');
      delete c.erro;
      registrar(c, 'Começou a gerar');
      salvar(c);
      const ativo = { controle, pedido, trabalho: null };
      ativos.set(id, ativo);
      ativo.trabalho = gerar(controle.signal, restantesDe(c, quadro));
      ativo.trabalho.catch((e) => console.error('Carrossel:', e.message));
    }

    async function gerarComGpt({ imagens, prompt, formato, signal, aoPasso }) {
      const etapas = { enviando: 'Enviando referências ao GPT Image', desenhando: 'Gerando com GPT Image', recebida: 'Salvando foto' };
      let sessao;
      try {
        sessao = await abrirCodexGpt({ signal, somenteImagem: true, aoEvento: (etapa) => {
          if (etapas[etapa]) aoPasso(etapas[etapa]);
        } });
        const dados = await sessao.gerar({ anexos: imagens,
          prompt: `${prompt}\n\nGenerate one photograph with a ${formato} aspect ratio.`,
        });
        return { dados };
      } catch (e) {
        e.semRepetir = true;
        throw e;
      } finally {
        sessao?.fechar();
      }
    }

    async function gerar(signal, restantes) {
      const gerador = c.motor === 'gpt-image' ? gerarComGpt : gerarImagem;
      const nomeMotor = c.motor === 'gpt-image' ? 'GPT Image' : 'Seedream';
      // Plano antigo (dos quadros, de antes do modelador novo) não serve mais: replaneja no formato de fotos.
      if (c.plano && !c.plano.fotos) delete c.plano;
      let codex;
      try {
        // O Codex planeja as fotos: o aviso dele vira o texto do passo atual.
        const aoEvento = (nome) => {
          if (c.status === 'gerando' && nome === 'enviando') detalhe(c, 'O Codex está planejando as fotos');
        };
        // Erro passageiro (o Codex ou o Pollo não devolveu a foto, queda de rede) ganha uma nova tentativa.
        // Aborto, bloqueio de conteúdo e conta barrada não entram: cada um segue o caminho dele.
        // `semRepetir`: o site da Pollo pode ter recebido o pedido; repetir poderia cobrar duas vezes.
        const passageiro = (e) => !signal.aborted && !e.semRepetir && !/bloqueou/i.test(e.message) && !PARADA_DE_CONTA.test(e.message);
        // `antes` prepara a nova tentativa (no planejamento, abre outro Codex).
        const tentar = async (etapa, antes = async () => {}) => {
          try {
            return await etapa();
          } catch (e) {
            if (!passageiro(e)) throw e;
            registrar(c, `Erro: ${e.message} Tentando de novo.`);
            salvar(c);
            await antes();
            return etapa();
          }
        };
        if (!c.plano) {
          detalhe(c, 'Abrindo o Codex');
          codex = await abrirCodex({ signal, aoEvento });
          const inicioPlano = Date.now();
          const plano = await tentar(() => codex.planejar({
            anexos: [arquivo(c, 'cena.jpg')], esquema: esquemaDoPlano(c.quantidade),
            texto: `${regras}\n\n=== MODELADOR REALSNAP v41 ===\n\n${v41}\n\n---\n\nA FOTO BASE é a imagem anexada. Monte ${c.quantidade} fotos de carrossel. Responda só o JSON.`,
          }), async () => {
            codex?.fechar();
            codex = await abrirCodex({ signal, aoEvento });
          });
          signal.throwIfAborted();
          const textoValido = (s, max) => typeof s === 'string' && s.trim() && s.length <= max;
          if (!Array.isArray(plano?.fotos) || plano.fotos.length !== c.quantidade ||
            !plano.fotos.every((f) => textoValido(f?.mudanca, 300) && textoValido(f?.prompt, 5000))) {
            throw new Error('O Codex não devolveu o plano completo. Tente novamente.');
          }
          c.plano = plano;
          registrar(c, `Plano das fotos pronto (${segundosDesde(inicioPlano)}s)`);
          salvar(c);
          // Fecha a sessão de planejamento antes de gerar as fotos.
          codex.fechar();
          codex = undefined;
        }
        // Identidade da modelo (o Sheet): buscada uma vez por rodada e enviada junto da foto base. Sem ela, segue só com a foto base.
        const identidade = await caminhosIdentidade(c.modeloId);
        const n = identidade.length;
        // Só Sheet: a foto base não vai, então sem Sheet não há o que gerar; para aqui com o aviso.
        const soSheet = c.jeito === 'sheet';
        if (soSheet && n === 0) throw new Error('Solte o Sheet da modelo em Criar › RealSnap › Ajustes para usar Só Sheet.');
        if (soSheet) registrar(c, 'Jeito: Só Sheet');
        else registrar(c, n === 0 ? 'Sem Sheet: só a foto base' : n === 1 ? 'Identidade: Sheet' : `Identidade: ${n} fotos`);
        salvar(c);
        const bloqueadas = [];
        for (const idFoto of restantes) {
          signal.throwIfAborted();
          mudarEtapa(c, `Gerando foto ${idFoto} de ${c.quantidade}`);
          salvar(c);
          const prompt = promptDaFoto(c, idFoto, n);
          try {
            const inicioFoto = Date.now();
            const { dados } = await tentar(() => gerador({
              imagens: soSheet ? [...identidade] : [arquivo(c, 'cena.jpg'), ...identidade], prompt, formato: '3:4', nome: `Carrossel ${c.modelo} ${idFoto}`, signal,
              aoPasso: (texto) => detalhe(c, texto),
            }));
            signal.throwIfAborted();
            const segundos = segundosDesde(inicioFoto);
            const versao = randomUUID();
            const nome = `foto-${idFoto}-${versao}.${extensaoDaFoto(dados)}`;
            await fsp.writeFile(arquivo(c, nome), dados, { flag: 'wx' });
            const nova = { id: idFoto, nome, versao, prompt, mudanca: c.plano.fotos[idFoto - 1].mudanca, segundos };
            const anterior = c.fotos.findIndex((f) => f.id === idFoto);
            if (anterior < 0) {
              c.fotos.push(nova);
              if (c.ordem.length < 10) c.ordem.push(idFoto);
            } else c.fotos[anterior] = nova;
            registrar(c, `Foto ${idFoto} pronta (${segundos}s)`);
            salvar(c);
          } catch (e) {
            // Bloqueio de conteúdo numa foto não para o conjunto: segue para as próximas e pausa no fim.
            if (signal.aborted || !/bloqueou/i.test(e.message)) throw e;
            registrar(c, `Foto ${idFoto} bloqueada pelo ${nomeMotor}`);
            bloqueadas.push(idFoto);
            salvar(c);
          }
        }
        if (bloqueadas.length) {
          const lista = bloqueadas.length === 1
            ? `a foto ${bloqueadas[0]}`
            : `as fotos ${bloqueadas.slice(0, -1).join(', ')} e ${bloqueadas[bloqueadas.length - 1]}`;
          c.status = 'pausado';
          c.erro = `O ${nomeMotor} bloqueou ${lista}. Toque em Continuar para tentar de novo ou aprove sem ela(s).`;
        } else {
          c.status = 'revisar';
          registrar(c, `Terminou: ${c.fotos.length} fotos para revisar`);
        }
      } catch (e) {
        c.status = 'pausado';
        c.erro = signal.aborted ? '' : e.message;
        if (!signal.aborted) registrar(c, `Parou: ${e.message}`);
      } finally {
        codex?.fechar();
        delete c.etapa;
        delete c.etapaDesde;
        delete c.detalhe;
        // Conta barrada (limite ou login): a fila inteira para junto. Antes de soltar a vaga, para ninguém entrar.
        if (c.erro && PARADA_DE_CONTA.test(c.erro)) vagas.pausar(c.erro);
        ativos.delete(id);
        pedido.soltar();
        salvar(c);
      }
    }
  }

  // Tira o carrossel da fila de espera (se estiver esperando) e para o que estiver gerando.
  function pausar(id) {
    const c = obter(id);
    if (c.status === 'fila') {
      esperas.get(id)?.cancelar();
      c.status = 'pausado';
      c.erro = '';
      delete c.filaEm;
      delete c.filaQuadro;
      registrar(c, 'Tirado da fila');
      salvar(c);
      return publico(c);
    }
    const ativo = ativos.get(id);
    if (ativo && !ativo.controle.signal.aborted) {
      registrar(c, 'Pausado por você');
      salvar(c);
      ativo.controle.abort();
    }
    return publico(c);
  }

  // Carrosséis que a conta barrou (limite de uso ou login) voltam a rodar quando o usuário continua.
  function continuarPausadosPorConta() {
    let n = 0;
    for (const c of [...itens.values()]) {
      if (c.status !== 'pausado' || !PARADA_DE_CONTA.test(c.erro ?? '')) continue;
      try {
        iniciar(c.id);
        n++;
      } catch (e) {
        console.error('Carrossel:', e.message);
      }
    }
    return n;
  }
  // Regras da ordem: até 10 fotos, só as que existem, sem repetir. Para aprovar, pelo menos 2 e não só a base.
  function validarOrdem(c, ordem, { aprovar = false } = {}) {
    const opcoes = ['base', ...c.fotos.map((f) => f.id)];
    if (!Array.isArray(ordem) || ordem.length > 10 || ordem.some((f) => !opcoes.includes(f)) || new Set(ordem).size !== ordem.length) {
      throw erro('Escolha até 10 fotos diferentes para o carrossel.');
    }
    if (aprovar && (ordem.length < 2 || ordem.every((f) => f === 'base'))) throw erro('Escolha pelo menos duas fotos para aprovar o carrossel.');
  }
  function editar({ id, ordem, aprovar = false }) {
    const c = obter(id);
    if (c.status === 'fila') throw erro('Tire da fila antes de mudar este carrossel.', 409);
    if (c.status === 'gerando' || c.status === 'cancelado') throw erro('Pause a geração para editar o conjunto.', 409);
    if (c.status === 'aprovado') throw erro('O conjunto já está aprovado.', 409);
    validarOrdem(c, ordem, { aprovar });
    c.ordem = ordem;
    if (aprovar) c.status = 'aprovado';
    salvar(c);
    return publico(c);
  }
  // Carrossel já aprovado (ainda fora do Telegram): muda só a ordem, e as fotos que entram ou saem.
  function trocarOrdemAprovado(id, ordem) {
    const c = obter(id);
    if (c.status !== 'aprovado') throw erro('Este carrossel ainda não foi aprovado.', 409);
    validarOrdem(c, ordem, { aprovar: true });
    c.ordem = ordem;
    salvar(c);
    return publico(c);
  }
  function cancelar(id) {
    const c = obter(id);
    if (c.status === 'fila') throw erro('Tire da fila antes de mudar este carrossel.', 409);
    if (c.status === 'gerando') throw erro('Pause a geração antes de voltar à foto avulsa.', 409);
    if (c.status === 'aprovado') throw erro('Este carrossel já foi aprovado.', 409);
    c.status = 'cancelado';
    salvar(c);
    return publico(c);
  }
  function caminhoFoto(c, id) {
    const nome = id === 'base' ? 'base.jpg' : c.fotos.find((f) => String(f.id) === id)?.nome;
    if (!nome) throw erro('Foto do carrossel não encontrada.', 404);
    return { base: dir(c), nome };
  }
  function arquivosFeed(c) {
    return c.ordem.map((_, i) => {
      const nome = `${String(i + 1).padStart(2, '0')}.jpg`;
      return { nome, caminho: arquivo(c, `feed-${nome}`) };
    });
  }
  // Foto de origem para o Feed (caminho completo). A 'base' é a cena inteira (cena.jpg); carrossel antigo só tem base.jpg.
  function origemDaFoto(c, id) {
    if (id === 'base') {
      const cena = arquivo(c, 'cena.jpg');
      return fs.existsSync(cena) ? cena : arquivo(c, 'base.jpg');
    }
    const { base, nome } = caminhoFoto(c, id);
    return path.join(base, nome);
  }
  async function prepararFeed(c) {
    if (c.status !== 'aprovado') throw erro('Aprove o carrossel antes de colocar no Feed.');
    for (const [i, { caminho }] of arquivosFeed(c).entries()) {
      const dados = await jpeg(origemDaFoto(c, String(c.ordem[i])), { capa: true });
      await fsp.writeFile(caminho + '.tmp', dados);
      await fsp.rename(caminho + '.tmp', caminho);
    }
  }
  async function baixar(id) {
    const c = obter(id);
    if (c.status !== 'aprovado') throw erro('Aprove o conjunto antes de baixar.');
    const entradas = [];
    for (const [i, foto] of c.ordem.entries()) {
      const dados = await jpeg(origemDaFoto(c, String(foto)), { capa: true });
      entradas.push({ nome: `${String(i + 1).padStart(2, '0')}.jpg`, dados });
    }
    return criarZip(entradas);
  }

  // Aguarda a geração parar antes de mover a pasta: o finally do gerador grava o estado no disco.
  // `concluir` permite que o dono do Feed também mande a foto original à Lixeira antes de retirar o carrossel da lista.
  async function excluir(id, concluir = async () => {}) {
    const c = obter(id);
    if (excluindo.has(id)) throw erro('Este carrossel já está sendo excluído.', 409);
    excluindo.add(id);
    try {
      const espera = esperas.get(id);
      if (espera) {
        espera.cancelar();
        await espera.pronto.catch(() => {});
      }
      const ativo = ativos.get(id);
      if (ativo) {
        ativo.controle.abort();
        await ativo.trabalho?.catch(() => {});
      }
      const caminho = dir(c);
      const relativo = path.relative(pasta, caminho);
      if (relativo.startsWith('..') || path.isAbsolute(relativo)) throw erro('Pasta do carrossel inválida.', 400);
      await concluir(c);
      if (fs.existsSync(caminho)) await lixeira(caminho, true);
      itens.delete(id);
      return { id, excluido: true };
    } finally {
      excluindo.delete(id);
    }
  }

  return {
    listar: () => [...itens.values()].filter((c) => c.status !== 'cancelado')
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)),
    obter, publico, daBase, criar, iniciar, pausar, editar, trocarOrdemAprovado, cancelar, caminhoFoto, baixar, arquivosFeed, prepararFeed, excluir,
    continuarPausadosPorConta,
    fechar() {
      fechando = true;
      // Quem espera a vez sai da fila (fica como fila no disco e volta na próxima abertura); quem gera é abortado.
      for (const pedido of [...esperas.values()]) pedido.cancelar();
      for (const { controle } of ativos.values()) controle.abort();
    },
  };
}

module.exports = { criarCarrosseis, EXT_CARROSSEL, PREFIXO_SO_SHEET };
