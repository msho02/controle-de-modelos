const fs = require('node:fs/promises');
const path = require('node:path');
const { erro, lerJson, gravarJson } = require('./base');

const ARQUIVO_PROMPT = path.join(__dirname, 'prompts', 'RealSnap_v41_Seedream.md');
const MAX_MODELADOR = 40000;
const CELULAR_PADRAO = 'If a phone is visible in the scene, it must always be a white iPhone 14 Pro Max with a bare white back and the matching triple-camera layout. Preserve its position and orientation. Keep it out of the frame if there is no visible phone in the scene.';
const lerModeladorPadrao = async () => (await fs.readFile(ARQUIVO_PROMPT, 'utf8')).trim();

function criarModeladorImagem({ arquivo } = {}) {
  const salvo = (arquivo && lerJson(arquivo, {})) || {};
  const personalizado = typeof salvo.personalizado === 'string' ? salvo.personalizado.trim() : '';
  let modelador = { modo: salvo.modo === 'personalizado' && personalizado ? 'personalizado' : 'padrao', personalizado };

  async function configuracao() {
    return { ...modelador, padrao: await lerModeladorPadrao(), limite: MAX_MODELADOR };
  }

  function salvar(dados) {
    const { modo, personalizado: entrada = modelador.personalizado } = dados ?? {};
    if (modo !== 'padrao' && modo !== 'personalizado') throw erro('Escolha o modelador padrão ou personalizado.');
    if (typeof entrada !== 'string' || entrada.trim().length > MAX_MODELADOR) throw erro(`O modelador pode ter no máximo ${MAX_MODELADOR} caracteres.`);
    const texto = entrada.trim();
    if (modo === 'personalizado' && !texto) throw erro('Escreva o prompt do modelador personalizado.');
    const novo = { modo, personalizado: texto };
    if (arquivo) gravarJson(arquivo, novo);
    modelador = novo;
    return modelador;
  }

  return { configuracao, salvar, modo: () => modelador.modo,
    personalizado: () => modelador.modo === 'personalizado' ? modelador.personalizado : null };
}

module.exports = { criarModeladorImagem, lerModeladorPadrao, ARQUIVO_PROMPT, CELULAR_PADRAO };
