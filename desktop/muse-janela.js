// Sessões independentes para o Muse oficial, com autenticação central da Meta.
const URL_MUSE = 'https://muse.ai/';
const DOMINIOS_META = ['muse.ai', 'meta.ai', 'meta.com', 'accountscenter.facebook.com'];
const DOMINIOS_INSTAGRAM = ['instagram.com', 'instagram.net', 'instagramstatic.com', 'cdninstagram.com', 'igcdn.com', 'instagr.am', 'ig.me'];
const DOMINIOS_GRAPH = ['graph.facebook.com', 'graph-video.facebook.com', 'b-graph.facebook.com', 'api.facebook.com'];

const dominioEm = (host, dominios) => {
  const nome = host.toLowerCase().replace(/^\.|\.$/g, '');
  return dominios.some((d) => nome === d || nome.endsWith('.' + d));
};

function urlMeta(url) {
  try {
    const u = new URL(url);
    const retornoMeta = u.hostname === 'www.facebook.com' && u.pathname === '/aymh/redirect-cycle/';
    return u.protocol === 'https:' && (dominioEm(u.hostname, DOMINIOS_META) || retornoMeta);
  } catch { return false; }
}

function instagramDireto(url) {
  try { return dominioEm(new URL(url).hostname, [...DOMINIOS_INSTAGRAM, ...DOMINIOS_GRAPH]); }
  catch { return false; }
}

function bloquearRequisicao({ url, resourceType }) {
  if (instagramDireto(url)) return true;
  if (resourceType !== 'mainFrame' && resourceType !== 'subFrame') return false;
  return /^https?:/i.test(url) && !urlMeta(url);
}

function criarJanelasMuse({ BrowserWindow, screen, session, janelaPrincipal, aoBloquear = () => {} }) {
  const janelas = new Map();
  const sessoes = new Map();
  let contaAtiva = null;

  function prepararSessao(partition) {
    if (sessoes.has(partition)) return sessoes.get(partition);
    const perfil = session.fromPartition(partition);
    // Aplica-se à sessão inteira, inclusive iframes, imagens, XHR, websockets e pop-ups.
    perfil.webRequest.onBeforeRequest((detalhes, responder) => {
      const cancel = bloquearRequisicao(detalhes);
      responder({ cancel });
      if (cancel && detalhes.resourceType === 'mainFrame' && instagramDireto(detalhes.url) && detalhes.webContents) {
        const janela = BrowserWindow.fromWebContents?.(detalhes.webContents);
        if (janela) aoBloquear(janela);
      }
    });
    const preparo = (async () => {
      // Remove somente o armazenamento do Instagram de sessões Muse de versões anteriores.
      const cookies = await perfil.cookies.get({});
      const hosts = new Set([...DOMINIOS_INSTAGRAM, 'www.instagram.com', 'accountscenter.instagram.com']);
      for (const cookie of cookies) {
        if (cookie.domain && dominioEm(cookie.domain, DOMINIOS_INSTAGRAM)) hosts.add(cookie.domain.replace(/^\./, ''));
      }
      await perfil.clearData({ origins: [...hosts].map((host) => `https://${host}`), originMatchingMode: 'origin-in-all-contexts' });
    })();
    sessoes.set(partition, preparo);
    preparo.catch(() => sessoes.delete(partition));
    return preparo;
  }

  function proteger(navegador, partition) {
    const pagina = navegador.webContents;
    const permitido = (url) => url === 'about:blank' || urlMeta(url);
    const bloquear = (url) => { if (instagramDireto(url)) aoBloquear(navegador); };
    pagina.on('will-navigate', (ev, url) => {
      if (permitido(url)) return;
      ev.preventDefault();
      bloquear(url);
    });
    pagina.on('will-redirect', (ev, url) => {
      // Para URLs de rede, o filtro da sessão barra o pedido antes da conexão, inclusive na autenticação.
      if (permitido(url) || /^https?:/i.test(url)) return;
      ev.preventDefault();
    });
    pagina.setWindowOpenHandler(({ url }) => {
      if (!permitido(url)) {
        bloquear(url);
        return { action: 'deny' };
      }
      return { action: 'allow', overrideBrowserWindowOptions: {
        webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
      } };
    });
    pagina.on('did-create-window', (filha) => proteger(filha, partition));
  }

  async function abrir(conta) {
    const partition = `persist:muse-${conta.id}`;
    await prepararSessao(partition);
    let janela = janelas.get(conta.id);
    if (!janela || janela.isDestroyed()) {
      const area = screen.getDisplayMatching(janelaPrincipal().getBounds()).workArea;
      const width = Math.min(720, Math.max(520, Math.floor(area.width * 0.48)), area.width);
      const height = Math.min(850, area.height);
      const titulo = `Muse · @${conta.usuario}`;
      janela = new BrowserWindow({ x: area.x + area.width - width, y: area.y, width, height,
        minWidth: 420, minHeight: 520, title: titulo, autoHideMenuBar: true,
        webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      proteger(janela, partition);
      janela.on('page-title-updated', (ev) => { ev.preventDefault(); });
      janela.on('closed', () => { janelas.delete(conta.id); if (contaAtiva === conta.id) contaAtiva = null; });
      janela.loadURL(URL_MUSE).catch((e) => {
        if (janela.isDestroyed() || e.code !== 'ERR_BLOCKED_BY_CLIENT') return;
        const aviso = '<html lang="pt-BR"><meta charset="utf-8"><title>Sessão protegida do Muse</title><body style="font:16px system-ui;padding:32px;line-height:1.6"><h2>Sessão protegida</h2><p>O fluxo de autenticação do Muse tentou acessar um endereço bloqueado. O Controle de Modelos impediu a conexão.</p><p>Para manter o Instagram fora deste Mac, configure o Muse Mail no dispositivo em que você já usa o Muse e informe o endereço no painel Insta › Muse.</p></body></html>';
        janela.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(aviso)}`).catch(() => {});
      });
      janelas.set(conta.id, janela);
    }
    for (const [id, outra] of janelas) if (id !== conta.id && !outra.isDestroyed()) outra.hide();
    contaAtiva = conta.id;
    if (janela.isMinimized()) janela.restore();
    janela.show();
    janela.focus();
  }

  async function fechar(id) {
    const janela = janelas.get(id);
    if (janela && !janela.isDestroyed()) janela.destroy();
    const partition = `persist:muse-${id}`;
    await session.fromPartition(partition).clearStorageData();
    sessoes.delete(partition);
  }

  return { abrir, fechar, contaAtiva: () => contaAtiva };
}

module.exports = { criarJanelasMuse, urlMeta, instagramDireto, bloquearRequisicao, URL_MUSE };
