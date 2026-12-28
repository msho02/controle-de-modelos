// Foto vira um vídeo curtíssimo (décimos de segundo) para postar como Story.
// O áudio mudo é de propósito: sem trilha de som, o Telegram pode tratar o vídeo como GIF.
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ehFoto } =require('./public/destinos');
const { DURACOES_CURTO: DURACOES } = require('./public/duracoes-curto');
const ffmpeg = require('./ffmpeg');

// As durações vêm do arquivo que a tela também usa (só os valores aqui).
const DURACOES_CURTO = DURACOES.map(([segundos]) => segundos);
const PRAZO = 60 * 1000;
const { erro } = require('./base');

// temporarios: pasta onde cada vídeo é feito (some em seguida). capturas, feed e atualizarItem: para transformar
// uma foto que já está na biblioteca (a foto sai de Stories e o vídeo entra no lugar).
function criarVideoCurto({ temporarios, capturas, feed, atualizarItem }) {
  // A duração já foi conferida na entrada (segundosCurtos).
  async function fazer(entrada, saida, segundos = 0.3) {
    const args = ['-v', 'error', '-nostdin', '-y',
      '-loop', '1', '-framerate', '30', '-i', entrada,
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-vf', "scale=w='trunc(min(1080,iw)/2)*2':h=-2,setsar=1,format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', '30',
      '-c:a', 'aac', '-b:a', '64k', '-t', String(segundos), '-movflags', '+faststart', saida];
    await ffmpeg.gravar(args, saida, { prazo: PRAZO, falha: 'Não consegui criar o vídeo curto desta foto.', mensagem: 'Não consegui criar o vídeo curto desta foto.' });
    return saida;
  }

  // A duração escolhida precisa ser uma da lista.
  function segundosCurtos(valor) {
    const segundos = Number(valor);
    if (!DURACOES_CURTO.includes(segundos)) throw erro('Escolha uma duração da lista.');
    return segundos;
  }

  // Foto (os bytes ou o caminho do arquivo) → bytes do mp4 curto, feito numa pasta temporária que some em seguida.
  async function daFoto(entrada, nomeFoto, segundos) {
    const pasta = path.join(temporarios, `curto-${crypto.randomUUID()}`);
    await fsp.mkdir(pasta, { recursive: true });
    try {
      const origem = path.join(pasta, `entrada${path.extname(nomeFoto).toLowerCase()}`);
      if (Buffer.isBuffer(entrada)) await fsp.writeFile(origem, entrada);
      else await fsp.copyFile(entrada, origem);
      const saida = path.join(pasta, 'saida.mp4');
      await fazer(origem, saida, segundos);
      return await fsp.readFile(saida);
    } finally {
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Uma foto aprovada da biblioteca vira um Story em vídeo: o vídeo entra como mídia nova e a foto sai de Stories.
  async function deItem({ taskId, nome, segundos = 0.3, documento = false }) {
    const dur = segundosCurtos(segundos);
    if (typeof documento !== 'boolean') throw erro('Escolha mídia ou documento');
    const achado = capturas.acharArquivo(taskId, nome);
    if (!achado) throw erro('Foto não encontrada', 404);
    const { c, a } = achado;
    if (!ehFoto(a.nome)) throw erro('Só fotos viram vídeo curto.');
    if (a.status !== 'salvo' || !['aprovada', 'pronta'].includes(a.etapa)) throw erro('A foto precisa estar salva e aprovada.');
    if (a.carrosselId || feed.baseReservada(c, a)) throw erro('Fotos de carrossel não viram vídeo curto.');
    const eraStory = a.formatos.includes('stories');
    const agendaPresa = eraStory && a.agenda?.fixa && !a.agenda.auto ? { ...a.agenda } : null;
    const ordemPreservada = eraStory && Number.isFinite(a.ordem) ? a.ordem : null;
    const seqPreservada = eraStory && a.sequencia ? { ...a.sequencia } : null;
    const dados = await daFoto(path.join(capturas.pastaDe(c), a.nome), a.nome, dur);
    const novo = await capturas.registrarManual({
      nome: `${path.parse(a.nome).name}-story.mp4`,
      dados,
      formatos: ['stories'],
      modeloId: c.modeloId,
      titulo: a.titulo,
      extras: {
        ...(documento ? { documento: true } : {}),
        deFoto: { taskId, nome: a.nome },
        ...(agendaPresa ? { agenda: agendaPresa } : {}),
        ...(ordemPreservada !== null ? { ordem: ordemPreservada } : {}),
        ...(seqPreservada ? { sequencia: seqPreservada } : {}),
      },
    });
    // Marca a foto original para ela não voltar a aparecer em "Sem lugar" quando sair de Stories.
    await capturas.comTrava(c.taskId, async () => {
      a.virouVideoCurto = `${novo.taskId}/${novo.arquivos[0].nome}`;
      if (a.sequencia) delete a.sequencia;
      await capturas.salvar(c);
    });
    // A foto sai de Stories (e do Telegram, se estava lá); continua na Biblioteca.
    const restantes = a.formatos.filter((f) => f !== 'stories');
    await atualizarItem({ taskId, nome: a.nome, formatos: restantes, ...(restantes.length ? {} : { etapa: 'aprovada' }) });
    return novo;
  }

  return { segundosCurtos, daFoto, deItem };
}

module.exports = { criarVideoCurto };
