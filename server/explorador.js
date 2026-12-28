// Abrir o Explorador do Windows: uma pasta, ou um arquivo já selecionado.
const { execFile, spawn } = require('node:child_process');

function abrirNoExplorador(pasta) {
  spawn('explorer.exe', [pasta], { detached: true, stdio: 'ignore' }).unref();
}

// Abre o Explorador com o arquivo já selecionado (o /select exige a barra e as aspas juntas, por isso o modo verbatim).
function mostrarNoExplorador(caminho) {
  spawn('explorer.exe', [`/select,"${caminho}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
}

// Manda um arquivo ou uma pasta para a Lixeira do Windows (nada é apagado de vez). O caminho vai por variável de
// ambiente para não ter problema de aspas no comando.
function mandarParaLixeira(caminho, ehPasta) {
  const metodo = ehPasta ? 'DeleteDirectory' : 'DeleteFile';
  const script = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${metodo}($env:ALVO_LIXEIRA, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, ALVO_LIXEIRA: caminho }, windowsHide: true, timeout: 60000 },
      (e, _out, err) => (e ? reject(new Error(`Não consegui mandar para a Lixeira: ${String(err || e.message).trim()}`)) : resolve()));
  });
}

module.exports = { abrirNoExplorador, mostrarNoExplorador, mandarParaLixeira };
