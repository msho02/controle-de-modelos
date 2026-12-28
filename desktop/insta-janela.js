// Janela do Instagram com sessão salva (partição própria). Reaproveita os arquivos da extensao-insta/
// (botão ⬇ Baixar e leitura dos dados) e manda a mídia direto para o app, sem depender do Brave.
const fs = require('node:fs');
const path = require('node:path');

const PASTA_EXT = path.join(__dirname, '../extensao-insta');
const lerExt = (arquivo) => fs.readFileSync(path.join(PASTA_EXT, arquivo), 'utf8');

const PARTICAO = 'persist:instagram';
const URL_INICIAL = 'https://www.instagram.com/';
const CHAVES_PERMITIDAS = ['tipo', 'nome', 'usuario', 'codigo', 'link', 'curtidas', 'views', 'comentarios', 'publicadoEm'];
// Quem fica dentro da janela: o Instagram e o login pelo Facebook.
const HOST_DA_JANELA = /(^|\.)(instagram\.com|facebook\.com)$/;

// Código que precisa estar na página ANTES dos scripts do Instagram (o interceptor troca o fetch dela).
const CODIGO_INICIO = `${lerExt('ig-dados.js')}\n${lerExt('interceptor.js')}`;
const CSS_PAINEL = lerExt('painel.css');
const CODIGO_CONTEUDO = lerExt('conteudo.js');

// A extensão fala com o fundo.js por chrome.runtime.sendMessage; aqui a mesma chamada vira postMessage
// para o preload, que repassa ao processo principal.
const SHIM = `(() => {
  const w = window;
  w.chrome = w.chrome || {};
  if (w.chrome.runtime && w.chrome.runtime.id) return; // dentro de uma extensão de verdade: não mexe
  let contador = 0;
  const esperando = new Map();
  w.addEventListener('message', (e) => {
    if (e.source !== w || !e.data || !e.data.__cmInstaResposta) return;
    const cb = esperando.get(e.data.id);
    if (!cb) return;
    esperando.delete(e.data.id);
    w.chrome.runtime.lastError = null;
    cb(e.data.resposta);
  });
  w.chrome.runtime = {
    lastError: null,
    sendMessage(msg, cb) {
      const id = ++contador;
      if (typeof cb === 'function') esperando.set(id, cb);
      w.postMessage({ __cmInstaPedido: true, id, msg }, location.origin);
    },
  };
})();\n`;

// Só baixa de endereços de mídia do Instagram (https e domínios da CDN dele).
function urlPermitida(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && /(^|\.)(fbcdn\.net|cdninstagram\.com)$/.test(hostname);
  } catch {
    return false;
  }
}

// Reaproveita só as chaves conhecidas; qualquer outra (ex.: caminho=../x) é descartada.
function limparParams(params) {
  if (typeof params !== 'string') throw new Error('Dados do envio inválidos');
  const entrada = new URLSearchParams(params);
  const saida = new URLSearchParams();
  for (const chave of CHAVES_PERMITIDAS) if (entrada.has(chave)) saida.set(chave, entrada.get(chave));
  return saida.toString();
}

const hostDe = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname : null;
  } catch {
    return null;
  }
};

function criarJanelaInsta({ BrowserWindow, shell, screen = null, servidor, janelaPrincipal = () => null, arquivoPosicao, buscar = (...a) => fetch(...a) }) {
  let janela = null;
  let timerPosicao = null;

  async function ping() {
    try {
      const r = await buscar(`${servidor()}/api/insta/ping`);
      if (!r.ok) return { ok: false };
      const j = await r.json();
      return { ok: !!j.ok };
    } catch {
      return { ok: false };
    }
  }

  async function mandar(envios) {
    const res = { novos: 0, jaTinha: 0, erros: [] };
    for (const e of envios || []) {
      try {
        if (!e || !urlPermitida(e.url)) throw new Error('Endereço não permitido');
        const params = limparParams(e.params);
        const baixa = await buscar(e.url);
        if (!baixa.ok) throw new Error(`download ${baixa.status}`);
        const corpo = await baixa.arrayBuffer();
        const r = await buscar(`${servidor()}/api/insta/receber?${params}`, { method: 'POST', body: corpo });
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

  function lerPosicao() {
    try {
      const p = JSON.parse(fs.readFileSync(arquivoPosicao, 'utf8'));
      if (![p.x, p.y, p.width, p.height].every(Number.isFinite)) return null;
      const largura = Math.max(1000, p.width);
      // Posição salva de um monitor que sumiu: ignora.
      if (screen) {
        const area = screen.getDisplayMatching({ x: p.x, y: p.y, width: largura, height: p.height }).workArea;
        if (p.x + largura <= area.x || p.x >= area.x + area.width || p.y + p.height <= area.y || p.y >= area.y + area.height) return null;
      }
      return { x: p.x, y: p.y, width: largura, height: Math.max(600, p.height) };
    } catch {
      return null;
    }
  }

  // Encosta à direita da janela principal; se não couber na tela, usa a metade direita da área de trabalho.
  function posicaoInicial() {
    const salva = lerPosicao();
    if (salva) return salva;
    const principal = janelaPrincipal();
    if (!principal || principal.isDestroyed() || !screen) return { width: 1100, height: 900 };
    const b = principal.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    if (b.x + b.width + 1100 <= area.x + area.width) return { x: b.x + b.width, y: b.y, width: 1100, height: b.height };
    const largura = Math.max(1000, Math.floor(area.width / 2));
    return { x: area.x + area.width - largura, y: area.y, width: largura, height: area.height };
  }

  function gravarPosicao() {
    clearTimeout(timerPosicao);
    timerPosicao = setTimeout(() => {
      if (!janela || janela.isDestroyed() || janela.isMinimized() || janela.isMaximized()) return;
      try {
        fs.mkdirSync(path.dirname(arquivoPosicao), { recursive: true });
        fs.writeFileSync(arquivoPosicao, JSON.stringify(janela.getBounds()));
      } catch (e) {
        console.error('Não consegui guardar a posição da janela do Instagram:', e.message);
      }
    }, 500);
  }

  function criar() {
    const posicao = posicaoInicial();
    janela = new BrowserWindow({
      ...posicao,
      minWidth: 1000,
      minHeight: 600,
      title: 'Instagram',
      autoHideMenuBar: true,
      webPreferences: { partition: PARTICAO, preload: path.join(__dirname, 'preload-insta.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const pagina = janela.webContents;
    // Links para fora do Instagram abrem no navegador do PC; o Instagram e o login do Facebook ficam aqui.
    pagina.setWindowOpenHandler(({ url }) => {
      const host = hostDe(url);
      if (host && HOST_DA_JANELA.test(host)) janela?.loadURL(url).catch(() => {});
      else if (host) shell.openExternal(url);
      return { action: 'deny' };
    });
    pagina.on('will-navigate', (evento, url) => {
      const host = hostDe(url);
      if (host && HOST_DA_JANELA.test(host)) return;
      evento.preventDefault();
      if (host) shell.openExternal(url);
    });
    pagina.on('dom-ready', () => {
      const url = pagina.getURL();
      if (!url.startsWith('https://www.instagram.com/')) return;
      pagina.insertCSS(CSS_PAINEL).catch((e) => console.error(e));
      pagina.executeJavaScript(SHIM + CODIGO_CONTEUDO).catch((e) => console.error(e));
    });
    janela.on('move', gravarPosicao);
    janela.on('resize', gravarPosicao);
    janela.on('closed', () => {
      clearTimeout(timerPosicao);
      janela = null;
    });
    janela.loadURL(URL_INICIAL).catch(() => {});
  }

  return {
    ping,
    mandar,
    codigoInicio: CODIGO_INICIO,
    // O pedido veio mesmo da janela do Instagram?
    ehDaJanela: (webContents) => !!janela && !janela.isDestroyed() && janela.webContents === webContents,
    abrir(url) {
      const alvo = hostDe(url) && /(^|\.)instagram\.com$/.test(hostDe(url)) ? url : URL_INICIAL;
      if (!janela || janela.isDestroyed()) {
        criar();
        if (alvo !== URL_INICIAL) janela.loadURL(alvo).catch(() => {});
      } else {
        if (url && alvo !== janela.webContents.getURL()) janela.loadURL(alvo).catch(() => {});
        if (janela.isMinimized()) janela.restore();
      }
      janela.show();
      janela.focus();
    },
    fechar() {
      if (janela && !janela.isDestroyed()) janela.destroy();
      janela = null;
    },
  };
}

module.exports = { criarJanelaInsta, urlPermitida, limparParams, SHIM };
