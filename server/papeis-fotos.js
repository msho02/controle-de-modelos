// Linha que o app escreve no fim do prompt enviado ao site da Pollo: diz, para cada foto, para que ela serve (só em inglês).
// A Pollo recebe as fotos como Image1, Image2…; a linha cita cada uma pelo nome do arquivo enviado ([@Foto-….jpg]).
// Sem o nome (ou nome vazio), usa o formato Image N@ImageN.
const ORDEM = ['roupa', 'corpo', 'rosto', 'continuidade']; // ordem fixa das frases, não a ordem das fotos

const FRASES = {
  roupa: (lista, plural) => `${lista} ${plural ? 'show' : 'shows'} her wearing this video's outfit: use ${plural ? 'them' : 'it'} for her build, body proportions, hair and how the outfit fits her; use only the person and the outfit, not the background or any text.`,
  corpo: (lista, plural) => `${lista} ${plural ? 'show' : 'shows'} her body shape and proportions (ignore ${plural ? 'their' : 'its'} clothing, shoes and jewelry).`,
  rosto: (lista, plural) => `${lista} ${plural ? 'show' : 'shows'} her face: facial features, skin tone and skin texture.`,
  continuidade: (lista, plural) => `${lista} ${plural ? 'are' : 'is'} the last frame of the previous part of this video: she is already wearing this part's outfit; keep exactly the same clothes, shoes and hair.`,
};

// "A", "A and B", "A, B and C"
function juntarEn(itens) {
  if (itens.length === 1) return itens[0];
  return `${itens.slice(0, -1).join(', ')} and ${itens[itens.length - 1]}`;
}

// Como a imagem n é citada: pelo nome do arquivo, se ele foi dado; senão, Image N@ImageN
function referencia(n, nomes) {
  const nome = Array.isArray(nomes) ? nomes[n - 1] : null;
  if (nome) return `[@${nome}]`;
  return `Image ${n}@Image${n}`;
}

// `papeis`: um papel por imagem, na ordem em que vão (Image1, Image2…). Devolve '' se a lista estiver vazia.
// `nomes` (opcional): o nome de cada arquivo enviado, na mesma ordem de `papeis`.
function linhaDasFotos(papeis, nomes) {
  const lista = Array.isArray(papeis) ? papeis : [];
  const en = [];
  for (const papel of ORDEM) {
    const numeros = [];
    lista.forEach((p, k) => { if (p === papel) numeros.push(k + 1); });
    if (!numeros.length) continue;
    en.push(FRASES[papel](juntarEn(numeros.map((n) => referencia(n, nomes))), numeros.length > 1));
  }
  if (!en.length) return '';
  return `Reference images: ${en.join(' ')}`;
}

module.exports = { linhaDasFotos };
