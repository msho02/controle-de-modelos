// Ajustes locais de imagem e vídeo. Cada resultado vira uma cópia pronta em Postar;
// o arquivo de entrada nunca é alterado.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro } = require('./base');
const { ehFoto, ehVideo } = require('./public/destinos');

const PADRAO = Object.freeze({
  espelhado: true,
  rapidez: 3,
  removerMetadados: true,
  tomAudio: 4,
  zoom: 2,
  cor: 3,
  nitidez: 0.3,
});

function numero(valor, nome, minimo, maximo, passo) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n < minimo || n > maximo || Math.abs(n / passo - Math.round(n / passo)) > 0.00001) {
    throw erro(`Ajuste inválido: ${nome}.`);
  }
  return n;
}

function normalizarOpcoes(valor = {}) {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) throw erro('Ajustes de mídia inválidos.');
  for (const chave of ['espelhado', 'removerMetadados']) {
    if (valor[chave] !== undefined && typeof valor[chave] !== 'boolean') throw erro('Ajustes de mídia inválidos.');
  }
  return {
    espelhado: valor.espelhado === undefined ? PADRAO.espelhado : valor.espelhado === true,
    rapidez: numero(valor.rapidez ?? PADRAO.rapidez, 'ritmo', 0, 10, 0.5),
    removerMetadados: valor.removerMetadados === undefined ? PADRAO.removerMetadados : valor.removerMetadados === true,
    tomAudio: numero(valor.tomAudio ?? PADRAO.tomAudio, 'tom do áudio', -10, 10, 1),
    zoom: numero(valor.zoom ?? PADRAO.zoom, 'zoom', 0, 10, 1),
    cor: numero(valor.cor ?? PADRAO.cor, 'cor', -15, 15, 1),
    nitidez: numero(valor.nitidez ?? PADRAO.nitidez, 'nitidez', 0, 1, 0.1),
  };
}

function criarCamuflagem({ biblioteca, originais, capturas, existeModelo, formatosValidos, ffmpeg }) {
  const pastaTemp = path.join(biblioteca, '.tmp');

  function validarFormatos(formatos, video) {
    if (formatos !== undefined && !Array.isArray(formatos)) throw erro('Escolha um destino válido.');
    if ((formatos ?? []).some((f) => !formatosValidos.includes(f))) throw erro('Escolha um destino válido.');
    const lista = [...new Set(formatos ?? [])];
    if (video && lista.includes('sheets')) throw erro('Sheets aceita só fotos.');
    return lista;
  }

  function filtrosDeVideo(opcoes, video) {
    const filtros = [];
    if (opcoes.espelhado) filtros.push('hflip');
    if (opcoes.rapidez) filtros.push(`setpts=PTS/${(1 + opcoes.rapidez / 100).toFixed(4)}`);
    if (opcoes.zoom) {
      const zoom = (1 + opcoes.zoom / 100).toFixed(3);
      filtros.push(`scale=ceil(iw*${zoom}/2)*2:ceil(ih*${zoom}/2)*2,crop=trunc(iw/${zoom}/2)*2:trunc(ih/${zoom}/2)*2`);
    }
    if (opcoes.cor) filtros.push(`eq=saturation=${(1 + opcoes.cor / 100).toFixed(3)}`);
    if (opcoes.nitidez) filtros.push(`unsharp=5:5:${opcoes.nitidez.toFixed(1)}:5:5:0`);
    return filtros.join(',');
  }

  async function processarArquivo({ arquivo, nome, opcoes: opcoesRecebidas, formatos, modeloId }) {
    const opcoes = normalizarOpcoes(opcoesRecebidas);
    const video = ehVideo(nome);
    const foto = ehFoto(nome);
    if (!video && !foto) throw erro('Use uma foto PNG, JPG ou WebP, ou um vídeo MP4, MOV, WebM, M4V, MKV ou AVI.');
    if (!fs.existsSync(arquivo)) throw erro('A mídia escolhida não está mais disponível.', 404);
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada.');
    const destinos = validarFormatos(formatos, video);
    await fsp.mkdir(pastaTemp, { recursive: true });
    const base = path.parse(String(nome)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || (video ? 'video' : 'foto');
    const extensao = video ? '.mp4' : '.jpg';
    const saida = path.join(pastaTemp, `camuflagem-${require('node:crypto').randomUUID()}${extensao}`);
    const nomeSaida = `${base}-ajustada${extensao}`;
    try {
      const vf = filtrosDeVideo(opcoes, video);
      const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', arquivo, '-map', '0:v:0'];
      if (video) args.push('-map', '0:a?');
      if (opcoes.removerMetadados) args.push('-map_metadata', '-1', '-map_chapters', '-1');
      if (vf) args.push('-vf', vf);
      if (video) {
        const ritmo = 1 + opcoes.rapidez / 100;
        const pitch = 1 + opcoes.tomAudio / 100;
        if (opcoes.rapidez || opcoes.tomAudio) {
          const temSom = await ffmpeg.temAudio(arquivo);
          if (temSom) {
            const filtrosAudio = [];
            if (opcoes.tomAudio) filtrosAudio.push(`asetrate=48000*${pitch.toFixed(4)}`, 'aresample=48000');
            const tempoAudio = ritmo / pitch;
            if (Math.abs(tempoAudio - 1) > 0.00001) filtrosAudio.push(`atempo=${tempoAudio.toFixed(6)}`);
            if (filtrosAudio.length) args.push('-af', filtrosAudio.join(','));
          }
        }
        args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', saida);
      } else {
        args.push('-frames:v', '1', '-q:v', '2', saida);
      }
      await ffmpeg.gravar(args, saida, {
        prazo: video ? 30 * 60_000 : 90_000,
        falha: video ? 'Não consegui ajustar este vídeo. Confira o formato e tente novamente.' : 'Não consegui ajustar esta foto. Confira o arquivo e tente novamente.',
        mensagem: 'O FFmpeg não gerou a cópia ajustada.',
      });
      const captura = await capturas.registrarManual({
        nome: nomeSaida,
        arquivoLocal: saida,
        formatos: destinos,
        titulo: base,
        modeloId: modeloId || null,
      });
      return { captura, nome: nomeSaida, tipo: video ? 'video' : 'foto' };
    } finally {
      await fsp.rm(saida, { force: true }).catch(() => {});
    }
  }

  async function processarOrigem({ source, ...opcoes }) {
    if (!source || typeof source !== 'object') throw erro('Escolha uma mídia.');
    if (source.tipo === 'original') {
      const original = originais.obter(String(source.id ?? ''));
      if (!original || !(ehFoto(original.nome) || ehVideo(original.nome))) throw erro('Original não encontrado.', 404);
      return processarArquivo({ arquivo: originais.caminho(original), nome: original.nome, ...opcoes });
    }
    if (source.tipo === 'pronta') {
      const achado = capturas.acharArquivo(String(source.taskId ?? ''), String(source.nome ?? ''));
      if (!achado || achado.a.status !== 'salvo' || achado.a.etapa !== 'pronta' || achado.a.cacheLocalRemovido) {
        throw erro('A mídia pronta não está mais disponível.', 404);
      }
      return processarArquivo({ arquivo: path.join(capturas.pastaDe(achado.c), achado.a.nome), nome: achado.a.nome, ...opcoes });
    }
    throw erro('Escolha um original ou uma mídia pronta.');
  }

  return { processarArquivo, processarOrigem, normalizarOpcoes, PADRAO };
}

module.exports = { criarCamuflagem, normalizarOpcoes, PADRAO };
