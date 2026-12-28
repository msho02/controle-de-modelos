// Resultado pronto de uma leitura cara (a lista de capturas, a Semana), para a tela pedir de 4 em 4 s sem o servidor refazer tudo.
// `chave()` muda sempre que algo que entra na conta mudou (versão das capturas, POSTs, o dia). O prazo é só uma rede de
// segurança contra uma mudança que ninguém avisou: no máximo `validadeMs` com o resultado antigo.
const { JsonPronto } = require('./http');

function criarCacheResposta({ chave, calcular, validadeMs = 10000, agora = Date.now }) {
  let guardado = null;
  return () => {
    const k = chave();
    const t = agora();
    if (guardado && guardado.k === k && t - guardado.t < validadeMs) return guardado.pronto;
    const pronto = new JsonPronto(calcular());
    guardado = { k, t, pronto };
    return pronto;
  };
}

module.exports = { criarCacheResposta };
