const { lerArquivosDoZip, criarZip, LIMITE_ZIP } = require('./zip');

const { EXT_FOTO } = require('./public/destinos');
const MAX_ENVIO = 29 * 1024 * 1024;
const MAX_POR_TAREFA = 12;
const { GATILHO_PADRAO, LEITURA } = require('./public/workflow-comum');
const { erro } = require('./base');

function separarFotos(zip) {
  const fotos = lerArquivosDoZip(zip, (base, nome) => EXT_FOTO.test(base) &&
    nome.split('/').every((parte) => parte && parte !== '__MACOSX' && !parte.startsWith('.')),
  MAX_ENVIO - 256, { preservarOrdem: true, maxTotal: LIMITE_ZIP });
  if (!fotos.length) throw erro('O ZIP precisa ter pelo menos uma foto JPG, PNG ou WEBP');
  const partes = [];
  let parte = [];
  let tamanho = 22;
  for (const [i, foto] of fotos.entries()) {
    if (!foto.dados.length) throw erro('Uma das fotos do ZIP está vazia');
    const nome = String(i + 1).padStart(8, '0') + foto.origem.match(EXT_FOTO)[0].toLowerCase();
    const peso = foto.dados.length + 76 + 2 * nome.length;
    if (parte.length >= MAX_POR_TAREFA || tamanho + peso > MAX_ENVIO) {
      partes.push(parte);
      parte = [];
      tamanho = 22;
    }
    parte.push({ ...foto, nome, indice: i + 1 });
    tamanho += peso;
  }
  partes.push(parte);
  return partes;
}

// O RunningHub devolve só os textos do Qwen, na ordem das fotos do ZIP, separados por um marcador
// (nó 110). O app limpa cada texto com as mesmas regras do nó Python do RealSnap e liga cada um à sua foto.
const ABERTURAS = ['An amateur ', 'A casual amateur phone snapshot '];
const FINAIS_PADRAO = [
  'Unedited phone camera look: slightly uneven exposure, a few blown-out highlights, the background mostly in focus and faint digital grain in the shadows.',
  'Unedited phone camera look: a slight color cast from the indoor light, slightly blown highlights on pale surfaces and visible digital grain in the darker corners.',
  'Unedited phone night-mode look: a little soft, lifted muddy shadows, mixed artificial light and grainy digital noise in the dark areas.',
  'Unedited phone photo lit by harsh direct on-camera flash: flat frontal light, glare on nearby glossy surfaces, a hard shadow just behind her and the background falling off into darkness.',
  'Unedited phone photo against a bright window: the window partly blown out, her slightly underexposed, a soft rim of light along her edges and faint grain in the shadows.',
];
const MAKEUP = /\b([Ss])he (?:wears|has) (light natural makeup, softly defined brows, a thin line of mascara, a touch of blush and a tinted lip)\b/g;
const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Os finais aceitos vêm da própria regra do workflow (nó 122); sem eles, os de hoje.
function finaisDaRegra(regra) {
  const achados = [...String(regra ?? '').matchAll(/"(Unedited phone[^"]+)"/g)].map((m) => m[1].trim());
  return achados.length ? [...new Set(achados)] : FINAIS_PADRAO;
}

function limparLegenda(bruto, gatilho, finais = FINAIS_PADRAO) {
  let raw = String(bruto ?? '').trim();
  raw = raw.replace(/^\s*(?:Propor[çc][ãa]o|Aviso)\s*:[^\r\n]*/gim, '');
  raw = raw.replace(/```(?:text)?/g, '');
  raw = raw.replace(/^\s*(?:\*\*)?PROMPT(?:\*\*)?\s*:\s*/gim, '\n\n');
  // Junta as linhas de cada parágrafo e tira aspas que o Qwen às vezes põe em volta do texto.
  const blocos = raw.split(/\n\s*\n/).map((b) => b.split(/\s+/).filter(Boolean).join(' ')
    .replace(/^["“”']+|["“”']+$/g, '').trim()).filter(Boolean);
  const comecaCerto = (b) => ABERTURAS.some((a) => b.startsWith(a));
  const legendas = blocos.filter((b) => comecaCerto(b) && b.includes(gatilho));
  let texto = (legendas.at(-1) ?? blocos.at(-1) ?? '').replace(MAKEUP, '$1he appears with $2');
  if (/^Qwen\s*:/i.test(texto)) texto = '';
  // O Qwen às vezes tira a palavra-gatilho do texto fixo do modelo. Volta o texto do modelo como está na regra:
  // "An amateur [front-camera phone selfie / phone photo] of 369j77 straight from the camera roll, framed from the shoulders up"
  // e "The frame shows 369j77 from ...".
  const contar = () => (texto.match(new RegExp('(?<![\\w-])' + escaparRegex(gatilho) + '(?![\\w-])', 'g')) ?? []).length;
  if (texto && !contar()) {
    texto = texto.replace(/^(An amateur (?:front-camera phone selfie|phone photo)) (straight from the camera roll, framed from the shoulders up)/,
      (_, a, b) => `${a} of ${gatilho} ${b}`);
    if (!contar()) texto = texto.replace(/\bThe frame shows her from\b/, () => `The frame shows ${gatilho} from`);
  }
  const valida = comecaCerto(texto) && contar() === 1 && texto.split('Unedited phone').length === 2 &&
    finais.some((f) => texto.endsWith(f)) && texto.split(' ').length <= 330 && texto.length <= 5000;
  return { legenda: texto.slice(0, 5000), revisar: !valida };
}

// Dois formatos de texto aceitos. Atual: a lista crua do nó 110 no nó 125 (um texto por foto, separados por
// LEITURA.SEPARADOR). Antigo (nó Python 111, que o RunningHub tirou): o nome de cada foto numa linha e o prompt dela
// embaixo (00000001.jpg, prompt, linha em branco, 00000002.jpg, prompt...). "_REVISAR_" antes do nome é a marca do
// workflow; quem decide é a conferência do app (as mesmas regras do nó 111, com o conserto do gatilho acima).
const NOME_FOTO = /^\s*(_REVISAR_)?(\d{8})(?:\.[a-z0-9]+)*\s*$/i;

function lerLegendas(fotos, resposta, { gatilho = GATILHO_PADRAO, regra, tentativa } = {}) {
  const finais = finaisDaRegra(regra);
  let texto = String(resposta ?? '');
  // A marca da leitura confere que o texto é desta leitura (ela fica num parágrafo à parte; é tirada do texto logo abaixo).
  const marcas = [...texto.matchAll(/<<<LEITURA ([\w-]+)>>>/g)].map((m) => m[1]);
  if (tentativa && marcas.some((m) => m !== tentativa)) throw erro('O texto recebido é de outra leitura', 409);
  texto = texto.replace(/<<<LEITURA [\w-]+>>>/g, '');
  // Formato antigo: lista JSON com "00000001.txt\nprompt" em cada item.
  if (texto.trimStart().startsWith('[')) {
    try { texto = JSON.parse(texto).map(String).join('\n\n'); } catch { throw erro('O RunningHub não retornou uma lista de legendas'); }
  }
  const esperadas = new Map(fotos.map((f) => [f.nome.replace(EXT_FOTO, ''), f]));
  const achados = new Map();
  let atual = null;
  for (const linha of texto.split(/\r?\n/)) {
    const m = linha.match(NOME_FOTO);
    if (m && esperadas.has(m[2])) {
      if (achados.has(m[2])) throw erro('O RunningHub devolveu duas legendas para a mesma foto');
      atual = [];
      achados.set(m[2], atual);
    } else if (atual) {
      atual.push(linha);
    }
  }
  if (!achados.size) {
    // Formato atual: a lista crua do nó 110, um texto do Qwen por foto, na ordem das fotos, separados pelo marcador.
    // A escolha do parágrafo e a troca do "she wears makeup" (que o nó Python 111 fazia) estão em limparLegenda.
    const pedacos = texto.split(LEITURA.SEPARADOR);
    if (pedacos.length !== fotos.length) throw erro('O RunningHub devolveu um número de legendas diferente do número de fotos');
    return fotos.map((f, i) => ({ ...f, ...limparLegenda(pedacos[i], gatilho, finais) }));
  }
  return fotos.map((f) => {
    const linhas = achados.get(f.nome.replace(EXT_FOTO, ''));
    if (!linhas) return { ...f, legenda: '', revisar: true };
    return { ...f, ...limparLegenda(linhas.join('\n'), gatilho, finais) };
  });
}

// Leitura para o Seedream (regra RealSnap_Qwen_Seedream_regra.md): cada pedaço vem com o bloco READ e um parágrafo único
// com quatro blocos (o nó do Qwen só devolve o último parágrafo, por isso sem linhas em branco); o formato antigo de cinco
// parágrafos continua lendo. O READ vira o `resumo`; o prompt é normalizado (um parágrafo por bloco) e o CONSTRAINTS é sempre o texto fixo.
// Foto pulada (sem prompt e sem leitura de novo): só READ com AGE diferente de adult (mesmo que o Qwen tenha escrito o
// prompt), ou pedaço só com SKIP (formato antigo). NUDITY é só etiqueta: nudez é legendada. Prompt sem AGE/NUDITY no READ vai para revisar.
const TITULOS_SEEDREAM = ['SUBJECT & POSE', 'OUTFIT', 'SCENE & LIGHT', 'CAMERA & TEXTURE', 'CONSTRAINTS'];
const CONSTRAINTS_FIXO = 'Single continuous photograph. Natural human anatomy with realistic proportions: each arm, hand and leg is complete and connected to her body, including the parts that continue behind her or past the edge of the frame. No beauty filters, no artificial skin smoothing, no cinematic color grading, no professional studio lighting, no artificial bokeh, no watermarks, no usernames.';
// Mesma troca do RealSnap (realsnap-sheet.js): o gatilho da LoRA não serve no Seedream.
const gatilhoParaMulher = (texto) => texto.replace(/369j77's/g, "the woman's").replace(/369j77/g, 'the woman');

// O Qwen às vezes preenche o READ certo e escreve o prompt errado. Duas contradições conhecidas são corrigidas aqui, pelo READ:
// de costas não há barriga à mostra (é a lombar) e, no espelho, o celular que cobre o rosto está na altura do rosto.
function corrigirPeloRead(prompt, textoRead) {
  const linha = (chave) => {
    const m = new RegExp(`^[ \\t]*${chave}[ \\t]*:[ \\t]*([^\\r\\n]*)`, 'im').exec(String(textoRead ?? ''));
    return m ? m[1].trim().replace(/\.+$/, '').trim().toLowerCase() : null;
  };
  let texto = String(prompt ?? '');
  const giro = linha('TURN');
  if (giro !== null && (giro.includes('turned away') || giro.includes('back to the camera'))) {
    texto = texto.replace(/bare waist and bare stomach show between the two pieces/gi, 'bare lower back shows between the two pieces');
  }
  const celular = linha('PHONE');
  if (linha('CAPTURE') === 'mirror' && celular !== null && celular.includes('her face')) {
    texto = texto.replace(/holds the phone at chest height/gi, 'holds the phone at face height')
      .replace(/The phone is at chest height,/g, 'The phone is at her eye level,');
  }
  return texto;
}

function lerPromptSeedream(pedaco) {
  const textoCru = String(pedaco ?? '').trim(); // `bruto` no resultado: o pedaço como veio
  let bruto = String(pedaco ?? '').replace(/```[^\n`]*/g, '').replace(/^\s*(?:Propor[çc][ãa]o|Aviso)\s*:[^\r\n]*/gim, '').trim();
  if (/^skip$/i.test(bruto.replace(/\s+/g, ''))) return { prompt: '', resumo: '', pulada: true, revisar: false, bruto: textoCru, motivos: [] };
  const inicio = bruto.search(/(?<![A-Za-z])SUBJECT & POSE:/);
  // Idade e nudez vêm como duas linhas do READ (o texto antes de SUBJECT & POSE:); o app pula só por AGE, NUDITY é etiqueta.
  const textoRead = (inicio < 0 ? bruto : bruto.slice(0, inicio)).trim();
  const linhaRead = (chave) => {
    const m = new RegExp(`^[ \\t]*${chave}[ \\t]*:[ \\t]*([^\\r\\n]*)`, 'im').exec(textoRead);
    return m ? m[1].trim().replace(/\.+$/, '').trim() : null;
  };
  const idade = linhaRead('AGE');
  const nudez = linhaRead('NUDITY');
  if (idade !== null && idade.toLowerCase() !== 'adult') return { prompt: '', resumo: textoRead, pulada: true, revisar: false, bruto: textoCru, motivos: [`READ marcou a idade: ${idade}`] };
  if (inicio < 0) return { prompt: '', resumo: bruto, pulada: false, revisar: true, bruto: textoCru, motivos: ['sem "SUBJECT & POSE:"'] };
  const resumo = textoRead;
  bruto = bruto.slice(inicio);
  const marcas = [...bruto.matchAll(/(?<![A-Za-z])(SUBJECT & POSE|OUTFIT|SCENE & LIGHT|CAMERA & TEXTURE|CONSTRAINTS):/g)]
    .map((m) => ({ titulo: m[1], de: m.index, corpo: m.index + m[0].length }));
  const blocos = new Map();
  let ordemCerta = true;
  let repetido = false;
  marcas.forEach((m, i) => {
    if (m.titulo === 'CONSTRAINTS') {
      if (blocos.has('CONSTRAINTS')) return; // o que vem depois do primeiro CONSTRAINTS é descartado
      blocos.set('CONSTRAINTS', CONSTRAINTS_FIXO);
      return;
    }
    if (blocos.has('CONSTRAINTS')) return;
    if (blocos.has(m.titulo)) repetido = true;
    if (TITULOS_SEEDREAM.indexOf(m.titulo) < blocos.size) ordemCerta = false;
    const fim = marcas[i + 1]?.de ?? bruto.length;
    blocos.set(m.titulo, bruto.slice(m.corpo, fim).split(/\s+/).filter(Boolean).join(' '));
  });
  const prompt = gatilhoParaMulher(TITULOS_SEEDREAM
    .map((titulo) => `${titulo}: ${blocos.get(titulo) ?? (titulo === 'CONSTRAINTS' ? CONSTRAINTS_FIXO : '')}`.trim()).join('\n\n'));
  const mulher = (prompt.match(/\bthe woman\b/gi) ?? []).length;
  const palavras = prompt.split(/\s+/).filter(Boolean).length;
  const faltando = TITULOS_SEEDREAM.slice(0, 4).filter((t) => !blocos.get(t));
  const semCamera = !blocos.get('CAMERA & TEXTURE')?.includes('Unedited phone camera look');
  const readIncompleto = idade === null || nudez === null;
  const valido = !readIncompleto && !repetido && ordemCerta && !faltando.length && mulher === 1
    && !semCamera && palavras >= 60 && palavras <= 480 && prompt.length <= 6000;
  // Por que ficou para revisar, em português (para afinar a regra do leitor).
  const motivos = [];
  if (repetido) motivos.push('bloco repetido');
  if (!ordemCerta) motivos.push('blocos fora de ordem');
  for (const t of faltando) motivos.push(`bloco faltando: ${t}`);
  if (mulher !== 1) motivos.push(`"the woman" aparece ${mulher} vezes (o certo é 1)`);
  if (semCamera && !faltando.includes('CAMERA & TEXTURE')) motivos.push('CAMERA & TEXTURE sem "Unedited phone camera look"');
  if (palavras < 60 || palavras > 480) motivos.push(`${palavras} palavras (fora de 60 a 480)`);
  if (prompt.length > 6000) motivos.push(`${prompt.length} caracteres (mais de 6000)`);
  if (readIncompleto) motivos.push('READ sem AGE/NUDITY');
  return { prompt: corrigirPeloRead(prompt, textoRead), resumo, pulada: false, revisar: !valido, bruto: textoCru, motivos };
}

function lerPromptsSeedream(fotos, resposta, { tentativa } = {}) {
  let texto = String(resposta ?? '');
  const marcas = [...texto.matchAll(/<<<LEITURA ([\w-]+)>>>/g)].map((m) => m[1]);
  if (tentativa && marcas.some((m) => m !== tentativa)) throw erro('O texto recebido é de outra leitura', 409);
  texto = texto.replace(/<<<LEITURA [\w-]+>>>/g, '');
  if (texto.trimStart().startsWith('[')) {
    try { texto = JSON.parse(texto).map(String).join(LEITURA.SEPARADOR); } catch { throw erro('O RunningHub não retornou uma lista de prompts'); }
  }
  const pedacos = texto.split(LEITURA.SEPARADOR);
  if (pedacos.length !== fotos.length) throw erro('O RunningHub devolveu um número de prompts diferente do número de fotos');
  return fotos.map((f, i) => ({ ...f, ...lerPromptSeedream(pedacos[i]) }));
}

async function enviarZip(fotos, pegarChave) {
  const apiKey = pegarChave();
  const zip = criarZip(fotos);
  if (zip.length > MAX_ENVIO) throw erro('O lote de fotos passou do limite de envio');
  const corpo = new FormData();
  corpo.append('apiKey', apiKey);
  corpo.append('fileType', 'input');
  corpo.append('file', new Blob([zip], { type: 'application/zip' }), 'fotos.zip');
  let resposta;
  let dados;
  try {
    resposta = await fetch('https://www.runninghub.ai/task/openapi/upload', {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: corpo,
      signal: AbortSignal.timeout(100000),
    });
    dados = await resposta.json();
  } catch {
    throw erro('Não consegui enviar o ZIP ao RunningHub', 502);
  }
  const codigo = dados?.data?.fileName;
  if (!resposta.ok || dados?.code !== 0 || !/^[a-f0-9]{64}$/i.test(codigo ?? '')) {
    throw erro('O RunningHub recusou o ZIP. Confira a chave e a conta do RunningHub.', 502);
  }
  return codigo;
}

function textoParaTreino(arquivo, gatilho) {
  let texto = (arquivo.legenda ?? '').trim();
  const palavra = (s) => new RegExp('(?<![\\w-])' + escaparRegex(s) + '(?![\\w-])', 'gi');
  if (gatilho && arquivo.gatilhoLegenda && arquivo.gatilhoLegenda !== gatilho) {
    texto = texto.replace(palavra(arquivo.gatilhoLegenda), () => gatilho);
  }
  if (!gatilho || palavra(gatilho).test(texto)) return texto;
  return [gatilho, texto].filter(Boolean).join(', ');
}

module.exports = { separarFotos, lerLegendas, lerPromptsSeedream, corrigirPeloRead, CONSTRAINTS_FIXO, limparLegenda, enviarZip, textoParaTreino, EXT_FOTO, GATILHO_PADRAO };
