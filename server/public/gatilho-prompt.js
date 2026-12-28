// Troca a palavra-gatilho de um prompt: a de origem sai e entra a da modelo de destino. Se a nova não aparecer no texto,
// ela vai para o começo. Usado pela tela (Criar › Reaproveitar › Prompts) e testado em test/gatilho-prompt.test.js.
// Fica num arquivo só: require no Node ou global no navegador.
(function (raiz) {
  // A palavra inteira: não casa com pedaço de outra palavra (nem com hífen ou letra colada).
  const palavra = (s, flags = '') => new RegExp('(?<![\\w-])' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', flags);

  // `de` e `para` já vêm prontos (o caller cuida do padrão e de modelo sem gatilho). `para` vazio tira a de origem sem pôr nada.
  function trocarGatilhoPrompt(texto, de, para) {
    const antiga = palavra(de, 'g');
    const nova = para && palavra(para);
    const novo = String(texto ?? '').trim().replace(antiga, () => para || '').trim();
    return nova && !nova.test(novo) ? para + ', ' + novo : novo;
  }

  const api = { trocarGatilhoPrompt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.trocarGatilhoPrompt = trocarGatilhoPrompt;
})(typeof window !== 'undefined' ? window : globalThis);
