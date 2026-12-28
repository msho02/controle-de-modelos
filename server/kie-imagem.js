// Imagens Seedream 5.5 pela KIE. A chave e os pedidos ficam no servidor local;
// as imagens locais de referência são reduzidas e enviadas à KIE antes de criar a tarefa.
const crypto = require('node:crypto');
const { erro, lerJson, gravarJson } = require('./base');
const ffmpegPadrao = require('./ffmpeg');
const { formatoMaisProximo, tamanhoJpeg, extensaoDaFoto, SENSIVEL } = require('./pollo-imagem');

const API = 'https://api.kie.ai';
const API_UPLOAD = 'https://kieai.redpandaai.co/api/file-stream-upload';
const TAMANHO_REFERENCIA = 4096;
const CACHE_UPLOAD_MS = 23 * 60 * 60 * 1000; // A KIE apaga os arquivos enviados após 24 horas.
const ESTADOS_ATIVOS = new Set(['waiting', 'queuing', 'generating']);

const dormir = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abortar); resolve(); }, ms);
  const abortar = () => { clearTimeout(timer); reject(signal.reason); };
  signal?.addEventListener('abort', abortar, { once: true });
});

function combinarSinal(signal, limiteMs) {
  const prazo = AbortSignal.timeout(limiteMs);
  return signal ? AbortSignal.any([signal, prazo]) : prazo;
}

function erroApi(payload, statusHttp, operacao) {
  const codigo = Number(payload?.code ?? statusHttp);
  const detalhe = String(payload?.msg ?? payload?.message ?? '').trim();
  if (codigo === 401) return erro('A KIE recusou a API key. Confira ou troque a chave em Ajustes › KIE.ai.', 401);
  if (codigo === 402) return erro('Saldo insuficiente na KIE para esta geração.', 402);
  if (codigo === 429) return erro('A KIE está recebendo muitos pedidos. Tente novamente em instantes.', 429);
  if (codigo === 422) return erro(`A KIE não aceitou os parâmetros${detalhe ? `: ${detalhe}` : '.'}`, 422);
  return erro(`Falha ao ${operacao} na KIE${detalhe ? `: ${detalhe}` : ` (código ${codigo || statusHttp || 'desconhecido'})`}.`, statusHttp >= 400 ? statusHttp : 502);
}

async function jsonResposta(response, operacao) {
  const payload = await response.json().catch(() => ({}));
  const codigo = Number(payload?.code ?? (response.ok ? 200 : response.status));
  if (!response.ok || codigo !== 200 || payload?.success === false) throw erroApi(payload, response.status, operacao);
  return payload;
}

function multipartImagem(dados, nome) {
  const boundary = `----controleKie${crypto.randomBytes(12).toString('hex')}`;
  const campos = [
    ['uploadPath', 'images/user-uploads'],
    ['fileName', nome],
  ];
  const partes = [];
  for (const [campo, valor] of campos) {
    partes.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${campo}"\r\n\r\n${valor}\r\n`, 'utf8'));
  }
  partes.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${nome}"\r\nContent-Type: image/jpeg\r\n\r\n`, 'utf8'));
  partes.push(dados, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { corpo: Buffer.concat(partes), tipo: `multipart/form-data; boundary=${boundary}` };
}

function criarKieImagem({ arquivo, ffmpeg = ffmpegPadrao, buscar = (...args) => fetch(...args),
  intervaloMs = 2000, limiteMs = 15 * 60_000, limiteDownloadMs = 2 * 60_000,
  maxSimultaneas = 6, relogio = () => Date.now() } = {}) {
  if (!arquivo) throw new TypeError('Informe o arquivo local das configurações da KIE.');
  let config = lerJson(arquivo, {});
  const uploads = new Map();
  let emAndamento = 0;
  const esperando = [];

  const chave = () => String(config.apiKey ?? '').trim();
  const configurado = () => !!chave();
  const publico = () => ({
    configurado: configurado(),
    creditos: typeof config.creditos === 'number' ? config.creditos : null,
    verificadoEm: config.verificadoEm ?? null,
    modelo: 'Seedream 5.5',
  });
  function salvarChave(valor) {
    const apiKey = String(valor ?? '').trim();
    if (apiKey.length < 8 || apiKey.length > 500) throw erro('Cole uma API key válida da KIE.');
    config = { ...config, apiKey };
    delete config.creditos;
    delete config.verificadoEm;
    gravarJson(arquivo, config);
    uploads.clear();
    return publico();
  }
  function removerChave() {
    config = {};
    gravarJson(arquivo, config);
    uploads.clear();
    return publico();
  }
  function exigirChave() {
    const apiKey = chave();
    if (!apiKey) throw erro('Configure sua API key da KIE em Ajustes › KIE.ai antes de gerar imagens.', 409);
    return apiKey;
  }
  async function chamadaJson(url, { apiKey, method = 'GET', body, signal, headers = {}, operacao }) {
    let response;
    try {
      response = await buscar(url, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      if (signal?.aborted) {
        if (signal.reason?.name === 'TimeoutError') throw erro(`A KIE demorou demais para ${operacao}. Tente de novo em instantes.`, 504);
        throw signal.reason;
      }
      throw erro(`Não consegui conectar à KIE para ${operacao}. Confira a conexão e tente de novo.`, 502);
    }
    return jsonResposta(response, operacao);
  }
  async function conferirSaldo() {
    const apiKey = exigirChave();
    const resposta = await chamadaJson(`${API}/api/v1/chat/credit`, {
      apiKey, signal: combinarSinal(null, 20_000), operacao: 'consultar o saldo',
    });
    const valor = resposta.data;
    const creditos = Number(typeof valor === 'number' || typeof valor === 'string'
      ? valor : valor?.credits ?? valor?.credit ?? valor?.balance ?? valor?.remainingCredits);
    if (!Number.isFinite(creditos)) throw erro('A KIE respondeu, mas não reconheci o formato do saldo.');
    config = { ...config, creditos, verificadoEm: new Date().toISOString() };
    gravarJson(arquivo, config);
    return publico();
  }

  async function enviarReferencia(caminho, apiKey, signal) {
    signal?.throwIfAborted();
    const jpeg = await ffmpeg.quadroJpeg(caminho, { lado: TAMANHO_REFERENCIA });
    const hash = crypto.createHash('sha1').update(jpeg).digest('hex');
    const existente = uploads.get(hash);
    if (existente && relogio() - existente.quando < CACHE_UPLOAD_MS) return existente.url;
    uploads.delete(hash);

    const nome = `referencia-${hash.slice(0, 20)}-${Date.now().toString(36)}.jpg`;
    const form = multipartImagem(jpeg, nome);
    let response;
    try {
      response = await buscar(API_UPLOAD, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': form.tipo },
        body: form.corpo,
        signal: combinarSinal(signal, 90_000),
      });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw erro('Não consegui enviar uma imagem de referência à KIE. Confira a conexão e tente novamente.', 502);
    }
    const resposta = await jsonResposta(response, 'enviar uma referência');
    const url = resposta?.data?.downloadUrl ?? resposta?.data?.data?.downloadUrl;
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw erro('A KIE não devolveu o link da imagem enviada.');
    uploads.set(hash, { url, quando: relogio() });
    return url;
  }

  function pegarVaga(signal) {
    signal?.throwIfAborted();
    if (emAndamento < maxSimultaneas) {
      emAndamento++;
      return Promise.resolve();
    }
    return new Promise((resolver, rejeitar) => {
      const vez = () => {
        signal?.removeEventListener('abort', abortar);
        emAndamento++;
        resolver();
      };
      const abortar = () => {
        const i = esperando.indexOf(vez);
        if (i >= 0) esperando.splice(i, 1);
        rejeitar(signal.reason);
      };
      esperando.push(vez);
      signal?.addEventListener('abort', abortar, { once: true });
    });
  }
  function soltarVaga() {
    emAndamento--;
    esperando.shift()?.();
  }

  async function consultarTarefa(taskId, apiKey, signal) {
    const url = `${API}/api/v1/jobs/recordInfo?${new URLSearchParams({ taskId })}`;
    return chamadaJson(url, { apiKey, signal, operacao: 'consultar a geração' });
  }
  async function esperarTarefa(taskId, apiKey, signal, aoPasso) {
    const inicio = relogio();
    let espera = intervaloMs;
    let falhasRede = 0;
    for (;;) {
      signal?.throwIfAborted();
      if (relogio() - inicio > limiteMs) throw erro('A KIE demorou demais para gerar a imagem. Consulte o histórico da KIE antes de reenviar.');
      await dormir(espera, signal);
      espera = Math.min(espera * 2, 8000);
      let resposta;
      try {
        resposta = await consultarTarefa(taskId, apiKey, combinarSinal(signal, 30_000));
        falhasRede = 0;
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        if (e.status === 401 || e.status === 402 || e.status === 422) throw e;
        if (++falhasRede >= 10) throw erro('Perdi a conexão com a KIE enquanto aguardava a imagem. Confira a lista de tarefas da KIE antes de tentar de novo.', 502);
        continue;
      }
      const tarefa = resposta.data ?? {};
      const estado = String(tarefa.state ?? tarefa.status ?? '').toLowerCase();
      if (ESTADOS_ATIVOS.has(estado)) {
        const progresso = Number(tarefa.progress);
        aoPasso(Number.isFinite(progresso) && progresso > 0 ? `A KIE está desenhando (${progresso}%)` : 'A KIE está desenhando');
        continue;
      }
      if (estado === 'fail' || estado === 'failed' || estado === 'error') {
        const motivo = String(tarefa.failMsg ?? tarefa.error ?? 'motivo não informado');
        if (/credit|insufficient|balance/i.test(motivo)) throw erro('Saldo insuficiente na KIE para esta geração.', 402);
        if (SENSIVEL.test(motivo)) throw erro('A KIE bloqueou esta imagem por causa dos filtros de conteúdo.');
        throw erro(`A KIE não conseguiu gerar a imagem: ${motivo}`);
      }
      if (estado !== 'success' && estado !== 'succeeded' && estado !== 'completed') {
        if (++falhasRede >= 10) throw erro(`A KIE devolveu um estado de tarefa desconhecido: ${estado || 'vazio'}.`);
        continue;
      }
      let resultado = tarefa.resultJson ?? tarefa.result ?? {};
      if (typeof resultado === 'string') {
        try { resultado = JSON.parse(resultado); } catch { resultado = {}; }
      }
      const lista = resultado.resultUrls ?? resultado.imageUrls ?? resultado.images ?? resultado.urls ?? [];
      const item = Array.isArray(lista) ? lista[0] : lista;
      const urlImagem = typeof item === 'string' ? item : item?.url ?? item?.imageUrl;
      if (typeof urlImagem !== 'string' || !/^https:\/\//i.test(urlImagem)) throw erro('A KIE terminou a tarefa, mas não devolveu o link da imagem.');
      return urlImagem;
    }
  }

  async function baixarImagem(url, taskId, signal, aoPasso) {
    aoPasso('Salvando a imagem no app');
    let response;
    try {
      response = await buscar(url, { signal: combinarSinal(signal, limiteDownloadMs) });
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      throw erro('A imagem ficou pronta na KIE, mas não consegui baixá-la.');
    }
    if (!response.ok) throw erro(`A KIE terminou a imagem, mas o download falhou (${response.status}).`);
    const dados = Buffer.from(await response.arrayBuffer());
    if (!dados.length) throw erro('A KIE devolveu um arquivo de imagem vazio.');
    return { dados, taskId, extensao: extensaoDaFoto(dados) };
  }

  async function gerar({ imagens = [], prompt, formato, resolucao = '1K', signal, aoPasso = () => {} } = {}) {
    signal?.throwIfAborted();
    if (!Array.isArray(imagens) || imagens.length > 10) throw erro('A KIE aceita até 10 imagens de referência.');
    if (imagens.some((x) => typeof x !== 'string' || !x.trim())) throw erro('Uma das imagens de referência não está disponível.');
    const texto = String(prompt ?? '').trim();
    if (!texto) throw erro('Escreva um prompt para gerar a imagem.');
    if (texto.length > 5000) throw erro('O prompt passou do limite de 5.000 caracteres da KIE.');
    const apiKey = exigirChave();
    const tamanho = ['1K', '1.5K', '2K'].includes(resolucao) ? resolucao : '1K';
    if (emAndamento >= maxSimultaneas) aoPasso('Esperando uma vaga na KIE');
    await pegarVaga(signal);
    try {
      const imageUrls = [];
      if (imagens.length) {
        aoPasso('Preparando as imagens de referência para a KIE');
        for (const caminho of imagens) {
          signal?.throwIfAborted();
          imageUrls.push(await enviarReferencia(caminho, apiKey, signal));
        }
      }
      let aspecto = formato;
      if (!aspecto && imagens.length) {
        const tamanhoFoto = tamanhoJpeg(await ffmpeg.quadroJpeg(imagens[0], { lado: 1024 }));
        aspecto = formatoMaisProximo(tamanhoFoto?.largura, tamanhoFoto?.altura);
      }
      if (!aspecto) aspecto = '1:1';

      aoPasso('Enviando o pedido para Seedream 5.5 na KIE');
      const payload = {
        model: imageUrls.length ? 'seedream/5-5-image-to-image' : 'seedream/5-5-text-to-image',
        input: {
          prompt: texto,
          aspect_ratio: aspecto,
          size: tamanho,
          output_format: 'png',
          background: 'auto',
          ...(imageUrls.length ? { image_urls: imageUrls } : {}),
        },
      };
      const criado = await chamadaJson(`${API}/api/v1/jobs/createTask`, {
        apiKey, method: 'POST', body: payload, signal: combinarSinal(signal, 60_000), operacao: 'criar a tarefa de imagem',
      });
      const taskId = criado?.data?.taskId;
      if (typeof taskId !== 'string' || !taskId) throw erro('A KIE aceitou o pedido, mas não devolveu o número da tarefa.');
      aoPasso('A tarefa entrou na fila da KIE');
      const url = await esperarTarefa(taskId, apiKey, signal, aoPasso);
      signal?.throwIfAborted();
      return await baixarImagem(url, taskId, signal, aoPasso);
    } finally {
      soltarVaga();
    }
  }

  return { gerar, publico, salvarChave, removerChave, conferirSaldo };
}

module.exports = { criarKieImagem };
