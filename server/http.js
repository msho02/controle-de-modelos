// Respostas e arquivos do servidor local: JSON, corpo da requisição, arquivos com pedaços (vídeo) e ZIPs.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { erro } = require('./base');

const LIMITE_CORPO = 5 * 1024 * 1024;
const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

// Resposta já convertida em texto (a rota guardou o resultado pronto): não converte nem calcula o ETag de novo.
class JsonPronto {
  constructor(valor) {
    this.texto = JSON.stringify(valor);
    this.etag = `"${crypto.createHash('sha1').update(this.texto).digest('hex').slice(0, 16)}"`;
  }
}

// Com `req` (GET que deu certo), a resposta leva ETag e vira 304 sem corpo quando o If-None-Match bate: a tela
// pede a mesma rota de 4 em 4 s e quase sempre nada mudou.
function responder(res, status, corpo, req = null) {
  const pronto = corpo instanceof JsonPronto ? corpo : null;
  const texto = pronto ? pronto.texto : (JSON.stringify(corpo) ?? '');
  const cabecalhos = { 'content-type': 'application/json; charset=utf-8' };
  if (req?.method === 'GET' && status === 200) {
    const etag = pronto ? pronto.etag : `"${crypto.createHash('sha1').update(texto).digest('hex').slice(0, 16)}"`;
    cabecalhos.etag = etag;
    cabecalhos['cache-control'] = 'no-cache';
    const enviados = String(req.headers['if-none-match'] ?? '').split(',').map((e) => e.trim().replace(/^W\//, ''));
    if (enviados.includes(etag)) {
      res.writeHead(304, { etag, 'cache-control': 'no-cache' });
      return res.end();
    }
  }
  res.writeHead(status, cabecalhos);
  res.end(texto);
}

async function lerBytes(req, limite) {
  const partes = [];
  let tamanho = 0;
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > limite) throw erro('Arquivo muito grande', 413);
    partes.push(parte);
  }
  return Buffer.concat(partes);
}

// JSON do corpo. Corpo que não é JSON é erro de quem mandou (400); qualquer outro erro continua sendo 500.
async function lerCorpo(req) {
  const texto = (await lerBytes(req, LIMITE_CORPO)).toString('utf8');
  try {
    return JSON.parse(texto);
  } catch {
    throw erro('Dados inválidos');
  }
}

// Serve um arquivo de dentro de `base` (nunca sai dela), com suporte a pedaços (Range) para o vídeo tocar e pular.
async function servirArquivo(req, res, base, relativo) {
  const alvo = path.resolve(base, relativo);
  const rel = path.relative(base, alvo);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return responder(res, 403, { erro: 'Caminho inválido' });
  let info;
  try {
    info = await fsp.stat(alvo);
  } catch {
    return responder(res, 404, { erro: 'Não encontrado' });
  }
  if (!info.isFile()) return responder(res, 404, { erro: 'Não encontrado' });

  const cabecalhos = {
    'content-type': TIPOS[path.extname(alvo).toLowerCase()] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
  };
  const intervalo = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (intervalo && (intervalo[1] || intervalo[2])) {
    const inicio = intervalo[1] ? Number(intervalo[1]) : Math.max(info.size - Number(intervalo[2]), 0);
    const fim = intervalo[1] && intervalo[2] ? Math.min(Number(intervalo[2]), info.size - 1) : info.size - 1;
    if (inicio > fim) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` });
      return res.end();
    }
    res.writeHead(206, {
      ...cabecalhos,
      'content-length': fim - inicio + 1,
      'content-range': `bytes ${inicio}-${fim}/${info.size}`,
    });
    return pipeline(fs.createReadStream(alvo, { start: inicio, end: fim }), res);
  }
  res.writeHead(200, { ...cabecalhos, 'content-length': info.size });
  return pipeline(fs.createReadStream(alvo), res);
}

// Serve um arquivo que o próprio servidor achou (caminho completo, não vindo da tela).
const servirCaminho = (req, res, caminho) => servirArquivo(req, res, path.dirname(caminho), path.basename(caminho));

// Um arquivo para baixar (ZIP, foto limpa...), já na memória.
function responderBaixar(res, nome, dados, tipo = 'application/octet-stream') {
  res.writeHead(200, {
    'content-type': tipo,
    'content-length': dados.length,
    'content-disposition': `attachment; filename="${nome}"`,
  });
  res.end(dados);
}

const responderZip = (res, nome, buffer) => responderBaixar(res, nome, buffer, 'application/zip');

// "formatos=feed,stories" da URL vira lista.
function formatosDaUrl(url) {
  return (url.searchParams.get('formatos') ?? '').split(',').filter(Boolean);
}

module.exports = { TIPOS, JsonPronto, responder, lerBytes, lerCorpo, servirArquivo, servirCaminho, responderBaixar, responderZip, formatosDaUrl };
