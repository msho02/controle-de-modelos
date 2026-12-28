// Agrupa mídias antigas da biblioteca; mantém os nomes e IDs já salvos para abrir o histórico.
const { erro, p2, lerJson, gravarJson } = require('./base');
const limparNome = (nome) => (typeof nome === 'string' && nome.trim() ? nome.trim().slice(0, 120) : null);

function resumo(lote) {
  const d = new Date(lote.criadoEm);
  const quantidade = Number(lote.quantidade) || Object.values(lote.quantidades ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);
  return {
    ...lote,
    nomeAuto: `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())} · ${quantidade} ${quantidade === 1 ? 'item' : 'itens'}`,
  };
}

function criarLotes(arquivo) {
  const itens = lerJson(arquivo, []);

  function renomear({ id, nome }) {
    const lote = itens.find((l) => l.id === id);
    if (!lote) throw erro('Lote não encontrado', 404);
    lote.nome = limparNome(nome);
    gravarJson(arquivo, itens);
    return resumo(lote);
  }

  return { listar: () => itens.map(resumo), renomear };
}

module.exports = { criarLotes };
