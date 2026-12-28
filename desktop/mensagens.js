// O que a página do RunningHub pode pedir ao app, e como cada pedido é atendido.
// Sem Electron aqui: o main.js usa na ponte de verdade e o ferramentas/harness.js na página simulada.
// A página manda { tipo: 'api', caminho, corpo } (corpo ausente = leitura), { tipo: 'abrirApp' }
// ou qualquer outro tipo (tarefa, saida) vai para /api/captura.

// Só estes caminhos do servidor local podem ser chamados pela página.
const CAMINHOS_PERMITIDOS = /^\/api\/(fila(\/|$)|originais\/arquivo\?|controle$|workflows(\/conferencia)?$|modelos$|legendas\/(preparar|resultado)$)/;

// O fetch normaliza "/api/fila/../controle" e chama outra rota: recusa antes qualquer sinal de subida de pasta.
function caminhoSeguro(c) {
  return typeof c === 'string' && c.startsWith('/api/') && !/\.\.|\\|%2e|%2f|%5c/i.test(c);
}

async function postar(servidor, caminho, corpo) {
  const r = await fetch(`${servidor}${caminho}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  return r.json();
}

// servidor: endereço do servidor local ("http://127.0.0.1:4877"). abrirApp: traz a janela do app para a frente.
async function tratarMensagem(msg, { servidor, abrirApp }) {
  try {
    if (msg.tipo === 'abrirApp') {
      abrirApp();
      return null;
    }
    if (msg.tipo === 'api') {
      if (!caminhoSeguro(msg.caminho) || !CAMINHOS_PERMITIDOS.test(msg.caminho)) return { erro: 'Caminho não permitido' };
      if (msg.corpo === undefined) return (await fetch(`${servidor}${msg.caminho}`)).json();
      return await postar(servidor, msg.caminho, msg.corpo);
    }
    return await postar(servidor, '/api/captura', msg);
  } catch (e) {
    console.error(e);
    return { erro: 'Servidor local indisponível' };
  }
}

module.exports = { tratarMensagem };
