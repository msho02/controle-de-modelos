// Modelador da semana das prévias: sorteia o humor de cada dia, monta o pedido em inglês para a IA (Claude ou Codex)
// escrever uma legendinha por mídia e algumas enquetes, e lê a resposta (JSON) já limpa. Quem decide os dias e as
// vagas é previas-estrelas.js; aqui só moram o texto, os bancos e a conversa com a IA.
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { erro } = require('./base');
const ffmpeg = require('./ffmpeg');

// O jeito de cada dia (o `jeito` vai no pedido, em inglês).
const HUMORES = [
  { id: 'namorada', nome: 'Namorada', emoji: '🥰', jeito: 'girlfriend vibe: good morning, miss you, thinking about you' },
  { id: 'romantica', nome: 'Romântica', emoji: '💌', jeito: 'sweet and dreamy, soft words, a little sentimental' },
  { id: 'carente', nome: 'Carente', emoji: '🥺', jeito: 'clingy and needy, wants attention and cuddles' },
  { id: 'provocadora', nome: 'Provocadora', emoji: '🫣', jeito: 'teases, shows a little and stops right there' },
  { id: 'safada', nome: 'Safada', emoji: '😈', jeito: 'naughty hints, bold and playful, still clean' },
  { id: 'debochada', nome: 'Debochada', emoji: '😏', jeito: 'cheeky and a bit cocky, jokes around' },
  { id: 'timida', nome: 'Tímida', emoji: '🙈', jeito: 'shy, blushing, almost did not post it' },
  { id: 'preguicosa', nome: 'Preguiçosa', emoji: '☁️', jeito: 'lazy cozy day in bed, slow and soft' },
];

// A enquete de "de onde você é" é fixa (a IA não escreve).
const ENQUETE_PAIS = {
  pergunta: 'where are you from? 🌍',
  opcoes: ['🇺🇸 USA', '🇬🇧 UK', '🇨🇦 Canada', '🇦🇺 Australia', '🇩🇪 Germany', '🇫🇷 France', '🇮🇹 Italy', '🇪🇸 Spain', '🇧🇷 Brazil', '🌎 somewhere else'],
};

// Bancos de reserva (sem IA, ou quando a IA não devolve uma enquete). Tudo limpo, nada explícito.
const ENQUETES_PADRAO = {
  boba: [
    { pergunta: 'coffee or tea? ☕', opcoes: ['coffee', 'tea', 'just you 🙈'] },
    { pergunta: 'morning or night person?', opcoes: ['morning ☀️', 'night 🌙', 'depends on the day'] },
    { pergunta: 'beach or pool? 🌊', opcoes: ['beach', 'pool', 'both'] },
    { pergunta: 'pizza or sushi?', opcoes: ['pizza 🍕', 'sushi 🍣', 'both'] },
    { pergunta: 'cats or dogs? 🐶', opcoes: ['cats 🐱', 'dogs 🐶', 'both'] },
    { pergunta: 'texting or voice notes?', opcoes: ['texting', 'voice notes', 'both'] },
  ],
  safada: [
    { pergunta: 'what should i wear next? 👀', opcoes: ['something cute 🎀', 'something tiny 😇', 'surprise me'] },
    { pergunta: 'first date with me?', opcoes: ['dinner 🍝', 'movie night 🎬', 'straight to cuddles 🙈'] },
    { pergunta: 'would you spoil me? 🥺', opcoes: ['yes, always', 'only if i am good', 'maybe 😌'] },
    { pergunta: 'what do you look at first?', opcoes: ['my eyes', 'my smile', 'not telling 🙈'] },
    { pergunta: 'good girl or bad girl today? 😇', opcoes: ['good girl 😇', 'bad girl 😈', 'a little of both'] },
    { pergunta: 'should i post more tonight?', opcoes: ['yes please 🥺', 'maybe 👀', 'let me sleep ☁️'] },
  ],
};

const MAX_IMAGENS = 12;
const LADO_IMAGEM = 768;

// Um humor por data, sem repetir enquanto houver (8 humores). Devolve a lista de humores na ordem das datas.
function sortearHumores(datas, sorteio = Math.random) {
  let sobra = [];
  return datas.map(() => {
    if (!sobra.length) sobra = [...HUMORES];
    return sobra.splice(Math.min(sobra.length - 1, Math.floor(sorteio() * sobra.length)), 1)[0];
  });
}

// O pedido, em inglês. dias: [{ data, humor, itens: [{ ref, tipo, paga, imagem }], enquete: null | { ref, tipo } }].
function pedido({ nome, dias }) {
  const blocos = dias.map((d) => [
    `${d.data} · mood: ${d.humor.jeito}`,
    ...d.itens.map((i) => `  ${i.ref} ${i.tipo === 'video' ? 'video' : 'photo'}${i.paga ? ', PAID' : ''}${i.imagem ? ` (image ${i.imagem})` : ', no image'}`),
    ...(d.enquete ? [`  ${d.enquete.ref} poll, ${d.enquete.tipo === 'safada' ? 'FLIRTY' : 'SILLY'}`] : []),
  ].join('\n')).join('\n');
  return `You write the captions for one week of posts on ${nome}'s Telegram preview channel. The audience is English-speaking men. She is flirty, but this channel is soft: cute, clean, teasing. Never explicit.

Voice
- Native, casual English, the way a girl in her twenties texts. Lowercase start, almost no punctuation, no period at the end.
- Tiny: 2 to 7 words. A few can be one word plus an emoji.
- At most one emoji per caption, and about a third with none. Soft ones only (🤍 🙈 🥺 ☁️ 🎀 😇 🫶 😌 ✨ 👀).
- Suggestive is fine, explicit is not: no body-part words, no sex words, nothing a strict moderator would flag.
- No hashtags, no dashes, no quotation marks. No ad talk (link in bio, don't miss, exclusive content, check out, new post). No promises of meeting, calling or chatting. Nothing about age or looking young.
- Never the same caption twice, never the same first word twice in a row.
- When an image is attached for the item, hook on one small real detail of it (the light, the outfit, the mood). When there is no image, write about her mood and never invent a place or an outfit.
- Items marked PAID are locked behind Telegram Stars. Write a short tease that makes him curious to unlock it, without saying what is in it and without the words pay, buy, price, unlock fee or stars.

Polls
- Question under 60 characters, lowercase, at most one emoji. 2 to 4 options, each under 30 characters, emojis allowed.
- SILLY: a light everyday question. FLIRTY: a little naughtier, still clean.

The week (keep each day's mood, softly)
${blocos}

Reply with JSON only, no other text:
{"legendas":[{"ref":"M1","texto":"..."}],"enquetes":[{"ref":"E1","pergunta":"...","opcoes":["...","..."]}]}`;
}

// O formato da resposta, para o --output-schema do Codex.
const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['legendas', 'enquetes'],
  properties: {
    legendas: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['ref', 'texto'], properties: { ref: { type: 'string' }, texto: { type: 'string' } } },
    },
    enquetes: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['ref', 'pergunta', 'opcoes'],
        properties: { ref: { type: 'string' }, pergunta: { type: 'string' }, opcoes: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
};

// Texto da IA já limpo: sem hashtag, sem travessão, sem aspas nas pontas nem ponto final, no tamanho máximo.
function limpar(texto, max) {
  return String(texto ?? '')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/[—–]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()
    .replace(/\.+$/, '')
    .trim()
    .slice(0, max);
}

const FALHA_FORMATO = 'A IA não devolveu a semana no formato certo. Tente de novo ou troque de IA.';

// Acha o JSON na resposta (bloco ```json ou do primeiro { ao último }) e devolve { legendas: {ref: texto}, enquetes: {ref: {pergunta, opcoes}} }.
function ler(texto) {
  const bruto = String(texto ?? '');
  const candidatos = [];
  const bloco = bruto.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (bloco) candidatos.push(bloco[1]);
  const ini = bruto.indexOf('{');
  const fim = bruto.lastIndexOf('}');
  if (ini >= 0 && fim > ini) candidatos.push(bruto.slice(ini, fim + 1));
  let dados = null;
  for (const c of candidatos) {
    try {
      const j = JSON.parse(c);
      if (j && typeof j === 'object' && !Array.isArray(j)) { dados = j; break; }
    } catch { /* tenta o próximo */ }
  }
  if (!dados) throw erro(FALHA_FORMATO, 502);
  const legendas = {};
  for (const l of Array.isArray(dados.legendas) ? dados.legendas : []) {
    const ref = typeof l?.ref === 'string' ? l.ref.trim() : '';
    const t = limpar(l?.texto, 120);
    if (ref && t) legendas[ref] = t;
  }
  const enquetes = {};
  for (const e of Array.isArray(dados.enquetes) ? dados.enquetes : []) {
    const ref = typeof e?.ref === 'string' ? e.ref.trim() : '';
    const pergunta = limpar(e?.pergunta, 300);
    const opcoes = (Array.isArray(e?.opcoes) ? e.opcoes : []).map((o) => limpar(o, 100)).filter(Boolean);
    if (ref && pergunta && opcoes.length >= 2 && opcoes.length <= 10) enquetes[ref] = { pergunta, opcoes };
  }
  return { legendas, enquetes };
}

// Prepara a imagem que vai para a IA: foto em JPEG de lado maior 768; vídeo, um quadro do meio. Falha = quem chamou segue sem imagem.
async function imagemPadrao(origem, tipo, destino) {
  if (tipo !== 'video') {
    await fsp.writeFile(destino, await ffmpeg.quadroJpeg(origem, { lado: LADO_IMAGEM }));
    return;
  }
  const meio = (await ffmpeg.duracao(origem)) / 2;
  const filtro = `scale='min(${LADO_IMAGEM},iw)':'min(${LADO_IMAGEM},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  await ffmpeg.gravar(['-loglevel', 'error', '-y', '-ss', String(meio), '-i', origem, '-frames:v', '1', '-vf', filtro, destino], destino, { prazo: 60000 });
}

// O escritor: escrever({ motor: 'claude' | 'codex', nome, dias, imagens }).
// `imagens` é { ref: caminho da mídia original } (só das normais; a paga nunca vai). `imagemDe(origem, tipo, destino)` prepara o arquivo
// (trocável nos testes). A IA recebe no máximo 12 imagens; se a chamada com imagens falhar, tenta uma vez sem elas.
function criarEscritor({ claude, codex, imagemDe = imagemPadrao }) {
  async function escrever({ motor, nome, dias, imagens = {} }) {
    const ia = motor === 'codex' ? codex : motor === 'claude' ? claude : null;
    if (!ia) throw erro('Escolha Claude ou Codex para escrever a semana.', 400);
    const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'semana-previas-'));
    try {
      const arquivos = [];
      const comImagem = dias.map((d) => ({
        ...d,
        itens: d.itens.map((i) => ({ ...i, imagem: null })),
      }));
      for (const d of comImagem) {
        for (const i of d.itens) {
          if (i.paga || !imagens[i.ref] || arquivos.length >= MAX_IMAGENS) continue;
          const destino = path.join(pasta, `m-${arquivos.length + 1}.jpg`);
          try {
            await imagemDe(imagens[i.ref], i.tipo, destino);
            arquivos.push(destino);
            i.imagem = arquivos.length;
          } catch { /* sem imagem para este item */ }
        }
      }
      const chamar = (lista, diasDoPedido) => {
        const texto = pedido({ nome, dias: diasDoPedido });
        return motor === 'codex' ? ia.exec({ imagens: lista, pedido: texto, esquema: ESQUEMA, esforco: 'low' }) : ia.exec({ imagens: lista, pedido: texto });
      };
      let resposta;
      try {
        resposta = await chamar(arquivos, comImagem);
      } catch (e) {
        if (!arquivos.length) throw e;
        resposta = await chamar([], dias.map((d) => ({ ...d, itens: d.itens.map((i) => ({ ...i, imagem: null })) })));
      }
      return ler(resposta);
    } finally {
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  }
  return { escrever };
}

// Escritor de mentira (testes e app de teste): legendas fixas e enquetes do banco, depois de uma pequena espera.
function escritorFalso({ atraso = 1500 } = {}) {
  const frases = ['hi 🤍', 'missed you', 'lazy morning ☁️', 'feeling cute', 'just for you 🙈', 'soft day', 'come say hi', 'cozy mood 🎀'];
  let n = 0;
  return {
    async escrever({ dias }) {
      if (atraso) await new Promise((r) => setTimeout(r, atraso));
      const legendas = {};
      const enquetes = {};
      for (const d of dias) {
        for (const i of d.itens) legendas[i.ref] = frases[n++ % frases.length];
        if (d.enquete) enquetes[d.enquete.ref] = ENQUETES_PADRAO[d.enquete.tipo === 'safada' ? 'safada' : 'boba'][n++ % 6];
      }
      return { legendas, enquetes };
    },
  };
}

module.exports = { HUMORES, ENQUETE_PAIS, ENQUETES_PADRAO, ESQUEMA, sortearHumores, pedido, ler, criarEscritor, escritorFalso, MAX_IMAGENS };
