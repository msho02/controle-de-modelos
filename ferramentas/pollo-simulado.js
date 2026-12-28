// Sobe a página simulada da Pollo e imprime o endereço, para abrir no navegador e olhar à mão.
// Uso: node ferramentas/pollo-simulado.js [modo] [porta]   (modo: normal, deslogado, recusar, mudo, falhar)
const { subirPolloSimulado } = require('./pollo-simulado/servidor');

(async () => {
  const [modo = 'normal', porta = '4881'] = process.argv.slice(2);
  const sim = await subirPolloSimulado({ modo, porta: Number(porta) });
  console.log(`Página simulada da Pollo em ${sim.url}/video (modo: ${modo}). Ctrl+C para parar.`);
  process.on('SIGINT', async () => {
    await sim.fechar();
    process.exit(0);
  });
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
