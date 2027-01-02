// Leva as mensagens da página até o processo principal e devolve as respostas.
const { contextBridge, ipcRenderer } = require('electron');

window.addEventListener('message', async (evento) => {
  if (evento.origin !== location.origin || !evento.data?.__controleModelos) return;
  const { id, msg } = evento.data;
  const resposta = await ipcRenderer.invoke('controle', msg);
  if (id !== undefined) window.postMessage({ __controleResposta: true, id, resposta }, location.origin);
});

contextBridge.exposeInMainWorld('controleDesktop', true);
