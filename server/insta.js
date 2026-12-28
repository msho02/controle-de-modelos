// Fotos e vídeos que a extensão do Instagram manda ao app. O arquivo vira original (referência ou vídeo);
// aqui fica só a ficha (quem postou, curtidas...) e a situação: nova, usada, descartada ou na biblioteca de rotina.
const crypto = require('node:crypto');
const path = require('node:path');
const { erro, lerJson, gravarJson } = require('./base');
const ffmpeg = require('./ffmpeg');

// Quadro do vídeo sem reduzir (o limite só existe para o FFmpeg nunca aumentar a imagem).
const LADO_ORIGINAL = 4096;

const SITUACOES = ['nova', 'usada', 'descartada', 'biblioteca'];
const MAX_MARCAR = 200;

const texto = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);
const inteiro = (v) => {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 ? n : null;
};
const link = (v) => {
  if (typeof v !== 'string' || v.length > 200) return null;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    const permitido = ['instagram.com', 'pinterest.com', 'pin.it'].some((raiz) => host === raiz || host.endsWith(`.${raiz}`));
    return u.protocol === 'https:' && permitido ? u.href.slice(0, 200) : null;
  } catch { return null; }
};
const dataIso = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function criarInsta({ arquivo, originais, relogio = () => new Date() }) {
  const itens = lerJson(arquivo, { itens: [] }).itens ?? [];
  const salvar = () => gravarJson(arquivo, { itens });

  function receber({ nome, tipo, dados, meta = {} }) {
    if (tipo !== 'foto' && tipo !== 'video') throw erro('Tipo inválido');
    const antes = new Set(originais.listar().map((o) => o.id));
    const original = originais.adicionar({ nome, tipo: tipo === 'video' ? 'video' : 'referencia', dados });
    const existente = itens.find((i) => i.originalId === original.id);
    const legenda = typeof meta.legenda === 'string' && meta.legenda.trim() ? meta.legenda.trim().slice(0, 6000) : null;
    if (existente) {
      // Ao recarregar a extensão, um novo download pode completar a legenda que faltava sem duplicar a mídia.
      if (!existente.legenda && legenda) { existente.legenda = legenda; salvar(); }
      return { ...existente, jaTinha: true };
    }
    const item = {
      id: crypto.randomUUID(),
      originalId: original.id,
      // Só vale apagar o arquivo depois se foi o Instagram que o trouxe (o adicionar reaproveita o que já existe).
      criadoPeloInsta: !antes.has(original.id),
      tipo,
      usuario: texto(meta.usuario),
      codigo: texto(meta.codigo),
      link: link(meta.link),
      curtidas: inteiro(meta.curtidas),
      views: inteiro(meta.views),
      comentarios: inteiro(meta.comentarios),
      publicadoEm: dataIso(meta.publicadoEm),
      legenda,
      recebidoEm: relogio().toISOString(),
      situacao: 'nova',
    };
    itens.push(item);
    salvar();
    return { ...item, jaTinha: false };
  }

  // Mais novos primeiro.
  const listar = () => [...itens].reverse().sort((a, b) => b.recebidoEm.localeCompare(a.recebidoEm));

  function marcar(ids, situacao) {
    if (!SITUACOES.includes(situacao)) throw erro('Situação inválida');
    if (!Array.isArray(ids) || ids.length > MAX_MARCAR) throw erro('Lista de itens inválida');
    const quais = new Set(ids);
    let mudou = 0;
    for (const i of itens) {
      if (quais.has(i.id) && i.situacao !== situacao) {
        i.situacao = situacao;
        if (situacao === 'biblioteca') i.categoria ??= 'Rotina';
        else delete i.categoria;
        mudou++;
      }
    }
    if (mudou) salvar();
    return mudou;
  }

  // Separa uma foto que chegou da extensão para a biblioteca reutilizável de rotina/humanização.
  function guardarBiblioteca(ids, categoria = 'Rotina') {
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_MARCAR) throw erro('Escolha de 1 a 200 fotos');
    const nomeCategoria = typeof categoria === 'string' ? categoria.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
    if (!nomeCategoria) throw erro('Dê um nome para a categoria.');
    const unicos = [...new Set(ids)];
    const fichas = unicos.map((id) => itens.find((i) => i.id === id));
    if (fichas.some((i) => !i)) throw erro('Item do Instagram não encontrado', 404);
    if (fichas.some((i) => i.tipo !== 'foto')) throw erro('A biblioteca de rotina aceita fotos.');
    if (fichas.some((i) => !['nova', 'biblioteca'].includes(i.situacao))) throw erro('Só fotos novas ou já guardadas podem ir para a biblioteca.');
    for (const ficha of fichas) {
      ficha.situacao = 'biblioteca';
      ficha.categoria = nomeCategoria;
    }
    salvar();
    return fichas.length;
  }

  // Tira as fichas. O arquivo só vai para a lixeira se foi o Instagram que o trouxe, ninguém usa e nenhuma outra ficha aponta para ele.
  async function excluir(ids, { emUso = () => false, aLixeira = async () => {} } = {}) {
    if (!Array.isArray(ids) || ids.length > MAX_MARCAR) throw erro('Lista de itens inválida');
    const quais = new Set(ids);
    const saem = itens.filter((i) => quais.has(i.id));
    const resultado = { excluidos: 0, naLixeira: 0, mantidos: [], erros: [] };
    if (!saem.length) return resultado;
    for (const item of saem) itens.splice(itens.indexOf(item), 1);
    for (const item of saem) {
      resultado.excluidos++;
      const r = await largarArquivo(item, { emUso, aLixeira });
      if (r.mantido) resultado.mantidos.push({ id: item.id, originalId: item.originalId, motivo: r.mantido });
      if (r.naLixeira) resultado.naLixeira++;
      if (r.erro) resultado.erros.push({ id: item.id, mensagem: r.erro });
    }
    salvar();
    return resultado;
  }

  // O que fazer com o arquivo de uma ficha que já não aponta mais para ele (o `itens` já está atualizado).
  // Vai para a lixeira só se foi o Instagram que o trouxe, ninguém usa e nenhuma outra ficha aponta para ele.
  async function largarArquivo(item, { emUso, aLixeira }) {
    const original = originais.obter(item.originalId);
    if (!original) return {};
    const doInsta = item.criadoPeloInsta === true
      || (item.criadoPeloInsta === undefined && Math.abs(new Date(original.criadoEm) - new Date(item.recebidoEm)) <= 15000);
    if (!doInsta) return { mantido: 'já estava no app' };
    if (emUso(item.originalId)) return { mantido: 'em uso' };
    if (itens.some((i) => i.originalId === item.originalId)) return {}; // outra ficha ainda usa: o arquivo espera a última
    const caminho = originais.caminho(original);
    originais.remover(item.originalId);
    // O nome do arquivo é hash+extensão: outro original com os mesmos bytes (de outro tipo) usa o mesmo arquivo.
    if (originais.listar().some((o) => o.arquivo === original.arquivo)) return {};
    try {
      await aLixeira(caminho);
      return { naLixeira: true };
    } catch (e) {
      return { erro: e.message };
    }
  }

  // Vídeo parado vira foto: um quadro do meio, no tamanho original. A mesma ficha passa a ser de foto.
  // Só mexe na ficha e no vídeo antigo depois que a foto está gravada.
  async function soFoto(id, { emUso = () => false, aLixeira = async () => {} } = {}) {
    const item = itens.find((i) => i.id === id);
    if (!item) throw erro('Item do Instagram não encontrado', 404);
    if (item.tipo !== 'video') throw erro('Só vídeo vira foto. Este item já é uma foto.');
    const video = originais.obter(item.originalId);
    if (!video) throw erro('O vídeo não está mais no app', 404);
    const caminho = originais.caminho(video);
    const meio = await ffmpeg.duracao(caminho).then((s) => s / 2, () => null);
    const dados = await ffmpeg.quadroJpeg(caminho, { lado: LADO_ORIGINAL, ...(meio ? { em: meio } : {}) });
    const antes = new Set(originais.listar().map((o) => o.id));
    const foto = originais.adicionar({ nome: `${path.parse(video.nome).name}.jpg`, tipo: 'referencia', dados });
    const antiga = { ...item };
    item.tipo = 'foto';
    item.originalId = foto.id;
    item.criadoPeloInsta = !antes.has(foto.id);
    salvar();
    const r = await largarArquivo(antiga, { emUso, aLixeira });
    return { item, ...r };
  }

  return { receber, listar, marcar, guardarBiblioteca, excluir, soFoto };
}

module.exports = { criarInsta };
