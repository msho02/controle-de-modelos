// Lotes antigos agrupam mídias já salvas na biblioteca.
const { lerCorpo } = require('../http');

function rotasLotes({ lotes }) {
  return {
    'POST /api/lotes': async ({ req }) => lotes.renomear(await lerCorpo(req)),
    'GET /api/lotes': () => lotes.listar(),
  };
}

module.exports = { rotasLotes };
