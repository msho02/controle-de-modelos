// Rotas dos vídeos (original, swap, edição no Concat ou no CapCut), do Pollo AI (contas e vídeo/Wan).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro } = require('../base');
const { lerBytes, lerCorpo, formatosDaUrl, responder, servirArquivo, servirCaminho } = require('../http');
const { DE_ABA } = require('../public/destinos');

const LIMITE_VIDEO = 1024 * 1024 * 1024;

// Endereço da miniatura de uma foto de referência do Wan (a rota abaixo confere a modelo antes de servir).
const urlFotoWan = (modeloId, id) => `/api/pollo/video/foto?${new URLSearchParams({ modeloId, id })}`;

function rotasVideos({ videos, capturas, originais, pollo, polloVideo, polloSite, miniaturas, atividadePollo = null }) {
  // O site só responde por um vídeo quando a geração dele está ativa, ou quando tem job e a API não está gerando este vídeo.
  const peloSite = (taskId) => !!polloSite && (polloSite.temGeracaoAtiva(taskId) || (polloSite.temJob(taskId) && !polloVideo.temGeracaoAtiva(taskId)));

  // O Pollo devolve o usuário para esta página depois do login.
  async function retornoDoPollo({ res, params }) {
    const pagina = (status, texto) => {
      const seguro = String(texto).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>Pollo</title><body style="font-family:sans-serif;text-align:center;margin-top:20vh"><h2>${seguro}</h2></body>`);
    };
    if (params.get('error')) return pagina(400, 'O Pollo não liberou o acesso. Volte ao Controle de Modelos e tente de novo.');
    try {
      await pollo.concluirConexao({ code: params.get('code'), state: params.get('state') });
      return pagina(200, 'Conta do Pollo conectada. Pode fechar esta aba e voltar ao Controle de Modelos.');
    } catch (e) {
      return pagina(e.status ?? 500, e.message);
    }
  }

  // Ids de chegados que estão sendo guardados agora: o duplo toque no botão não pode criar dois vídeos.
  const guardandoChegado = new Set();

  // Exportação de um vídeo que não nasceu no app: entra pronta no destino, como em Acervo › Adicionar mídias.
  async function chegado(req) {
    const corpo = await lerCorpo(req);
    const id = String(corpo.id ?? '');
    if (guardandoChegado.has(id)) throw erro('Esse vídeo já está sendo guardado.', 409);
    guardandoChegado.add(id);
    try {
      if (!corpo.novo) return await videos.resolverChegado(corpo);
      const alvo = videos.caminhoChegado(corpo.id);
      const arquivo = alvo && path.join(alvo.base, alvo.nome);
      if (!alvo || !fs.existsSync(arquivo)) throw erro(alvo ? 'O arquivo saiu da pasta de exportação' : 'Esse vídeo não está mais na lista', 404);
      const formatos = (Array.isArray(corpo.novo.formatos) ? corpo.novo.formatos : []).filter((f) => DE_ABA.includes(f));
      if (!formatos.length) throw erro('Escolha o destino do vídeo (Reels, Stories…)');
      await capturas.registrarManual({
        nome: alvo.nome,
        dados: await fsp.readFile(arquivo),
        formatos,
        modeloId: corpo.novo.modeloId,
        titulo: path.parse(alvo.nome).name,
        extras: corpo.novo.documento === true ? { documento: true } : undefined,
      });
      await videos.tirarDaPastaDeExportacao(arquivo);
      return await videos.resolverChegado({ id: corpo.id, descartar: true });
    } finally {
      guardandoChegado.delete(id);
    }
  }

  return {
    'POST /api/videos': async ({ req, params, url }) => {
      const dados = await lerBytes(req, LIMITE_VIDEO);
      return videos.criar({
        nome: params.get('nome') ?? '',
        dados,
        titulo: params.get('titulo'),
        modeloId: params.get('modeloId'),
        formatos: formatosDaUrl(url),
      });
    },
    'POST /api/videos/versao': async ({ req, params }) => {
      const dados = await lerBytes(req, LIMITE_VIDEO);
      return videos.versaoManual({ taskId: params.get('taskId'), nome: params.get('nome'), papel: params.get('papel'), dados });
    },
    'POST /api/videos/pronto': async ({ req }) => videos.aprovarVersao(await lerCorpo(req)),
    'POST /api/videos/dados': async ({ req }) => videos.editarDados(await lerCorpo(req)),
    'POST /api/videos/do-original': async ({ req }) => videos.criarDoOriginal(await lerCorpo(req)),
    'POST /api/videos/do-originais': async ({ req }) => videos.criarVariosDoOriginal(await lerCorpo(req)),
    'POST /api/videos/editar': async ({ req }) => {
      const corpo = await lerCorpo(req);
      return videos.editar(corpo.taskId, corpo.editor);
    },
    'POST /api/videos/remover': async ({ req }) => videos.remover((await lerCorpo(req)).taskId),
    'POST /api/videos/parar': async ({ req }) => videos.pararEdicao((await lerCorpo(req)).taskId),
    'POST /api/videos/chegado': ({ req }) => chegado(req),
    'POST /api/videos/config': async ({ req }) => videos.definirPastas(await lerCorpo(req)),
    'GET /api/videos/config': () => videos.publico(),
    // Importar uma pasta de vídeos feitos fora do app: analisar (papéis e medidas), ver um arquivo da análise e importar.
    'POST /api/videos/importar/analisar': async ({ req }) => videos.analisarPasta(await lerCorpo(req)),
    'GET /api/videos/importar/arquivo': ({ req, res, params }) => {
      const caminho = videos.caminhoDaAnalise(params.get('id'));
      if (!caminho) throw erro('Arquivo não encontrado', 404);
      return servirCaminho(req, res, caminho);
    },
    // Miniatura JPEG de um arquivo da análise: a tela mostra os originais em grade por ela.
    'GET /api/videos/importar/miniatura': async ({ res, params }) => {
      const caminho = videos.caminhoDaAnalise(params.get('id'));
      if (!caminho) throw erro('Arquivo não encontrado', 404);
      const pronta = await miniaturas.obter(caminho);
      if (!pronta) throw erro('Sem miniatura', 404);
      const dados = await fsp.readFile(pronta);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': dados.length, 'cache-control': 'private, max-age=86400' });
      res.end(dados);
    },
    'POST /api/videos/importar': async ({ req }) => videos.importarPasta(await lerCorpo(req)),
    // Prévia de um vídeo que chegou do CapCut e espera o usuário dizer de qual original é.
    'GET /api/videos/chegado': ({ req, res, params }) => {
      const alvo = videos.caminhoChegado(params.get('id'));
      if (!alvo) throw erro('Não encontrado', 404);
      return servirArquivo(req, res, alvo.base, alvo.nome);
    },

    'POST /api/pollo/conectar': async ({ req }) => pollo.iniciarConexao((await lerCorpo(req)).nome),
    'POST /api/pollo/atualizar': async ({ req }) => pollo.atualizar((await lerCorpo(req)).id),
    'POST /api/pollo/renomear': async ({ req }) => {
      const corpo = await lerCorpo(req);
      return pollo.renomear(corpo.id, corpo.nome);
    },
    'POST /api/pollo/remover': async ({ req }) => pollo.remover((await lerCorpo(req)).id),
    // Pausar a conta da API (continua logada, só deixa de ser escolhida para gerar)
    'POST /api/pollo/pausar': async ({ req }) => {
      const corpo = await lerCorpo(req);
      pollo.pausar(corpo.id, corpo.pausada, { unica: corpo.unica === true });
      return pollo.listarPublico();
    },
    'POST /api/pollo/video/preferencias': async ({ req }) => polloVideo.salvarPreferencias(await lerCorpo(req)),
    'POST /api/pollo/video/prompts': async ({ req }) => polloVideo.prompts(await lerCorpo(req)),
    'POST /api/pollo/video/fotos': async ({ req }) => {
      const { acao, modeloId, id, ids, rosto, grupoId } = await lerCorpo(req);
      if (acao === 'adicionar') return polloVideo.adicionarFotoWan(modeloId, id, grupoId);
      if (acao === 'remover') return polloVideo.removerFotoWan(modeloId, id, grupoId);
      if (acao === 'ordenar') return polloVideo.ordenarFotosWan(modeloId, ids, grupoId);
      if (acao === 'rosto') return polloVideo.marcarRostoWan(modeloId, id, rosto === true, grupoId);
      throw erro('Ação inválida.');
    },
    // Grupos de fotos do Wan por modelo: listar, criar, renomear, apagar, marcar o padrão
    'POST /api/pollo/video/grupos': async ({ req }) => polloVideo.acaoGrupoWan(await lerCorpo(req)),
    'POST /api/pollo/video/estimar': async ({ req }) => polloVideo.estimar(await lerCorpo(req)),
    'POST /api/pollo/video/gerar': async ({ req }) => {
      const corpo = await lerCorpo(req);
      if (polloSite?.temGeracaoAtiva(corpo.taskId)) throw erro('Este vídeo já está gerando pelo site da Pollo.', 409);
      return polloVideo.iniciarGeracao(corpo);
    },
    'POST /api/pollo/video/cancelar': async ({ req }) => {
      const { taskId } = await lerCorpo(req);
      return peloSite(taskId) ? polloSite.cancelar(taskId) : polloVideo.cancelar(taskId);
    },
    'POST /api/pollo/video/tentar': async ({ req }) => {
      const { taskId } = await lerCorpo(req);
      return peloSite(taskId) ? polloSite.tentarDeNovo(taskId) : polloVideo.tentarDeNovo(taskId);
    },
    'POST /api/pollo/video/dispensar': async ({ req }) => {
      const { taskId } = await lerCorpo(req);
      return peloSite(taskId) ? polloSite.dispensar(taskId) : polloVideo.dispensar(taskId);
    },
    // Gerar pelo site da Pollo (o navegador do Electron preenche e envia; ver server/pollo-site.js)
    'POST /api/pollo/site/gerar': async ({ req }) => polloSite.iniciarGeracao(await lerCorpo(req)),
    'POST /api/pollo/site/decidir': async ({ req }) => {
      const { taskId, acao } = await lerCorpo(req);
      return polloSite.decidir(taskId, acao);
    },
    // Sem vaga, abre o navegador da conta em uso
    'POST /api/pollo/site/abrir': async ({ req }) => polloSite.abrirSite(await lerCorpo(req).catch(() => ({}))),
    // Troca a conta do site em uso (a outra fica logada e parada)
    'POST /api/pollo/site/usar': async ({ req }) => polloSite.usarVaga((await lerCorpo(req)).vaga),
    // Abre um endereço do pollo.ai no navegador de uma conta (ex.: conectar a conta da API na Conta 2)
    'POST /api/pollo/site/abrir-link': async ({ req }) => polloSite.abrirLink(await lerCorpo(req)),
    'POST /api/pollo/site/conferir': () => polloSite.conferirSite(),
    // Preço e saldo do site para o painel do Wan (o site conta; sem ele, a tabela aproximada).
    'POST /api/pollo/site/estimar': async ({ req }) => polloSite.estimar(await lerCorpo(req)),
    // Sessão e saldo do site; atualizar=1 espera a leitura nova (o botão Atualizar).
    'GET /api/pollo/site': ({ params }) => polloSite.situacaoConta({ atualizar: params.get('atualizar') === '1' }),
    // O que a janela da Pollo está fazendo (painel "Atividade da Pollo"): os passos desde `desde` e o "agora"
    'GET /api/pollo/atividade': ({ params }) => ({ itens: atividadePollo ? atividadePollo.lista({ desde: Number(params.get('desde')) || 0 }) : [], agora: atividadePollo ? atividadePollo.agoraFazendo() : { ativo: false } }),
    'GET /api/pollo': () => pollo.listarPublico(),
    'GET /api/pollo/ferramentas': ({ params }) => pollo.ferramentas(params.get('id')),
    'GET /api/pollo/video/preferencias': () => polloVideo.lerPreferencias(),
    'GET /api/pollo/video/info': ({ params }) => polloVideo.obterInfoVideo(params.get('taskId'), { inicio: params.get('inicio'), fim: params.get('fim') }),
    'GET /api/pollo/video/cenas': async ({ params }) => ({ cenas: await polloVideo.detectarCenas(params.get('taskId')) }),
    // Miniatura das fotos de referência do painel Wan: só as fotos da modelo pedida ou as enviadas pelo próprio painel.
    'GET /api/pollo/video/foto': ({ req, res, params }) => {
      const id = params.get('id');
      const permitida = polloVideo.fotoDaModelo(params.get('modeloId'), id) || originais.obter(id)?.tipo === 'referencia-wan';
      const original = permitida ? originais.obter(id) : null;
      if (!original) return responder(res, 404, { erro: 'Foto não encontrada' });
      return servirCaminho(req, res, originais.caminho(original));
    },
    'GET /api/pollo/video/fotos': ({ params }) => polloVideo.fotosWan(params.get('modeloId'), params.get('grupoId')),
    'GET /api/pollo/video/grupos': ({ params }) => polloVideo.gruposWan(params.get('modeloId')),
    // Lista da API com as gerações do site somadas; o site vence quando tem job para o mesmo vídeo.
    'GET /api/pollo/video/geracoes': () => {
      const api = polloVideo.listarGeracoes();
      if (!polloSite) return api;
      // O item do site só some quando a API está gerando o mesmo vídeo (e o do site não está ativo)
      const apiAtivos = new Set(api.itens.filter((i) => i.status === 'processando' || i.status === 'aguardando').map((i) => i.taskId));
      const doSite = polloSite.listar().filter((i) => polloSite.temGeracaoAtiva(i.taskId) || !apiAtivos.has(i.taskId));
      const comSite = new Set(doSite.map((i) => i.taskId));
      const peso = { processando: 0, aguardando: 1, erro: 2, concluido: 3 };
      const itens = [...api.itens.filter((i) => !comSite.has(i.taskId)), ...doSite]
        .sort((a, b) => peso[a.status] - peso[b.status]
          || (a.status === 'aguardando' ? (a.posicao ?? 0) - (b.posicao ?? 0) : String(a.iniciadoEm).localeCompare(String(b.iniciadoEm))));
      return {
        limite: api.limite,
        // As tarefas da API e as do site somadas: é o número que o limite compara
        tarefasOcupadas: api.tarefasOcupadas + polloSite.tarefasOcupadas(),
        ativos: itens.filter((i) => i.status === 'processando').length,
        naFila: itens.filter((i) => i.status === 'aguardando').length,
        comErro: itens.filter((i) => i.status === 'erro').length,
        itens,
      };
    },
    'GET /api/pollo/video/status': ({ params }) => {
      const taskId = params.get('taskId');
      return peloSite(taskId) ? polloSite.obterStatus(taskId) : polloVideo.obterStatus(taskId);
    },
    'GET /api/pollo/retorno': retornoDoPollo,
  };
}

module.exports = { rotasVideos, urlFotoWan };
