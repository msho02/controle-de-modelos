// Os dois navegadores do site da Pollo (vaga "1" e vaga "2"): cada um guarda uma conta logada.
// Só a vaga "em uso" gasta créditos; a outra fica pausada. Qual está em uso fica em arquivo (pollo-site.json).
const { erro, lerJson, gravarJson } = require('./base');

const VAGAS = ['1', '2'];

// navegadores: { '1': navegador, '2': navegador } (os que não existem ficam de fora). arquivo: onde guarda a vaga em uso.
function criarVagas({ navegadores = {}, arquivo = null } = {}) {
  let emUso = '1';
  if (arquivo) {
    try {
      const lido = lerJson(arquivo, null);
      if (VAGAS.includes(String(lido?.emUso))) emUso = String(lido.emUso);
    } catch {}
  }

  // Vaga guardada que não tem navegador (ex.: arquivo de outro PC): cai na primeira que tem.
  if (!navegadores[emUso]) emUso = VAGAS.find((x) => navegadores[x]) ?? emUso;

  const valida = (vaga) => (VAGAS.includes(String(vaga)) ? String(vaga) : null);

  return {
    lista: VAGAS,
    valida,
    navegador: (vaga) => navegadores[valida(vaga)] ?? null,
    temNavegador: () => VAGAS.some((v) => navegadores[v]),
    emUso: () => emUso,
    // Troca a vaga em uso e guarda para o próximo uso do app.
    usar(vaga) {
      const v = valida(vaga);
      if (!v) throw erro('Escolha a Conta 1 ou a Conta 2.', 400);
      if (!navegadores[v]) throw erro('O site da Pollo só funciona dentro do app (janela do Electron).', 400);
      emUso = v;
      if (arquivo) gravarJson(arquivo, { emUso });
      return emUso;
    },
  };
}

module.exports = { criarVagas, VAGAS };
