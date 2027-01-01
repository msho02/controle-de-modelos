const { lerCorpo } = require('../http');

function rotasMuse({ muse, metricas }) {
  return {
    'GET /api/muse/metricas': ({ params }) => metricas.obter(params.get('contaId')),
    'POST /api/muse/metricas/importar': async ({ req }) => {
      const { contaId, relatorio } = await lerCorpo(req);
      return metricas.importar(contaId, relatorio);
    },
    'GET /api/muse/contas': () => ({ contas: muse.listar() }),
    'POST /api/muse/contas': async ({ req }) => muse.salvar(await lerCorpo(req)),
    'POST /api/muse/contas/remover': async ({ req }) => {
      muse.remover((await lerCorpo(req)).id);
      return { ok: true };
    },
  };
}

module.exports = { rotasMuse };
