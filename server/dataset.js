// Dataset para treinar LoRA: a numeração das fotos de troca de rosto e os dois ZIPs (com legendas e só as fotos).
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro, chaveDe } = require('./base');
const { ID_VALIDO: LOTE_VALIDO } = require('./lotes');
const { criarZip } = require('./zip');
const { textoParaTreino, EXT_FOTO } = require('./legendas');

// Foto aprovada do Dataset: salva, já revisada e marcada para o destino Dataset.
const ehFotoDoDataset = (a) => a.status === 'salvo' && !['nova', 'reprovada'].includes(a.etapa) && a.formatos.includes('dataset') && EXT_FOTO.test(a.nome);

function criarDataset({ capturas, originais }) {
  // Fotos aprovadas no dataset que vieram de uma troca de rosto (lote) e não de um ZIP legendado.
  // Ordem: a das fotos de origem (ordem de cadastro dos originais), depois a do ZIP e por fim a data.
  // Devolve Map loteId -> [{ c, a, numero }]; é o único lugar que decide o número.
  function numerarPorLote() {
    const posicao = new Map(originais.listar().map((o, i) => [o.id, i]));
    const grupos = new Map();
    for (const c of capturas.todas()) {
      if (!c.loteId || c.datasetLote) continue;
      for (const [indice, a] of c.arquivos.entries()) {
        if (ehFotoDoDataset(a)) {
          if (!grupos.has(c.loteId)) grupos.set(c.loteId, []);
          grupos.get(c.loteId).push({ c, a, indice });
        }
      }
    }
    for (const lista of grupos.values()) {
      const pos = ({ c }) => posicao.get(c.origem?.referencia) ?? Infinity;
      lista.sort((x, y) => (pos(x) === pos(y) ? 0 : pos(x) < pos(y) ? -1 : 1) || x.c.criadoEm.localeCompare(y.c.criadoEm) || x.indice - y.indice);
      const largura = Math.max(2, String(lista.length).length);
      lista.forEach((f, i) => { f.numero = String(i + 1).padStart(largura, '0'); });
    }
    return grupos;
  }

  // Número de cada foto pela chave da mídia: { lote, numero }.
  function numeros() {
    const resultado = new Map();
    for (const [lote, lista] of numerarPorLote()) {
      for (const { c, a, numero } of lista) resultado.set(chaveDe(c, a), { lote, numero });
    }
    return resultado;
  }

  // ZIP para treinar: cada foto com um .txt de legenda (ou só a palavra-gatilho).
  // "lote" baixa só as fotos de um ZIP legendado (ou "outras" para as que vieram de outro jeito).
  async function zipDeTreino({ gatilho = '', modeloId = null, lote = null }) {
    const fotos = [];
    for (const c of capturas.todas()) {
      if (modeloId && c.modeloId !== modeloId) continue;
      if (lote && (c.datasetLote ?? 'outras') !== lote) continue;
      for (const a of c.arquivos) if (ehFotoDoDataset(a)) fotos.push({ c, a });
    }
    const data = ({ c }) => c.datasetImportadoEm ?? c.criadoEm;
    fotos.sort((x, y) => data(x).localeCompare(data(y)) || (x.c.datasetLote ?? x.c.taskId).localeCompare(y.c.datasetLote ?? y.c.taskId) ||
      (x.a.ordemDataset ?? 0) - (y.a.ordemDataset ?? 0));
    const entradas = [];
    for (const [indice, { c, a }] of fotos.entries()) {
      const base = String(indice + 1).padStart(Math.max(2, String(fotos.length).length), '0');
      entradas.push({ nome: base + path.extname(a.nome).toLowerCase(), dados: await fsp.readFile(path.join(capturas.pastaDe(c), a.nome)) });
      entradas.push({ nome: base + '.txt', dados: Buffer.from(textoParaTreino(a, gatilho.trim()), 'utf8') });
    }
    if (!entradas.length) throw erro('O dataset está vazio', 404);
    return criarZip(entradas);
  }

  // Só as fotos aprovadas de uma troca de rosto, numeradas 01, 02... (sem .txt) para levar à legenda.
  async function zipDeFotos({ lote = '', modeloId = null }) {
    if (!LOTE_VALIDO.test(lote)) throw erro('Lote inválido');
    const entradas = [];
    for (const { c, a, numero } of numerarPorLote().get(lote) ?? []) {
      if (modeloId && c.modeloId !== modeloId) continue;
      entradas.push({ nome: numero + path.extname(a.nome).toLowerCase(), dados: await fsp.readFile(path.join(capturas.pastaDe(c), a.nome)) });
    }
    if (!entradas.length) throw erro('Não há fotos aprovadas nesta troca de rosto', 404);
    return criarZip(entradas);
  }

  return { numeros, zipDeTreino, zipDeFotos };
}

module.exports = { criarDataset };
