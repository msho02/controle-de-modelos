// Ponte exclusiva da janela local do Controle de Modelos para o Muse e seus anexos.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('controleMuse', {
  abrir: (contaId, texto) => ipcRenderer.invoke('muse-abrir', { contaId, texto }),
  sincronizarMetricas: (contaId) => ipcRenderer.invoke('muse-metricas-sincronizar', { contaId }),
  automaticoMetricas: (contaId, ligado) => ipcRenderer.invoke('muse-metricas-automatico', { contaId, ligado }),
  email: (contaId, texto) => ipcRenderer.invoke('muse-email', { contaId, texto }),
  preparar: (contaId, itens) => ipcRenderer.invoke('muse-preparar', { contaId, itens }),
  pasta: (contaId, token) => ipcRenderer.invoke('muse-pasta', { contaId, token }),
  arrastar: (contaId, token) => ipcRenderer.send('muse-arrastar', { contaId, token }),
  fechar: (contaId) => ipcRenderer.invoke('muse-fechar', { contaId }),
});
