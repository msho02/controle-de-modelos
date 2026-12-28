// Botão simples para enviar pins de imagem/vídeo ao app Controle de Modelos.
(function () {
  const APP_NAME = 'Controle de Modelos';
  const nomeSeguro = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 120) || 'pinterest';

  function nomeArquivo(url, tipo) {
    try {
      const nome = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
      const ext = nome.match(/\.(jpe?g|png|webp|gif|mp4|webm|mov)$/i)?.[1]?.toLowerCase();
      return `${nomeSeguro(nome.replace(/\.[^.]+$/, '') || 'pin')}.${ext || (tipo === 'video' ? 'mp4' : 'jpg')}`;
    } catch { return tipo === 'video' ? 'pinterest.mp4' : 'pinterest.jpg'; }
  }

  function urlImagem(img) {
    const candidatas = [];
    for (const parte of String(img.srcset || '').split(',')) {
      const [url, tamanho] = parte.trim().split(/\s+/);
      if (url && /pinimg\.com/i.test(url)) candidatas.push({ url, tamanho: parseInt(tamanho, 10) || 0 });
    }
    if (img.currentSrc && /pinimg\.com/i.test(img.currentSrc)) candidatas.push({ url: img.currentSrc, tamanho: 0 });
    if (img.src && /pinimg\.com/i.test(img.src)) candidatas.push({ url: img.src, tamanho: 0 });
    const originais = candidatas.map((c) => c.url.replace(/\/(?:\d+x\d+|\d+x|originals)\//, '/originals/'));
    return [...new Set([...originais, ...candidatas.sort((a, b) => b.tamanho - a.tamanho).map((c) => c.url)])]
      .filter((url) => /\.(jpe?g|png|webp|gif)(?:[?#]|$)/i.test(url));
  }

  function urlVideo(video) {
    const urls = [video.currentSrc, video.src, ...[...video.querySelectorAll('source')].map((s) => s.src)]
      .filter((u) => /^https:\/\//i.test(u || ''));
    return [...new Set(urls)].find((u) => /\.(mp4|webm|mov)(?:[?#]|$)/i.test(u)) || null;
  }

  function codigo(link) { return (link?.href || '').match(/\/pin\/(\d+)/)?.[1] || null; }

  function enviar(btn, envios) {
    if (btn.disabled) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.classList.add('cm-processando');
    btn.textContent = 'Mandando…';
    chrome.runtime.sendMessage({ acao: 'mandar', envios }, (res) => {
      const erroApi = chrome.runtime.lastError?.message || res?.erros?.[0];
      btn.textContent = erroApi ? String(erroApi).slice(0, 30)
        : !res || !(res.novos || res.jaTinha) ? 'Não enviado' : 'No app ✓';
      setTimeout(() => { btn.textContent = original; btn.disabled = false; btn.classList.remove('cm-processando'); }, 3000);
    });
  }

  function paramsPara(link, elemento, url, tipo) {
    const arquivo = new URL(url).pathname.split('/').pop() || 'pin';
    const id = codigo(link) || nomeSeguro(arquivo.replace(/\.[^.]+$/, ''));
    const legenda = elemento?.getAttribute('alt') || elemento?.getAttribute('aria-label') || elemento?.getAttribute('title') || '';
    const p = new URLSearchParams({
      tipo,
      nome: nomeArquivo(url, tipo),
      usuario: 'pinterest',
      codigo: id,
      link: link?.href || location.href,
    });
    if (legenda.trim()) {
      const bytes = new TextEncoder().encode(legenda.trim().slice(0, 2200));
      let binario = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      p.set('legenda64', btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''));
    }
    return p.toString();
  }

  function garantirRelativo(no) {
    if (getComputedStyle(no).position === 'static') no.style.position = 'relative';
  }

  function adicionar(link, item, raiz) {
    if (raiz.dataset.cmPinterest || raiz.offsetWidth < 120 || raiz.offsetHeight < 120) return;
    const imagem = item.tagName === 'IMG';
    const urls = imagem ? urlImagem(item) : [urlVideo(item)].filter(Boolean);
    if (!urls.length) return;
    raiz.dataset.cmPinterest = '1';
    garantirRelativo(raiz);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-baixar cm-pequeno';
    btn.textContent = '⬇';
    btn.title = `Enviar esta mídia do Pinterest para ${APP_NAME}`;
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      const tipo = imagem ? 'foto' : 'video';
      const params = paramsPara(link, imagem ? item : null, urls[0], tipo);
      enviar(btn, [{ url: urls[0], alternativas: urls.slice(1), params }]);
    });
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    raiz.append(btn);
  }

  function varrer() {
    for (const link of document.querySelectorAll('a[href*="/pin/"]')) {
      if (link.dataset.cmPinterest) continue;
      const item = link.querySelector('video') || link.querySelector('img[src*="pinimg.com"], img[srcset*="pinimg.com"]');
      if (item) adicionar(link, item, link);
    }
    for (const video of document.querySelectorAll('video')) {
      const link = video.closest('a[href*="/pin/"]');
      if (link || video.closest('[data-cm-pinterest]')) continue;
      const raiz = video.parentElement;
      if (raiz) adicionar(null, video, raiz);
    }
  }

  let agendado = false;
  function agendar() {
    if (agendado) return;
    agendado = true;
    setTimeout(() => { agendado = false; varrer(); }, 600);
  }
  new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true });
  agendar();
})();
