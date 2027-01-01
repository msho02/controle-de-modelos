// Importa respostas do agente cadastrado por meio do Mail do macOS. Nenhum login no Instagram.
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { INICIO, FIM } = require('../server/muse-metricas');
const executar = promisify(execFile);

async function lerRelatoriosMail(endereco) {
  if (process.platform !== 'darwin') throw new Error('A sincronização do Mail está disponível no macOS.');
  if (!/^[a-z0-9][a-z0-9._+-]*@muse\.ai$/.test(endereco ?? '')) throw new Error('Cadastre o endereço Muse Mail da conta.');
  const separador = `\nCDM-${randomUUID()}\n`;
  try {
    const { stdout } = await executar('osascript', [path.join(__dirname, 'muse-mail-metricas.applescript'), endereco, separador],
      { timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
    return stdout.split(separador).flatMap((corpo) => {
      const inicio = corpo.indexOf(INICIO);
      const fim = corpo.indexOf(FIM, inicio + INICIO.length);
      return inicio >= 0 && fim > inicio ? [corpo.slice(inicio, fim + FIM.length)] : [];
    });
  } catch {
    throw new Error('Não consegui consultar o Mail. Confira a conta de e-mail e a permissão do macOS para o Controle de Modelos.');
  }
}

function criarSincronizadorMuse({ muse, metricasMuse, lerMail = lerRelatoriosMail }) {
  const emCurso = new Map();

  function sincronizar(id) {
    if (emCurso.has(id)) return emCurso.get(id);
    const tarefa = (async () => {
      const conta = muse.obter(id);
      try {
        const relatorios = await lerMail(conta.museEmail);
        let importados = 0, invalidos = 0;
        for (const relatorio of relatorios) {
          try { if (metricasMuse.importar(id, relatorio).alterado) importados++; }
          catch { invalidos++; }
        }
        metricasMuse.registrarSincronia(id, invalidos ? `${invalidos} resposta(s) sem dados válidos desta conta.` : '');
        return { lidos: relatorios.length, importados, invalidos };
      } catch (e) {
        metricasMuse.registrarSincronia(id, e.message);
        throw e;
      }
    })();
    emCurso.set(id, tarefa);
    tarefa.finally(() => emCurso.delete(id)).catch(() => {});
    return tarefa;
  }

  async function automatico(id, ligado) {
    if (!ligado) { metricasMuse.configurarAuto(id, false); return { ok: true }; }
    const resultado = await sincronizar(id);
    metricasMuse.configurarAuto(id, true);
    return resultado;
  }

  async function sincronizarAtivos() {
    for (const conta of metricasMuse.contasAuto()) await sincronizar(conta.id).catch(() => {});
  }

  return { sincronizar, automatico, sincronizarAtivos };
}

module.exports = { criarSincronizadorMuse, lerRelatoriosMail };
