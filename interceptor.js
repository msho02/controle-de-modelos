// Roda no mundo da página do Instagram. Não faz pedido nenhum: só escuta o que a própria página já carrega
// e repassa as mídias achadas para o conteudo.js (via postMessage).
(function () {
  const D = globalThis.IgDados;
  if (!D || window.__cmInterceptor) return;
  window.__cmInterceptor = true;

  const interessa = (url) => /\/graphql|\/api\/v1\//.test(String(url || ''));

  // Guarda o que já achou: o conteudo.js começa depois (document_idle) e pede de novo o que passou antes dele.
  const guardadas = [];
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.__cmInstaRepetir || !guardadas.length) return;
    window.postMessage({ __cmInsta: true, midias: guardadas.slice() }, location.origin);
  });

  function repassar(texto) {
    try {
      const midias = D.extrairDeTexto(texto);
      if (!midias.length) return;
      guardadas.push(...midias);
      if (guardadas.length > 3000) guardadas.splice(0, guardadas.length - 3000);
      window.postMessage({ __cmInsta: true, midias }, location.origin);
    } catch { /* nunca quebrar a página */ }
  }

  try {
    const fetchOriginal = window.fetch;
    window.fetch = function (...args) {
      const p = fetchOriginal.apply(this, args);
      try {
        const a = args[0];
        const url = typeof a === 'string' ? a : (a && a.url) || String(a);
        if (interessa(url)) {
          p.then((resp) => {
            try { resp.clone().text().then(repassar, () => {}); } catch { /* ignora */ }
          }, () => {});
        }
      } catch { /* ignora */ }
      return p;
    };
  } catch { /* ignora */ }

  try {
    const openOriginal = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (metodo, url, ...resto) {
      try {
        if (interessa(url)) {
          this.addEventListener('load', () => {
            try {
              if (this.responseType === '' || this.responseType === 'text') repassar(this.responseText);
              else if (this.responseType === 'json' && this.response) repassar(JSON.stringify(this.response));
            } catch { /* ignora */ }
          });
        }
      } catch { /* ignora */ }
      return openOriginal.call(this, metodo, url, ...resto);
    };
  } catch { /* ignora */ }

  // Dados embutidos no HTML (feed e páginas de story).
  function varrerScripts() {
    try {
      for (const s of document.querySelectorAll('script[type="application/json"]:not([data-cm-lido])')) {
        const t = s.textContent || '';
        if (!t.includes('image_versions2') && !t.includes('video_versions')) continue;
        s.dataset.cmLido = '1';
        repassar(t);
      }
    } catch { /* ignora */ }
  }
  document.addEventListener('DOMContentLoaded', varrerScripts);
  setInterval(varrerScripts, 2000);
})();
