// Um lugar só para rodar o FFmpeg e o ffprobe (os programas do PC). Quem precisa de imagem, duração ou áudio
// chama daqui: o erro sai em português (sem FFmpeg, demorou demais ou falhou) e o programa só troca nos testes.
const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro } = require('./base');
const { ehFoto } = require('./public/destinos');

const SEM_FFMPEG = 'SEM_FFMPEG';
const SAIDA_MAXIMA = 32 * 1024 * 1024;
const FALHA_PADRAO = 'Não consegui processar esta mídia. Confira o formato e tente novamente.';
const FALHA_QUADRO = 'Não consegui ler esta foto. Use um arquivo PNG, JPG ou WebP válido.';
const SAIDA_VAZIA = 'O FFmpeg não gerou o quadro deste vídeo.';
const DURACAO_FALHOU = 'Não consegui ler a duração deste vídeo.';
const FALHA_COMPRESSAO = 'Não consegui comprimir este vídeo para o Telegram.';
const VIDEO_GRANDE = 'Este vídeo continua grande demais para o Telegram, mesmo comprimido. Corte o vídeo.';

// Os programas: o app usa o ffmpeg e o ffprobe do PC. Só os testes trocam (ex.: um programa de mentira).
let programas = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };
function configurar({ ffmpeg = 'ffmpeg', ffprobe = 'ffprobe' } = {}) {
  programas = { ffmpeg, ffprobe };
}

// Roda um programa e devolve o que ele escreveu. `saida: 'bytes'` devolve o stdout como Buffer (quadro em JPEG
// pelo pipe). Quem chama escolhe o prazo e a mensagem de falha; sem FFmpeg o erro traz o código SEM_FFMPEG.
function executar(programa, args, { prazo = 60_000, entrada = null, saida = 'texto', falha = FALHA_PADRAO } = {}) {
  const [cmd, ...antes] = [programa].flat();
  return new Promise((resolve, reject) => {
    const filho = execFile(cmd, [...antes, ...args], {
      encoding: saida === 'bytes' ? 'buffer' : 'utf8', timeout: prazo, maxBuffer: SAIDA_MAXIMA, windowsHide: true,
    }, (e, stdout, stderr) => {
      if (!e) return resolve({ stdout, stderr });
      if (e.code === 'ENOENT') return reject(Object.assign(erro('Instale o FFmpeg no computador. Rode o instalar.bat de novo.', 503), { codigo: SEM_FFMPEG }));
      if (e.killed) return reject(erro('O FFmpeg demorou demais nesta mídia. Tente um trecho mais curto.', 422));
      reject(erro(falha, 422));
    });
    // Sem entrada, o programa recebe stdin fechado e não fica esperando.
    filho.stdin.on('error', () => {});
    filho.stdin.end(entrada ?? undefined);
  });
}

// FFmpeg: os argumentos sem o nome do programa.
const rodar = (args, opcoes) => executar(programas.ffmpeg, args, opcoes);
// ffprobe: lê informações do arquivo (texto ou JSON).
const sondar = (args, opcoes) => executar(programas.ffprobe, args, opcoes);

// Duração do arquivo inteiro, em segundos. Sem ela não dá para escolher quadros nem trecho: falha com erro claro.
async function duracao(arquivo) {
  const { stdout } = await sondar(['-protocol_whitelist', 'file', '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', arquivo], { prazo: 30_000 }).catch((e) => {
    // Sem o programa, a mensagem é a de instalar (com o código); outra falha vira "não consegui ler a duração".
    throw e.codigo === SEM_FFMPEG ? e : erro(DURACAO_FALHOU, 422);
  });
  const segundos = parseFloat(stdout.trim());
  if (!Number.isFinite(segundos) || segundos <= 0) throw erro(DURACAO_FALHOU, 422);
  return segundos;
}

// Tem trilha de som? Erro de leitura sai como falha (não como "sem som").
async function temAudio(arquivo) {
  const { stdout } = await sondar(['-protocol_whitelist', 'file', '-v', 'error', '-select_streams', 'a',
    '-show_entries', 'stream=codec_type', '-of', 'default=noprint_wrappers=1:nokey=1', arquivo],
  { prazo: 30_000, falha: 'Não consegui ler o áudio deste vídeo.' });
  return stdout.trim().length > 0;
}

// Foto (ou o primeiro quadro) reduzida em JPEG, devolvida como bytes, sem metadados. `lado` é o maior lado;
// `cortar` é um filtro extra depois da redução (ex.: o corte 4:5 da capa do carrossel).
// `em` é o instante do vídeo em segundos (sem ele, o primeiro quadro).
async function quadroJpeg(entrada, { lado = 1600, cortar = null, em = null } = {}) {
  const reduzir = `scale='min(${lado},iw)':'min(${lado},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const { stdout } = await rodar(['-v', 'error', ...(em > 0 ? ['-ss', String(em)] : []), '-i', entrada, '-frames:v', '1', '-vf', cortar ? `${reduzir},${cortar}` : reduzir,
    '-map_metadata', '-1', '-threads', '1', '-q:v', '2', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
  { saida: 'bytes', prazo: 30_000, falha: FALHA_QUADRO });
  if (!stdout.length) throw erro(FALHA_QUADRO, 422);
  return stdout;
}

// Roda o FFmpeg para gravar o arquivo `alvo` (o último argumento). O FFmpeg pode sair com código 0 sem gravar nada,
// então confere que o arquivo existe e tem tamanho; `mensagem` é o erro nesse caso.
async function gravar(args, alvo, { mensagem = SAIDA_VAZIA, ...opcoes } = {}) {
  await rodar(args, opcoes);
  const info = await fsp.stat(alvo).catch(() => null);
  if (!info?.size) throw erro(mensagem, 422);
  return alvo;
}

// Vídeo para o Telegram: H.264 + AAC, início tocável (faststart) e sem metadados. Se ainda passar do limite,
// refaz menor (CRF 28, largura até 720). Se mesmo assim passar, sai erro (não manda nada grande).
async function comprimirParaTelegram(entrada, saida, limiteBytes) {
  try {
    const base = ['-loglevel', 'error', '-y', '-i', entrada, '-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'];
    const opcoes = { prazo: 20 * 60_000, falha: FALHA_COMPRESSAO, mensagem: FALHA_COMPRESSAO };
    await gravar([...base, '-crf', '23', saida], saida, opcoes);
    if ((await fsp.stat(saida)).size <= limiteBytes) return saida;
    await gravar([...base, '-crf', '28', '-vf', "scale='min(720,iw)':-2", saida], saida, opcoes);
    if ((await fsp.stat(saida)).size > limiteBytes) throw erro(VIDEO_GRANDE, 422);
    return saida;
  } catch (e) {
    // A entrega usa o tipo para pôr o item em espera de 6 horas. Falta do FFmpeg não entra nisso (tenta de novo).
    if (e.codigo !== SEM_FFMPEG) e.tipo = 'compressao';
    throw e;
  }
}

// Largura, altura e duração (segundos, inteiros) do primeiro vídeo. Sem ffprobe ou se não der para ler, devolve null.
async function medirVideo(caminho) {
  try {
    const { stdout } = await sondar(['-protocol_whitelist', 'file', '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:format=duration', '-of', 'json', caminho], { prazo: 30_000 });
    const dados = JSON.parse(stdout);
    const largura = Math.round(Number(dados.streams?.[0]?.width));
    const altura = Math.round(Number(dados.streams?.[0]?.height));
    const duracao = Math.round(Number(dados.format?.duration));
    if (!(Number.isInteger(largura) && largura > 0 && Number.isInteger(altura) && altura > 0 && Number.isFinite(duracao))) return null;
    return { largura, altura, duracao };
  } catch {
    return null;
  }
}

// Início do arquivo (start_time do formato). Sem ele, ou se não der para ler, vale 0.
async function inicioDoArquivo(arquivo) {
  try {
    const { stdout } = await sondar(['-protocol_whitelist', 'file', '-v', 'error', '-show_entries', 'format=start_time',
      '-of', 'csv=p=0', arquivo], { prazo: 30_000 });
    const inicio = parseFloat(stdout.trim());
    return Number.isFinite(inicio) ? inicio : 0;
  } catch {
    return 0;
  }
}

// Tempo (segundos) de cada quadro do primeiro vídeo, em ordem. Os cortes caem nesses tempos para a emenda
// não atrasar a imagem em relação ao som. Os tempos saem a partir do início do arquivo (o -ss de entrada conta
// assim), não os absolutos. Qualquer falha devolve lista vazia (o corte segue como antes).
async function temposDosQuadros(arquivo) {
  try {
    const { stdout } = await sondar(['-protocol_whitelist', 'file', '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', arquivo], { prazo: 60_000 });
    const inicio = await inicioDoArquivo(arquivo);
    return stdout.split('\n').map((l) => parseFloat(l)).filter(Number.isFinite)
      .map((t) => Math.round((t - inicio) * 1e6) / 1e6)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

// Foto para o Codex: JPEG com o lado maior em 768 (o padrão de sempre). `lado` (ex.: 1536) põe o lado maior nessa medida,
// em retrato ou paisagem; sem ele, o filtro antigo fica como está, para os outros usos não mudarem.
// Sem FFmpeg no PC, vai a própria foto (copiada ao lado com o mesmo nome) se for de um tipo que o ChatGPT lê; se não for,
// `semFoto(e)` devolve o erro. Outra falha do FFmpeg sai como erro.
async function imagemParaCodex(entrada, saida, { semFoto = (e) => e, lado = null } = {}) {
  const filtro = lado
    ? `scale='min(${lado},iw)':'min(${lado},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
    : "scale='min(768,iw)':-2";
  try {
    return await gravar(['-loglevel', 'error', '-y', '-i', entrada, '-frames:v', '1', '-vf', filtro, saida],
      saida, { prazo: 60000 });
  } catch (e) {
    if (e.codigo !== SEM_FFMPEG) throw e;
    if (!ehFoto(entrada)) throw semFoto(e);
    const cru = path.join(path.dirname(saida), `${path.parse(saida).name}${path.extname(entrada)}`);
    await fsp.copyFile(entrada, cru);
    return cru;
  }
}

module.exports = { configurar, rodar, sondar, duracao, temAudio, quadroJpeg, gravar, comprimirParaTelegram, medirVideo, temposDosQuadros, imagemParaCodex, SEM_FFMPEG };
