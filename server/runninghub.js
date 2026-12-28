// Chave da API do RunningHub: colada em Ajustes › Workflows e guardada só neste PC (biblioteca/runninghub.json).
// A tela nunca recebe a chave de volta, só se ela existe e de onde vem. Sem chave no app, vale a variável do Windows.
const fs = require('node:fs');

const { erro, lerJson, gravarJson } = require('./base');

function criarChaveRunningHub(arquivo, ambiente = process.env) {
  const lerApp = () => {
    try {
      return String(lerJson(arquivo, {})?.apiKey ?? '').trim();
    } catch {
      return '';
    }
  };
  const doWindows = () => String(ambiente.RUNNINGHUB_API_KEY ?? '').trim();

  // A do app primeiro; se não houver, a variável do Windows.
  const pegar = () => {
    const chave = lerApp() || doWindows();
    if (!chave) throw erro('Cole a chave da API do RunningHub em Ajustes › Workflows.');
    return chave;
  };

  const publico = () => {
    if (lerApp()) return { configurada: true, origem: 'app' };
    if (doWindows()) return { configurada: true, origem: 'windows' };
    return { configurada: false, origem: null };
  };

  function salvar(chave) {
    const limpa = String(chave ?? '').trim();
    if (!/^[\w-]{8,200}$/.test(limpa)) throw erro('Chave inválida. Copie a chave inteira, sem espaços.');
    gravarJson(arquivo, { apiKey: limpa });
    return publico();
  }

  function apagar() {
    fs.rmSync(arquivo, { force: true });
    return publico();
  }

  return { pegar, publico, salvar, apagar };
}

module.exports = { criarChaveRunningHub };
