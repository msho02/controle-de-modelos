// Os destinos atuais do app (Feed, Reels, Reels teste, Stories, Prévias, Sheets), seus nomes e características,
// e as regras "é vídeo / é foto" pela extensão. Fica definido aqui, uma vez só: o servidor (require), a tela
// (<script>) e o worker da nuvem (import) usam esta lista.
// Tudo vai dentro de um objeto só (global DESTINOS_APP no navegador) para evitar colisões com outros scripts.
(function (raiz) {
  // A ordem aqui é a única: a tela, a rotina e o Telegram seguem esta.
  //  nome: como aparece na tela. curto: nas legendas e no tópico do Telegram. pasta: no espelho do PC (já existem
  //  com estes nomes, não mudar). post: é post de verdade (Sheets não é). aba: vira aba no grupo do
  //  Telegram (o número é a posição da aba no grupo: Feed, Stories, Reels, Reels teste). video: destino de vídeo curto (o vídeo passa por swap/edição antes).
  const DESTINOS = [
    { id: 'feed', nome: 'Feed', curto: 'Feed', pasta: 'Feed', cor: 'var(--rosa)', post: true, aba: 1, video: false },
    { id: 'reels', nome: 'Reels', curto: 'Reels', pasta: 'Reels', cor: 'var(--roxo)', post: true, aba: 3, video: true },
    { id: 'reelsteste', nome: 'Reels teste', curto: 'Reels teste', pasta: 'Reels teste', cor: '#7d7aff', post: true, aba: 4, video: true },
    { id: 'stories', nome: 'Stories', curto: 'Stories', pasta: 'Stories', cor: 'var(--laranja)', post: true, aba: 2, video: false },
    { id: 'telegram', nome: 'Prévias Telegram', curto: 'Prévias', pasta: 'Telegram', cor: 'var(--ciano)', post: true, aba: false, video: false },
    // Mantido apenas para reconhecer os metadados das bibliotecas antigas; a tela não oferece este destino.
    { id: 'dataset', nome: 'Arquivo legado', curto: 'Arquivo legado', pasta: 'Dataset', cor: 'var(--verde)', post: false, aba: false, video: false },
    { id: 'sheets', nome: 'Sheets', curto: 'Sheets', pasta: 'Sheets', cor: '#ffd60a', post: false, aba: false, video: false },
  ];
  const IDS = DESTINOS.filter((d) => d.id !== 'dataset').map((d) => d.id);
  const SEM_POST = DESTINOS.filter((d) => d.id !== 'dataset' && !d.post).map((d) => d.id);
  const POSTAVEIS = DESTINOS.filter((d) => d.post).map((d) => d.id);
  const DE_ABA = DESTINOS.filter((d) => d.aba).sort((a, b) => a.aba - b.aba).map((d) => d.id);
  const porId = (id) => DESTINOS.find((d) => d.id === id);
  const nome = (id) => porId(id)?.nome;
  const curto = (id) => porId(id)?.curto;

  // Destino que manda na data de um item com mais de um destino: o primeiro da lista que é post.
  const destinoPrincipal = (item) => POSTAVEIS.find((d) => item?.formatos?.includes(d)) ?? null;

  const EXT_VIDEO = /\.(mp4|webm|mov|m4v|mkv|avi)$/i;
  const EXT_FOTO = /\.(png|jpe?g|webp)$/i;
  const ehVideo = (arquivo) => EXT_VIDEO.test(String(arquivo ?? ''));
  const ehFoto = (arquivo) => EXT_FOTO.test(String(arquivo ?? ''));

  // O começo da legenda do Telegram: "Feed · Stories 2/5" (a posição só aparece com mais de uma no dia).
  function legendaDestinos(formatos, ordem = null) {
    const texto = (formatos ?? []).map(curto).filter(Boolean).join(' · ');
    return ordem && ordem.total > 1 ? `${texto} ${ordem.n}/${ordem.total}` : texto;
  }

  // O caminho de volta: os destinos de uma legenda. Aceita "Telegram" e "Prévias Telegram" (legendas antigas),
  // ignora o " 2/5" no fim e o que não é destino (a hashtag da modelo vem antes: "#Yas · Stories — 10/11").
  const POR_NOME = new Map();
  for (const d of DESTINOS) for (const n of [d.curto, d.nome]) POR_NOME.set(n, d.id);
  POR_NOME.set('Telegram', 'telegram');
  function formatosDaLegenda(legenda) {
    const inicio = String(legenda ?? '').split(' — ')[0];
    return inicio.split(' · ').map((n) => POR_NOME.get(n.trim().replace(/\s+\d+\/\d+$/, ''))).filter(Boolean);
  }

  // O item tem uma cópia ainda viva nesse destino? (cópia reprovada, apagada ou que mudou de destino não conta.)
  // irmaos: os arquivos da mesma geração.
  const temCopiaAtiva = (item, destino, irmaos) => {
    const copia = item?.copias?.[destino];
    return !!copia && (irmaos ?? []).some((x) => x.nome === copia && x.status === 'salvo' && x.etapa !== 'reprovada' && (x.formatos ?? []).includes(destino));
  };

  const api = {
    DESTINOS, IDS, SEM_POST, POSTAVEIS, DE_ABA, destinoPrincipal, nome, curto,
    EXT_VIDEO, EXT_FOTO, ehVideo, ehFoto, legendaDestinos, formatosDaLegenda, temCopiaAtiva,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.DESTINOS_APP = api;
})(typeof window !== 'undefined' ? window : globalThis);
