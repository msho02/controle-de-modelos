// Cenário fixo: uma foto de um lugar real (ex.: academia) vira o fundo, e a modelo entra nele com o Sheet dela como
// identidade. Dois passos: 1) limpar, que tira a pessoa e as figurinhas da foto do lugar (vira um original novo);
// 2) gerar, que põe a modelo nesse fundo pelo Seedream, com a roupa e a pose vindas do texto.
const { randomUUID } = require('node:crypto');
const { erro } = require('./base');
const { extensaoDaFoto, formatoDaFoto, rotuloImagens, fraseDoCabelo, LUZ_LUGAR } = require('./pollo-imagem');
const { DESTINOS, ehFoto } = require('./public/destinos');

// Mesma frase que o RealSnap usa quando a modelo não tem Sheet.
const MSG_SEM_IDENTIDADE = 'Esta modelo ainda não tem o Sheet. Solte o Sheet em Ajustes da modelo, na tela do RealSnap.';
const MAX_PROMPT = 4000;
// Destinos de foto (os que não são vídeo). O padrão é o Stories.
const DESTINOS_FOTO = DESTINOS.filter((d) => !d.video).map((d) => d.id);

// Prompt fixo da limpeza: a mesma câmera e o mesmo lugar, sem a pessoa e sem o que está por cima da foto.
const PROMPT_LIMPAR = 'Edit Image 1. Remove the woman taking the mirror selfie and the phone in her hand completely, and remove every text overlay, sticker, caption, location tag and time stamp placed on top of the photo. Fill those areas with the place exactly as it continues behind them: the same machines, floor, walls, mirror frame, ceiling lights, signs, colours and lighting. Keep everything else in Image 1 identical: the same camera position, angle, framing and lens. The result is the same mirror view of the empty place, a real unedited phone photo.';

// Começo do prompt da geração: a foto do lugar é a Image 1 (fica como está) e a identidade vem depois.
// `n` é quantas imagens de identidade vão junto (o Sheet, hoje uma só). A frase da luz diz que ela pega a luz do lugar, não a do Sheet.
const prefixoGerar = (n) => {
  const rotulo = rotuloImagens(2, n);
  return `ROLE & REFERENCES: A single continuous candid smartphone photograph. Image 1 is the real place: keep its walls, floor, machines, mirror, ceiling lights, signs, colours, lighting and camera view exactly as they are. The woman is the one shown in ${rotulo}, a multi-view identity reference. Take only her face, facial proportions, skin tone and hair from ${rotulo}; her body shape follows the description below.${LUZ_LUGAR} ${fraseDoCabelo('')}`;
};

// originais: o cadastro de originais (obter, caminho, adicionar). realsnap: caminhosIdentidade(modeloId), o Sheet da modelo.
// gerarImagem({ imagens, prompt, formato, resolucao, nome }) devolve { dados }. registrarFoto: a captura que põe a foto no Revisar.
function criarCenaFixa({ originais, realsnap, gerarImagem, registrarFoto }) {
  // Tira a pessoa e as figurinhas da foto do lugar. A foto nova entra como original (tipo referência) e é o cenário.
  async function limpar({ originalId } = {}) {
    const lugar = originais.obter(originalId);
    if (!lugar) throw erro('Foto do lugar não encontrada.', 404);
    if (!ehFoto(lugar.arquivo)) throw erro('Escolha uma foto do lugar (png, jpg ou webp), não um vídeo.');
    const caminho = originais.caminho(lugar);
    const { dados } = await gerarImagem({ imagens: [caminho], prompt: PROMPT_LIMPAR, formato: await formatoDaFoto(caminho),
      resolucao: '1K', nome: 'Cenário limpo' });
    const semExtensao = String(lugar.nome).replace(/\.[^.]+$/, '');
    return originais.adicionar({ nome: 'cena-limpa-' + semExtensao + '.' + extensaoDaFoto(dados), tipo: 'referencia', dados });
  }

  // A modelo no cenário: [foto do lugar, ...Sheet]. A foto sai no formato do lugar e vai para o destino pedido.
  async function gerar({ modeloId, cenaId, prompt, destino = 'stories' } = {}) {
    const identidade = await realsnap.caminhosIdentidade(modeloId);
    if (!identidade.length) throw erro(MSG_SEM_IDENTIDADE);
    const cena = originais.obter(cenaId);
    if (!cena || !ehFoto(cena.arquivo)) throw erro('Cenário não encontrado.', 404);
    if (typeof prompt !== 'string' || !prompt.trim()) throw erro('Escreva a roupa e a pose da foto.');
    if (prompt.trim().length > MAX_PROMPT) throw erro(`O texto pode ter no máximo ${MAX_PROMPT} caracteres.`);
    if (!DESTINOS_FOTO.includes(destino)) throw erro('Escolha um destino de foto: Feed, Stories, Prévias Telegram ou Sheets.');
    const caminho = originais.caminho(cena);
    const promptFinal = prefixoGerar(identidade.length) + '\n\n' + prompt.trim();
    const { dados } = await gerarImagem({ imagens: [caminho, ...identidade], prompt: promptFinal, formato: await formatoDaFoto(caminho),
      resolucao: '1K', nome: 'Cenário fixo ' + cena.nome });
    return registrarFoto({ nome: 'cena-' + randomUUID().slice(0, 8) + '.' + extensaoDaFoto(dados), dados, prompt: promptFinal,
      origem: 'Cenário fixo · ' + cena.nome, referenciaId: cena.id, modeloId, formatos: [destino], grupo: null });
  }

  return { limpar, gerar };
}

module.exports = { criarCenaFixa, PROMPT_LIMPAR, MSG_SEM_IDENTIDADE, prefixoGerar };
