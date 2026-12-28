// Um lugar só para chamar o Claude Code instalado no PC em modo sem conversa (`claude -p`): lê as fotos e devolve texto.
// Como o codex.js, mas só pode ler (a ferramenta Read) e não guarda a sessão.
const { spawn } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { erro } = require('./base');
const { resolverComando } = require('./comando-windows');

const PRAZO = 5 * 60 * 1000;
// Sempre o Opus para ler as fotos, seja qual for o modelo padrão do Claude Code do PC (que ele pode trocar para programar).
const ARGS = ['-p', '--model', 'opus', '--allowedTools', 'Read', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text'];

// O programa é sempre o `claude` do PC. Só os testes trocam (um Claude de mentira, ex.: [node, script]).
// `maxSimultaneos`: quantos `claude -p` rodam ao mesmo tempo (cada um abre um programa pesado); o resto espera a vez.
let comando = 'claude';
let maxSimultaneos = 3;
function configurar({ comando: novo = 'claude', maxSimultaneos: max = 3 } = {}) {
  comando = novo;
  maxSimultaneos = max;
}

// Freio: os `claude -p` em andamento não passam de `maxSimultaneos`; os outros esperam numa fila (a ordem de chegada).
let emAndamento = 0;
const esperando = [];
function pegarVaga() {
  if (emAndamento < maxSimultaneos) {
    emAndamento++;
    return Promise.resolve();
  }
  return new Promise((resolver) => esperando.push(resolver));
}
// A vaga passa direto para o próximo da fila; se ninguém espera, ela fica livre.
function soltarVaga() {
  const proximo = esperando.shift();
  if (proximo) proximo();
  else emAndamento--;
}

function rodar(args, entrada, { cwd, prazo }) {
  return new Promise((resolve, reject) => {
    const [cmd, ...antes] = [resolverComando(comando, 'claude')].flat();
    let filho;
    try {
      filho = spawn(cmd, [...antes, ...args], { cwd, windowsHide: true });
    } catch {
      return reject(erro('Não consegui abrir o Claude Code.', 500));
    }
    let saida = '';
    let erros = '';
    const relogio = setTimeout(() => filho.kill(), prazo);
    filho.stdout.on('data', (d) => { saida += d; });
    filho.stderr.on('data', (d) => { erros += d; });
    filho.on('error', (e) => {
      clearTimeout(relogio);
      reject(e.code === 'ENOENT' ? erro('Não achei o Claude Code neste PC.', 500) : erro('Não consegui abrir o Claude Code.', 500));
    });
    filho.on('close', (codigo) => { clearTimeout(relogio); resolve({ codigo, saida, erros }); });
    // O pedido vai pela entrada padrão (não pela linha de comando).
    filho.stdin.on('error', () => {});
    filho.stdin.end(entrada);
  });
}

// Mensagem de erro: limite de uso e login têm texto próprio (a fila para com eles, como no Codex).
function motivoDoErro(r) {
  const linhas = `${r.erros}\n${r.saida}`.split('\n').filter((l) => /error|limit|login|auth/i.test(l));
  const todas = linhas.join('\n');
  if (/limit/i.test(todas)) return 'O Claude chegou ao limite de uso. Tente mais tarde.';
  if (/login|auth/i.test(todas)) return 'Entre no Claude Code neste PC.';
  const motivo = linhas.at(-1)?.trim().slice(0, 300);
  return `O Claude não devolveu a resposta${motivo ? `: ${motivo}` : ''}. Tente de novo.`;
}

// Roda o `claude -p` com o pedido (texto) e as imagens anexadas; devolve o texto da resposta. As imagens são copiadas
// para uma pasta temporária (foto-1.jpg, foto-2.jpg…) que some no fim; quem chamou mantém os arquivos originais.
async function exec({ imagens = [], pedido }) {
  const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-exec-'));
  try {
    const nomes = [];
    for (const [i, origem] of imagens.entries()) {
      const nome = `foto-${i + 1}.jpg`;
      await fsp.copyFile(origem, path.join(pasta, nome));
      nomes.push(nome);
    }
    const enviado = nomes.length ? `Leia ${nomes.join(', ')} nesta pasta (use a ferramenta Read).\n\n` + pedido : pedido;
    await pegarVaga();
    let r;
    try {
      r = await rodar(ARGS, enviado, { cwd: pasta, prazo: PRAZO });
    } finally {
      soltarVaga();
    }
    if (r.codigo !== 0 || !r.saida.trim()) throw erro(motivoDoErro(r), 502);
    return r.saida;
  } finally {
    await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { exec, configurar };
