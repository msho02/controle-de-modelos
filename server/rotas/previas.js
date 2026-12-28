// Rotas das prévias do Telegram: a fila com Estrelas, a mídia importada e o bot de prévias.
const { chaveDe, erro } = require('../base');
const { lerBytes, lerCorpo } = require('../http');
const { MAX_MIDIA } = require('../zip');

function rotasPrevias({ previasEstrelas, botPrevias, nuvem, entrega, capturas, existeModelo }) {
  return {
    // Prévias com Estrelas: a fila simples da modelo.
    'GET /api/previas/fila': ({ params }) => previasEstrelas.obter(params.get('modeloId')),
    'POST /api/previas/fila/adicionar': async ({ req }) => {
      const r = previasEstrelas.adicionar(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    'POST /api/previas/fila/mudar': async ({ req }) => {
      const r = previasEstrelas.mudar(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    'POST /api/previas/fila/tirar': async ({ req }) => {
      const r = previasEstrelas.tirar(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    'POST /api/previas/fila/reagendar': async ({ req }) => {
      const r = previasEstrelas.reagendar(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    // Modelador da semana: marcar mídia esperando, montar (em segundo plano), aprovar, desfazer e recomeçar do zero.
    'POST /api/previas/fila/marcar': async ({ req }) => {
      const { modeloId, midiaId, marca } = await lerCorpo(req);
      return previasEstrelas.marcar(modeloId, midiaId, marca);
    },
    'POST /api/previas/fila/montar': async ({ req }) => {
      const { modeloId, motor } = await lerCorpo(req);
      return previasEstrelas.montar(modeloId, { motor });
    },
    'POST /api/previas/fila/aprovar': async ({ req }) => {
      const { modeloId } = await lerCorpo(req);
      const aprovados = previasEstrelas.aprovar(modeloId);
      entrega.cuidar();
      return { ...previasEstrelas.obter(modeloId), aprovados };
    },
    'POST /api/previas/fila/desfazer': async ({ req }) => {
      const { modeloId } = await lerCorpo(req);
      return previasEstrelas.desfazer(modeloId);
    },
    'POST /api/previas/fila/recomecar': async ({ req }) => {
      const { modeloId } = await lerCorpo(req);
      const { itens, midias } = await previasEstrelas.recomecar(modeloId);
      entrega.cuidar();
      return { ...previasEstrelas.obter(modeloId), removidos: itens, voltaram: midias };
    },
    'POST /api/previas/fila/config': async ({ req }) => {
      const r = previasEstrelas.configurar(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    'POST /api/previas/midia': async ({ req, params }) => {
      const modeloId = params.get('modeloId');
      if (!existeModelo(modeloId)) throw erro('Escolha a modelo da prévia.', 400);
      const c = await capturas.registrarManual({
        nome: params.get('nome') ?? '', dados: await lerBytes(req, MAX_MIDIA),
        formatos: ['telegram'], titulo: 'Importada para Prévias', modeloId,
      });
      return { midiaId: chaveDe(c, c.arquivos[0]) };
    },
    'POST /api/previas/bot/token': async ({ req }) => {
      const r = await botPrevias.definirToken((await lerCorpo(req)).token);
      // A nuvem ficou com o token antigo do bot de prévias: marca como desatualizada (precisa publicar de novo).
      nuvem.esquecerBotPrevias();
      return r;
    },
    'POST /api/previas/bot/desligar': () => {
      const r = botPrevias.desligar();
      // A nuvem ainda tem o token e a lista do bot de prévias: marca como desatualizada.
      nuvem.esquecerBotPrevias();
      return r;
    },
    'POST /api/previas/bot/canais': () => botPrevias.procurarCanais(),
    'POST /api/previas/bot/canal': async ({ req }) => botPrevias.escolherCanal(await lerCorpo(req)),
    'POST /api/previas/bot/reserva': async ({ req }) => {
      const r = botPrevias.escolherReserva((await lerCorpo(req)).chatId ?? null);
      entrega.cuidar();
      return r;
    },
    'POST /api/previas/bot/automatico': async ({ req }) => {
      const r = botPrevias.definirAutomatico(await lerCorpo(req));
      entrega.cuidar();
      return r;
    },
    'GET /api/previas/bot': () => botPrevias.publico(),
  };
}

module.exports = { rotasPrevias };
