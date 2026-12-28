// Fontes do Concat (as que vêm em biblioteca/fontes-concat) e limpeza do U+FE0F nos títulos.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const FE0F = '️';

// Fontes da pasta que existem no disco, com o caminho absoluto de cada arquivo. Sem fontes.json ou estragado, nenhuma.
function lerFontesConcat(pasta) {
  let lista;
  try {
    lista = JSON.parse(fs.readFileSync(path.join(pasta, 'fontes.json'), 'utf8').replace(/^﻿/, ''));
  } catch {
    return [];
  }
  if (!Array.isArray(lista?.fontes)) return [];
  const fontes = [];
  for (const f of lista.fontes) {
    if (typeof f?.familia !== 'string' || typeof f?.arquivo !== 'string') continue;
    const caminho = path.resolve(pasta, f.arquivo);
    if (fs.existsSync(caminho)) fontes.push({ familia: f.familia, caminho });
  }
  return fontes;
}

// Quantos U+FE0F há antes da posição n (contando por code point, como o Concat conta os runs).
const contaFE0FAte = (cps, n) => cps.slice(0, n).filter((c) => c === FE0F).length;

// Tira o U+FE0F de um título (texto, runs e nome) e ajusta os runs para continuarem no mesmo lugar.
function limparTitulo(obj) {
  const cps = Array.from(obj.text.content);
  obj.text.content = cps.filter((c) => c !== FE0F).join('');
  if (Array.isArray(obj.text.runs)) {
    obj.text.runs = obj.text.runs
      .map((r) => ({ ...r, start: r.start - contaFE0FAte(cps, r.start), end: r.end - contaFE0FAte(cps, r.end) }))
      // Run que era só o emoji sobra vazio: sai.
      .filter((r) => r.end > r.start);
  }
  if (typeof obj.name === 'string') obj.name = obj.name.replace(/️/g, '');
}

// Percorre o concat.json inteiro: todo objeto com text.content string é um título.
function limparNo(no) {
  if (Array.isArray(no)) {
    for (const item of no) limparNo(item);
  } else if (no && typeof no === 'object') {
    if (typeof no.text?.content === 'string') limparTitulo(no);
    for (const v of Object.values(no)) if (v && typeof v === 'object') limparNo(v);
  }
}

// Tira o U+FE0F dos títulos do projeto (o Concat desenha alguns emojis com o do Windows em vez do de iPhone).
// Só regrava se algo mudou. Devolve true se gravou; sem concat.json ou estragado, false.
async function tirarFE0F(pastaProjeto) {
  const arquivo = path.join(pastaProjeto, 'concat.json');
  let j;
  try {
    j = JSON.parse((await fsp.readFile(arquivo, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return false;
  }
  const antes = JSON.stringify(j);
  limparNo(j);
  if (JSON.stringify(j) === antes) return false;
  // Grava num arquivo temporário e troca: o Concat nunca lê um concat.json pela metade.
  const temp = `${arquivo}.${process.pid}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(j, null, 2));
  await fsp.rename(temp, arquivo);
  return true;
}

module.exports = { lerFontesConcat, tirarFE0F };
