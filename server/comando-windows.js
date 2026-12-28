// No Windows, programa instalado por `npm install -g` (Codex, Claude Code) só existe como "nome.cmd", e o spawn sem shell
// não acha. Aqui o caminho real é resolvido uma vez: .exe se houver; senão o .js que o atalho .cmd chama, rodado pelo node.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Pura: do texto de um atalho .cmd do npm, tira o caminho do .js que ele chama (ou null).
// O atalho tem algo como: "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
function extrairJsDoCmd(texto, pastaDoCmd) {
  const m = /"(?:%~?dp0%?)[\\/]*([^"]+?\.m?js)"/i.exec(String(texto ?? ''));
  return m ? path.join(pastaDoCmd, m[1]) : null;
}

const guardados = new Map();

function descobrir(nome) {
  let achados;
  try {
    achados = execFileSync('where', [nome], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return nome;
  }
  const exe = achados.find((a) => /\.exe$/i.test(a));
  if (exe) return exe;
  const cmd = achados.find((a) => /\.cmd$/i.test(a));
  if (cmd) {
    try {
      const js = extrairJsDoCmd(fs.readFileSync(cmd, 'utf8'), path.dirname(cmd));
      if (js && fs.existsSync(js)) return ['node', js];
    } catch {}
  }
  return nome;
}

// Só no Windows e só para o comando padrão (o que os testes configuram passa direto). Resolve uma vez.
function resolverComando(comando, nomePadrao) {
  if (process.platform !== 'win32' || comando !== nomePadrao) return comando;
  if (guardados.has(nomePadrao)) return guardados.get(nomePadrao);
  const achado = descobrir(nomePadrao);
  // Só guarda se achou de verdade: se instalarem o programa com o app aberto, a próxima chamada já acha.
  if (achado !== nomePadrao) guardados.set(nomePadrao, achado);
  return achado;
}

module.exports = { extrairJsDoCmd, resolverComando };
