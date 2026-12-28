// Casa cada vídeo com o papel dele (original ou swap) pelo nome e diz se o swap já foi postado pelo nome.
// Só funções puras: não leem arquivo. Quem lê os arquivos e guarda a análise é server/videos.js.
// O original de cada swap é escolhido na tela de importação, pela miniatura.

const semAcento = (texto) => String(texto).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const NOME_DE_SWAP = /^(r2v|\d{10,}|postad|poste|swap|teste)/i;

// 'original' se está numa pasta com "original" no nome, ou se o nome não parece de swap (nem começa com
// r2v/número longo/postado/teste e não tem "swap"). Senão, 'swap'. `caminhoRelativo` usa / ou \.
function papelPeloNome(caminhoRelativo) {
  const partes = semAcento(caminhoRelativo).split(/[\\/]/);
  const nome = partes.pop();
  if (partes.some((pasta) => pasta.includes('original'))) return 'original';
  if (!NOME_DE_SWAP.test(nome) && !nome.includes('swap')) return 'original';
  return 'swap';
}

// "postado", "posteei", "postado_teste"... no nome: o vídeo pode já ter sido postado.
const pareceJaPostado = (nome) => /postad|poste/i.test(String(nome));

module.exports = { papelPeloNome, pareceJaPostado };
