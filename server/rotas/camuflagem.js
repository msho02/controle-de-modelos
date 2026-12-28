// Rotas do mini painel de ajustes de mídia.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { erro, lerCorpo } = require('../base');
const { formatosDaUrl } = require('../http');
const { ehFoto, ehVideo } = require('../public/destinos');

const LIMITE = 1024 * 1024 * 1024;

function rotasCamuflagem({ camuflagem }) {
  async function upload(req, params) {
    const nome = String(params.get('nome') ?? '').split(/[\\/]/).pop();
    if (!(ehFoto(nome) || ehVideo(nome))) throw erro('Use uma foto PNG, JPG ou WebP, ou um vídeo MP4, MOV, WebM, M4V, MKV ou AVI.');
    const extensao = path.extname(nome).toLowerCase();
    const entrada = path.join(os.tmpdir(), `controle-ajuste-${crypto.randomUUID()}${extensao}`);
    let tamanho = 0;
    try {
      await pipeline(req, async function* (fonte) {
        for await (const parte of fonte) {
          tamanho += parte.length;
          if (tamanho > LIMITE) throw erro('Arquivo muito grande (limite de 1 GB).', 413);
          yield parte;
        }
      }, fs.createWriteStream(entrada, { flags: 'wx' }));
      if (!tamanho) throw erro('O arquivo está vazio.');
      let opcoes;
      try { opcoes = JSON.parse(params.get('opcoes') ?? '{}'); }
      catch { throw erro('Ajustes de mídia inválidos.'); }
      return await camuflagem.processarArquivo({
        arquivo: entrada,
        nome,
        opcoes,
        formatos: formatosDaUrl(new URL(`http://localhost/?${params.toString()}`)),
        modeloId: params.get('modeloId') || null,
      });
    } finally {
      await fsp.rm(entrada, { force: true }).catch(() => {});
    }
  }

  return {
    'POST /api/camuflagem/processar': async ({ req }) => camuflagem.processarOrigem(await lerCorpo(req)),
    'POST /api/camuflagem/upload': ({ req, params }) => upload(req, params),
  };
}

module.exports = { rotasCamuflagem };
