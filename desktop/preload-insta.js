// Preload da janela do Instagram: instala o interceptor antes dos scripts da página e leva os pedidos do botão Baixar ao app.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const ORIGEM = 'https://www.instagram.com';

if (location.origin === ORIGEM) {
  // O interceptor precisa estar na página antes dos fetch do Instagram, senão perde as primeiras respostas.
  // O preload (sandbox) não lê arquivos: o código vem do processo principal.
  const codigo = ipcRenderer.sendSync('insta-codigo');
  let instalado = false;
  try {
    instalado = contextBridge.executeInMainWorld({
      func: (texto) => {
        (0, eval)(texto);
        return !!globalThis.__cmInterceptor;
      },
      args: [codigo],
    });
  } catch { /* o eval pode ser barrado pela política de segurança da página */ }
  if (!instalado) {
    try {
      // executeJavaScript do webFrame não passa pela política de segurança da página.
      webFrame.executeJavaScript(codigo);
    } catch (e) {
      console.error('Não consegui instalar o leitor do Instagram:', e);
    }
  }

  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.origin !== ORIGEM || !e.data || !e.data.__cmInstaPedido) return;
    const { id, msg } = e.data;
    if (!msg || (msg.acao !== 'ping' && msg.acao !== 'mandar')) return;
    let resposta;
    try {
      resposta = await ipcRenderer.invoke('insta', msg);
    } catch (err) {
      resposta = { erro: String((err && err.message) || err) };
    }
    window.postMessage({ __cmInstaResposta: true, id, resposta }, e.origin);
  });
}
