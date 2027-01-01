const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const yauzl = require('yauzl');
const { erro } = require('./base');

const LIMITE = 20 * 1024 ** 3;

// A troca acontece antes de carregar os serviços, para evitar dados em memória da biblioteca antiga.
function aplicarImportacaoPendente(biblioteca) {
  const pendente = biblioteca + '.importacao-pendente';
  if (!fs.existsSync(pendente)) return;
  const backup = biblioteca + '.backup-' + randomUUID();
  if (fs.existsSync(biblioteca)) fs.renameSync(biblioteca, backup);
  try {
    fs.renameSync(pendente, biblioteca);
  } catch (e) {
    if (fs.existsSync(backup)) fs.renameSync(backup, biblioteca);
    throw e;
  }
  console.log('Biblioteca importada. Backup anterior:', backup);
}

async function extrairBiblioteca(zip, destino) {
  const arquivo = await new Promise((resolve, reject) => yauzl.open(zip, { lazyEntries: true, strictFileNames: true }, (e, z) => e ? reject(e) : resolve(z)));
  let total = 0;
  let quantidade = 0;
  let raiz;
  const nomes = new Set();
  await new Promise((resolve, reject) => {
    arquivo.on('error', reject);
    arquivo.on('end', resolve);
    arquivo.on('entry', (entrada) => {
      (async () => {
        const nome = entrada.fileName;
        const partes = nome.replace(/\/$/, '').split('/');
        if (partes[0] === '__MACOSX' || partes.at(-1).startsWith('._') || partes.at(-1) === '.DS_Store') return;
        if (partes.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) throw erro('Caminho inválido no ZIP.');
        if (((entrada.externalFileAttributes >>> 16) & 0xf000) === 0xa000) throw erro('Links não são permitidos no ZIP.');
        if (raiz === undefined) raiz = partes[0] === 'biblioteca' ? 'biblioteca' : '';
        if (raiz && partes[0] !== raiz) throw erro('O ZIP contém arquivos fora da biblioteca.');
        const rel = (raiz ? partes.slice(1) : partes).join('/');
        if (!rel || nome.endsWith('/')) return;
        if (nomes.has(rel)) throw erro('Arquivo duplicado no ZIP.');
        nomes.add(rel);
        if (++quantidade > 100000 || (total += entrada.uncompressedSize) > LIMITE) throw erro('Biblioteca grande demais.');
        const alvo = path.join(destino, rel);
        await fsp.mkdir(path.dirname(alvo), { recursive: true });
        const fluxo = await new Promise((resolve, reject) => arquivo.openReadStream(entrada, (e, s) => e ? reject(e) : resolve(s)));
        await pipeline(fluxo, fs.createWriteStream(alvo, { flags: 'wx' }));
      })().then(() => arquivo.readEntry(), (e) => { arquivo.close(); reject(e); });
    });
    arquivo.readEntry();
  });
  if (!nomes.has('modelos.json')) throw erro('Não encontrei modelos.json. Escolha o ZIP da pasta biblioteca completa.');
  JSON.parse(await fsp.readFile(path.join(destino, 'modelos.json'), 'utf8'));
  return { arquivos: quantidade, bytes: total };
}

function criarImportacaoBiblioteca(biblioteca) {
  let enviando = false;
  return async (req) => {
    if (enviando) throw erro('Uma importação já está em andamento.', 409);
    const pendente = biblioteca + '.importacao-pendente';
    if (fs.existsSync(pendente)) throw erro('Já existe uma importação pendente. Reinicie o Controle primeiro.', 409);
    enviando = true;
    const trabalho = biblioteca + '.importacao-' + randomUUID();
    try {
      await fsp.mkdir(trabalho, { recursive: true, mode: 0o700 });
      const zip = path.join(trabalho, 'entrada.zip');
      let tamanho = 0;
      const limite = new Transform({ transform(chunk, encoding, callback) {
        tamanho += chunk.length;
        callback(tamanho > LIMITE ? erro('ZIP grande demais.', 413) : null, chunk);
      } });
      await pipeline(req, limite, fs.createWriteStream(zip, { mode: 0o600 }));
      const pasta = path.join(trabalho, 'biblioteca');
      await fsp.mkdir(pasta, { mode: 0o700 });
      const resumo = await extrairBiblioteca(zip, pasta);
      await fsp.rename(pasta, pendente);
      return { ...resumo, reiniciar: true };
    } finally {
      enviando = false;
      await fsp.rm(trabalho, { recursive: true, force: true });
    }
  };
}

module.exports = { aplicarImportacaoPendente, criarImportacaoBiblioteca };
