// Janela da Pollo com sessão salva (partição própria). O app preenche e envia o formulário do Wan por ela.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { criarPiloto } = require('../server/pollo-site-piloto');

const CODIGO_HOOK = fs.readFileSync(path.join(__dirname, '../extension/pollo-hook.js'), 'utf8');
const PARTICAO_PADRAO = 'persist:pollo';
// Domínios do login (Google, Apple, Facebook, Discord): os popups deles ficam na mesma janela, com a mesma sessão.
const POPUP_LOGIN = /(^|\.)(pollo\.ai|accounts\.google\.com|appleid\.apple\.com|facebook\.com|discord\.com)$/;

const ehPopupDeLogin = (url) => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && POPUP_LOGIN.test(hostname);
  } catch {
    return false;
  }
};

// Copia o arquivo por um .tmp, em stream, para não deixar arquivo pela metade se cair no meio.
async function baixarArquivo(url, destino) {
  const resposta = await fetch(url);
  if (!resposta.ok) throw new Error(`O download respondeu ${resposta.status}.`);
  const tmp = `${destino}.tmp`;
  await pipeline(Readable.fromWeb(resposta.body), fs.createWriteStream(tmp));
  await fsp.rename(tmp, destino);
}

// Mesmo padrão do piloto: o endereço do formulário do Wan 3.0 (modelo normal).
const URL_FORMULARIO = (modelo) => `https://pollo.ai/create?target=reference-to-video&modelName=${modelo || 'wan-v3-0'}`;

// `particao`: onde o login fica guardado (uma por conta da Pollo). `titulo`: o nome da janela. Sem eles, é a conta de sempre.
function criarJanelaPollo({ BrowserWindow, shell, saindo = () => false, urlFormulario = URL_FORMULARIO, particao = PARTICAO_PADRAO, titulo = 'Pollo' }) {
  let janela = null;
  let piloto = null;
  let carregada = Promise.resolve(); // a primeira página (em branco) da janela nova

  // Popups: o login (Google, Apple…) abre na mesma sessão; outros links abrem no navegador do PC.
  function tratarPopup({ url }) {
    if (ehPopupDeLogin(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { partition: particao, contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  }

  // Cria a janela só quando preciso (ou quando a anterior foi destruída).
  function criar() {
    janela = new BrowserWindow({
      width: 1500,
      height: 950,
      title: titulo,
      autoHideMenuBar: true,
      show: false,
      webPreferences: { partition: particao, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    const pagina = janela.webContents;
    // Janela escondida que nunca carregou nada não tem página: os comandos do depurador ficavam presos até ela ser
    // mostrada (a leitura da conta travava logo depois de abrir o app). Uma página em branco resolve.
    carregada = janela.loadURL('about:blank').catch(() => {});
    pagina.setWindowOpenHandler(tratarPopup);
    // O título fica o da conta (a página da Pollo mudaria o nome e as duas janelas ficariam iguais)
    pagina.on('page-title-updated', (evento) => evento.preventDefault());
    // O X só esconde; fecha de verdade só ao sair do app.
    janela.on('close', (evento) => {
      if (saindo()) return;
      evento.preventDefault();
      janela.hide();
    });
    janela.on('closed', () => {
      janela = null;
      piloto = null;
    });

    // Depurador do Chrome: prende de novo se ele tiver soltado (o próximo comando faz isso).
    const dbg = pagina.debugger;
    let preso = null;
    const prender = () => {
      if (dbg.isAttached()) return Promise.resolve();
      preso ??= (async () => {
        dbg.attach('1.3');
        await dbg.sendCommand('Page.enable');
        await dbg.sendCommand('Runtime.enable');
      })().finally(() => { preso = null; });
      return preso;
    };
    const cdp = {
      comando: async (metodo, parametros) => {
        await prender();
        return dbg.sendCommand(metodo, parametros ?? {});
      },
    };
    piloto = criarPiloto({ cdp, codigoHook: CODIGO_HOOK, urlFormulario, baixarArquivo });
  }

  // Devolve o piloto, criando a janela antes se ela não existe (ou foi destruída).
  async function pronta() {
    if (!janela || janela.isDestroyed()) criar();
    await carregada;
    return piloto;
  }

  return {
    situacao: async () => (await pronta()).situacao(),
    conta: async () => (await pronta()).conta(),
    estimar: async (opcoes) => (await pronta()).estimar(opcoes),
    enviar: async (args) => (await pronta()).enviar(args),
    enviarImagem: async (args) => (await pronta()).enviarImagem(args),
    historico: async (marcas) => (await pronta()).historico(marcas),
    apagarEnvios: async (args) => (await pronta()).apagarEnvios(args),
    baixar: async (alvo, destino) => (await pronta()).baixar(alvo, destino),
    conferirFormulario: async (opcoes) => (await pronta()).conferirFormulario(opcoes),
    // Mostra a janela. Com `url`, abre esse link (ex.: um link da Pollo clicado no app); sem ele, carrega o formulário se a janela está em branco.
    async mostrar(url = null) {
      await pronta();
      if (url) await janela.loadURL(url);
      else {
        const atual = janela.webContents.getURL();
        if (!atual || atual === 'about:blank') await janela.loadURL(urlFormulario('wan-v3-0'));
      }
      janela.show();
      janela.focus();
    },
    // Abre um link da Pollo numa janela nova e visível (ex.: "Ver no Pollo"). Fecha de verdade no X.
    abrirLink(url) {
      const janelaLink = new BrowserWindow({
        width: 1200,
        height: 900,
        title: titulo,
        autoHideMenuBar: true,
        webPreferences: { partition: particao, contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      janelaLink.webContents.setWindowOpenHandler(tratarPopup);
      janelaLink.webContents.on('page-title-updated', (evento) => evento.preventDefault());
      return janelaLink.loadURL(url);
    },
  };
}

module.exports = { criarJanelaPollo };
