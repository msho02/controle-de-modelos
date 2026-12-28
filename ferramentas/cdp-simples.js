// Abre um Chrome sem janela e fala com ele pelo protocolo do Chrome (CDP). Usado só pelos testes do piloto:
// no app, a conexão vem do webContents.debugger do Electron.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const CAMINHOS_WINDOWS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Procura um comando (sem caminho) nas pastas do PATH.
function achouNoPath(nome) {
  return (process.env.PATH ?? '').split(path.delimiter).some((pasta) => pasta && fs.existsSync(path.join(pasta, nome)));
}

function acharNavegador() {
  const candidatos = [process.env.CHROME, 'google-chrome', 'chromium', 'chromium-browser', ...CAMINHOS_WINDOWS].filter(Boolean);
  return candidatos.find((c) => (path.isAbsolute(c) ? fs.existsSync(c) : achouNoPath(c))) ?? null;
}

// Espera a função devolver algo verdadeiro; sem isso no prazo, devolve null.
async function esperarAte(fn, prazoMs, passoMs = 150) {
  const fim = Date.now() + prazoMs;
  for (;;) {
    const valor = await fn();
    if (valor) return valor;
    if (Date.now() >= fim) return null;
    await esperar(passoMs);
  }
}

// Devolve { cdp: { comando, aoEvento }, fechar() }, ou null se não houver navegador.
async function abrirChrome({ caminho = acharNavegador() } = {}) {
  if (!caminho) return null;
  const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'cdp-'));
  // Como root, o Chrome só sobe sem a caixa de areia.
  const rootSemCaixa = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  const processo = spawn(caminho, ['--headless=new', ...rootSemCaixa, '--remote-debugging-port=0', `--user-data-dir=${pasta}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const saiu = new Promise((r) => processo.once('exit', r));

  const fechar = async () => {
    processo.kill();
    await Promise.race([saiu, esperar(3000)]);
    await fsp.rm(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };

  try {
    const porta = await esperarAte(() => {
      try {
        return fs.readFileSync(path.join(pasta, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
      } catch {
        return null;
      }
    }, 20000);
    if (!porta) throw new Error('O Chrome não abriu a porta de depuração.');

    // A aba inicial pode demorar a aparecer na lista.
    const alvo = await esperarAte(async () => {
      try {
        const abas = await (await fetch(`http://127.0.0.1:${porta}/json/list`)).json();
        return abas.find((a) => a.type === 'page')?.webSocketDebuggerUrl ?? null;
      } catch {
        return null;
      }
    }, 20000);
    if (!alvo) throw new Error('O Chrome não listou nenhuma aba.');

    const ws = new WebSocket(alvo);
    await new Promise((resolver, rejeitar) => {
      ws.onopen = resolver;
      ws.onerror = () => rejeitar(new Error('Não consegui conectar ao Chrome.'));
    });

    let proximo = 1;
    const pendentes = new Map();
    const ouvintes = new Set();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id) {
        const p = pendentes.get(msg.id);
        pendentes.delete(msg.id);
        if (msg.error) p.rejeitar(new Error(msg.error.message));
        else p.resolver(msg.result);
        return;
      }
      for (const ouvinte of ouvintes) ouvinte(msg.method, msg.params ?? {});
    };
    const comando = (metodo, params = {}) => new Promise((resolver, rejeitar) => {
      const id = proximo++;
      pendentes.set(id, { resolver, rejeitar });
      ws.send(JSON.stringify({ id, method: metodo, params }));
    });
    await comando('Page.enable');
    await comando('Runtime.enable');

    const cdp = { comando, aoEvento: (fn) => ouvintes.add(fn) };
    return {
      cdp,
      fechar: async () => {
        ws.close();
        await fechar();
      },
    };
  } catch (e) {
    await fechar();
    throw e;
  }
}

module.exports = { abrirChrome, acharNavegador };
