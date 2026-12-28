// Grupos de Sheets: cada grupo junta as fotos-base de um tema (ex.: "Yas de biquíni").
// Fotos antigas e lotes guardam um único "grupo". Ao editar, a foto pode guardar vários.
const crypto = require('node:crypto');

const { erro, lerJson, gravarJson } = require('./base');

const gruposDaSheet = (foto) => foto.grupos ?? (foto.grupo ? [foto.grupo] : []);

function definirGruposDaSheet(foto, ids) {
  foto.grupos = [...new Set(ids)];
  foto.grupo = foto.grupos[0] ?? null;
}

function criarGrupos(arquivo, existeModelo = () => true) {
  let itens = lerJson(arquivo, []);

  function gravar() {
    gravarJson(arquivo, itens);
  }

  const obter = (id) => itens.find((g) => g.id === id) ?? null;

  // Cria (sem id) ou renomeia/troca a modelo (com id).
  function salvar({ id, nome, modeloId }) {
    const limpo = typeof nome === 'string' ? nome.trim().slice(0, 80) : '';
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (id) {
      const g = obter(id);
      if (!g) throw erro('Grupo não encontrado', 404);
      if (nome !== undefined) {
        if (!limpo) throw erro('Dê um nome ao grupo');
        g.nome = limpo;
      }
      if (modeloId !== undefined) g.modeloId = modeloId || null;
      gravar();
      return g;
    }
    if (!limpo) throw erro('Dê um nome ao grupo');
    const g = { id: crypto.randomUUID(), nome: limpo, modeloId: modeloId || null, criadoEm: new Date().toISOString() };
    itens.push(g);
    gravar();
    return g;
  }

  function remover(id) {
    if (!obter(id)) throw erro('Grupo não encontrado', 404);
    itens = itens.filter((g) => g.id !== id);
    gravar();
  }

  return { listar: () => itens, obter, salvar, remover };
}

module.exports = { criarGrupos, gruposDaSheet, definirGruposDaSheet };
