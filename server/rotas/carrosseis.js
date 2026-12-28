// Rotas dos carrosséis do Feed: gerar, continuar, editar, aprovar (colocar no Feed) e baixar.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro } = require('../base');
const { lerCorpo, servirArquivo, responderZip } = require('../http');

// Endereço de uma foto do carrossel para a tela; a versão (quando há) só muda o endereço para não usar cache antigo.
const urlFotoCarrossel = (id, foto, versao) => `/api/carrosseis/foto?id=${id}&foto=${foto}${versao === undefined ? '' : `&v=${versao}`}`;

function rotasCarrosseis({ carrosseis, feed, carrosselFeed, mostrarArquivo }) {
  return {
    'POST /api/carrosseis/gerar': async ({ req }) => carrosselFeed.preparar(await lerCorpo(req)),
    'POST /api/carrosseis/continuar': async ({ req }) => {
      const { id, quadro } = await lerCorpo(req);
      return carrosseis.iniciar(id, quadro);
    },
    'POST /api/carrosseis/pausar': async ({ req }) => carrosseis.pausar((await lerCorpo(req)).id),
    'POST /api/carrosseis/editar': async ({ req }) => {
      const dados = await lerCorpo(req);
      const carrossel = carrosseis.editar(dados);
      return dados.aprovar ? carrosselFeed.colocarNoFeed(carrossel.id) : carrossel;
    },
    'POST /api/carrosseis/feed': async ({ req }) => carrosselFeed.colocarNoFeed((await lerCorpo(req)).id),
    'POST /api/carrosseis/cancelar': async ({ req }) => carrosselFeed.voltarParaAvulsa((await lerCorpo(req)).id),
    'POST /api/carrosseis/excluir': async ({ req }) => carrosselFeed.excluir((await lerCorpo(req)).id),
    'POST /api/carrosseis/ordem': async ({ req }) => {
      const { id, ordem } = await lerCorpo(req);
      return carrosselFeed.trocarOrdem(id, ordem);
    },
    'GET /api/carrosseis': ({ params }) => {
      const id = params.get('id');
      return id ? feed.carrosselPublico(carrosseis.obter(id)) : carrosseis.listar().map(feed.carrosselPublico);
    },
    'GET /api/carrosseis/foto': ({ req, res, params }) => {
      const c = carrosseis.obter(params.get('id'));
      const alvo = carrosseis.caminhoFoto(c, params.get('foto'));
      return servirArquivo(req, res, alvo.base, alvo.nome);
    },
    'GET /api/carrosseis/zip': async ({ res, params }) => responderZip(res, 'carrossel-feed.zip', await carrosseis.baixar(params.get('id'))),
    // Mostra no Explorador a primeira foto do carrossel (feed-01, depois base, depois a primeira foto da pasta).
    // Com `foto` (o mesmo id que a tela usa em /api/carrosseis/foto: 'base' ou o número da foto), mostra aquela foto;
    // só vale foto que está na lista do carrossel (caminhoFoto), nunca um caminho vindo da tela.
    'POST /api/carrosseis/mostrar': async ({ req }) => {
      const { id, foto } = await lerCorpo(req);
      const c = carrosseis.obter(id);
      if (foto !== undefined && foto !== null) {
        const alvo = carrosseis.caminhoFoto(c, String(foto));
        const caminho = path.join(alvo.base, alvo.nome);
        if (!(await fsp.stat(caminho).catch(() => null))?.isFile()) throw erro('Esta foto ainda não está no PC.', 404);
        mostrarArquivo(caminho);
        return { caminho };
      }
      const { base: pasta } = carrosseis.caminhoFoto(c, 'base');
      const fotos = (await fsp.readdir(pasta).catch(() => [])).filter((n) => /\.(png|jpe?g)$/i.test(n)).sort();
      for (const nome of ['feed-01.jpg', 'base.jpg', ...fotos]) {
        const caminho = path.join(pasta, nome);
        if ((await fsp.stat(caminho).catch(() => null))?.isFile()) {
          mostrarArquivo(caminho);
          return { caminho };
        }
      }
      throw erro('Este carrossel ainda não tem foto.', 404);
    },
  };
}

module.exports = { rotasCarrosseis, urlFotoCarrossel };
