// Link de botão do Telegram: o Telegram exige URL completa, mas quem digita pode escrever do jeito que tem em mãos
// (@meubot, t.me/meubot, exemplo.com/pagina). Esta função completa sozinha; devolve null quando não parece um link.
const MENSAGEM_LINK_RUIM = 'Esse link não parece certo. Ex.: @meubot ou t.me/meubot';

function arrumarLinkTelegram(valor) {
  const s = String(valor ?? '').trim();
  if (!s || /\s/.test(s)) return null;
  if (/^tg:\/\/\S+$/i.test(s) || /^https?:\/\/\S+$/i.test(s)) return s;
  // Outro esquema (javascript:, file:, data:...) não vale. "site.com:8080/x" não é esquema: depois dos dois pontos vem porta.
  if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(s)) return null;
  const tme = /^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)(\/\S+)$/i.exec(s);
  if (tme) return `https://t.me${tme[1]}`;
  if (/^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)(?:[/?#:]|$)/i.test(s)) return null; // só o endereço, sem o nome do bot
  const usuario = /^@?([A-Za-z0-9_]{4,32})(\?\S*)?$/.exec(s);
  if (usuario) return `https://t.me/${usuario[1]}${usuario[2] ?? ''}`;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(s)) return `https://${s}`;
  return null;
}

module.exports = { arrumarLinkTelegram, MENSAGEM_LINK_RUIM };
