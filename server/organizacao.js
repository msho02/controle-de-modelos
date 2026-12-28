// Cadastros de organização: as modelos (perfis).
const crypto = require('node:crypto');

const CORES = /^#[0-9a-f]{6}$/i;

const { erro, lerJson, gravarJson } = require('./base');
const { arrumarLinkTelegram, MENSAGEM_LINK_RUIM } = require('./link-telegram');

const texto = (valor, max) => (typeof valor === 'string' ? valor.trim().slice(0, max) : '');

// Uma lista guardada em JSON, com criar, editar e remover pelo id.
function criarLista(arquivo, limpar) {
  let itens = lerJson(arquivo, []);

  function salvar(dados) {
    const existente = dados?.id ? itens.find((i) => i.id === dados.id) : null;
    if (dados?.id && !existente) throw erro('Não encontrado', 404);
    const limpo = limpar(dados ?? {}, existente);
    if (existente) Object.assign(existente, limpo);
    else itens.push({ id: crypto.randomUUID(), criadoEm: new Date().toISOString(), ...limpo });
    gravarJson(arquivo, itens);
    return existente ?? itens.at(-1);
  }

  function remover(id) {
    itens = itens.filter((i) => i.id !== id);
    gravarJson(arquivo, itens);
  }

  return { listar: () => itens, obter: (id) => itens.find((i) => i.id === id) ?? null, salvar, remover };
}

function linkBot(valor) {
  const s = texto(valor, 2000).trim();
  if (!s) return '';
  const arrumado = arrumarLinkTelegram(s);
  if (!arrumado) throw erro(MENSAGEM_LINK_RUIM);
  return arrumado;
}

function criarModelos(arquivo, existeOriginal = () => true, existeReferencia = existeOriginal) {
  const lista = criarLista(arquivo, (d, antes) => {
    const nome = texto(d.nome ?? antes?.nome, 60);
    if (!nome) throw erro('Dê um nome para a modelo');
    const cor = CORES.test(d.cor ?? '') ? d.cor : antes?.cor ?? '#0a84ff';
    const original = (campo) => {
      const id = d[campo] === undefined ? antes?.[campo] ?? null : d[campo] || null;
      if (id && !existeOriginal(id)) throw erro('Foto não encontrada');
      return id;
    };
    const referencias = d.referenciasCarrossel === undefined ? antes?.referenciasCarrossel : d.referenciasCarrossel;
    const referenciasCarrossel = {};
    if (referencias != null && (typeof referencias !== 'object' || Array.isArray(referencias))) throw erro('Referências do carrossel inválidas');
    for (const papel of ['rosto', 'corpo', 'sorriso']) {
      const id = referencias?.[papel];
      if (id == null || id === '') continue;
      if (typeof id !== 'string' || !existeReferencia(id)) throw erro('Foto de identidade não encontrada');
      referenciasCarrossel[papel] = id;
    }
    return {
      nome,
      cor,
      gatilho: texto(d.gatilho ?? antes?.gatilho, 60),
      notas: texto(d.notas ?? antes?.notas, 2000),
      // Link padrão do bot de vendas, usado nos links e botões das prévias.
      linkBot: linkBot(d.linkBot ?? antes?.linkBot),
      // Foto de perfil e rosto padrão para o faceswap: ids de originais.
      foto: original('foto'),
      rosto: original('rosto'),
      ...(referencias !== undefined ? { referenciasCarrossel } : {}),
    };
  });
  lista.desanexarOriginais = (ids) => {
    const removidos = new Set(ids);
    let alterados = 0;
    for (const modelo of lista.listar()) {
      let mudou = false;
      for (const campo of ['foto', 'rosto']) {
        if (removidos.has(modelo[campo])) { modelo[campo] = null; mudou = true; }
      }
      if (modelo.referenciasCarrossel) {
        const referencias = Object.fromEntries(Object.entries(modelo.referenciasCarrossel).filter(([, id]) => !removidos.has(id)));
        if (Object.keys(referencias).length !== Object.keys(modelo.referenciasCarrossel).length) {
          modelo.referenciasCarrossel = referencias;
          mudou = true;
        }
      }
      if (mudou) alterados++;
    }
    if (alterados) gravarJson(arquivo, lista.listar());
    return alterados;
  };
  return lista;
}

module.exports = { criarModelos };
