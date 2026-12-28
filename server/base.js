// Auxiliares comuns do servidor: erro com status, datas locais, leitura/gravação de JSON e corpo multipart.
const fs = require('node:fs');

const erro = (mensagem, status = 400) => Object.assign(new Error(mensagem), { status });

// Detecção de PNG pela assinatura (os 8 primeiros bytes). Serve para conferir o que o Codex devolve e as fotos enviadas.
const ASSINATURA_PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const ehPng = (dados) => Buffer.isBuffer(dados) && dados.length >= 8 && dados.subarray(0, 8).equals(ASSINATURA_PNG);

// Chave de uma mídia da biblioteca: 'taskId/nome do arquivo'. Quem acha a mídia por ela é server/capturas.js.
const chaveDe = (c, a) => `${c.taskId}/${a.nome}`;

const p2 = (n) => String(n).padStart(2, '0');
// Data local AAAA-MM-DD (não UTC).
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

// Lê um JSON; se não existir, devolve o padrão. Se estiver estragado, guarda uma cópia ao lado
// (nunca apaga o arquivo do usuário) e começa do padrão.
function lerJson(arquivo, padrao) {
  if (!fs.existsSync(arquivo)) return padrao;
  try {
    return JSON.parse(fs.readFileSync(arquivo, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    const d = new Date();
    const carimbo = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    const copia = `${arquivo}.estragado-${carimbo}`;
    fs.renameSync(arquivo, copia);
    console.warn(`Arquivo estragado: ${arquivo}. Guardei uma cópia em ${copia} e comecei do zero.`);
    return padrao;
  }
}

// Grava por um arquivo temporário e renomeia, para nunca ficar pela metade.
function gravarJson(arquivo, dados) {
  const tmp = `${arquivo}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(dados, null, 2));
  // No Windows o antivírus ou o indexador às vezes segura o arquivo por instantes: tenta de novo antes de desistir.
  for (let tentativa = 1; ; tentativa++) {
    try {
      fs.renameSync(tmp, arquivo);
      return;
    } catch (e) {
      if ((e.code !== 'EPERM' && e.code !== 'EBUSY') || tentativa >= 5) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

// Corpo multipart/form-data montado à mão, para mandar arquivos ao Telegram. O FormData troca cada quebra de
// linha do texto por \r\n, o que desloca a posição dos links (o Telegram conta as posições no texto que recebe).
// campos: objeto (o que não é texto vira JSON; vazio e nulo ficam de fora). arquivos: [{ campo, nome, dados }].
// Devolve { corpo, tipo } no formato que o cliente do Telegram (nuvem/comum.js) manda como está.
function montarMultipart(campos, arquivos = []) {
  const limite = `----controle${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const partes = [];
  for (const [k, v] of Object.entries(campos)) {
    if (v === undefined || v === null || v === '') continue;
    const valor = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
    partes.push(Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n`, 'utf8'), Buffer.from(valor, 'utf8'), Buffer.from('\r\n'));
  }
  for (const { campo, nome, dados } of arquivos) {
    partes.push(Buffer.from(`--${limite}\r\nContent-Disposition: form-data; name="${campo}"; filename="${String(nome).replace(/["\r\n]/g, '_')}"\r\nContent-Type: application/octet-stream\r\n\r\n`, 'utf8'), dados, Buffer.from('\r\n'));
  }
  partes.push(Buffer.from(`--${limite}--\r\n`));
  return { corpo: Buffer.concat(partes), tipo: `multipart/form-data; boundary=${limite}` };
}

module.exports = { erro, ehPng, chaveDe, p2, ymd, lerJson, gravarJson, montarMultipart };
