const destino = document.getElementById('destino');
chrome.storage.local.get('destino').then((dados) => { destino.value = dados.destino ?? 'local'; });
document.getElementById('salvar').onclick = async () => {
  await chrome.storage.local.set({ destino: destino.value });
  document.getElementById('status').textContent = 'Destino salvo.';
};
