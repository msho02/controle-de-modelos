// Configuração da chave KIE e consulta do saldo. A chave nunca volta para o navegador.
const { lerCorpo } = require('../http');

function rotasKie({ kieImagem }) {
  return {
    'GET /api/kie': () => kieImagem.publico(),
    'POST /api/kie/chave': async ({ req }) => kieImagem.salvarChave((await lerCorpo(req)).apiKey),
    'POST /api/kie/remover': () => kieImagem.removerChave(),
    'POST /api/kie/saldo': () => kieImagem.conferirSaldo(),
  };
}

module.exports = { rotasKie };
