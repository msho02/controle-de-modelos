// Ponte local para o Tailscale Serve. O servidor principal aceita apenas Host localhost;
// esta ponte valida o nome da tailnet e a origem do navegador antes de encaminhar ao localhost.
const http = require('node:http');

const hostTailnet = String(process.env.TAILSCALE_SERVE_HOST ?? '').trim().toLowerCase();
if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.ts\.net$/.test(hostTailnet)) {
  throw new Error('Defina TAILSCALE_SERVE_HOST com o nome HTTPS .ts.net deste dispositivo.');
}

const origemTailnet = `https://${hostTailnet}`;
const hostInterno = '127.0.0.1:4877';
const portaPonte = 4878;

function pedidoPermitido(req) {
  const host = String(req.headers.host ?? '').toLowerCase();
  if (host !== hostTailnet && host !== `${hostTailnet}:443`) return false;
  const origem = req.headers.origin;
  return !origem || origem === origemTailnet;
}

// A ponte já confere o domínio e a origem públicos. Ao chamar o servidor local,
// remove os cabeçalhos do Serve para ele tratar a chamada como localhost também.
function cabecalhosLocais(req) {
  const headers = { ...req.headers, host: hostInterno };
  for (const nome of Object.keys(headers)) {
    const chave = nome.toLowerCase();
    if (chave.startsWith('tailscale-user-') || chave.startsWith('x-forwarded-') || chave === 'forwarded') delete headers[nome];
  }
  if (req.headers.origin) headers.origin = `http://${hostInterno}`;
  return headers;
}

function encaminhar(req, res) {
  if (!pedidoPermitido(req)) {
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ erro: 'Origem não permitida' }));
    return;
  }

  const headers = cabecalhosLocais(req);
  const paraApp = http.request({
    hostname: '127.0.0.1',
    port: 4877,
    method: req.method,
    path: req.url,
    headers,
  }, (resposta) => {
    res.writeHead(resposta.statusCode ?? 502, resposta.headers);
    resposta.pipe(res);
  });
  paraApp.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ erro: 'O app local não está aberto.' }));
  });
  req.pipe(paraApp);
}

const ponte = http.createServer(encaminhar);

ponte.on('upgrade', (req, socket, head) => {
  if (!pedidoPermitido(req)) return socket.destroy();
  const headers = cabecalhosLocais(req);
  const paraApp = http.request({
    hostname: '127.0.0.1', port: 4877, method: req.method, path: req.url, headers,
  });
  paraApp.on('upgrade', (resposta, socketApp, headApp) => {
    const linhas = [`HTTP/1.1 ${resposta.statusCode} ${resposta.statusMessage}`];
    for (const [nome, valor] of Object.entries(resposta.headers)) {
      if (Array.isArray(valor)) for (const item of valor) linhas.push(`${nome}: ${item}`);
      else if (valor !== undefined) linhas.push(`${nome}: ${valor}`);
    }
    socket.write(`${linhas.join('\r\n')}\r\n\r\n`);
    if (headApp.length) socket.write(headApp);
    if (head.length) socketApp.write(head);
    socketApp.pipe(socket).pipe(socketApp);
  });
  paraApp.on('error', () => socket.destroy());
  paraApp.end();
});

ponte.listen(portaPonte, '127.0.0.1', () => {
  console.log(`Ponte Tailscale ativa em http://127.0.0.1:${portaPonte} para ${hostTailnet}`);
});
