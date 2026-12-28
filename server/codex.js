// Um lugar só para chamar o Codex instalado no PC (o `codex exec`, que lê as fotos e devolve texto) e para achar a
// pasta dele. O App Server do GPT Image fica em codex-imagem.js, mas usa o mesmo programa (comandoCodex).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { erro } = require('./base');
const { resolverComando } = require('./comando-windows');

const PRAZO = 10 * 60 * 1000;
const PRAZO_VERSAO = 10 * 1000;
// Quando o Codex não foi achado, a checagem é refeita no máximo a cada 60 s (achado, fica guardado).
const REFAZER_VERSAO_MS = 60 * 1000;
const NAO_ACHEI = 'Não achei o Codex neste PC. Instale e entre na conta do ChatGPT.';

// O programa é sempre o `codex` do PC. Só os testes trocam (um Codex de mentira, ex.: [node, script]).
let comando = 'codex';
let versaoGuardada = null; // { instalado, versao, quando }
function configurar({ comando: novo = 'codex' } = {}) {
  comando = novo;
  versaoGuardada = null;
}
const comandoCodex = () => resolverComando(comando, 'codex');

// Pasta do Codex, onde fica o login (auth.json). CODEX_HOME tem prioridade, como no próprio Codex.
const pastaCodex = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

function rodar(args, entrada, { cwd, prazo }) {
  return new Promise((resolve, reject) => {
    const [cmd, ...antes] = [comandoCodex()].flat();
    let filho;
    try {
      filho = spawn(cmd, [...antes, ...args], { cwd, windowsHide: true });
    } catch {
      return reject(erro('Não consegui abrir o Codex.', 500));
    }
    let saida = '';
    let erros = '';
    const relogio = setTimeout(() => filho.kill(), prazo);
    filho.stdout.on('data', (d) => { saida += d; });
    filho.stderr.on('data', (d) => { erros += d; });
    filho.on('error', (e) => {
      clearTimeout(relogio);
      reject(e.code === 'ENOENT' ? erro(NAO_ACHEI, 500) : erro('Não consegui abrir o Codex.', 500));
    });
    filho.on('close', (codigo) => { clearTimeout(relogio); resolve({ codigo, saida, erros }); });
    filho.stdin.on('error', () => {});
    filho.stdin.end(entrada);
  });
}

// Roda `codex exec` com o pedido (texto) e as imagens anexadas; devolve o texto da resposta. Usa uma pasta
// temporária própria (esquema e resposta) que some no fim; as imagens ficam onde quem chamou as deixou.
async function exec({ imagens = [], pedido, esquema = null, esforco = null }) {
  const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'codex-exec-'));
  try {
    const saidaArq = path.join(pasta, 'resposta.txt');
    // A configuração pessoal do Codex dele aponta para um modelo que a conta do ChatGPT não aceita e liga plugins;
    // o app usa o padrão do Codex, só leitura e sem guardar a sessão.
    const args = ['exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '-C', pasta];
    if (esquema) {
      const esquemaArq = path.join(pasta, 'esquema.json');
      await fsp.writeFile(esquemaArq, JSON.stringify(esquema));
      args.push('--output-schema', esquemaArq);
    }
    if (esforco) args.push('-c', `model_reasoning_effort="${esforco}"`);
    args.push('-o', saidaArq, ...imagens.flatMap((a) => ['-i', a]), '-');
    const r = await rodar(args, pedido, { cwd: pasta, prazo: PRAZO });
    // Sem o arquivo de resposta, a checagem abaixo já conta o erro.
    const texto = await fsp.readFile(saidaArq, 'utf8').catch(() => '');
    if (r.codigo !== 0 || !texto.trim()) {
      const linhas = `${r.erros}\n${r.saida}`.split('\n').filter((l) => /error|erro|refus|denied|limit/i.test(l) && !/rmcp::transport/.test(l));
      const motivo = linhas.at(-1)?.replace(/^.*"message":"([^"]+)".*$/, '$1').slice(0, 300);
      throw erro(`O ChatGPT não devolveu a resposta${motivo ? `: ${motivo}` : '.'} Tente de novo.`, 502);
    }
    return texto;
  } finally {
    await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
  }
}

// Estado do Codex para a tela: se o programa existe (e a versão) e se há login. Achado uma vez, fica guardado;
// não achado, é refeito a cada minuto. O login é olhado na hora (o usuário pode entrar a qualquer momento).
async function verificar() {
  const logado = fs.existsSync(path.join(pastaCodex(), 'auth.json'));
  const agora = Date.now();
  if (!versaoGuardada || (!versaoGuardada.instalado && agora - versaoGuardada.quando >= REFAZER_VERSAO_MS)) {
    try {
      const r = await rodar(['--version'], '', { cwd: undefined, prazo: PRAZO_VERSAO });
      versaoGuardada = { instalado: r.codigo === 0, versao: (r.saida.split(/\r?\n/)[0] ?? '').trim(), quando: agora };
    } catch {
      versaoGuardada = { instalado: false, versao: '', quando: agora };
    }
  }
  return { instalado: versaoGuardada.instalado, versao: versaoGuardada.versao, logado };
}

module.exports = { exec, configurar, comandoCodex, pastaCodex, verificar };
