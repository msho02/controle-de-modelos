// Lê arquivos de um ZIP sem dependências externas.
const zlib = require('node:zlib');

const MAX_ARQUIVOS = 2000;
const MAX_TEXTO = 1024 * 1024;
const MAX_MIDIA = 200 * 1024 * 1024;
// ZIP que chega pela tela (legendas, cadastros): o arquivo inteiro e o total das fotos dentro dele.
const LIMITE_ZIP = 300 * 1024 * 1024;

const { erro } = require('./base');
const ordemNatural = (a, b) => a.origem.localeCompare(b.origem, 'pt-BR', { numeric: true });

// Devolve { origem, dados } de cada arquivo cujo nome passa no filtro, em ordem natural.
function lerArquivosDoZip(zip, filtro, maxPorArquivo, { preservarOrdem = false, maxTotal = Infinity } = {}) {
  let fim = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw erro('O arquivo não é um ZIP válido');

  const total = zip.readUInt16LE(fim + 10);
  if (total > MAX_ARQUIVOS) throw erro(`O ZIP tem mais de ${MAX_ARQUIVOS} arquivos`);

  const arquivos = [];
  let totalLido = 0;
  let pos = zip.readUInt32LE(fim + 16);
  for (let n = 0; n < total; n++) {
    if (pos + 46 > zip.length || zip.readUInt32LE(pos) !== 0x02014b50) throw erro('ZIP corrompido');
    const flags = zip.readUInt16LE(pos + 8);
    const metodo = zip.readUInt16LE(pos + 10);
    const compactado = zip.readUInt32LE(pos + 20);
    const descompactado = zip.readUInt32LE(pos + 24);
    const tamNome = zip.readUInt16LE(pos + 28);
    const tamExtra = zip.readUInt16LE(pos + 30);
    const tamComentario = zip.readUInt16LE(pos + 32);
    const local = zip.readUInt32LE(pos + 42);
    const nome = zip.toString('utf8', pos + 46, pos + 46 + tamNome).replace(/\\/g, '/');
    pos += 46 + tamNome + tamExtra + tamComentario;

    const base = nome.split('/').pop();
    if (!base || !filtro(base, nome) || base.startsWith('._') || nome.startsWith('__MACOSX/')) continue;
    if (flags & 1) throw erro('O ZIP está protegido por senha');
    if (metodo !== 0 && metodo !== 8) throw erro(`Compactação não suportada em ${base}`);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw erro('ZIP corrompido');
    if (descompactado > maxPorArquivo || totalLido + descompactado > maxTotal) throw erro('As fotos dentro do ZIP são grandes demais');

    const inicio = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (inicio + compactado > zip.length) throw erro('ZIP corrompido');
    const bruto = zip.subarray(inicio, inicio + compactado);
    let dados;
    try {
      dados = metodo === 0 ? bruto : zlib.inflateRawSync(bruto, { maxOutputLength: Math.min(maxPorArquivo, maxTotal - totalLido) });
    } catch {
      throw erro(`Não consegui ler ${base}`);
    }
    if (dados.length > maxPorArquivo) throw erro(`${base} é grande demais`);
    totalLido += dados.length;
    if (totalLido > maxTotal) throw erro('As fotos dentro do ZIP são grandes demais');
    arquivos.push({ origem: base, dados });
  }
  return preservarOrdem ? arquivos : arquivos.sort(ordemNatural);
}

function lerTxtsDoZip(zip) {
  return lerArquivosDoZip(zip, (nome) => /\.txt$/i.test(nome), MAX_TEXTO)
    .map(({ origem, dados }) => ({ origem, texto: dados.toString('utf8').replace(/^﻿/, '').trim() }))
    .filter((t) => t.texto);
}

const TABELA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(dados) {
  let c = 0xffffffff;
  for (const byte of dados) c = TABELA_CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Monta um ZIP sem compressão: fotos já são compactadas e assim o arquivo sai rápido.
function criarZip(arquivos) {
  const locais = [];
  const centrais = [];
  let posicao = 0;
  for (const { nome, dados } of arquivos) {
    const nomeBytes = Buffer.from(nome, 'utf8');
    const crc = crc32(dados);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dados.length, 18);
    local.writeUInt32LE(dados.length, 22);
    local.writeUInt16LE(nomeBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dados.length, 20);
    central.writeUInt32LE(dados.length, 24);
    central.writeUInt16LE(nomeBytes.length, 28);
    central.writeUInt32LE(posicao, 42);
    locais.push(local, nomeBytes, dados);
    centrais.push(central, nomeBytes);
    posicao += 30 + nomeBytes.length + dados.length;
  }
  const blocoCentral = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(arquivos.length, 8);
  fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(blocoCentral.length, 12);
  fim.writeUInt32LE(posicao, 16);
  return Buffer.concat([...locais, blocoCentral, fim]);
}

module.exports = { lerArquivosDoZip, lerTxtsDoZip, criarZip, MAX_MIDIA, LIMITE_ZIP };
