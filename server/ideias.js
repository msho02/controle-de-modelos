// Ideias salvas do RealSnap: cada foto de referência que o RealSnap escreveu vira uma ideia (o prompt pronto, os destinos e
// em quais modelos ela já saiu). Fica em biblioteca/ideias.json, junto com os prompts do txt2img já mandados para cada
// modelo (promptsUsados). A foto continua em Originais; a ideia só guarda o id dela.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { erro, lerJson, gravarJson } = require('./base');

function criarIdeias({ arquivo, originais, urlDoOriginal = () => null, relogio = () => new Date() }) {
  const lerLista = () => {
    const dados = lerJson(arquivo, { ideias: [] });
    return Array.isArray(dados?.ideias) ? dados.ideias : [];
  };
  const lerUsados = () => {
    const dados = lerJson(arquivo, { ideias: [] });
    const usados = dados?.promptsUsados;
    return usados && typeof usados === 'object' && !Array.isArray(usados) ? usados : {};
  };
  let ideias = lerLista();
  let promptsUsados = lerUsados();
  const gravar = () => gravarJson(arquivo, { ideias, promptsUsados });
  const unicos = (lista) => [...new Set(Array.isArray(lista) ? lista : [])];

  // A ideia da foto de referência (uma só). Se já existe, troca o prompt pelo novo e junta os destinos. Não grava.
  function guardar(referenciaId, prompt, destinos) {
    const texto = prompt.trim();
    const achada = ideias.find((i) => i.referenciaId === referenciaId);
    if (achada) {
      achada.prompt = texto;
      achada.destinos = unicos([...(achada.destinos ?? []), ...destinos]);
      return achada;
    }
    const nova = { id: randomUUID(), referenciaId, prompt: texto, destinos: unicos(destinos), criadoEm: relogio().toISOString(), usadas: {} };
    ideias.push(nova);
    return nova;
  }

  // O modeloId não entra aqui de propósito: a ideia só fica "usada" quando a foto sai (marcarUsada).
  function publico(ideia) {
    const original = originais.obter(ideia.referenciaId);
    return { ...ideia, url: original ? urlDoOriginal(original.arquivo) : null };
  }

  function salvar({ referenciaId, prompt, destinos = [] } = {}) {
    if (!referenciaId || typeof prompt !== 'string' || !prompt.trim()) throw erro('A ideia precisa de uma foto de referência e de um prompt.');
    const ideia = guardar(referenciaId, prompt, destinos);
    gravar();
    return publico(ideia);
  }

  // Marca a ideia como feita numa modelo (quando a foto sai). Aceita o id da ideia ou o da foto de referência.
  function marcarUsada(ref, modeloId) {
    const ideia = ideias.find((i) => i.id === ref || i.referenciaId === ref);
    if (!ideia || !modeloId) return null;
    ideia.usadas = { ...(ideia.usadas ?? {}), [modeloId]: relogio().toISOString() };
    gravar();
    return publico(ideia);
  }

  // Mais nova primeiro. Some a ideia cuja foto original já não existe.
  function listar() {
    return ideias
      .filter((i) => originais.obter(i.referenciaId))
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm))
      .map(publico);
  }

  function obter(id) {
    return ideias.find((i) => i.id === id) ?? null;
  }

  // Tira só do banco: a foto original fica em Originais.
  function remover(id) {
    if (!obter(id)) throw erro('Ideia não encontrada.', 404);
    ideias = ideias.filter((i) => i.id !== id);
    gravar();
  }

  // Quando a referência é apagada da biblioteca, as ideias que dependiam dela deixam de ser reaproveitáveis.
  function removerPorReferencia(ids) {
    const removidos = new Set(ids);
    const antes = ideias.length;
    ideias = ideias.filter((i) => !removidos.has(i.referenciaId));
    const quantidade = antes - ideias.length;
    if (quantidade) gravar();
    return quantidade;
  }

  // Prompts do txt2img já mandados para uma modelo (chave = taskId|nome da foto de origem). Quem já tinha a data guarda a primeira.
  function marcarPromptsUsados(chaves, modeloId) {
    const lista = unicos(chaves).filter((c) => typeof c === 'string' && c);
    if (!modeloId || !lista.length) return 0;
    const agora = relogio().toISOString();
    for (const chave of lista) {
      promptsUsados[chave] = { ...(promptsUsados[chave] ?? {}), [modeloId]: promptsUsados[chave]?.[modeloId] ?? agora };
    }
    gravar();
    return lista.length;
  }

  function listarPromptsUsados() {
    return promptsUsados;
  }

  // Primeira abertura com este módulo: junta as fotos do lote que já têm prompt. Só roda se ideias.json ainda não existe,
  // para um prompt editado depois não voltar com o do lote antigo. Mesmo sem itens, cria o arquivo (é a marca de "já importou").
  function importarDoLote(itens) {
    if (fs.existsSync(arquivo)) return 0;
    ideias = [];
    for (const item of itens) {
      if (!item.referenciaId || typeof item.prompt !== 'string' || !item.prompt.trim()) continue;
      const ideia = guardar(item.referenciaId, item.prompt, item.formatos ?? []);
      if (item.status === 'feito' && item.modeloId) ideia.usadas = { ...ideia.usadas, [item.modeloId]: relogio().toISOString() };
    }
    gravar();
    return ideias.length;
  }

  return { salvar, marcarUsada, listar, remover, removerPorReferencia, obter, importarDoLote, marcarPromptsUsados, listarPromptsUsados };
}

module.exports = { criarIdeias };
