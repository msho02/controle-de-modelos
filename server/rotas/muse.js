const { lerCorpo } = require('../http');

function rotasMuse({ muse, metricas, museMail, respostasMuse }) {
  return {
    'GET /api/muse/respostas': ({ params }) => respostasMuse.consultar(params.get('contaId')),
    'GET /api/muse/remetente': () => museMail.status(),
    'POST /api/muse/remetente': async ({ req }) => museMail.configurar(await lerCorpo(req)),
    'POST /api/muse/remetente/outlook/iniciar': async ({ req }) => museMail.iniciarOutlook(await lerCorpo(req)),
    'POST /api/muse/remetente/outlook/consultar': async ({ req }) => museMail.consultarOutlook(await lerCorpo(req)),
    'POST /api/muse/enviar': async ({ req }) => museMail.enviar(await lerCorpo(req)),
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
