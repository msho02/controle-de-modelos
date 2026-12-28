// Geração de vídeo com Wan 3.0 no Pollo AI:
// Corta vídeos em partes (padrão 15 s), envia todas ao Pollo de uma vez,
// junta tudo no final com o FFmpeg e restaura a trilha de áudio original.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const ffmpeg = require('./ffmpeg');
const { erro, lerJson, gravarJson } = require('./base');

const PROMPT_PADRAO = "Edit Video 1 using the reference images as the appearance reference for the main female character. Replace only the main woman with the character shown in the reference images. Preserve the reference character's facial features, hairstyle, skin and body proportions. Take her clothing and accessories from the original woman in Video 1, except piercings, fitted naturally to her body. Keep her appearance consistent throughout the video, with no tattoos or piercings. Use Video 1 as the motion and performance reference. Follow the original woman's poses, movements, gestures, facial expressions, gaze, and action timing as closely as possible. Preserve the original camera angles, camera movement, framing, lighting, background, environment, scene transitions, audio, and video duration. Keep all other people unchanged and never put her face or body on anyone else. Remove captions, subtitles, text overlays, watermarks, logos and usernames, reconstructing the background beneath them. Do not add any new text. Maintain photorealistic detail, natural motion, anatomically consistent features, and stable facial identity across all shots.";
// As regras de partes e as opções aceitas ficam em server/public/partes-wan.js (a tela usa o mesmo arquivo).
const {
  TEMPO_MINIMO_PARTE, TEMPO_LIMITE_PARTE, MAX_FOTOS, MODELOS_WAN, FORMATOS_WAN, RESOLUCOES_WAN, AUDIOS_WAN,
  calcularPartes, duracaoPollo,
} = require('./public/partes-wan');
const PADRAO_PREFS = { prompt: PROMPT_PADRAO, modelo: 'wan-v3-0',resolucao: '720p', formato: '9:16', tempoPorParte: TEMPO_LIMITE_PARTE, audio: 'original', simultaneas: 1 };

// Valida as preferências; o que vier inválido cai no valor de "base".
function validarPreferencias(entrada, base = PADRAO_PREFS) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const tempo = parseInt(e.tempoPorParte, 10);
  const simultaneas = typeof e.simultaneas === 'string' && /^\d+$/.test(e.simultaneas.trim()) ? parseInt(e.simultaneas, 10) : e.simultaneas;
  return {
    prompt: typeof e.prompt === 'string' && e.prompt.trim() ? e.prompt.slice(0, 20000) : base.prompt,
    modelo: MODELOS_WAN.includes(e.modelo) ? e.modelo : base.modelo,
    resolucao: RESOLUCOES_WAN.includes(e.resolucao) ? e.resolucao : base.resolucao,
    formato: FORMATOS_WAN.includes(e.formato) ? e.formato : base.formato,
    tempoPorParte: Number.isFinite(tempo) && tempo >= TEMPO_MINIMO_PARTE ? Math.min(tempo, TEMPO_LIMITE_PARTE) : base.tempoPorParte,
    audio: AUDIOS_WAN.includes(e.audio) ? e.audio : base.audio,
    simultaneas: Number.isInteger(simultaneas) && simultaneas >= 1 && simultaneas <= 10 ? simultaneas : base.simultaneas,
  };
}

// Lê os `pts_time:` que o filtro showinfo escreve no stderr: segundos com 1 casa,
// ordenados, sem repetidos e sem trocas a menos de 0,3 s uma da outra.
function lerTrocasDeCena(texto) {
  const tempos = [];
  for (const m of String(texto || '').matchAll(/pts_time:\s*(-?\d+(?:\.\d+)?)/g)) {
    const t = Math.round(parseFloat(m[1]) * 10) / 10;
    if (Number.isFinite(t) && t > 0) tempos.push(t);
  }
  tempos.sort((a, b) => a - b);
  const lista = [];
  for (const t of tempos) {
    if (!lista.length || t - lista[lista.length - 1] >= 0.3 - 1e-9) lista.push(t);
  }
  return lista;
}

// concat.txt: `outpoint` aponta a duração real de cada parte, porque o Pollo devolve a parte
// arredondada para cima e isso empurraria a emenda seguinte.
function montarConcat(caminhos, partes) {
  return caminhos.map((c, i) => {
    const linha = `file '${path.resolve(c).replace(/'/g, "'\\''")}'`;
    const d = partes?.[i]?.duracao;
    return Number.isFinite(d) ? `${linha}\noutpoint ${Math.round(d * 1000) / 1000}` : linha;
  }).join('\n');
}

// Cortes alinhados aos quadros: cada fronteira vai para o quadro mais perto, para a imagem não atrasar em relação
// ao som (o corte por segundo inteiro cai fora do quadro). Cada corte começa 0,5 ms antes do quadro, e a emenda
// termina 2 ms antes da próxima parte, para o arredondamento não pegar um quadro a mais. Sem tempos, vale o corte antigo.
function alinharAosQuadros(tempos, inicioTrecho, fimTrecho, partes) {
  const r4 = (n) => Math.round(n * 10000) / 10000;
  if (!tempos?.length) {
    return {
      inicio: inicioTrecho,
      duracao: r4(fimTrecho - inicioTrecho),
      cortes: partes.map((p) => ({ ss: r4(inicioTrecho + p.inicio), duracao: p.duracao, outpoint: p.duracao })),
    };
  }
  const maisPerto = (t) => tempos.reduce((melhor, q) => (Math.abs(q - t) < Math.abs(melhor - t) ? q : melhor));
  // Fronteiras (início do trecho e início de cada parte, em tempo absoluto). Se duas caírem no mesmo quadro,
  // a segunda fica no tempo original dela, para as fronteiras seguirem crescentes.
  const originais = partes.map((p) => inicioTrecho + p.inicio);
  const fronteiras = [];
  for (const t of originais) {
    const q = maisPerto(t);
    const anterior = fronteiras.length ? fronteiras[fronteiras.length - 1] : -Infinity;
    fronteiras.push(q > anterior && q < fimTrecho ? q : t);
  }
  const cortes = fronteiras.map((b, i) => {
    const proxima = i < fronteiras.length - 1 ? fronteiras[i + 1] : fimTrecho;
    return {
      ss: r4(Math.max(0, b - 0.0005)),
      duracao: r4(proxima - b),
      outpoint: i < fronteiras.length - 1 ? r4(proxima - b - 0.002) : r4(fimTrecho - b),
    };
  });
  return { inicio: r4(fronteiras[0]), duracao: r4(fimTrecho - fronteiras[0]), cortes };
}

// Argumentos do FFmpeg: cada parte começa em (início do trecho + início da parte).
// O -ss arredonda para baixo (0,1 ms): arredondar para cima podia cair depois do quadro e atrasar a imagem.
function argumentosCorte(origem, destino, inicioTrecho, parte) {
  const ss = Math.floor((inicioTrecho + parte.inicio) * 10000 + 1e-6) / 10000;
  return ['-loglevel', 'error', '-y', '-ss', String(ss), '-i', origem, '-t', String(Math.round(parte.duracao * 1000) / 1000), '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-an', destino];
}
function argumentosAudio(origem, destino, inicioTrecho, duracaoTrecho) {
  return ['-loglevel', 'error', '-y', '-ss', String(inicioTrecho), '-i', origem, '-t', String(Math.round(duracaoTrecho * 1000) / 1000), '-vn', '-c:a', 'aac', destino];
}

// Junta as partes geradas na ordem e aplica a escolha de áudio. Usada pela API e pelo site da Pollo.
// Cada parte é cortada pelo filtro `trim` (pelos quadros), não pelo `outpoint` do concat demuxer: o outpoint corta
// pelo DTS e, com quadros B, deixava um quadro a mais no fim de cada parte (a imagem atrasava na emenda).
async function juntarPartes({ caminhosGerados, partes, duracao, audio, caminhoAudioOriginal, pastaTrabalho, destino }) {
  const temArquivoAudio = !!caminhoAudioOriginal && fs.existsSync(caminhoAudioOriginal);
  const n = caminhosGerados.length;
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const duracaoDe = (i) => (Number.isFinite(partes?.[i]?.duracao) ? r4(partes[i].duracao) : null);
  const entradas = caminhosGerados.flatMap((c) => ['-i', c]);
  const filtros = [];
  const cadeiaV = [];
  for (let i = 0; i < n; i++) {
    const d = duracaoDe(i);
    filtros.push(`[${i}:v]${d === null ? '' : `trim=duration=${d},`}setpts=PTS-STARTPTS,setsar=1[v${i}]`);
    cadeiaV.push(`[v${i}]`);
  }
  const videoConcat = `${cadeiaV.join('')}concat=n=${n}:v=1:a=0[v]`;
  // O vídeo é re-codificado na junção para o corte cair no quadro certo.
  const videoJunta = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p'];
  const apara = ['-t', String(r4(duracao))];
  const tempoJunta = 180_000;
  const falhaJunta = { prazo: tempoJunta, mensagem: 'O FFmpeg não conseguiu juntar as partes do vídeo.' };
  let mapas;
  if (audio === 'original' && temArquivoAudio) {
    // Concatena vídeos e aplica o áudio original por cima
    entradas.push('-i', caminhoAudioOriginal);
    filtros.push(videoConcat);
    mapas = ['-map', '[v]', '-map', `${n}:a`, '-c:a', 'aac', '-shortest'];
  } else if (audio === 'mudo') {
    filtros.push(videoConcat);
    mapas = ['-map', '[v]', '-an'];
  } else {
    // 'gerado' (mantém o áudio das partes) ou original sem trilha: só junta. Sem som em alguma parte, sai sem som.
    const temSom = await Promise.all(caminhosGerados.map((c) => ffmpeg.temAudio(c)));
    if (temSom.every(Boolean)) {
      for (let i = 0; i < n; i++) {
        const d = duracaoDe(i);
        filtros.push(`[${i}:a]${d === null ? '' : `atrim=duration=${d},`}asetpts=PTS-STARTPTS[a${i}]`);
      }
      filtros.push(`${caminhosGerados.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[v][a]`);
      mapas = ['-map', '[v]', '-map', '[a]', '-c:a', 'aac'];
    } else {
      filtros.push(videoConcat);
      mapas = ['-map', '[v]', '-an'];
    }
  }
  await ffmpeg.gravar([
    '-loglevel', 'error', '-y',
    ...entradas,
    '-filter_complex', filtros.join(';'),
    ...mapas,
    ...videoJunta,
    ...apara,
    destino,
  ], destino, falhaJunta);
}

// Créditos aproximados por segundo caso a estimativa da API falhe
const CREDITOS_POR_SEGUNDO = {
  'wan-v3-0': { '480p': 3, '720p': 6, '1080p': 12 },
  'wan-v3-0-prime': { '480p': 5, '720p': 9, '1080p': 18 },
};

const lerResposta = (r) => r?.structuredContent ?? JSON.parse(r?.content?.[0]?.text || '{}');

const LIMITE_ESPERA_MS = 40 * 60 * 1000; // passou disso: etapa 'demorando' (continua consultando)
const LIMITE_DESISTIR_MS = 4 * 60 * 60 * 1000;
const ESPERA_DEMORANDO_MS = 60 * 1000;
const ESPERA_OCUPADO_MS = 2 * 60 * 1000;
const OCUPADO = /concurrent|too many|limit|busy/i;
const FALHAS_STATUS_MAX = 10;
const DIAS_GUARDAR_JOBS = 7;

// Lê a resposta de uma tarefa do get_generation_status. A situação real fica em generations[0];
// `status`/`outputs`/`videoUrl` no nível da tarefa são só reserva.
function lerSituacaoTarefa(tinfo) {
  if (!tinfo || typeof tinfo !== 'object') return { situacao: 'processando', url: null, motivo: null };
  if (tinfo.error) return { situacao: 'falhou', url: null, motivo: String(tinfo.error) };
  const g = Array.isArray(tinfo.generations) ? tinfo.generations[0] : null;
  const st = String(g?.status ?? tinfo.status ?? '').toLowerCase();
  const url = g?.url || tinfo.outputs?.[0]?.url || tinfo.videoUrl || null;
  if (st === 'failed' || st === 'fail' || st === 'error') {
    return { situacao: 'falhou', url: null, motivo: g?.failMsg || tinfo.failMsg || 'Falha no processamento pelo Pollo' };
  }
  if ((st === 'succeed' || st === 'success' || st === 'succeeded') && url) return { situacao: 'pronta', url, motivo: null };
  return { situacao: 'processando', url: null, motivo: null };
}

// Mensagem em português para o motivo (em inglês) que o Pollo devolve.
function traduzirMotivoPollo(msg, parte) {
  const m = String(msg || '').trim();
  if (/sensitive|flagged|nsfw|moderat|inappropriate|policy/i.test(m)) return 'O Pollo recusou este vídeo: foi marcado como conteúdo sensível. Os créditos dessa parte voltaram. Tente outro vídeo ou outro trecho.';
  if (/credit|insufficient|balance/i.test(m)) return 'Créditos insuficientes no Pollo.';
  if (/timeout|timed out/i.test(m)) return 'O Pollo demorou demais e cancelou.';
  return `O Pollo recusou a parte ${parte || 1}: ${m || 'motivo não informado'}`;
}

// urlDaFoto(modeloId, id): endereço da miniatura de uma foto de referência (a camada de rotas monta).
function criarPolloVideo({ pollo, originais, modelos, videos, pastaTemp, arquivoPreferencias = null, arquivoJobs = null, intervaloMs = 6000, urlDaFoto = () => null, limiteEsperaMs = LIMITE_ESPERA_MS, limiteDesistirMs = LIMITE_DESISTIR_MS, intervaloDemorandoMs = ESPERA_DEMORANDO_MS, esperaOcupadoMs = ESPERA_OCUPADO_MS, outrasOcupadas = () => 0 }) {
  const jobs = new Map(); // taskId -> job status

  // ---- Jobs em arquivo: sobrevivem ao app ser fechado no meio da geração ----
  const CAMPOS_JOB = ['id', 'taskId', 'status', 'etapa', 'progresso', 'erro', 'motivoOriginal', 'parte', 'linkPollo', 'partesProntas', 'partesTotal', 'iniciadoEm', 'gerandoDesde', 'atualizadoEm', 'contaId', 'tarefasPollo', 'partes', 'inicio', 'fim', 'audio', 'opcoes', 'pedido', 'creditos', 'naFilaDesde', 'titulo', 'modeloId', 'esperarAte', 'urlsProntas', 'concluidoEm'];
  function gravarJobs() {
    if (!arquivoJobs) return;
    try {
      const limite = Date.now() - DIAS_GUARDAR_JOBS * 86_400_000;
      const lista = [];
      for (const [taskId, j] of jobs) {
        j.atualizadoEm = new Date().toISOString();
        if (j.status !== 'processando' && j.status !== 'aguardando' && Date.parse(j.iniciadoEm) < limite) { jobs.delete(taskId); continue; }
        const o = {};
        for (const k of CAMPOS_JOB) if (j[k] !== undefined) o[k] = j[k];
        lista.push(o);
      }
      gravarJson(arquivoJobs, { jobs: lista });
    } catch {}
  }

  function carregarJobs() {
    if (!arquivoJobs) return [];
    let lista = [];
    try {
      const j = lerJson(arquivoJobs, null);
      if (Array.isArray(j?.jobs)) lista = j.jobs;
    } catch {}
    const retomar = [];
    for (const j of lista) {
      if (!j || typeof j.taskId !== 'string') continue;
      const job = { ...j, cancelado: false };
      jobs.set(job.taskId, job);
      if (job.status === 'processando') {
        const aceitas = Array.isArray(job.tarefasPollo) ? job.tarefasPollo.filter(Boolean).length : 0;
        const total = Array.isArray(job.tarefasPollo) ? job.tarefasPollo.length : 0;
        if (aceitas > 0 && aceitas === total) {
          retomar.push(job); // já pago: continua sempre, mesmo acima do limite
        } else if (aceitas > 0) {
          job.status = 'erro';
          job.erro = `O app foi fechado durante o envio ao Pollo. ${aceitas} de ${total} partes já ${aceitas === 1 ? 'foi enviada e cobrada' : 'foram enviadas e cobradas'}. Use "Tentar de novo" para enviar só as que faltam.`;
          job.progresso = job.erro;
        } else if (job.etapa === 'enviando') {
          job.status = 'erro';
          job.erro = 'O app foi fechado no momento de enviar ao Pollo. Alguma parte pode ter sido cobrada: confira no site do Pollo antes de tentar de novo.';
          job.progresso = job.erro;
        } else {
          job.status = 'erro';
          job.erro = 'O app foi fechado antes de enviar ao Pollo. Nenhum crédito foi gasto. Tente de novo.';
          job.progresso = job.erro;
        }
      }
    }
    return retomar;
  }

  // ---- Arquivo de preferências: opções, prompts salvos e fotos do Wan por modelo ----
  function lerArquivo() {
    try {
      if (arquivoPreferencias) {
        const j = lerJson(arquivoPreferencias, null);
        if (j && typeof j === 'object' && !Array.isArray(j)) return j;
      }
    } catch {}
    return {};
  }

  // Lê tudo já validado. Sempre existe o prompt 'padrao'; o `prompt` antigo vira o texto dele (migração).
  function estadoCompleto() {
    const raw = lerArquivo();
    const simples = validarPreferencias(raw);
    delete simples.prompt;
    const prompts = [];
    if (Array.isArray(raw.prompts)) {
      for (const p of raw.prompts) {
        if (!p || typeof p.id !== 'string' || !p.id || typeof p.nome !== 'string' || !p.nome.trim() || typeof p.texto !== 'string' || !p.texto.trim()) continue;
        if (prompts.some((x) => x.id === p.id)) continue;
        prompts.push({ id: p.id, nome: p.nome.trim().slice(0, 40), texto: p.texto.slice(0, 20000) });
      }
    }
    if (!prompts.some((p) => p.id === 'padrao')) {
      const antigo = typeof raw.prompt === 'string' && raw.prompt.trim() && raw.prompt !== PROMPT_PADRAO ? raw.prompt.slice(0, 20000) : PROMPT_PADRAO;
      prompts.unshift({ id: 'padrao', nome: 'Padrão', texto: antigo });
    } else {
      prompts.sort((a, b) => (b.id === 'padrao') - (a.id === 'padrao'));
    }
    const promptPadraoId = prompts.some((p) => p.id === raw.promptPadraoId) ? raw.promptPadraoId : 'padrao';
    const fotos = {};
    if (raw.fotos && typeof raw.fotos === 'object' && !Array.isArray(raw.fotos)) {
      for (const [k, v] of Object.entries(raw.fotos)) {
        if (Array.isArray(v)) fotos[k] = [...new Set(v.filter((x) => typeof x === 'string' && x))].slice(0, MAX_FOTOS);
      }
    }
    // Fotos marcadas como rosto, por modelo (sem marca gravada, vale o papel da foto)
    const rostos = {};
    if (raw.rostos && typeof raw.rostos === 'object' && !Array.isArray(raw.rostos)) {
      for (const [k, v] of Object.entries(raw.rostos)) {
        if (Array.isArray(v)) rostos[k] = [...new Set(v.filter((x) => typeof x === 'string' && x))].slice(0, MAX_FOTOS);
      }
    }
    // Grupos extras de fotos do Wan por modelo (o 'padrao' fica em fotos/rostos acima). Padrão ausente = 'padrao'
    const listaDeIds = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x))].slice(0, MAX_FOTOS) : []);
    const grupos = {};
    if (raw.grupos && typeof raw.grupos === 'object' && !Array.isArray(raw.grupos)) {
      for (const [modeloId, itens] of Object.entries(raw.grupos)) {
        if (!Array.isArray(itens)) continue;
        const ids = new Set();
        grupos[modeloId] = [];
        for (const g of itens) {
          if (!g || typeof g.id !== 'string' || !g.id || g.id === 'padrao' || ids.has(g.id)) continue;
          if (typeof g.nome !== 'string' || !g.nome.trim()) continue;
          ids.add(g.id);
          grupos[modeloId].push({ id: g.id, nome: g.nome.trim().slice(0, 30), fotos: listaDeIds(g.fotos), rostos: listaDeIds(g.rostos) });
        }
      }
    }
    const grupoPadrao = {};
    if (raw.grupoPadrao && typeof raw.grupoPadrao === 'object' && !Array.isArray(raw.grupoPadrao)) {
      for (const [modeloId, id] of Object.entries(raw.grupoPadrao)) {
        // Só vale se o grupo ainda existe; senão a modelo volta ao 'padrao'
        if (id === 'padrao' || (grupos[modeloId] || []).some((g) => g.id === id)) grupoPadrao[modeloId] = id;
      }
    }
    return { simples, prompts, promptPadraoId, fotos, rostos, grupos, grupoPadrao };
  }

  function gravarEstado(e) {
    if (!arquivoPreferencias) return;
    gravarJson(arquivoPreferencias, { ...e.simples, promptPadraoId: e.promptPadraoId, prompts: e.prompts, fotos: e.fotos, rostos: e.rostos, grupos: e.grupos, grupoPadrao: e.grupoPadrao });
  }

  function preferenciasDe(e) {
    const texto = e.prompts.find((p) => p.id === e.promptPadraoId)?.texto ?? PROMPT_PADRAO;
    return { ...e.simples, prompt: texto, promptPadrao: PROMPT_PADRAO, prompts: e.prompts, promptPadraoId: e.promptPadraoId };
  }

  function lerPreferencias() {
    return preferenciasDe(estadoCompleto());
  }

  // As opções simples; o prompt agora é gerido por `prompts()` e ignorado aqui.
  function salvarPreferencias(parcial) {
    const e = estadoCompleto();
    e.simples = validarPreferencias({ ...e.simples, ...(parcial && typeof parcial === 'object' ? parcial : {}), prompt: undefined }, { ...e.simples, prompt: PROMPT_PADRAO });
    delete e.simples.prompt;
    gravarEstado(e);
    agendar(); // aumentou o limite: a fila anda na hora
    return preferenciasDe(e);
  }

  // Prompts salvos: criar, salvar (trocar o texto), renomear, apagar e tornar padrão.
  function prompts(pedido = {}) {
    const { acao, id } = pedido;
    const e = estadoCompleto();
    const nome = typeof pedido.nome === 'string' ? pedido.nome.trim() : '';
    const texto = typeof pedido.texto === 'string' ? pedido.texto : '';
    const checarNome = () => { if (nome.length < 1 || nome.length > 40) throw erro('O nome do prompt precisa ter de 1 a 40 letras.'); };
    const checarTexto = () => { if (!texto.trim() || texto.length > 20000) throw erro('O texto do prompt precisa ter de 1 a 20000 caracteres.'); };
    const achar = () => {
      const p = e.prompts.find((x) => x.id === id);
      if (!p) throw erro('Prompt não encontrado.', 404);
      return p;
    };
    if (acao === 'criar') {
      checarNome();
      checarTexto();
      e.prompts.push({ id: `p${crypto.randomUUID().slice(0, 8)}`, nome, texto });
    } else if (acao === 'salvar') {
      const p = achar();
      checarTexto();
      p.texto = texto;
    } else if (acao === 'renomear') {
      const p = achar();
      checarNome();
      p.nome = nome;
    } else if (acao === 'apagar') {
      const p = achar();
      if (p.id === 'padrao') throw erro('O prompt Padrão não pode ser apagado.');
      e.prompts = e.prompts.filter((x) => x.id !== p.id);
      if (e.promptPadraoId === p.id) e.promptPadraoId = 'padrao';
    } else if (acao === 'tornarPadrao') {
      e.promptPadraoId = achar().id;
    } else {
      throw erro('Ação inválida.');
    }
    gravarEstado(e);
    const resposta = preferenciasDe(e);
    if (acao === 'criar') resposta.criadoId = e.prompts[e.prompts.length - 1].id;
    return resposta;
  }

  const numero = (x) => {
    if (x === null || x === undefined || x === '') return null;
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  };
  const umaCasa = (n) => Math.round(n * 10) / 10;

  // Junta o que veio do pedido com as preferências; o que for inválido cai no padrão salvo.
  function opcoesValidas(pedido = {}) {
    const prefs = lerPreferencias();
    const v = validarPreferencias(pedido, prefs);
    const cortes = Array.isArray(pedido.cortes) && pedido.cortes.length <= 20 && pedido.cortes.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)
      ? pedido.cortes.map(umaCasa) : null;
    return { ...v, inicio: numero(pedido.inicio), fim: numero(pedido.fim), cortes };
  }

  // Trecho usado do vídeo: [inicio, fim] em segundos (1 casa). Sem inicio/fim vale o vídeo todo.
  function calcularTrecho(duracaoReal, op) {
    const real = umaCasa(duracaoReal);
    if (op.inicio === null && op.fim === null) return { inicio: 0, fim: duracaoReal, usada: duracaoReal };
    const inicio = op.inicio === null ? 0 : umaCasa(op.inicio);
    let fim = op.fim === null ? duracaoReal : umaCasa(op.fim);
    if (inicio < 0) throw erro('O início do trecho não pode ser negativo.');
    if (fim > duracaoReal + 0.05) throw erro(`O fim do trecho passa da duração do vídeo (${real} s).`);
    fim = Math.min(fim, duracaoReal);
    if (fim - inicio < TEMPO_MINIMO_PARTE - 0.001) throw erro(`O trecho precisa ter pelo menos ${TEMPO_MINIMO_PARTE} segundos.`);
    return { inicio, fim, usada: fim - inicio };
  }

  // A captura do vídeo e o caminho do arquivo original, já conferidos (sem eles nada começa).
  function acharCaminhoOriginal(taskId) {
    const c = videos.obter(taskId);
    const caminho = videos.caminhoOriginal(c);
    if (!caminho) throw erro('Arquivo de vídeo original não encontrado.', 404);
    if (!fs.existsSync(caminho)) throw erro('Arquivo de vídeo não existe no disco.', 404);
    return { c, caminho };
  }

  // Trocas de cena (cortes de câmera) do vídeo original, em segundos do vídeo inteiro.
  // O original não muda, então o resultado fica guardado por taskId. Se o FFmpeg falhar, lista vazia.
  const cenasEmMemoria = new Map();
  async function detectarCenas(taskId) {
    const { caminho } = acharCaminhoOriginal(taskId);
    if (cenasEmMemoria.has(taskId)) return cenasEmMemoria.get(taskId);
    let cenas = [];
    try {
      const r = await ffmpeg.rodar(['-hide_banner', '-nostats', '-i', caminho, '-vf', "scale=320:-2,select='gt(scene,0.3)',showinfo", '-an', '-f', 'null', '-'], { prazo: 90_000 });
      cenas = lerTrocasDeCena(r.stderr);
    } catch {
      cenas = [];
    }
    cenasEmMemoria.set(taskId, cenas);
    return cenas;
  }

  // A conta que gasta: a pedida, se estiver conectada e não pausada; senão a primeira conectada e não pausada.
  // Conta pausada nunca é escolhida para um pedido novo. `manter`: job que já começou numa conta continua nela,
  // mesmo pausada (o que já foi pago ali precisa ser acompanhado e baixado).
  function contaAtiva(contaId, { manter = false } = {}) {
    const lista = pollo.listarPublico();
    if (!lista.length) throw erro('Nenhuma conta do Pollo conectada. Conecte em Ajustes › Pollo.');
    const emUso = lista.find((x) => x.conectada && !x.pausada);
    const pedida = contaId ? lista.find((x) => x.id === contaId) : null;
    if (contaId && !pedida) throw erro('A conta do Pollo selecionada não está conectada.');
    if (pedida && manter && pedida.conectada) return pedida.id;
    if (pedida && !pedida.pausada) {
      if (!pedida.conectada) throw erro('A conta do Pollo selecionada não está conectada.');
      return pedida.id;
    }
    if (emUso) return emUso.id;
    if (lista.some((x) => x.conectada && x.pausada)) throw erro('Nenhuma conta do Pollo em uso. Conecte uma conta do Pollo ou toque em Usar esta conta, em Ajustes › Pollo.');
    throw erro('A conta do Pollo selecionada não está conectada.');
  }

  async function obterInfoVideo(taskId, pedido = {}) {
    const op = opcoesValidas(pedido);
    const { c, caminho } = acharCaminhoOriginal(taskId);
    const duracao = await ffmpeg.duracao(caminho);
    const trecho = calcularTrecho(duracao, op);
    const comSom = await ffmpeg.temAudio(caminho);
    const partes = calcularPartes(trecho.usada, op.tempoPorParte, op.cortes);
    return {
      taskId,
      titulo: c.titulo || 'Vídeo',
      modeloId: c.modeloId,
      duracaoTotal: umaCasa(duracao),
      duracaoUsada: umaCasa(trecho.usada),
      inicio: umaCasa(trecho.inicio),
      fim: umaCasa(trecho.fim),
      temAudio: comSom,
      partes,
    };
  }

  // Estima o custo de créditos: pergunta ao Pollo para cada duração distinta e soma
  async function estimar(pedido = {}) {
    const cId = contaAtiva(pedido.contaId);
    const op = opcoesValidas(pedido);
    const info = await obterInfoVideo(pedido.taskId, op);

    const porDuracao = new Map();
    for (const p of info.partes) porDuracao.set(duracaoPollo(p), (porDuracao.get(duracaoPollo(p)) || 0) + 1);

    let creditosTotal = 0;
    let creditosDisponiveis = null;
    let aproximado = false;
    // A estimativa do Pollo só precisa do modelo, da duração e da resolução: o prompt e a imagem são de mentira,
    // e a conta não gera nada com isso.
    try {
      for (const [duracao, qtd] of porDuracao) {
        const data = lerResposta(await pollo.chamar(cId, 'tools/call', {
          name: 'estimate_generation_cost',
          arguments: {
            brand: 'alibaba',
            model: op.modelo,
            type: 'video',
            input: {
              prompt: 'x',
              refs: [{ url: 'https://example.com/ref.jpg', type: 'image' }],
              duration: duracao,
              resolution: op.resolucao,
              aspectRatio: op.formato,
              generateAudio: op.audio === 'gerado',
            },
          },
        }));
        if (!(data?.credits > 0)) throw new Error('Estimativa sem valor.');
        creditosTotal += data.credits * qtd;
        if (typeof data.availableCredits === 'number') creditosDisponiveis = data.availableCredits;
      }
    } catch {
      aproximado = true;
      creditosTotal = info.partes.reduce((acc, p) => acc + duracaoPollo(p), 0) * CREDITOS_POR_SEGUNDO[op.modelo][op.resolucao];
    }

    return {
      duracaoTotal: info.duracaoTotal,
      duracaoUsada: info.duracaoUsada,
      inicio: info.inicio,
      fim: info.fim,
      partes: info.partes,
      modelo: op.modelo,
      resolucao: op.resolucao,
      formato: op.formato,
      creditosTotal,
      creditosDisponiveis,
      suficiente: creditosDisponiveis != null ? creditosDisponiveis >= creditosTotal : true,
      aproximado,
    };
  }

  function fotosPadraoModelo(modeloId) {
    if (!modeloId) return [];
    let m = null;
    try { m = modelos.obter(modeloId); } catch {}
    if (!m) return [];

    const resultado = [];
    const vistos = new Set();

    const adicionarOriginal = (id, papel, rotulo) => {
      if (!id || vistos.has(id)) return;
      const o = originais.obter(id);
      if (!o) return;
      vistos.add(id);
      resultado.push({
        id,
        papel,
        rotulo,
        nome: o.nome || `${papel}.jpg`,
      });
    };

    if (m.rosto) adicionarOriginal(m.rosto, 'rosto', 'Rosto');
    if (m.referenciasCarrossel?.rosto && m.referenciasCarrossel.rosto !== m.rosto) adicionarOriginal(m.referenciasCarrossel.rosto, 'rosto2', 'Rosto 2');
    if (m.referenciasCarrossel?.corpo) adicionarOriginal(m.referenciasCarrossel.corpo, 'corpo', 'Corpo');
    if (m.referenciasCarrossel?.sorriso) adicionarOriginal(m.referenciasCarrossel.sorriso, 'sorriso', 'Sorriso');
    if (m.foto) adicionarOriginal(m.foto, 'foto', 'Foto de perfil');

    return resultado;
  }

  // ---- Fotos do Wan: lista própria por modelo (não depende das fotos de Sheets) ----
  // Sem lista gravada, a de agora nasce das fotos padrão da modelo. Só vai ao disco quando alguém muda a lista
  // (adicionar, remover, ordenar): ler a lista não grava nada.
  function listaWan(modeloId) {
    if (!modeloId) return null;
    let m = null;
    try { m = modelos.obter(modeloId); } catch {}
    if (!m) return null;
    const e = estadoCompleto();
    if (!Array.isArray(e.fotos[modeloId])) e.fotos[modeloId] = fotosPadraoModelo(modeloId).map((f) => f.id).slice(0, MAX_FOTOS);
    return e;
  }

  // Qual grupo de fotos do Wan. Sem grupoId vale o padrão da modelo. O 'padrao' é a lista de sempre (e.fotos/e.rostos);
  // os outros ficam em e.grupos. O objeto devolvido lê e grava `fotos` e `rostos` direto no estado `e`.
  function grupoDe(e, modeloId, grupoId) {
    const id = grupoId || e.grupoPadrao[modeloId] || 'padrao';
    if (id === 'padrao') {
      return {
        id,
        get fotos() { return e.fotos[modeloId]; },
        set fotos(v) { e.fotos[modeloId] = v; },
        get rostos() { return e.rostos[modeloId]; },
        set rostos(v) { e.rostos[modeloId] = v; },
      };
    }
    const g = (e.grupos[modeloId] || []).find((x) => x.id === id);
    if (!g) throw erro('Grupo não encontrado.', 404);
    return g;
  }

  function fotosWan(modeloId, grupoId) {
    const e = listaWan(modeloId);
    if (!e) return [];
    const g = grupoDe(e, modeloId, grupoId);
    const rotulos = new Map(fotosPadraoModelo(modeloId).map((f) => [f.id, f.rotulo]));
    const papeis = new Map(fotosPadraoModelo(modeloId).map((f) => [f.id, f.papel]));
    const marcadas = g.rostos;
    return g.fotos
      .filter((id) => originais.obter(id))
      .map((id, i) => ({
        id,
        rotulo: rotulos.get(id) || `Foto ${i + 1}`,
        url: urlDaFoto(modeloId, id),
        // Nunca marcada (só no padrão): vale o papel da foto na modelo (rosto ou rosto 2)
        rosto: Array.isArray(marcadas) ? marcadas.includes(id) : ['rosto', 'rosto2'].includes(papeis.get(id)),
      }));
  }

  // Os grupos de fotos do Wan da modelo: o 'padrao' primeiro, depois os criados.
  function gruposWan(modeloId) {
    const e = estadoCompleto();
    const padraoId = e.grupoPadrao[modeloId] || 'padrao';
    const extras = e.grupos[modeloId] || [];
    return [{ id: 'padrao', nome: 'Padrão' }, ...extras.map((g) => ({ id: g.id, nome: g.nome }))]
      .map((g) => ({ id: g.id, nome: g.nome, padrao: g.id === padraoId, quantas: fotosWan(modeloId, g.id).length }));
  }

  // Criar, renomear, apagar e marcar o padrão dos grupos de fotos do Wan. O 'padrao' não muda de nome nem some.
  function acaoGrupoWan(pedido = {}) {
    const { acao, modeloId, grupoId } = pedido;
    let m = null;
    try { m = modelos.obter(modeloId); } catch {}
    if (!m) throw erro('Modelo não encontrada.', 404);
    const e = estadoCompleto();
    if (!e.grupos[modeloId]) e.grupos[modeloId] = [];
    const extras = e.grupos[modeloId];
    const nome = typeof pedido.nome === 'string' ? pedido.nome.trim() : '';
    const checarNome = () => { if (nome.length < 1 || nome.length > 30) throw erro('O nome do grupo precisa ter de 1 a 30 letras.'); };
    const achar = () => {
      const g = extras.find((x) => x.id === grupoId);
      if (!g) throw erro('Grupo não encontrado.', 404);
      return g;
    };
    let criado = null;
    if (acao === 'criar') {
      checarNome();
      if (extras.length >= 12) throw erro('No máximo 12 grupos extras por modelo.');
      criado = crypto.randomUUID();
      extras.push({ id: criado, nome, fotos: [], rostos: [] });
    } else if (acao === 'renomear') {
      if (grupoId === 'padrao') throw erro('O grupo Padrão não muda de nome.');
      const g = achar();
      checarNome();
      g.nome = nome;
    } else if (acao === 'apagar') {
      if (grupoId === 'padrao') throw erro('O grupo Padrão não pode ser apagado.');
      achar();
      // As fotos não são apagadas (só o grupo); a modelo volta ao 'padrao' se este era o padrão
      e.grupos[modeloId] = extras.filter((x) => x.id !== grupoId);
      if (e.grupoPadrao[modeloId] === grupoId) delete e.grupoPadrao[modeloId];
    } else if (acao === 'padrao') {
      if (grupoId !== 'padrao') achar();
      e.grupoPadrao[modeloId] = grupoId;
    } else {
      throw erro('Ação inválida.');
    }
    gravarEstado(e);
    return { grupos: gruposWan(modeloId), ...(acao === 'criar' ? { criado } : {}) };
  }

  // Se a foto está em algum grupo do Wan da modelo (a miniatura serve para qualquer grupo)
  function fotoDaModelo(modeloId, id) {
    return gruposWan(modeloId).some((g) => fotosWan(modeloId, g.id).some((f) => f.id === id));
  }

  // Liga ou desliga a marca de rosto de uma foto do Wan. Parte da lista efetiva (a que a tela mostra).
  function marcarRostoWan(modeloId, id, rosto, grupoId) {
    const e = listaWan(modeloId);
    if (!e) throw erro('Modelo não encontrada.', 404);
    const g = grupoDe(e, modeloId, grupoId);
    const atuais = fotosWan(modeloId, g.id).filter((f) => f.rosto).map((f) => f.id);
    g.rostos = rosto ? [...new Set([...atuais, id])] : atuais.filter((x) => x !== id);
    gravarEstado(e);
    return fotosWan(modeloId, g.id);
  }

  function adicionarFotoWan(modeloId, originalId, grupoId) {
    const e = listaWan(modeloId);
    if (!e) throw erro('Escolha uma modelo para guardar as fotos do Wan.', 404);
    if (!originais.obter(originalId)) throw erro('Foto não encontrada.', 404);
    const g = grupoDe(e, modeloId, grupoId);
    const lista = g.fotos.filter((id) => originais.obter(id));
    if (!lista.includes(originalId)) {
      if (lista.length >= MAX_FOTOS) throw erro(`No máximo ${MAX_FOTOS} fotos do Wan por modelo.`);
      lista.push(originalId);
    }
    g.fotos = lista;
    gravarEstado(e);
    return fotosWan(modeloId, g.id);
  }

  // Só tira da lista; o arquivo original continua no disco.
  function removerFotoWan(modeloId, originalId, grupoId) {
    const e = listaWan(modeloId);
    if (!e) throw erro('Modelo não encontrada.', 404);
    const g = grupoDe(e, modeloId, grupoId);
    g.fotos = g.fotos.filter((id) => id !== originalId);
    gravarEstado(e);
    return fotosWan(modeloId, g.id);
  }

  function ordenarFotosWan(modeloId, ids, grupoId) {
    const e = listaWan(modeloId);
    if (!e) throw erro('Modelo não encontrada.', 404);
    const g = grupoDe(e, modeloId, grupoId);
    const atual = g.fotos;
    const nova = [...new Set(Array.isArray(ids) ? ids : [])].filter((id) => atual.includes(id));
    g.fotos = [...nova, ...atual.filter((id) => !nova.includes(id))];
    gravarEstado(e);
    return fotosWan(modeloId, g.id);
  }

  // Faz o upload de um arquivo para o CDN do Pollo via URL assinada
  async function subirArquivoParaPollo(cId, caminho, tipo = 'image') {
    const nome = path.basename(caminho);
    const u = await pollo.chamar(cId, 'tools/call', {
      name: 'upload_image',
      arguments: { filename: nome, type: tipo },
    });
    const info = lerResposta(u);
    const { sign, accessURL, contentType } = info;
    if (!sign || !accessURL) throw erro('Falha ao obter URL de envio do Pollo.');

    const buf = await fsp.readFile(caminho);
    const r = await fetch(sign, {
      method: 'PUT',
      headers: { 'Content-Type': contentType || (tipo === 'video' ? 'video/mp4' : 'image/jpeg') },
      body: buf,
    });
    if (!r.ok) throw erro(`Falha ao enviar ${nome} ao Pollo (${r.status}).`);
    return accessURL;
  }

  // Dispara a geração de vídeo no Pollo e devolve o taskId (trecho de vídeo primeiro, depois as fotos)
  async function submeterParteWan3({ cId, nome, prompt, fotosUrls, videoUrl, duracao, modelo, formato, resolucao, audio, parteIndex }) {
    const refs = [
      { url: videoUrl, type: 'video' },
      ...fotosUrls.map((url) => ({ url, type: 'image' })),
    ];
    const r = await pollo.chamar(cId, 'tools/call', {
      name: 'generate_video',
      arguments: {
        brand: 'alibaba',
        model: modelo,
        name: nome,
        input: {
          refs,
          prompt: prompt || PROMPT_PADRAO,
          duration: duracao,
          aspectRatio: formato,
          resolution: resolucao,
          generateAudio: audio === 'gerado',
        },
      },
    });
    if (r?.isError) {
      const txt = (Array.isArray(r.content) ? r.content.map((x) => x?.text).filter(Boolean).join(' ') : '') || 'O Pollo recusou o envio.';
      throw Object.assign(erro(txt, 502), { ocupado: OCUPADO.test(txt) });
    }
    const data = lerResposta(r);
    const taskId = data?.taskId || (Array.isArray(data?.tasks) ? data.tasks[0]?.taskId : null);
    if (!taskId) throw erro(`O Pollo não retornou a tarefa da parte ${parteIndex + 1}.`);
    return taskId;
  }

  async function baixarVideo(url, destino) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!r.ok) throw erro(`Falha ao baixar vídeo gerado (${r.status}).`);
    const buf = Buffer.from(await r.arrayBuffer());
    await fsp.writeFile(destino, buf);
  }

  function conferirCancelado(job) {
    if (job.cancelado) throw erro('Geração cancelada.');
  }

  const plural = (n, um, varios) => (n === 1 ? um : varios);
  const partesPagas = (job) => (Array.isArray(job.tarefasPollo) ? job.tarefasPollo.filter(Boolean).length : 0);
  const urlsFeitas = (job) => (Array.isArray(job.urlsProntas) ? job.urlsProntas.filter(Boolean).length : 0);

  // O Pollo recusou por estar cheio/limitado (e não por falta de crédito): vale esperar e tentar de novo.
  function polloOcupado(e) {
    const msg = String(e?.message || '');
    if (/credit|insufficient|balance/i.test(msg)) return false;
    return e?.status === 429 || e?.ocupado === true || OCUPADO.test(msg);
  }
  class VoltarParaFila extends Error {}

  // O que o processamento precisa para começar (ou recomeçar). Jobs antigos só têm `opcoes`.
  // Guarda no cartão do vídeo o prompt enviado; nunca derruba a geração (os testes usam cartões de mentira).
  function guardarPromptNoCartao(taskId, prompt) {
    return Promise.resolve().then(() => videos.guardarPrompt?.({ taskId, prompt })).catch(() => {});
  }

  function paramsDoJob(job) {
    const o = job.opcoes || {};
    const p = job.pedido || { ...o, taskId: job.taskId, contaId: job.contaId || o.contaId, audio: o.audio || job.audio };
    const v = validarPreferencias(p, PADRAO_PREFS);
    return {
      ...p,
      modelo: v.modelo,
      resolucao: v.resolucao,
      formato: v.formato,
      audio: v.audio,
      tempoPorParte: v.tempoPorParte,
      taskId: job.taskId,
      contaId: job.contaId || p.contaId || null,
      fotosIds: Array.isArray(p.fotosIds) ? p.fotosIds : [],
    };
  }

  // Executa todo o processo em segundo plano. O que já foi pago (tarefasPollo, urlsProntas) nunca se perde:
  // um erro deixa tudo no job e tentarDeNovo continua de onde parou.
  async function processarGeracao(job) {
    const { taskId, modelo, formato, resolucao, tempoPorParte, audio, inicio, fim, cortes, prompt, fotosIds, contaId } = paramsDoJob(job);
    // O texto final enviado (campo vazio já virou o padrão); fica no cartão do vídeo.
    const promptUsado = (typeof prompt === 'string' && prompt.trim() ? prompt : PROMPT_PADRAO);
    // Uma pasta por execução: tentar de novo logo após um erro não pode ter a pasta apagada pela execução anterior.
    const pastaTrabalho = path.join(pastaTemp, 'pollo-video', `${job.id}-${crypto.randomUUID().slice(0, 8)}`);
    await fsp.mkdir(pastaTrabalho, { recursive: true });

    try {
      const cId = contaAtiva(contaId, { manter: !!job.contaId });
      const { c, caminho: caminhoVideoOriginal } = acharCaminhoOriginal(taskId);
      // Sem a duração (sem FFmpeg) a geração para aqui, antes de qualquer envio ao Pollo: nenhum crédito é gasto.
      const duracaoReal = await ffmpeg.duracao(caminhoVideoOriginal);
      const trecho = calcularTrecho(duracaoReal, { inicio: numero(inicio), fim: numero(fim) });
      const duracao = trecho.usada;
      const temSom = audio === 'original' && await ffmpeg.temAudio(caminhoVideoOriginal);
      // As partes ficam fixas assim que a primeira tentativa começa: uma retomada não pode
      // mudar a posição de uma parte que já foi enviada/cobrada após uma atualização do algoritmo.
      const partes = Array.isArray(job.partes) && job.partes.length
        ? job.partes
        : calcularPartes(duracao, tempoPorParte, cortes);
      // Os cortes caem nos quadros do original (sem isso a imagem atrasa 1 a 2 quadros a partir da 2ª parte)
      const alinhado = alinharAosQuadros(await ffmpeg.temposDosQuadros(caminhoVideoOriginal), trecho.inicio, trecho.fim, partes);
      job.partesTotal = partes.length;
      job.contaId = cId;
      job.partes = partes;
      job.inicio = trecho.inicio;
      job.fim = trecho.fim;
      job.audio = audio;

      if (Array.isArray(job.tarefasPollo) && job.tarefasPollo.length !== partes.length) {
        throw erro('O trecho do vídeo mudou desde que as partes foram enviadas; não dá para juntá-las. Veja a geração no site do Pollo.');
      }
      if (!Array.isArray(job.tarefasPollo)) job.tarefasPollo = new Array(partes.length).fill(null);
      if (!Array.isArray(job.urlsProntas) || job.urlsProntas.length !== partes.length) job.urlsProntas = new Array(partes.length).fill(null);
      job.partesProntas = urlsFeitas(job);

      // 1. Extrai áudio original (se houver som); a pasta temporária se perde ao reabrir, então sempre se extrai de novo
      const caminhoAudioOriginal = path.join(pastaTrabalho, 'audio-original.m4a');
      if (temSom) {
        try {
          await ffmpeg.rodar(argumentosAudio(caminhoVideoOriginal, caminhoAudioOriginal, alinhado.inicio, alinhado.duracao), { prazo: 30_000 });
        } catch {
          // Se falhar a extração do áudio, segue sem som
        }
      }

      // 2. Partes que ainda não foram enviadas nem ficaram prontas: só essas são cortadas e enviadas
      const faltando = partes.map((_, i) => i).filter((i) => !job.tarefasPollo[i] && !job.urlsProntas[i]);
      if (faltando.length) {
        conferirCancelado(job);
        job.etapa = 'cortando';
        job.progresso = `Cortando vídeo em ${faltando.length} parte${faltando.length > 1 ? 's' : ''}...`;
        gravarJobs();

        const caminhosPartes = {};
        for (const i of faltando) {
          conferirCancelado(job);
          const destinoParte = path.join(pastaTrabalho, `parte-${i}.mp4`);
          const corte = alinhado.cortes[i];
          await ffmpeg.gravar(argumentosCorte(caminhoVideoOriginal, destinoParte, 0, { inicio: corte.ss, duracao: corte.duracao }), destinoParte,
            { prazo: 60_000, mensagem: 'O FFmpeg não conseguiu cortar o vídeo desta parte.' });
          caminhosPartes[i] = destinoParte;
        }

        try {
          // 3. Resolve as fotos de referência
          job.etapa = 'preparando';
          job.progresso = 'Enviando fotos e trechos de vídeo para o Pollo...';
          gravarJobs();

          let fotosOriginais = fotosIds.map((id) => originais.obter(id)).filter(Boolean);
          // Se não escolheu fotos, usa a lista de fotos do Wan da modelo
          if (!fotosOriginais.length && c.modeloId) {
            fotosOriginais = fotosWan(c.modeloId).map((p) => originais.obter(p.id)).filter(Boolean);
          }
          if (!fotosOriginais.length) {
            throw erro('Selecione pelo menos uma foto de referência da modelo para o Wan 3.0.');
          }

          const fotosUrls = [];
          for (const fo of fotosOriginais.slice(0, MAX_FOTOS)) {
            const arqFoto = originais.caminho(fo);
            if (fs.existsSync(arqFoto)) {
              conferirCancelado(job);
              fotosUrls.push(await subirArquivoParaPollo(cId, arqFoto, 'image'));
            }
          }

          const partesUrls = {};
          for (const i of faltando) {
            conferirCancelado(job);
            partesUrls[i] = await subirArquivoParaPollo(cId, caminhosPartes[i], 'video');
          }

          conferirCancelado(job);
          // 4. Dispara as partes no Wan 3.0, uma a uma; cada tarefa aceita é gravada na hora (já foi cobrada).
          // A etapa 'enviando' vai ao disco antes do primeiro disparo: se o app fechar aqui, ao reabrir não se afirma "nada foi cobrado".
          job.etapa = 'enviando';
          job.progresso = `Disparando ${faltando.length} parte${faltando.length > 1 ? 's' : ''} no Wan 3.0...`;
          gravarJobs();

          for (const idx of faltando) {
            conferirCancelado(job);
            const id = await submeterParteWan3({
              cId,
              nome: `${c.titulo || 'Vídeo'} · parte ${idx + 1}/${partes.length}`,
              prompt,
              fotosUrls,
              videoUrl: partesUrls[idx],
              duracao: duracaoPollo(partes[idx]),
              modelo,
              formato,
              resolucao,
              audio,
              parteIndex: idx,
            });
            job.tarefasPollo[idx] = id;
            if (!job.gerandoDesde) job.gerandoDesde = new Date().toISOString();
            gravarJobs();
          }
        } catch (e) {
          if (job.cancelado) throw e;
          const aceitas = partesPagas(job);
          if (aceitas === 0 && polloOcupado(e)) throw new VoltarParaFila();
          if (aceitas > 0) {
            e.message = `${e.message} ${aceitas} de ${partes.length} partes já ${plural(aceitas, 'foi enviada e cobrada', 'foram enviadas e cobradas')}. Use "Tentar de novo" para enviar só as que faltam.`;
          } else if (!/Nenhum crédito/.test(e.message || '')) {
            e.message = `${e.message || 'Falha ao enviar ao Pollo.'} Nenhum crédito foi gasto.`;
          }
          throw e;
        }
        job.gerandoDesde = new Date().toISOString();
      }

      // 5. Monitora o status das tarefas até todas concluírem (ou serem recusadas)
      const tarefas = job.tarefasPollo;
      const urlsResultados = job.urlsProntas;
      job.etapa = 'gerando';
      job.progresso = `Gerando no Pollo (${tarefas.filter(Boolean).length} parte${tarefas.filter(Boolean).length > 1 ? 's' : ''} em andamento)...`;
      gravarJobs();
      // O limite conta desta espera (não de gerandoDesde): retomar depois de muito tempo com o app fechado
      // não pode perder, sem nem consultar, um vídeo que já foi pago.
      const desde = Date.now();
      let falhasSeguidas = 0;

      for (;;) {
        conferirCancelado(job);
        const pendentes = tarefas.map((_, i) => i).filter((i) => tarefas[i] && !urlsResultados[i]);
        if (!pendentes.length) break;
        const decorrido = Date.now() - desde;
        if (decorrido > limiteDesistirMs) throw erro(`Passou de ${Math.round(limiteDesistirMs / 3_600_000)} horas sem resposta do Pollo. Veja a geração no site do Pollo; as partes continuam guardadas aqui para tentar de novo.`);
        if (decorrido > limiteEsperaMs && job.etapa !== 'demorando') {
          job.etapa = 'demorando';
          job.progresso = 'Está demorando mais que o normal no Pollo. Continuo consultando; os créditos já foram gastos.';
          gravarJobs();
        }
        await new Promise((r) => setTimeout(r, job.etapa === 'demorando' ? intervaloDemorandoMs : intervaloMs));
        conferirCancelado(job);

        let statusResp = null;
        try {
          statusResp = await pollo.chamar(cId, 'tools/call', {
            name: 'get_generation_status',
            arguments: { taskIds: pendentes.map((i) => tarefas[i]) },
          });
          falhasSeguidas = 0;
        } catch {
          if (++falhasSeguidas >= FALHAS_STATUS_MAX) throw erro('Não consegui falar com o Pollo para ver o andamento.');
          continue;
        }

        const dataStatus = lerResposta(statusResp);
        const tasks = Array.isArray(dataStatus?.tasks)
          ? dataStatus.tasks
          : dataStatus?.taskId
          ? [dataStatus]
          : [];

        const falhas = [];
        let aindaGerando = 0;
        for (const i of pendentes) {
          const tid = tarefas[i];
          const tinfo = tasks.find((t) => t.taskId === tid) ?? (tasks.length === 1 && pendentes.length === 1 ? tasks[0] : null);
          const sit = lerSituacaoTarefa(tinfo);
          if (sit.situacao === 'pronta') urlsResultados[i] = sit.url;
          else if (sit.situacao === 'falhou') falhas.push({ i, parte: i + 1, motivo: sit.motivo, link: tinfo?.generations?.[0]?.detailUrl || null });
          else aindaGerando++;
        }
        const prontas = urlsFeitas(job);
        job.partesProntas = prontas;

        // Parte recusada: espera as outras terminarem e guarda as URLs prontas antes de dar o erro
        if (falhas.length && !aindaGerando) {
          for (const f of falhas) tarefas[f.i] = null; // recusada = créditos devolvidos; tentarDeNovo reenvia só essas
          gravarJobs();
          const falha = falhas[0];
          let msg = traduzirMotivoPollo(falha.motivo, falha.parte);
          if (tarefas.length > 1) {
            msg += prontas > 0
              ? ` ${prontas} de ${tarefas.length} partes ${plural(prontas, 'ficou pronta', 'ficaram prontas')}; as prontas foram cobradas e ficam guardadas para "Tentar de novo".`
              : ` Nenhuma das ${tarefas.length} partes tinha ficado pronta.`;
          }
          throw Object.assign(erro(msg), { motivoOriginal: falha.motivo, parte: falha.parte, linkPollo: falha.link });
        }
        gravarJobs();

        job.progresso = falhas.length
          ? `Uma parte foi recusada; esperando as outras terminarem (${prontas}/${tarefas.length} prontas)...`
          : `Gerando no Wan 3.0: ${prontas}/${tarefas.length} parte${tarefas.length > 1 ? 's' : ''} concluída${prontas > 1 ? 's' : ''}...`;
      }

      // 6. Baixa todos os vídeos gerados
      job.etapa = 'juntando';
      job.progresso = 'Baixando e juntando as partes geradas...';
      gravarJobs();

      const caminhosGerados = [];
      for (let i = 0; i < urlsResultados.length; i++) {
        conferirCancelado(job);
        const dest = path.join(pastaTrabalho, `gerada-${i}.mp4`);
        await baixarVideo(urlsResultados[i], dest);
        caminhosGerados.push(dest);
      }
      conferirCancelado(job);

      // 7. Junta as partes e recoloca o áudio original
      const caminhoFinal = path.join(pastaTrabalho, 'video-final.mp4');
      await juntarPartes({ caminhosGerados, partes: alinhado.cortes.map((k) => ({ duracao: k.outpoint })), duracao: alinhado.duracao, audio, caminhoAudioOriginal, pastaTrabalho, destino: caminhoFinal });

      // 8. Adiciona ao cartão do vídeo como nova versão Swap (cancelar ainda vale até aqui)
      conferirCancelado(job);
      // Copia do arquivo pelo caminho (o vídeo não passa pela memória).
      await videos.adicionarVersao({ taskId: c.taskId, papel: 'swap', origem: caminhoFinal, nome: 'wan-3.0.mp4', prompt: promptUsado });

      job.status = 'concluido';
      job.etapa = 'pronto';
      job.progresso = 'Vídeo com Wan 3.0 concluído e salvo no cartão!';
      job.concluidoEm = new Date().toISOString();
      delete job.pedido; // o prompt e as fotos não precisam mais ficar no arquivo
      gravarJobs();
    } catch (e) {
      if (e instanceof VoltarParaFila) {
        // Pollo cheio e nada foi aceito: nada foi cobrado; volta para a fila e tenta de novo em 2 min
        job.status = 'aguardando';
        job.etapa = 'fila';
        job.esperarAte = new Date(Date.now() + esperaOcupadoMs).toISOString();
        job.progresso = 'O Pollo está com o limite de gerações ao mesmo tempo. Tento de novo em 2 minutos.';
        gravarJobs();
        return;
      }
      // Cancelado depois do envio: os créditos já foram gastos, mas não sobra faixa vermelha
      if (job.cancelado && partesPagas(job) > 0) {
        if (jobs.get(job.taskId) === job) jobs.delete(job.taskId);
        gravarJobs();
        return;
      }
      // Com erro, o prompt também fica no cartão (para ver o que foi tentado).
      await guardarPromptNoCartao(taskId, promptUsado);
      job.status = 'erro';
      job.erro = e.message || 'Erro durante a geração com Wan 3.0';
      job.progresso = job.erro;
      if (job.cancelado) { job.erro = 'Geração cancelada pelo usuário.'; job.progresso = job.erro; }
      if (e.motivoOriginal) job.motivoOriginal = e.motivoOriginal;
      if (e.parte) job.parte = e.parte;
      if (e.linkPollo) job.linkPollo = e.linkPollo;
      gravarJobs();
    } finally {
      try {
        await fsp.rm(pastaTrabalho, { recursive: true, force: true });
      } catch {}
    }
  }

  // ---- Fila: o limite `simultaneas` conta TAREFAS do Pollo (cada parte de um vídeo é uma tarefa); o resto espera como `aguardando` ----
  const emFundo = new Set();
  let relogioFila = null;

  function lerSimultaneas() {
    return estadoCompleto().simples.simultaneas;
  }

  const ordemFila = () => [...jobs.values()].filter((j) => j.status === 'aguardando').sort((a, b) => String(a.naFilaDesde).localeCompare(String(b.naFilaDesde)));

  // Peso de um vídeo = quantas tarefas ele ocupa: partes reais, senão a estimativa da tela, senão 1.
  function pesoDe(j) {
    if (j.partesTotal > 0) return j.partesTotal;
    const p = j.pedido?.partes;
    return Number.isInteger(p) && p >= 1 ? p : 1;
  }

  // FIFO: começa o próximo se couber no limite de tarefas, ou se nada roda (vídeo maior que o limite
  // ainda roda sozinho). Se o próximo não cabe, para: ninguém pula na frente.
  function agendar() {
    const limite = lerSimultaneas();
    // As tarefas do site da Pollo (mesma conta) contam no mesmo limite.
    let ocupadas = outrasOcupadas() + [...jobs.values()].filter((j) => j.status === 'processando').reduce((s, j) => s + pesoDe(j), 0);
    const agora = Date.now();
    let proximaEspera = null;
    for (const j of ordemFila()) {
      const ate = j.esperarAte ? Date.parse(j.esperarAte) : 0;
      if (ate > agora) { proximaEspera = proximaEspera === null ? ate : Math.min(proximaEspera, ate); continue; }
      if (ocupadas !== 0 && ocupadas + pesoDe(j) > limite) break;
      j.status = 'processando';
      j.etapa = 'iniciando';
      j.progresso = 'Iniciando geração com Wan 3.0...';
      j.esperarAte = null;
      ocupadas += pesoDe(j);
      gravarJobs();
      rodarEmFundo(j);
    }
    clearTimeout(relogioFila);
    relogioFila = null;
    if (proximaEspera !== null) {
      relogioFila = setTimeout(agendar, Math.max(50, proximaEspera - Date.now()));
      relogioFila.unref?.();
    }
  }

  // Roda a geração em segundo plano; se ela cair, o job vira erro e fica gravado.
  function rodarEmFundo(job) {
    emFundo.add(job);
    processarGeracao(job).catch((e) => {
      job.status = 'erro';
      job.erro = e.message;
      gravarJobs();
    }).finally(() => {
      emFundo.delete(job);
      agendar();
    });
  }

  const posicaoDe = (job) => (job.status === 'aguardando' ? ordemFila().indexOf(job) + 1 : 0);
  // Quem espera na fila da API (a fila do site junta com a sua para dar a posição).
  const naFila = () => ordemFila().map((j) => ({ taskId: j.taskId, naFilaDesde: j.naFilaDesde }));

  function iniciarGeracao(pedido = {}) {
    const { taskId, prompt, fotosIds = [], contaId } = pedido;
    const { c } = acharCaminhoOriginal(taskId);
    contaAtiva(contaId);
    const op = opcoesValidas(pedido);

    const atual = jobs.get(taskId);
    if (atual && (atual.status === 'processando' || atual.status === 'aguardando')) {
      throw erro(atual.status === 'aguardando' ? 'Este vídeo já está na fila de geração.' : 'Já existe uma geração em andamento para este vídeo.');
    }
    // Erro com partes já pagas: um pedido novo apagaria o job e perderia o pago. Quem reaproveita é o Tentar de novo.
    if (atual?.status === 'erro' && (partesPagas(atual) > 0 || urlsFeitas(atual) > 0)) {
      throw erro('Este vídeo tem partes já pagas. Toque em Tentar de novo para reaproveitá-las (ou Dispensar para começar do zero).', 409);
    }

    const agora = new Date().toISOString();
    const creditos = numero(pedido.creditos);
    const job = {
      id: crypto.randomUUID(),
      taskId,
      status: 'aguardando',
      etapa: 'fila',
      progresso: 'Na fila...',
      erro: null,
      cancelado: false,
      partesProntas: 0,
      partesTotal: 0,
      iniciadoEm: agora,
      naFilaDesde: agora,
      titulo: c?.titulo || 'Vídeo',
      modeloId: c?.modeloId || null,
      creditos,
      // O que vale para retomar depois de fechar o app
      opcoes: { modelo: op.modelo, formato: op.formato, resolucao: op.resolucao, tempoPorParte: op.tempoPorParte, audio: op.audio, inicio: op.inicio, fim: op.fim, cortes: op.cortes, contaId: contaId || null },
      // Tudo que o processamento precisa para começar depois (inclusive depois de reabrir o app)
      pedido: {
        taskId,
        modelo: op.modelo,
        formato: op.formato,
        resolucao: op.resolucao,
        tempoPorParte: op.tempoPorParte,
        audio: op.audio,
        inicio: op.inicio,
        fim: op.fim,
        cortes: op.cortes,
        prompt: typeof prompt === 'string' && prompt.trim() ? prompt : op.prompt,
        fotosIds: Array.isArray(fotosIds) ? fotosIds.filter((x) => typeof x === 'string') : [],
        contaId: contaId || null,
        creditos,
        ...(Number.isInteger(pedido.partes) && pedido.partes >= 1 && pedido.partes <= 20 ? { partes: pedido.partes } : {}),
      },
    };

    jobs.set(taskId, job);
    gravarJobs();
    guardarPromptNoCartao(taskId, job.pedido.prompt || PROMPT_PADRAO);
    agendar();
    return { ok: true, posicao: posicaoDe(job) };
  }

  // Refaz um job com erro reaproveitando o que já foi pago: só baixa e junta, só volta a consultar
  // ou envia só as partes que faltam (o processamento decide pelo que o job já guarda).
  function tentarDeNovo(taskId) {
    const j = jobs.get(taskId);
    if (!j || j.status !== 'erro') throw erro('Não há geração com erro para tentar de novo neste vídeo.', 404);
    acharCaminhoOriginal(taskId);
    contaAtiva(j.contaId || j.pedido?.contaId || j.opcoes?.contaId, { manter: !!j.contaId });
    j.status = 'aguardando';
    j.etapa = 'fila';
    j.erro = null;
    j.cancelado = false;
    j.progresso = 'Na fila...';
    j.naFilaDesde = new Date().toISOString();
    j.esperarAte = null;
    delete j.motivoOriginal;
    delete j.parte;
    delete j.linkPollo;
    gravarJobs();
    guardarPromptNoCartao(taskId, j.pedido?.prompt || PROMPT_PADRAO);
    agendar();
    return { ok: true, posicao: posicaoDe(j) };
  }

  // Para outros módulos não apagarem o cartão enquanto há geração na fila ou em andamento.
  function temGeracaoAtiva(taskId) {
    const j = jobs.get(taskId);
    return !!j && (j.status === 'aguardando' || j.status === 'processando');
  }

  function obterStatus(taskId) {
    const j = jobs.get(taskId);
    if (!j) return { status: 'ocioso' };
    return {
      status: j.status,
      etapa: j.etapa,
      progresso: j.progresso,
      erro: j.erro,
      motivoOriginal: j.motivoOriginal || null,
      parte: j.parte || null,
      linkPollo: j.linkPollo || null,
      partesProntas: j.partesProntas || 0,
      partesTotal: j.partesTotal || 0,
      iniciadoEm: j.iniciadoEm,
      posicao: j.status === 'aguardando' ? posicaoDe(j) : null,
      gerandoDesde: j.gerandoDesde || null,
      creditos: j.creditos ?? null,
    };
  }

  // Lista para a tela: na fila, gerando, com erro e o que acabou de concluir (últimos 2 min).
  function listarGeracoes() {
    const agora = Date.now();
    const peso = { processando: 0, aguardando: 1, erro: 2, concluido: 3 };
    const itens = [];
    for (const j of jobs.values()) {
      if (!(j.status in peso)) continue;
      if (j.status === 'concluido' && !(agora - Date.parse(j.concluidoEm || 0) < 120_000)) continue;
      let titulo = j.titulo;
      let modeloId = j.modeloId ?? null;
      if (!titulo) {
        try { const c = videos.obter(j.taskId); titulo = c?.titulo || 'Vídeo'; modeloId = modeloId ?? c?.modeloId ?? null; } catch { titulo = 'Vídeo'; }
      }
      itens.push({
        taskId: j.taskId,
        titulo,
        modeloId,
        status: j.status,
        etapa: j.etapa || null,
        progresso: j.progresso || null,
        partesProntas: j.partesProntas || 0,
        partesTotal: j.partesTotal || 0,
        iniciadoEm: j.iniciadoEm || null,
        naFilaDesde: j.naFilaDesde || null,
        gerandoDesde: j.gerandoDesde || null,
        creditos: j.creditos ?? null,
        posicao: j.status === 'aguardando' ? posicaoDe(j) : null,
        erro: j.status === 'erro' ? j.erro || null : null,
        linkPollo: j.linkPollo || null,
      });
    }
    itens.sort((a, b) => peso[a.status] - peso[b.status]
      || (a.status === 'aguardando' ? (a.posicao - b.posicao) : String(a.iniciadoEm).localeCompare(String(b.iniciadoEm))));
    return {
      limite: lerSimultaneas(),
      tarefasOcupadas: [...jobs.values()].filter((j) => j.status === 'processando').reduce((s, j) => s + pesoDe(j), 0),
      ativos: itens.filter((i) => i.status === 'processando').length,
      naFila: itens.filter((i) => i.status === 'aguardando').length,
      comErro: itens.filter((i) => i.status === 'erro').length,
      itens,
    };
  }

  function cancelar(taskId) {
    const j = jobs.get(taskId);
    if (!j) return { ok: true };
    // Na fila: nada foi enviado nem cobrado; só sai da fila (sem falar com o Pollo)
    if (j.status === 'aguardando') {
      j.cancelado = true;
      jobs.delete(taskId);
      gravarJobs();
      agendar();
      return { ok: true };
    }
    const resposta = { ok: true };
    j.cancelado = true;
    if (emFundo.has(j) && j.status === 'processando') {
      // O trabalho de fundo confere o cancelamento antes de cada passo caro e é ele que põe o status 'erro'
      // (ou dispensa o job sozinho, se já houve envio ao Pollo).
      j.etapa = 'cancelando';
      j.progresso = 'Cancelando...';
      if (partesPagas(j) > 0) resposta.aviso = 'Os créditos já foram gastos.';
    } else {
      j.status = 'erro';
      j.erro = 'Geração cancelada pelo usuário.';
    }
    gravarJobs();
    return resposta;
  }

  // Tira o aviso de erro (ou o registro de um job já concluído); não mexe em geração em andamento nem na fila.
  function dispensar(taskId) {
    const j = jobs.get(taskId);
    if (j && j.status !== 'processando' && j.status !== 'aguardando') {
      jobs.delete(taskId);
      gravarJobs();
    }
    return { ok: true };
  }

  // Ao criar o módulo: retoma o que já estava pago no Pollo (sempre continua e conta vaga, mesmo acima do limite)
  // e deixa a fila andar.
  for (const job of carregarJobs()) rodarEmFundo(job);
  gravarJobs();
  agendar();

  return {
    obterInfoVideo,
    detectarCenas,
    estimar,
    fotosWan,
    adicionarFotoWan,
    removerFotoWan,
    ordenarFotosWan,
    marcarRostoWan,
    gruposWan,
    acaoGrupoWan,
    fotoDaModelo,
    lerPreferencias,
    salvarPreferencias,
    prompts,
    iniciarGeracao,
    obterStatus,
    listarGeracoes,
    tentarDeNovo,
    temGeracaoAtiva,
    cancelar,
    dispensar,
    // Usados também pelo motor do site da Pollo (server/pollo-site.js)
    opcoesValidas,
    calcularTrecho,
    acharCaminhoOriginal,
    // O site da Pollo acorda esta fila quando libera vagas, e mede o limite e a fila junto com a sua
    agendar,
    limite: lerSimultaneas,
    naFila,
  };
}

module.exports = {
  criarPolloVideo,
  lerTrocasDeCena,
  montarConcat,
  alinharAosQuadros,
  lerSituacaoTarefa,
  traduzirMotivoPollo,
  PROMPT_PADRAO,
  juntarPartes,
  argumentosCorte,
  argumentosAudio,
  validarPreferencias,
  CREDITOS_POR_SEGUNDO,
};
