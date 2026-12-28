// Durações do vídeo curto de foto (Story em vídeo): o valor em segundos e o nome que a tela mostra.
// Fica aqui para o servidor (que confere a escolha) e a tela (que mostra as opções) usarem a mesma lista.
// A tela usa com <script> (global DURACOES_CURTO) e o servidor com require.
(function (raiz) {
  const DURACOES_CURTO = [[0.1, '0,1 s'], [0.2, '0,2 s'], [0.3, '0,3 s'], [0.5, '0,5 s'], [1, '1 s']];
  if (typeof module !== 'undefined' && module.exports) module.exports = { DURACOES_CURTO };
  else raiz.DURACOES_CURTO = DURACOES_CURTO;
})(typeof window !== 'undefined' ? window : globalThis);
