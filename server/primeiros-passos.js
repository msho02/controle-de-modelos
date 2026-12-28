// Lista "Primeiros passos" da Semana: o que já está pronto e o que falta para usar o app do zero.
const { exec } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pastaCodex } = require('./codex');

const CACHE_MS = 5 * 60_000;

// Roda um comando fixo (nunca vem da tela) só para saber se ele existe neste PC.
function rodaComando(comando) {
  return new Promise((resolve) => {
    exec(comando, { windowsHide: true, timeout: 8000 }, (e) => resolve(!e));
  });
}

function criarPrimeirosPassos({ modelos, telegram, nuvem, pollo, realsnap, polloVideo, rotina, comando = rodaComando, agora = Date.now }) {
  // Resultado dos comandos fica na memória por alguns minutos: o app pergunta a cada minuto.
  const cache = new Map();
  async function existe(comandoCompleto) {
    const guardado = cache.get(comandoCompleto);
    if (guardado && agora() - guardado.quando < CACHE_MS) return guardado.ok;
    const ok = await comando(comandoCompleto);
    cache.set(comandoCompleto, { ok, quando: agora() });
    return ok;
  }

  async function listar() {
    const lista = modelos.listar();
    const t = telegram.publico();
    const n = nuvem.publico();
    const [ffmpeg, codexInstalado] = await Promise.all([existe('ffmpeg -version'), existe('codex --version')]);
    const codexLogado = codexInstalado && fs.existsSync(path.join(pastaCodex(), 'auth.json'));
    const temGrupo = (m) => (t.lugares ?? []).some((l) => l.modeloId === m.id && l.papel !== 'postadas');
    const rotinas = rotina.obter();
    // Sheet, fotos do Wan, rotina e grupo são por modelo: conta só quando todas as modelos têm.
    return [
      { id: 'modelo', feito: lista.length > 0, opcional: false },
      { id: 'sheet', feito: lista.length > 0 && lista.every((m) => !!realsnap.sheetDe(m.id).originalId), opcional: false },
      { id: 'wan', feito: lista.length > 0 && lista.every((m) => polloVideo.fotosWan(m.id).length > 0), opcional: false },
      { id: 'rotina', feito: lista.length > 0 && lista.every((m) => !!rotinas[m.id]), opcional: false },
      // Referência de rosto para os vídeos gerados no Pollo é opcional.
      { id: 'rosto', feito: lista.length > 0 && lista.every((m) => !!m.rosto), opcional: true },
      { id: 'pollo', feito: (pollo?.listarPublico() ?? []).some((c) => c.conectada), opcional: true },
      { id: 'ffmpeg', feito: ffmpeg, opcional: false },
      // Só o carrossel usa o Codex. "detalhe" diz o que falta: instalar ou entrar.
      { id: 'codex', feito: codexLogado, opcional: true, ...(codexLogado ? {} : { detalhe: codexInstalado ? 'entrar' : 'instalar' }) },
      { id: 'telegram', feito: !!t.configurado, opcional: false },
      { id: 'grupo', feito: !!t.configurado && lista.length > 0 && lista.every(temGrupo), opcional: false },
      { id: 'estoque', feito: !!t.estoque, opcional: false },
      { id: 'agenda', feito: !!t.agenda, opcional: true },
      { id: 'nuvem', feito: n.saude?.situacao === 'ok', opcional: true, ...(n.saude?.situacao === 'atualizar' ? { detalhe: 'desatualizada' } : {}) },
    ];
  }

  return { listar };
}

module.exports = { criarPrimeirosPassos };
