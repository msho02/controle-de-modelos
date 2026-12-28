// Concat: o editor de vídeo padrão do app. Conversa com o Concat pelo modo headless (MCP por stdio, uma mensagem JSON por linha).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { erro } = require('./base');

const TEMPO_PADRAO = 60 * 1000;
// A exportação pode levar vários minutos: a espera do export_wait tem prazo maior.
const TEMPO_EXPORTAR = 15 * 60 * 1000;

// Onde o instalador do Concat põe o programa (pasta do usuário, sem pedir administrador).
function concatPadrao() {
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Programs', 'Concat', 'concat.exe');
}

// Cliente do Concat: sessao(fn) abre o Concat headless, faz o initialize, entrega tool(nome, args) para fn e fecha o processo no fim.
// tool devolve o resultado do comando (structuredContent) e lança erro se o Concat recusou.
function criarClienteConcat({ exe }) {
  async function sessao(fn) {
    if (!fs.existsSync(exe)) throw erro('O Concat não foi encontrado. Instale o Concat ou escolha o CapCut em Ajustes › Vídeos.');
    const proc = spawn(exe, ['--mcp', 'headless'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    // Sem isso, um Concat que cai derruba o app inteiro (o erro de escrita ou de inicialização sai como evento).
    proc.stdin.on('error', () => {});
    proc.stderr.resume();

    // Pedidos esperando resposta, pelo número. Se o processo cai, todos recebem o erro.
    const pendentes = new Map();
    let proximoId = 1;
    let sobra = '';
    const derrubar = (motivo) => {
      for (const p of pendentes.values()) p.falha(motivo);
      pendentes.clear();
    };
    proc.on('error', (e) => derrubar(erro(`Não consegui abrir o Concat: ${e.message}`)));
    proc.on('exit', () => derrubar(erro('O Concat fechou antes de responder.')));
    // O stdout chega em pedaços: junta até a quebra de linha, uma mensagem JSON por linha.
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (pedaco) => {
      sobra += pedaco;
      let fim;
      while ((fim = sobra.indexOf('\n')) >= 0) {
        const linha = sobra.slice(0, fim).trim();
        sobra = sobra.slice(fim + 1);
        if (!linha) continue;
        let msg;
        try { msg = JSON.parse(linha); } catch { continue; }
        const p = pendentes.get(msg.id);
        if (p) {
          pendentes.delete(msg.id);
          p.ok(msg);
        }
      }
    });

    const chamar = (metodo, params, tempo) => new Promise((ok, falha) => {
      const id = proximoId++;
      const relogio = setTimeout(() => {
        pendentes.delete(id);
        falha(erro(`O Concat não respondeu a tempo (${metodo}).`));
      }, tempo);
      pendentes.set(id, {
        ok: (msg) => { clearTimeout(relogio); ok(msg); },
        falha: (e) => { clearTimeout(relogio); falha(e); },
      });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: metodo, params })}\n`);
    });

    const tool = async (nome, args = {}) => {
      const tempo = nome === 'export_wait' ? TEMPO_EXPORTAR : TEMPO_PADRAO;
      const msg = await chamar('tools/call', { name: nome, arguments: args }, tempo);
      if (msg.error) throw erro(`Concat: ${msg.error.message ?? 'o comando falhou'}`);
      const r = msg.result ?? {};
      const texto = r.content?.[0]?.text ?? '';
      if (r.isError) throw erro(texto || `O Concat recusou o comando ${nome}.`);
      if (r.structuredContent !== undefined) return r.structuredContent;
      try { return JSON.parse(texto); } catch { return texto; }
    };

    try {
      const inicio = await chamar('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'controle-modelos', version: '1' } }, TEMPO_PADRAO);
      if (inicio.error) throw erro(`Concat: ${inicio.error.message ?? 'não iniciou'}`);
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return await fn(tool);
    } finally {
      proc.kill();
    }
  }
  return { sessao };
}

// Um projeto está aberto na janela do Concat se o arquivo de trava existe e o processo dela ainda vive.
function projetoAbertoNaJanela(pasta) {
  let pid;
  try {
    pid = Number(fs.readFileSync(path.join(pasta, 'concat.lock'), 'utf8').split(/\r?\n/)[0]);
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: o processo existe, só não é nosso. Conta como vivo.
    return e.code === 'EPERM';
  }
}

// Marca do projeto (tamanho e data do concat.json): muda quando o Concat salva. Null se o projeto não tem o arquivo.
function assinaturaProjeto(pasta) {
  try {
    const info = fs.statSync(path.join(pasta, 'concat.json'));
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

// Abre a janela do Concat direto no projeto. Solta do app, para a janela não fechar junto com ele.
function abrirJanelaConcat(exe, pasta) {
  if (process.platform !== 'win32') return;
  const proc = spawn(exe, ['--project', pasta], { detached: true, stdio: 'ignore' });
  proc.on('error', (e) => console.error('Não consegui abrir o Concat:', e.message));
  proc.unref();
}

module.exports = { concatPadrao, criarClienteConcat, projetoAbertoNaJanela, assinaturaProjeto, abrirJanelaConcat };
