// Rotas de Entregáveis (Ajustes › Arquivos): pastas e arquivos guardados por modelo, fora de posts (ver server/entregaveis.js).
const fsp = require('node:fs/promises');
const { erro } = require('../base');
const { lerCorpo } = require('../http');
const { ehFoto, ehVideo } = require('../public/destinos');

function rotasEntregaveis({ entregaveis, vip, miniaturas, abrirPasta, mostrarArquivo }) {
  return {
    'GET /api/entregaveis': ({ params }) => entregaveis.listar(params.get('modeloId'), params.get('caminho') ?? ''),
    'POST /api/entregaveis/postado': async ({ req }) => {
      const { modeloId, caminho, postado } = await lerCorpo(req);
      return entregaveis.marcarPostado(modeloId, caminho, postado);
    },
    // Tudo marcado como postado na modelo (aba Entregáveis de Postar › Postadas).
    'GET /api/entregaveis/postados': async ({ params }) => ({ arquivos: await entregaveis.postados(params.get('modeloId')) }),
    'POST /api/entregaveis/previas': async ({ req }) => {
      const { modeloId, caminho } = await lerCorpo(req);
      return entregaveis.paraPrevias(modeloId, caminho);
    },
    'POST /api/entregaveis/pasta': async ({ req }) => {
      const { modeloId, caminho, nome } = await lerCorpo(req);
      const criada = await entregaveis.criarPasta(modeloId, caminho, nome);
      // Pasta nova dentro da pasta de um grupo do VIP vira tópico (nunca falha: a pasta já existe).
      const nomeCriado = criada.caminho.split('/').pop();
      const resultado = await vip.aoCriarPasta(modeloId, String(caminho ?? ''), nomeCriado);
      return Object.keys(resultado).length ? { ...criada, vip: resultado } : criada;
    },
    'POST /api/entregaveis/renomear': async ({ req }) => {
      const { modeloId, caminho, nome } = await lerCorpo(req);
      const r = await entregaveis.renomear(modeloId, caminho, nome);
      // Renomear só muda o vínculo no app; o tópico no Telegram continua como está.
      vip.aoRenomearPasta(modeloId, String(caminho ?? ''), r.caminho.split('/').pop());
      return r;
    },
    'POST /api/entregaveis/mover': async ({ req }) => {
      const { modeloId, caminho, para } = await lerCorpo(req);
      return entregaveis.mover(modeloId, caminho, para);
    },
    'POST /api/entregaveis/apagar': async ({ req }) => {
      const { modeloId, caminho } = await lerCorpo(req);
      return entregaveis.apagar(modeloId, caminho);
    },
    // Cópias de mídias do app (Revisar, detalhe, seleção) numa pasta de Entregáveis.
    'POST /api/entregaveis/copiar': async ({ req }) => {
      const { modeloId, caminho, itens } = await lerCorpo(req);
      return entregaveis.copiar(modeloId, caminho, itens);
    },
    // Traz arquivos do PC (caminhos escolhidos na janela do Windows) MOVENDO para a pasta: o original sai de onde estava.
    'POST /api/entregaveis/mover-do-pc': async ({ req }) => {
      const { modeloId, caminho, arquivos } = await lerCorpo(req);
      return entregaveis.moverDoPc(modeloId, caminho, arquivos);
    },
    // Corpo = bytes do arquivo; o nome e a pasta vêm na URL.
    'POST /api/entregaveis/arquivo': ({ req, params }) => entregaveis.guardar(params.get('modeloId'), params.get('caminho') ?? '', params.get('nome') ?? '', req),
    // Pasta (ou a raiz da modelo) abre no Explorador; arquivo abre já selecionado.
    'POST /api/entregaveis/mostrar': async ({ req }) => {
      const { modeloId, caminho } = await lerCorpo(req);
      const { abs, ehPasta } = await entregaveis.caminhoCompleto(modeloId, caminho);
      if (ehPasta) abrirPasta(abs);
      else mostrarArquivo(abs);
      return { caminho: abs };
    },
    // Miniatura só de foto e vídeo; o resto a tela mostra pelo ícone.
    'GET /api/entregaveis/miniatura': async ({ res, params }) => {
      const { abs, ehPasta } = await entregaveis.caminhoCompleto(params.get('modeloId'), params.get('caminho') ?? '');
      if (ehPasta || !(ehFoto(abs) || ehVideo(abs))) throw erro('Não encontrado', 404);
      const pronta = await miniaturas.obter(abs);
      if (!pronta) throw erro('Sem miniatura', 404);
      const dados = await fsp.readFile(pronta);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': dados.length, 'cache-control': 'private, max-age=86400' });
      res.end(dados);
    },
  };
}

module.exports = { rotasEntregaveis };
