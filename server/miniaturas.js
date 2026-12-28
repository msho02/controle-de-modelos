// Miniaturas em JPEG para as grades abrirem rápido: o servidor faz uma cópia pequena de cada
// foto (ou do começo de cada vídeo) com o ffmpeg e guarda numa pasta de cache. Só é feita
// quando a tela pede; apagar a pasta não perde nada, as miniaturas são refeitas.
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const ffmpeg = require('./ffmpeg');

const PRAZO = 30 * 1000;
const SIMULTANEOS = 4;
// Quanto um pedido espera pela miniatura: passou disso, responde "ainda não" (a tela tenta de novo) e a geração segue em segundo plano.
const ESPERA_PEDIDO_MS = 2000;
// Sem FFmpeg, não tenta de novo por este tempo (o programa pode ser instalado depois).
const ESPERA_SEM_FFMPEG_MS = 60 * 1000;
const { ehVideo } = require('./public/destinos');

function criarMiniaturas({ pasta, lado = 480, esperaPedido = ESPERA_PEDIDO_MS }) {
  const emAndamento = new Map();
  const espera = [];
  let rodando = 0;
  let semFfmpegAte = 0;

  // Fila simples: no máximo SIMULTANEOS ffmpeg ao mesmo tempo.
  function vez() {
    return new Promise((resolve) => {
      const liberar = () => { rodando -= 1; const proximo = espera.shift(); if (proximo) proximo(); };
      const entrar = () => { rodando += 1; resolve(liberar); };
      if (rodando < SIMULTANEOS) entrar();
      else espera.push(entrar);
    });
  }

  async function fazer(origem, saida) {
    const liberar = await vez();
    const tmp = path.join(pasta, `${path.basename(saida, '.jpg')}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp.jpg`);
    try {
      const args = (pular) => ['-loglevel', 'error', '-y', ...(pular ? ['-ss', '0.1'] : []), '-i', origem, '-frames:v', '1', '-vf', `scale='min(${lado},iw)':-2`, '-q:v', '4', tmp];
      try {
        await ffmpeg.rodar(args(ehVideo(origem)), { prazo: PRAZO });
      } catch (e) {
        // Vídeo curtíssimo (0,1 s) feito a partir de foto no video-curto.js acaba antes do -ss 0,1: a segunda
        // tentativa, sem -ss, pega o primeiro quadro.
        if (e.codigo === ffmpeg.SEM_FFMPEG || !ehVideo(origem)) throw e;
        await ffmpeg.rodar(args(false), { prazo: PRAZO });
      }
      const st = await fsp.stat(tmp).catch(() => null);
      if (!st || !st.size) return null;
      await fsp.rename(tmp, saida);
      return saida;
    } catch (e) {
      if (e.codigo === ffmpeg.SEM_FFMPEG) semFfmpegAte = Date.now() + ESPERA_SEM_FFMPEG_MS;
      return null;
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      liberar();
    }
  }

  async function preparar(origem) {
    const st = await fsp.stat(origem).catch(() => null);
    if (!st || !st.isFile()) return null;
    const nome = crypto.createHash('sha1').update(`${origem}${st.size}${st.mtimeMs}`).digest('hex') + '.jpg';
    const saida = path.join(pasta, nome);
    if (await fsp.stat(saida).then((s) => s.size > 0).catch(() => false)) return saida;
    if (Date.now() < semFfmpegAte) return null;
    await fsp.mkdir(pasta, { recursive: true });
    // Pedidos iguais ao mesmo tempo compartilham o mesmo trabalho.
    if (!emAndamento.has(saida)) {
      const p = fazer(origem, saida).finally(() => emAndamento.delete(saida));
      emAndamento.set(saida, p);
    }
    return emAndamento.get(saida);
  }

  // Espera no máximo esperaPedido: o Chromium só abre 6 conexões por servidor, e pedidos parados na fila do FFmpeg travariam a tela.
  // O trabalho (emAndamento) continua e fica no cache para o próximo pedido.
  function obter(caminho) {
    const pronto = preparar(caminho).catch(() => null);
    let relogio;
    const demorou = new Promise((resolve) => { relogio = setTimeout(() => resolve(null), esperaPedido); });
    return Promise.race([pronto, demorou]).finally(() => clearTimeout(relogio));
  }

  return { obter };
}

module.exports = { criarMiniaturas };
