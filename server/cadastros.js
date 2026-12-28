// Cadastros guardados em JSON: arquivos originais (referências, rostos, vídeos e Sheets).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { erro, lerJson, gravarJson } = require('./base');

const TIPOS_ORIGINAL = ['referencia', 'rosto', 'video', 'avatar', 'identidade-carrossel', 'referencia-wan', 'sheet-realsnap'];
const EXT_ORIGINAL = /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i;

function criarOriginais(pasta, arquivo) {
  fs.mkdirSync(pasta, { recursive: true });
  let itens = lerJson(arquivo, []);

  function adicionar({ nome, tipo, dados }) {
    if (!TIPOS_ORIGINAL.includes(tipo)) throw erro('Tipo de original inválido');
    const ext = path.extname(String(nome ?? '')).toLowerCase();
    if (!EXT_ORIGINAL.test(ext)) throw erro(`Formato não suportado: ${nome}`);
    if (!dados?.length) throw erro(`Arquivo vazio: ${nome}`);
    // O mesmo arquivo enviado de novo reaproveita o registro.
    const hash = crypto.createHash('sha256').update(dados).digest('hex').slice(0, 24);
    const existente = itens.find((o) => o.hash === hash && o.tipo === tipo);
    if (existente) {
      // Se o arquivo foi apagado pelo Explorer, o mesmo envio restaura o original em vez de devolver um link quebrado.
      if (!fs.existsSync(path.join(pasta, existente.arquivo))) fs.writeFileSync(path.join(pasta, existente.arquivo), dados);
      return existente;
    }
    const original = {
      id: crypto.randomUUID(),
      tipo,
      nome: path.basename(String(nome)).slice(0, 200),
      arquivo: `${hash}${ext}`,
      hash,
      tamanho: dados.length,
      criadoEm: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(pasta, original.arquivo), dados);
    itens.push(original);
    gravarJson(arquivo, itens);
    return original;
  }

  const obter = (id) => itens.find((o) => o.id === id);

  // Tira o registro da lista e devolve o que saiu (ou null). O arquivo fica: quem chama decide o que fazer com ele.
  function remover(id) {
    const i = itens.findIndex((o) => o.id === id);
    if (i < 0) return null;
    const [removido] = itens.splice(i, 1);
    gravarJson(arquivo, itens);
    return removido;
  }

  // Remove do catálogo os registros cujo arquivo foi apagado fora do app.
  function limparAusentes() {
    const removidos = [];
    itens = itens.filter((o) => {
      let presente = false;
      try { presente = fs.statSync(path.join(pasta, o.arquivo)).isFile(); } catch {}
      if (!presente) removidos.push(o);
      return presente;
    });
    if (removidos.length) gravarJson(arquivo, itens);
    return removidos;
  }

  return {
    listar: () => itens,
    obter,
    adicionar,
    remover,
    limparAusentes,
    caminho: (o) => path.join(pasta, o.arquivo),
  };
}

module.exports = { criarOriginais, EXT_ORIGINAL };
