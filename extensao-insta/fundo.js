// Service worker: baixa mídias aceitas pela extensão e entrega ao app local.
async function enderecoApp() {
  const { destino } = await chrome.storage.local.get('destino');
  return destino === 'vps' ? 'http://127.0.0.1:14877' : 'http://127.0.0.1:4877';
}

async function pingApp() {
  const APP = await enderecoApp();
  try {
    const r = await fetch(`${APP}/api/insta/ping`);
    if (!r.ok) return false;
    const j = await r.json();
    return !!j.ok;
  } catch {
    return false;
  }
}

async function mandar(envios) {
  const APP = await enderecoApp();
  const res = { novos: 0, jaTinha: 0, erros: [] };
  for (const e of envios || []) {
    try {
      let baixa = null;
      let erroDownload = null;
      for (const url of [e.url, ...(Array.isArray(e.alternativas) ? e.alternativas : [])].filter(Boolean)) {
        try {
          const tentativa = await fetch(url);
          if (tentativa.ok) { baixa = tentativa; break; }
          erroDownload = new Error(`download ${tentativa.status}`);
        } catch (err) { erroDownload = err; }
      }
      if (!baixa) throw erroDownload || new Error('Não foi possível baixar a mídia');
      const corpo = await baixa.arrayBuffer();
      const r = await fetch(`${APP}/api/insta/receber?${e.params}`, { method: 'POST', body: corpo });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || j.error || `app respondeu ${r.status}`);
      if (j.item && j.item.jaTinha) res.jaTinha++;
      else res.novos++;
    } catch (err) {
      res.erros.push(String((err && err.message) || err));
    }
  }
  return res;
}

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  if (msg && msg.acao === 'ping') {
    pingApp().then((ok) => responder({ ok }));
    return true;
  }
  if (msg && msg.acao === 'mandar') {
    mandar(msg.envios).then(responder);
    return true;
  }
  return false;
});
