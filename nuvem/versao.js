const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Os arquivos que o worker importa por caminho relativo ("./x" ou "../x"), em ordem, recursivo, cada um uma vez:
// eles vão empacotados junto com o worker, então mudar qualquer um deles também deixa a nuvem desatualizada.
function arquivosDoWorker(arquivo, vistos = []) {
  if (vistos.includes(arquivo)) return vistos;
  vistos.push(arquivo);
  const texto = fs.readFileSync(arquivo, 'utf8');
  const importacao = /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
  for (const m of texto.matchAll(importacao)) arquivosDoWorker(path.resolve(path.dirname(arquivo), m[1]), vistos);
  return vistos;
}

function marcaDoWorker(arquivo = path.join(__dirname, 'worker.mjs')) {
  const hash = crypto.createHash('sha256');
  for (const a of arquivosDoWorker(arquivo)) hash.update(fs.readFileSync(a, 'utf8').replace(/\r\n/g, '\n'));
  return hash.digest('hex');
}

module.exports = { marcaDoWorker };
