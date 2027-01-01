// App de desktop: a janela principal do CRM e os navegadores da Pollo e do Instagram.
const { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, powerSaveBlocker, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { iniciar } = require('../server/server');
const { criarJanelaPollo } = require('./pollo-janela');
const { criarJanelaInsta } = require('./insta-janela');
const { criarJanelasMuse } = require('./muse-janela');
const { criarSincronizadorMuse } = require('./muse-mail-metricas');
const { ativo, avisosNovos } = require('./vigia-geracoes');

// Endereço do servidor local: só se sabe depois que ele liga (a porta vem do iniciar()).
let servidor = null;
const ehPollo = (url) => {
  try {
    return /(^|\.)pollo\.ai$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
};
const ehInstagram = (url) => {
  try {
    return /(^|\.)instagram\.com$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
};
let janelaPrincipal = null;
// O app está fechando: aí as janelas da fila fecham de verdade.
let saindo = false;

function criarJanelaPrincipal() {
  // Tamanho mínimo: abaixo disso os cartões de vídeo e de gerações ficam apertados demais.
  janelaPrincipal = new BrowserWindow({ width: 1400, height: 900, minWidth: 760, minHeight: 560, title: 'Controle de Modelos', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload-muse.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  janelaPrincipal.webContents.setWindowOpenHandler(({ url }) => {
    if (ehInstagram(url)) navegadorInsta.abrir(url);
    else if (ehPollo(url)) navegadorPolloEmUso().abrirLink(url).catch((e) => console.error(e));
    else if (/^(https?|tg):/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  janelaPrincipal.loadURL(`${servidor}/`).catch(() => {});
  janelaPrincipal.on('closed', () => app.quit());
  // Se a tela cair ou travar, a janela não fica branca: anota o motivo e recarrega a tela depois de 1 s.
  janelaPrincipal.webContents.on('render-process-gone', (e, detalhes) => {
    console.error('A tela parou:', detalhes.reason);
    const janela = janelaPrincipal;
    setTimeout(() => {
      if (janela && !janela.isDestroyed()) janela.reload();
    }, 1000);
  });
  janelaPrincipal.webContents.on('unresponsive', () => console.error('A tela não responde.'));
}

// Janela do Windows para escolher uma pasta, sobre a janela principal. Cancelou: devolve null.
async function escolherPastaNoWindows() {
  const janela = janelaPrincipal && !janelaPrincipal.isDestroyed() ? janelaPrincipal : BrowserWindow.getFocusedWindow();
  const r = janela
    ? await dialog.showOpenDialog(janela, { properties: ['openDirectory'] })
    : await dialog.showOpenDialog({ properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
}

// Janela do Windows para escolher vários arquivos (fotos e vídeos primeiro), sobre a janela principal. Cancelou: lista vazia.
async function escolherArquivosNoWindows() {
  const janela = janelaPrincipal && !janelaPrincipal.isDestroyed() ? janelaPrincipal : BrowserWindow.getFocusedWindow();
  const opcoes = {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Fotos e vídeos', extensions: ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] },
      { name: 'Todos os arquivos', extensions: ['*'] },
    ],
  };
  const r = janela ? await dialog.showOpenDialog(janela, opcoes) : await dialog.showOpenDialog(opcoes);
  return r.canceled ? [] : r.filePaths;
}

// Vigia das gerações do Wan (API e site da Pollo): segura o repouso do PC enquanto há vídeo gerando e avisa no Windows quando algo muda.
const VERIFICAR_GERACOES = 15000;
let geracoesAntes = null;
let bloqueioRepouso = null;
let vigiandoGeracoes = false;
// A notificação precisa ficar referenciada: se o coletor a soltar, o clique não chega.
const avisosAbertos = new Set();

function mostrarAviso({ titulo, corpo }) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: titulo, body: corpo, silent: false });
  avisosAbertos.add(n);
  n.on('close', () => avisosAbertos.delete(n));
  n.on('click', () => {
    if (janelaPrincipal && !janelaPrincipal.isDestroyed()) {
      if (janelaPrincipal.isMinimized()) janelaPrincipal.restore();
      janelaPrincipal.show();
      janelaPrincipal.focus();
    }
  });
  n.show();
}

async function vigiarGeracoes() {
  if (vigiandoGeracoes) return;
  vigiandoGeracoes = true;
  try {
    const lista = await fetch(`${servidor}/api/pollo/video/geracoes`).then((r) => r.json());
    const depois = Object.fromEntries((lista.itens ?? []).map((i) => [i.taskId, i]));
    if (ativo(lista) && bloqueioRepouso === null) bloqueioRepouso = powerSaveBlocker.start('prevent-app-suspension');
    else if (!ativo(lista) && bloqueioRepouso !== null) {
      powerSaveBlocker.stop(bloqueioRepouso);
      bloqueioRepouso = null;
    }
    // A primeira volta só guarda o mapa: ao abrir o app não avisa o que já estava pronto.
    if (geracoesAntes) for (const aviso of avisosNovos(geracoesAntes, depois)) mostrarAviso(aviso);
    geracoesAntes = depois;
  } catch {
    // Servidor sem resposta: ignora e tenta na próxima volta.
  } finally {
    vigiandoGeracoes = false;
  }
}

// Janelas da Pollo (conta 1 e conta 2, cada uma com o login na sua partição): só são criadas quando o site precisa delas (ver desktop/pollo-janela.js).
// A conta 1 mantém a partição de sempre, então o login que já existe continua valendo.
const navegadoresPollo = {
  1: criarJanelaPollo({ BrowserWindow, shell, saindo: () => saindo, particao: 'persist:pollo', titulo: 'Pollo · Conta 1' }),
  2: criarJanelaPollo({ BrowserWindow, shell, saindo: () => saindo, particao: 'persist:pollo-2', titulo: 'Pollo · Conta 2' }),
};
// Links da Pollo clicados no app abrem no navegador da conta em uso (a escolha fica no servidor).
let vagasPollo = null;
const navegadorPolloEmUso = () => navegadoresPollo[vagasPollo?.emUso() ?? '1'] ?? navegadoresPollo[1];

// Janela do Instagram com o botão Baixar da extensão (ver desktop/insta-janela.js). A posição fica na pasta de dados do Electron.
const navegadorInsta = criarJanelaInsta({
  BrowserWindow,
  shell,
  screen,
  servidor: () => servidor,
  janelaPrincipal: () => janelaPrincipal,
  arquivoPosicao: path.join(app.getPath('userData'), 'insta-janela.json'),
});
// O preload da janela pede o código do leitor para instalá-lo antes dos scripts do Instagram.
ipcMain.on('insta-codigo', (e) => {
  e.returnValue = navegadorInsta.ehDaJanela(e.sender) ? navegadorInsta.codigoInicio : '';
});
ipcMain.handle('insta', (e, msg) => {
  if (!navegadorInsta.ehDaJanela(e.sender) || !String(e.senderFrame?.url ?? '').startsWith('https://www.instagram.com/')) return { erro: 'Origem inválida' };
  if (msg?.acao === 'ping') return navegadorInsta.ping();
  if (msg?.acao === 'mandar') return navegadorInsta.mandar(Array.isArray(msg.envios) ? msg.envios.slice(0, 20) : []);
  return { erro: 'Pedido inválido' };
});

// O painel local é o único que pode abrir a janela do Muse e preparar anexos do acervo.
const avisosMuseAbertos = new WeakSet();
const janelasMuse = criarJanelasMuse({ BrowserWindow, screen, session, janelaPrincipal: () => janelaPrincipal,
  aoBloquear: (janela) => {
    if (janela.isDestroyed() || avisosMuseAbertos.has(janela)) return;
    avisosMuseAbertos.add(janela);
    dialog.showMessageBox(janela, { type: 'info', title: 'Sessão protegida do Muse',
      message: 'O acesso direto ao Instagram está bloqueado.',
      detail: 'Entre com a conta Meta do Muse. Vincule o perfil do Instagram à mesma conta Meta pelo dispositivo em que você já usa o Instagram.',
    }).finally(() => avisosMuseAbertos.delete(janela));
  },
});
let muse = null;
let sincronizadorMuse = null;
let relogioMetricasMuse = null;
let bibliotecaMuse = null;
let iconeMuse = null;
const anexosMuse = new Map();

function pedidoMuseValido(e) {
  try { return e.sender === janelaPrincipal?.webContents && new URL(e.senderFrame.url).origin === servidor; }
  catch { return false; }
}

function tratarMuse(canal, acao) {
  ipcMain.handle(canal, async (e, dados) => {
    if (!pedidoMuseValido(e) || !muse) return { erro: 'Origem inválida.' };
    try { return await acao(dados ?? {}); }
    catch (e) { return { erro: e.message || 'Não consegui abrir o Muse.' }; }
  });
}

tratarMuse('muse-abrir', async ({ contaId, texto }) => {
  const conta = muse.obter(contaId);
  if (texto !== undefined) {
    if (typeof texto !== 'string' || !texto.trim() || texto.length > 20000) throw new Error('Escreva uma mensagem válida.');
    clipboard.writeText(texto);
  }
  await janelasMuse.abrir(conta);
  return { ok: true };
});

// O Muse Mail é um canal oficial para instruções. Abrimos somente um rascunho para revisão do operador.
tratarMuse('muse-metricas-sincronizar', ({ contaId }) => sincronizadorMuse.sincronizar(contaId));
tratarMuse('muse-metricas-automatico', ({ contaId, ligado }) => sincronizadorMuse.automatico(contaId, ligado === true));

tratarMuse('muse-email', async ({ contaId, texto }) => {
  const conta = muse.obter(contaId);
  if (!/^[a-z0-9][a-z0-9._+-]*@muse\.ai$/.test(conta.museEmail ?? '')) throw new Error('Configure o endereço @muse.ai desta conta primeiro.');
  if (typeof texto !== 'string' || !texto.trim() || texto.length > 20000) throw new Error('Escreva uma mensagem válida.');
  const assunto = encodeURIComponent(`Muse · @${conta.usuario}`);
  const corpo = encodeURIComponent(texto.trim());
  await shell.openExternal(`mailto:${conta.museEmail}?subject=${assunto}&body=${corpo}`);
  return { ok: true };
});

tratarMuse('muse-preparar', async ({ contaId, itens }) => {
  const conta = muse.obter(contaId);
  const caminhos = muse.arquivosDaConta(conta.id, itens);
  const pasta = await fs.promises.mkdtemp(path.join(bibliotecaMuse, '.tmp', `muse-${conta.usuario}-`));
  const arquivos = [];
  try {
    for (const [i, origem] of caminhos.entries()) {
      const destino = path.join(pasta, `${String(i + 1).padStart(2, '0')}-${path.basename(origem)}`);
      await fs.promises.copyFile(origem, destino);
      arquivos.push(destino);
    }
    const token = randomUUID();
    anexosMuse.set(conta.id, { token, pasta, arquivos });
    return { token, quantidade: arquivos.length };
  } catch (e) {
    await fs.promises.rm(pasta, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
});

function anexoMuse(contaId, token) {
  muse.obter(contaId);
  const anexo = anexosMuse.get(contaId);
  if (!anexo || anexo.token !== token) throw new Error('Prepare os anexos novamente.');
  return anexo;
}

tratarMuse('muse-pasta', async ({ contaId, token }) => {
  const falha = await shell.openPath(anexoMuse(contaId, token).pasta);
  if (falha) throw new Error(falha);
  return { ok: true };
});

ipcMain.on('muse-arrastar', (e, { contaId, token } = {}) => {
  if (!pedidoMuseValido(e) || janelasMuse.contaAtiva() !== contaId || !iconeMuse || iconeMuse.isEmpty()) return;
  try {
    const { arquivos } = anexoMuse(contaId, token);
    e.sender.startDrag({ file: arquivos[0], files: arquivos, icon: iconeMuse });
  } catch (e) { console.error('Muse: não consegui arrastar o anexo:', e.message); }
});

tratarMuse('muse-fechar', async ({ contaId }) => {
  muse.obter(contaId);
  await janelasMuse.fechar(contaId);
  anexosMuse.delete(contaId);
  return { ok: true };
});

// Só um app aberto por vez: abrir de novo traz a janela existente para a frente.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!janelaPrincipal || janelaPrincipal.isDestroyed()) return;
    if (janelaPrincipal.isMinimized()) janelaPrincipal.restore();
    janelaPrincipal.focus();
  });

  app.whenReady().then(async () => {
    // Nome que o sistema mostra nas notificações do app.
    app.setAppUserModelId('Controle de Modelos');
    // Sem isto, a porta ocupada deixava o processo vivo e escondido, sem nenhuma janela.
    try {
      const iniciado = await iniciar({ escolherPasta: escolherPastaNoWindows, escolherArquivos: escolherArquivosNoWindows,polloSite: { navegadores: navegadoresPollo } });
      fecharServidor = iniciado.fechar;
      vagasPollo = iniciado.vagasPollo;
      muse = iniciado.muse;
      sincronizadorMuse = criarSincronizadorMuse({ muse, metricasMuse: iniciado.metricasMuse });
      if (process.platform === 'darwin') relogioMetricasMuse = setInterval(() => { sincronizadorMuse.sincronizarAtivos().catch(() => {}); }, 5 * 60_000);
      bibliotecaMuse = iniciado.biblioteca;
      app.getFileIcon(process.execPath).then((icon) => { iconeMuse = icon; }).catch(() => {});
      const { porta } = iniciado;
      servidor = `http://127.0.0.1:${porta}`;
      criarJanelaPrincipal();
      setInterval(vigiarGeracoes, VERIFICAR_GERACOES);
    } catch (e) {
      if (e.code === 'EADDRINUSE') dialog.showErrorBox('Controle de Modelos', 'A porta 4877 já está em uso: o app (ou o servidor) já está aberto. Feche-o e abra de novo.');
      else dialog.showErrorBox('Controle de Modelos', 'O app não conseguiu abrir: ' + e.message);
      app.quit();
    }
  });
}

app.on('window-all-closed', () => app.quit());

// Ao fechar, espera o servidor terminar o que estava gravando (até 5 s) para não cortar um arquivo pela metade.
let fecharServidor = null;
let encerrando = false;
app.on('before-quit', (event) => {
  saindo = true;
  clearInterval(relogioMetricasMuse);
  if (encerrando || !fecharServidor) return;
  encerrando = true;
  event.preventDefault();
  const limite = new Promise((resolve) => setTimeout(resolve, 5000));
  Promise.race([Promise.resolve().then(fecharServidor).catch((e) => console.error(e)), limite]).finally(() => app.quit());
});
