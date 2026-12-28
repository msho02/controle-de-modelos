// Como as vagas do plano (gerações ao mesmo tempo) se dividem entre os workflows:
// sempre sozinhas, entre quem tem itens.

// Gerações presas há mais que isso não ocupam mais vaga no limite.
const VAGA_EXPIRA = 40 * 60 * 1000;
const ocupando = (i, agora = Date.now()) => i.status === 'rodando' && agora - Date.parse(i.iniciadoEm ?? 0) < VAGA_EXPIRA;

// Uma janela por workflow primeiro; as vagas que sobram vão para quem tem mais itens.
function repartir(pendentes, vagas) {
  const desejadas = new Map();
  let total = 0;
  while (total < vagas) {
    let escolhido = null;
    for (const [id, qtd] of pendentes) {
      const ja = desejadas.get(id) ?? 0;
      if (ja >= qtd) continue;
      if (!escolhido || ja < (desejadas.get(escolhido) ?? 0)) escolhido = id;
    }
    if (!escolhido) break;
    desejadas.set(escolhido, (desejadas.get(escolhido) ?? 0) + 1);
    total++;
  }
  return desejadas;
}

// Quantas janelas automáticas cada workflow deve ter agora.
function janelasQueFaltam(fila, controle) {
  const pendentes = new Map();
  for (const i of fila) {
    if (!i.workflowId || !(ocupando(i) || (controle.ligado && i.status === 'aguardando'))) continue;
    pendentes.set(i.workflowId, (pendentes.get(i.workflowId) ?? 0) + 1);
  }
  return repartir(pendentes, controle.limite);
}

module.exports = { ocupando, janelasQueFaltam };
