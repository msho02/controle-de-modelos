const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { erro, ehPng } = require('./base');
const ffmpeg = require('./ffmpeg');
const { comandoCodex, pastaCodex } = require('./codex');

const MAXIMO_PNG = 32 * 1024 * 1024;
// Instruções que valem para todo pedido de imagem: o Codex responde o que aconteceu e não tenta de novo.
const INSTRUCOES_IMAGEM = 'After the image tool call, report exactly IMAGE_OK on success. If the tool fails, do not retry or rewrite the request. Report exactly IMAGE_MODERATION_BLOCKED for a safety rejection, IMAGE_USAGE_LIMIT for a rate or usage limit, or IMAGE_FAILED if no reason was given. Use only the reason reported by the tool.';
const falha = (mensagem) => erro(mensagem, 502);

function classificarErro(texto) {
  if (/usage[\s_-]?limit|rate[\s_-]?limit|quota|\b429\b/i.test(texto)) return 'O Codex atingiu o limite de uso. Continue quando o limite liberar.';
  if (/\b401\b|not.logged.in|authentication|unauthorized/i.test(texto)) return 'Entre no Codex com sua conta do ChatGPT e tente novamente.';
  if (/moderation|safety|content.policy/i.test(texto)) return 'O GPT Image bloqueou este quadro na verificação de conteúdo.';
  return null;
}

const erroCodex = (texto) => classificarErro(texto) ?? 'O Codex encontrou um erro ao atender o pedido. Tente novamente.';

// Pedido do image_gen: a foto vai como anexo, sem caminho local. `nota` é o que muda por caso (ex.: o Sheet do RealSnap).
function pedidoImagem({ prompt, quantidade, nota = '' }) {
  return `Use the built-in image_gen tool exactly once with num_last_images_to_include=${quantidade}. ` +
    `${quantidade === 1 ? 'The image is attached without a local path.' : 'The images are attached without local paths.'} ` +
    `Do not run commands or call other tools. ${nota ? nota + ' ' : ''}Supply the following image prompt to the tool:\n\n${prompt}`;
}

// A conversa temporária só recebe o pedido e os anexos do turno. A pasta de trabalho
// fica fora da biblioteca para o Codex não precisar acessar o acervo.
async function abrirCodexImagem({ signal, prazo = 5 * 60_000, aoEvento, somenteImagem = false } = {}) {
  signal?.throwIfAborted();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'controle-codex-imagem-'));
  const pendentes = new Map();
  let seq = 0;
  let turno;
  let encerrado;
  let modelo;
  // Avisa o passo atual (enviando, desenhando, recebida). Um erro no aviso nunca quebra o pedido.
  const avisar = (nome) => {
    try { aoEvento?.(nome); } catch {}
  };
  const variaveis = Object.fromEntries(Object.entries(process.env).filter(([nome]) =>
    /^(PATH|PATHEXT|SystemRoot|SystemDrive|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|USERNAME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|HOME|XDG_.*|CODEX_HOME|SSL_CERT_FILE|HTTPS?_PROXY|NO_PROXY)$/i.test(nome)));
  variaveis.OPENAI_API_KEY = '';
  const [cmd, ...antes] = [comandoCodex()].flat();
  const restricoes = somenteImagem ? ['--disable', 'shell_tool', '--disable', 'multi_agent', '--disable', 'multi_agent_v2', '-c', 'mcp_servers={}'] : [];
  const filho = spawn(cmd, [...antes, 'app-server', '--listen', 'stdio://', '--enable', 'image_generation', '--disable', 'apps', '--disable', 'plugins', ...restricoes], {
    cwd, windowsHide: true, env: variaveis, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const linhas = readline.createInterface({ input: filho.stdout });
  const diagnostico = readline.createInterface({ input: filho.stderr });
  // Algumas versões mandam a razão do erro apenas no diagnóstico do processo.
  // Guarda só a mensagem curta, sem os detalhes que o Codex escreveu.
  diagnostico.on('line', (linha) => {
    const inicio = linha.indexOf('image generation failed:');
    if (turno && inicio !== -1) turno.erroImagem ??= classificarErro(linha.slice(inicio));
  });
  const removerPasta = () => fs.rmdir(cwd).catch(() => {});

  function fechar(motivo = falha('A conexão com o Codex terminou.')) {
    if (encerrado) return;
    encerrado = motivo;
    signal?.removeEventListener('abort', interromper);
    for (const p of pendentes.values()) p.reject(motivo);
    pendentes.clear();
    turno?.reject(motivo);
    linhas.close();
    diagnostico.close();
    filho.stdin.destroy();
    filho.kill();
  }
  const interromper = () => fechar(falha('Geração interrompida.'));
  signal?.addEventListener('abort', interromper, { once: true });
  if (signal?.aborted) interromper();
  filho.on('error', (e) => fechar(falha(e.code === 'ENOENT' ? 'Não achei o Codex neste PC.' : 'Não consegui abrir o Codex.')));
  filho.stdin.on('error', () => fechar());
  filho.on('close', () => { fechar(); removerPasta(); });

  const enviar = (dados) => filho.stdin.write(JSON.stringify(dados) + '\n');
  function pedir(method, params) {
    if (encerrado) return Promise.reject(encerrado);
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fechar(falha('O Codex demorou para responder. Tente novamente.')), 30_000);
      pendentes.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      enviar({ id, method, params });
    });
  }

  linhas.on('line', (linha) => {
    let msg;
    try { msg = JSON.parse(linha); } catch { return; }
    if (msg.id !== undefined && msg.method) {
      enviar({ id: msg.id, error: { code: -32601, message: 'Interactive tools are unavailable in this job.' } });
      return;
    }
    if (pendentes.has(msg.id)) {
      const p = pendentes.get(msg.id);
      pendentes.delete(msg.id);
      if (msg.error) p.reject(falha(erroCodex(JSON.stringify(msg.error))));
      else p.resolve(msg.result);
      return;
    }
    if (!turno || msg.params?.threadId !== turno.threadId) return;
    if (msg.method === 'item/started' && msg.params.item?.type === 'imageGeneration') {
      turno.imagemIniciada = true;
      avisar('desenhando');
    }
    if (msg.method === 'item/completed') {
      const item = msg.params?.item;
      if (item?.type === 'imageGeneration') {
        turno.imagens.push(item);
        avisar('recebida');
      }
      if (item?.type === 'agentMessage' && item.phase !== 'commentary') turno.texto = item.text;
    }
    if (msg.method === 'error' && !msg.params.willRetry) turno.erro = JSON.stringify(msg.params.error);
    if (msg.method === 'turn/completed') turno.resolve(msg.params.turn);
  });

  try {
    await pedir('initialize', { clientInfo: { name: 'controle_modelos', version: '0.1.0' } });
    enviar({ method: 'initialized' });
    const lista = await pedir('model/list', { limit: 100 });
    modelo = lista.data.find((m) => m.isDefault)?.model || lista.data[0]?.model;
    if (!modelo) throw falha('O Codex não encontrou um modelo disponível para sua conta.');
  } catch (e) {
    fechar();
    throw e;
  }

  // Os anexos vão ao Codex como JPEG pequeno (data URL): o caminho entra, a cópia reduzida sai. Cada caminho é
  // convertido uma vez por sessão (o carrossel manda as mesmas referências a cada quadro); falha não fica guardada.
  const jpegsDaSessao = new Map();
  const anexosJpeg = (caminhos) => Promise.all(caminhos.map((c) => {
    if (!jpegsDaSessao.has(c)) {
      const pronto = ffmpeg.quadroJpeg(c, { lado: 1600 }).then((j) => 'data:image/jpeg;base64,' + j.toString('base64'));
      pronto.catch(() => jpegsDaSessao.delete(c));
      jpegsDaSessao.set(c, pronto);
    }
    return jpegsDaSessao.get(c);
  }));

  async function executar({ texto, anexos, esquema }) {
    const { thread } = await pedir('thread/start', { cwd, model: modelo, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true });
    const atual = { threadId: thread.id, imagens: [], texto: '', erro: '' };
    const fim = new Promise((resolve, reject) => Object.assign(atual, { resolve, reject }));
    fim.catch(() => {}); // O processo pode encerrar antes da confirmação de turn/start.
    turno = atual;
    const timer = setTimeout(() => fechar(falha('O Codex excedeu o tempo de geração. Você pode continuar de onde parou.')), prazo);
    try {
      avisar('enviando');
      await pedir('turn/start', {
        threadId: thread.id,
        input: [{ type: 'text', text: texto }, ...anexos.map((url) => ({ type: 'image', url }))],
        // Modo "Instantânea" (pedido do usuário): raciocínio mínimo, sem herdar o "high" da configuração do Codex.
        effort: 'low',
        ...(esquema ? { outputSchema: esquema } : {}),
      });
      const final = await fim;
      if (final.status !== 'completed') throw falha(erroCodex(atual.erro || JSON.stringify(final.error)));
      return { ...atual, threadId: thread.id };
    } finally {
      clearTimeout(timer);
      turno = null;
    }
  }

  // Uma foto nova (PNG) a partir dos anexos e do prompt. Quem chama recebe os bytes já conferidos.
  async function gerar({ prompt, anexos, nota }) {
    const urls = await anexosJpeg(anexos);
    const r = await executar({ texto: INSTRUCOES_IMAGEM + '\n\n' + pedidoImagem({ prompt, quantidade: anexos.length, nota }), anexos: urls });
    const concluidas = r.imagens.filter((i) => i.status === 'completed');
    if (!concluidas.length) {
      const motivoFalha = r.imagens.find((i) => i.failure)?.failure;
      const status = /^IMAGE_(MODERATION_BLOCKED|USAGE_LIMIT)$/.test(r.texto.trim()) ? r.texto : '';
      if (!r.imagemIniciada && !r.imagens.length) {
        const explicacao = r.texto.trim().replace(/\s+/g, ' ').slice(0, 400);
        throw falha('O Codex encerrou a resposta sem chamar a ferramenta de imagem. O quadro não foi gerado.'
          + (explicacao ? ' Resposta do Codex: ' + explicacao : ' O Codex não informou o motivo.'));
      }
      const motivo = r.erroImagem || classificarErro([r.erro, JSON.stringify(motivoFalha), status, r.texto].filter(Boolean).join(' '));
      if (motivo) throw falha(motivo);
      if (motivoFalha) throw falha('A ferramenta de imagem falhou no Codex. O quadro não foi gerado.');
      throw falha('O Codex não devolveu uma foto. Tente gerar este quadro novamente.');
    }
    if (concluidas.length > 1) throw falha('O Codex devolveu mais de uma imagem para este quadro.');
    const semArquivo = 'O GPT Image concluiu o quadro, mas o Codex não disponibilizou o arquivo da foto.';
    if (!concluidas[0].savedPath) throw falha(semArquivo);
    const arquivo = await fs.realpath(concluidas[0].savedPath).catch((e) => {
      if (e.code === 'ENOENT') throw falha(semArquivo);
      throw e;
    });
    const pasta = await fs.realpath(path.join(pastaCodex(), 'generated_images', r.threadId));
    const nome = path.relative(pasta, arquivo);
    const info = await fs.stat(arquivo);
    if (!nome || nome !== path.basename(nome) || info.size > MAXIMO_PNG || !info.isFile()) {
      throw falha('O Codex devolveu um arquivo de imagem inválido.');
    }
    const dados = await fs.readFile(arquivo);
    if (!ehPng(dados) || dados.length < 33 || dados.length > MAXIMO_PNG) throw falha('O Codex devolveu uma imagem inválida. Tente de novo.');
    return dados;
  }

  // Texto estruturado (plano). Anexos são caminhos de arquivo; JSON que não chega inteiro vira erro em português.
  async function planejar({ anexos, esquema, texto }) {
    const r = await executar({ texto, anexos: await anexosJpeg(anexos), esquema });
    try {
      return JSON.parse(r.texto);
    } catch {
      throw falha('O Codex não devolveu um plano válido. Tente novamente.');
    }
  }

  async function lerImagem({ anexos, texto, esquema }) {
    const r = await executar({ texto, anexos: await anexosJpeg(anexos), esquema });
    if (!r.texto.trim() || r.imagens.length) throw falha('O Codex não devolveu a descrição da foto de referência.');
    return r.texto;
  }

  return { planejar, lerImagem, gerar, fechar };
}

module.exports = { abrirCodexImagem };
