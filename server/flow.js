// Sessão real do Chrome, mantida pelo serviço controle-flow. O Controle só apresenta o
// desktop remoto e importa downloads escolhidos pelo operador; não lê cookies nem tokens do Google.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { erro, gravarJson, lerJson, ehPng } = require('./base');
const { lerCorpo, lerBytes } = require('./http');

const PREFIXO = '/flow/browser/';
const PORTA = 6080;
const PORTA_VNC = 5909;
const MAX_BYTES = 32 * 1024 * 1024;
const EXTENSOES = /\.(png|jpe?g|webp)$/i;
const URL_BROWSER = PREFIXO + 'vnc.html?autoconnect=1&resize=scale&path=flow/browser/websockify';

function hostPrivado(req) {
  const host = req.headers.host ?? '';
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}

function criarPonteFlow(habilitado) {
  const conexoes = new Set();
  function permitido(req) {
    return habilitado && hostPrivado(req) && req.headers['sec-fetch-site'] !== 'cross-site'
      && (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host);
  }
  function httpFlow(req, res) {
    if (!req.url?.startsWith(PREFIXO)) return false;
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(PREFIXO)) { res.writeHead(403).end(); return true; }
    if (!permitido(req) || req.method !== 'GET') { res.writeHead(403).end(); return true; }
    const destino = url.pathname.slice(PREFIXO.length) || 'vnc.html';
    const proxy = http.get({ hostname: '127.0.0.1', port: PORTA, path: '/' + destino + url.search }, (upstream) => {
      res.writeHead(upstream.statusCode, { ...upstream.headers, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      upstream.pipe(res);
    });
    proxy.setTimeout(15000, () => proxy.destroy());
    proxy.on('error', () => { if (!res.headersSent) res.writeHead(503); res.end('Sessão Flow indisponível.'); });
    res.on('close', () => proxy.destroy());
    return true;
  }
  function upgrade(req, socket, head) {
    if (!permitido(req) || req.url !== PREFIXO + 'websockify' || req.headers.origin !== 'http://' + req.headers.host) {
      socket.destroy(); return;
    }
    conexoes.add(socket);
    socket.on('close', () => conexoes.delete(socket));
    const { cookie, authorization, ...headers } = req.headers;
    const proxy = http.request({ hostname: '127.0.0.1', port: PORTA, path: '/websockify',
      headers: { ...headers, host: '127.0.0.1:' + PORTA } });
    proxy.on('upgrade', (res, upstream, inicial) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\n' + res.rawHeaders.reduce((s, v, i) => s + v + (i % 2 ? '\r\n' : ': '), '') + '\r\n');
      if (inicial.length) socket.write(inicial);
      if (head.length) upstream.write(head);
      upstream.pipe(socket); socket.pipe(upstream);
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    proxy.on('response', () => socket.destroy());
    proxy.on('error', () => socket.destroy());
    socket.on('close', () => proxy.destroy());
    proxy.end();
  }
  return { httpFlow, upgrade, parar: () => { for (const s of conexoes) s.destroy(); } };
}

function tipoImagem(dados) {
  if (ehPng(dados)) return 'png';
  if (dados[0] === 0xff && dados[1] === 0xd8 && dados[2] === 0xff) return 'jpg';
  if (dados.toString('ascii', 0, 4) === 'RIFF' && dados.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw erro('O download não é uma imagem PNG, JPG ou WebP válida.');
}

function criarFlow({ pasta, referencias, arquivo, capturas, originais, sheetDe, definirSheet, existeModelo, grupoExiste, formatosValidos }) {
  const habilitado = Boolean(pasta);
  const ponte = criarPonteFlow(habilitado);
  const importados = habilitado ? lerJson(arquivo, {}) : {};
  let importando = false;
  const arquivoRecebimento = arquivo + '.recebimento.json';
  let recebimento = habilitado ? lerJson(arquivoRecebimento, null) : null;
  let cuidando = false;
  let relogio;
  const salvarRecebimento = () => gravarJson(arquivoRecebimento, recebimento);
  const publicoRecebimento = () => recebimento ? {
    modeloId: recebimento.modeloId, quantidade: recebimento.quantidade, recebidas: recebimento.recebidas,
    ativo: recebimento.ativo, erro: recebimento.erro ?? null,
  } : null;
  function validarModelo(modeloId) {
    if (typeof modeloId !== 'string' || !existeModelo(modeloId)) throw erro('Escolha uma modelo válida.');
  }
  const nomeSeguro = nome => path.parse(path.basename(nome || 'referencia')).name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'referencia';

  async function lerImagemLocal(caminho) {
    const handle = await fsp.open(caminho, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = await handle.stat();
      if (!st.isFile() || !st.size || st.size > MAX_BYTES) throw erro('Referência inválida ou maior que 32 MB.');
      const dados = await handle.readFile();
      if (dados.length !== st.size) throw erro('Referência incompleta.');
      return { dados, ext: tipoImagem(dados) };
    } finally { await handle.close(); }
  }

  // O Sheet vem sempre do cadastro da modelo. A pasta de cada preparação contém somente
  // os arquivos selecionados para aquele pedido; nunca reaproveita a pasta de outra modelo.
  async function preparar({ modeloId, selecionadas = [], incluirSheet = true }) {
    validarModelo(modeloId);
    if (!habilitado || !referencias || !originais || !sheetDe) throw erro('Pasta de referências indisponível.');
    if (!Array.isArray(selecionadas) || selecionadas.length > 10) throw erro('Escolha até 10 referências.');
    const arquivos = [];
    const sheetId = incluirSheet ? sheetDe(modeloId)?.originalId : null;
    async function adicionarOriginal(id, sheet = false) {
      const original = originais.obter(id);
      if (!original || original.tipo !== (sheet ? 'sheet-realsnap' : 'referencia')) throw erro(sheet ? 'Sheet padrão não encontrado.' : 'Referência não encontrada na biblioteca.');
      const { dados, ext } = await lerImagemLocal(originais.caminho(original));
      arquivos.push({ dados, ext, originalId: original.id, nome: sheet ? '01-sheet-padrao' : nomeSeguro(original.nome), sheet });
    }
    if (sheetId) await adicionarOriginal(sheetId, true);
    const vistos = new Set();
    for (const ref of selecionadas) {
      if (!ref || typeof ref !== 'object') throw erro('Referência inválida.');
      const chave = ref.originalId ? 'o:' + ref.originalId : 'c:' + ref.taskId + '/' + ref.nome;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      if (typeof ref.originalId === 'string') await adicionarOriginal(ref.originalId);
      else {
        const achado = capturas.acharArquivo(ref.taskId, ref.nome);
        if (!achado || achado.c.modeloId !== modeloId || achado.a.status !== 'salvo' || achado.a.etapa === 'reprovada') throw erro('A foto precisa pertencer à modelo selecionada.');
        const { dados, ext } = await lerImagemLocal(path.join(capturas.pastaDe(achado.c), achado.a.nome));
        arquivos.push({ dados, ext, nome: nomeSeguro(achado.a.nome), sheet: false });
      }
    }
    if (!arquivos.length) return { pasta: null, arquivos: [], sheetId: null };
    const identificadorModelo = crypto.createHash('sha256').update(modeloId).digest('hex').slice(0,12);
    const assinatura = crypto.createHash('sha256');
    for (const f of arquivos) { assinatura.update(JSON.stringify([f.sheet, f.nome, f.ext])); assinatura.update(crypto.createHash('sha256').update(f.dados).digest()); }
    const pastaPedido = path.join(referencias, 'modelo-' + identificadorModelo, 'pedido-' + assinatura.digest('hex').slice(0,16));
    await fsp.mkdir(pastaPedido, { recursive: true, mode: 0o2750 });
    const preparados = [];
    for (const [indice, f] of arquivos.entries()) {
      const nome = f.sheet ? f.nome + '.' + f.ext : String(indice + 1).padStart(2,'0') + '-ref-' + f.nome + '.' + f.ext;
      const destino = path.join(pastaPedido, nome);
      const temporario = destino + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fsp.writeFile(temporario, f.dados, { flag: 'wx', mode: 0o640 });
        await fsp.rename(temporario, destino);
      } finally { await fsp.rm(temporario, { force: true }); }
      preparados.push({ nome, sheet: f.sheet, originalId: f.originalId });
    }
    return { pasta: pastaPedido, arquivos: preparados, sheetId };
  }
  async function sheetDaReferencia({ modeloId, originalId }) {
    validarModelo(modeloId);
    const original = originais.obter(originalId);
    if (!original || original.tipo !== 'referencia') throw erro('Selecione uma referência da biblioteca.');
    const { dados, ext } = await lerImagemLocal(originais.caminho(original));
    const sheet = originais.adicionar({ nome: nomeSeguro(original.nome) + '.' + ext, tipo: 'sheet-realsnap', dados });
    return definirSheet(modeloId, sheet.id);
  }
  function conferirNome(nome) {
    if (!habilitado) throw erro('A sessão Flow não está instalada neste servidor.', 503);
    if (typeof nome !== 'string' || nome !== path.basename(nome) || !EXTENSOES.test(nome)) throw erro('Download inválido.');
    return path.join(pasta, nome);
  }
  async function ficha(nome) {
    const caminho = conferirNome(nome);
    const st = await fsp.lstat(caminho);
    if (!st.isFile() || st.isSymbolicLink() || !st.size || st.size > MAX_BYTES) throw erro('Arquivo ausente ou maior que 32 MB.');
    return { nome, bytes: st.size, atualizado: st.mtimeMs, id: crypto.createHash('sha256').update(JSON.stringify([nome, st.size, st.mtimeMs])).digest('hex') };
  }
  function verificarVnc() {
    return new Promise(resolve => {
      const socket = net.createConnection({ host: '127.0.0.1', port: PORTA_VNC });
      let recebido = '';
      const finalizar = (ok) => { socket.destroy(); resolve(ok); };
      socket.setTimeout(1500);
      socket.on('timeout', () => finalizar(false));
      socket.on('error', () => finalizar(false));
      socket.on('end', () => finalizar(false));
      socket.on('data', bytes => {
        recebido += bytes.toString('ascii');
        if (recebido.length >= 12) finalizar(/^RFB \d{3}\.\d{3}\n/.test(recebido));
      });
    });
  }
  async function status() {
    if (!habilitado) return { instalado: false, browserAtivo: false, verificadoEm: new Date().toISOString() };
    const [web, vnc] = await Promise.all([
      fetch('http://127.0.0.1:' + PORTA + '/vnc.html', { signal: AbortSignal.timeout(1500) })
        .then(async r => { await r.body?.cancel(); return r.ok; }).catch(() => false),
      verificarVnc(),
    ]);
    return { instalado: true, browserAtivo: web && vnc, browserUrl: URL_BROWSER, referencias: Boolean(referencias),
      verificadoEm: new Date().toISOString(),
      erro: !web ? 'A página do navegador remoto não respondeu.' : !vnc ? 'O desktop remoto não respondeu.' : null };
  }
  async function listarDownloads() {
    if (!habilitado) return [];
    const nomes = await fsp.readdir(pasta).catch(() => []);
    const arquivos = (await Promise.all(nomes.filter(n => EXTENSOES.test(n)).map(n => ficha(n).catch(() => null))))
      .filter(Boolean).sort((a,b) => b.atualizado - a.atualizado).map(f => ({ ...f, importado: importados[f.id] ?? null }));
    return arquivos;
  }
  async function listar() {
    if (!habilitado) return { instalado: false, arquivos: [] };
    const [arquivos, { verificadoEm, ...sessao }] = await Promise.all([listarDownloads(), status()]);
    return { ...sessao, arquivos, recebimento: publicoRecebimento() };
  }
  async function lerDownload(nome, id) {
    const f = await ficha(nome);
    if (f.id !== id) throw erro('O arquivo mudou. Atualize a lista e escolha novamente.', 409);
    const handle = await fsp.open(conferirNome(nome), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = await handle.stat();
      if (st.size !== f.bytes || st.mtimeMs !== f.atualizado || !st.isFile()) throw erro('O arquivo mudou.', 409);
      const dados = await handle.readFile();
      if (dados.length !== f.bytes || dados.length > MAX_BYTES) throw erro('Download incompleto.');
      return { f, dados, ext: tipoImagem(dados) };
    } finally { await handle.close(); }
  }
  function validarDestinos(modeloId, formatos, grupo) {
    validarModelo(modeloId);
    if (!Array.isArray(formatos) || !formatos.length || formatos.some(f => !formatosValidos.includes(f))) throw erro('Escolha o destino das imagens.');
    if (formatos.includes('sheets') && (!grupo || !grupoExiste(grupo))) throw erro('Escolha o grupo de Sheets.');
  }
  async function importar({ modeloId, formatos, grupo, arquivos, prompt }, automatico = false) {
    if (importando) throw erro('Já existe uma importação em andamento.', 409);
    validarDestinos(modeloId, formatos, grupo);
    if (!automatico && recebimento?.ativo) throw erro('Pare o recebimento automático antes de importar manualmente.', 409);
    if (!Array.isArray(arquivos) || !arquivos.length || arquivos.length > 30) throw erro('Escolha de 1 a 30 downloads.');
    if (typeof prompt !== 'string' || prompt.length > 5000) throw erro('Prompt inválido.');
    importando = true;
    const resultados = [];
    try {
      for (const entrada of arquivos) {
        try {
          const { f, dados, ext } = await lerDownload(entrada.nome, entrada.id);
          const taskId = 'flow-' + crypto.createHash('sha256').update(dados).digest('hex').slice(0,40);
          const existente = capturas.obter(taskId);
          if (existente) {
            importados[f.id] = { taskId, modeloId: existente.modeloId };
            gravarJson(arquivo, importados);
            resultados.push({ nome: f.nome, duplicado: true, modeloId: existente.modeloId });
            continue;
          }
          if (importados[f.id]) { resultados.push({ nome: f.nome, duplicado: true, modeloId: importados[f.id].modeloId }); continue; }
          await capturas.registrarFotoGerada({ taskId, nome: 'flow.' + ext, dados, prompt: prompt.trim() || 'Importado do Google Flow',
            modeloId, formatos, grupo });
          importados[f.id] = { taskId, modeloId };
          gravarJson(arquivo, importados);
          resultados.push({ nome: f.nome, salvo: true });
        } catch (e) { resultados.push({ nome: entrada?.nome, erro: e.message }); }
      }
      return { resultados };
    } finally { importando = false; }
  }
  async function armar({ modeloId, formatos, grupo, quantidade, prompt = '' }) {
    if (!habilitado) throw erro('Sessão Flow indisponível.');
    validarDestinos(modeloId, formatos, grupo);
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 4) throw erro('Escolha de 1 a 4 resultados.');
    if (typeof prompt !== 'string' || prompt.length > 5000) throw erro('Prompt inválido.');
    if (recebimento?.ativo || cuidando || importando) throw erro('Já existe um lote de recebimento ativo. Encerre antes de iniciar outro.', 409);
    const anteriores = await listarDownloads();
    // Aguardar os novos arquivos somente depois da ativação explícita.
    if (recebimento?.ativo || cuidando || importando) throw erro('Já existe um lote ativo.', 409);
    recebimento = { modeloId, formatos, grupo, quantidade, prompt, recebidas: 0, ativo: true, vistos: anteriores.map(f => f.id), erro: null };
    salvarRecebimento();
    return publicoRecebimento();
  }
  function pararRecebimento() {
    if (cuidando) throw erro('Há um download sendo salvo. Aguarde um instante.', 409);
    if (recebimento) { recebimento.ativo = false; salvarRecebimento(); }
    return publicoRecebimento();
  }
  async function cuidarRecebimento() {
    if (!recebimento?.ativo || cuidando || importando) return;
    cuidando = true;
    try {
      const pendentes = (await listarDownloads()).filter(f => !recebimento.vistos.includes(f.id) && !f.importado && Date.now() - f.atualizado > 1000)
        .sort((a,b) => a.atualizado - b.atualizado);
      for (const f of pendentes) {
        if (!recebimento.ativo || recebimento.recebidas >= recebimento.quantidade) break;
        const r = await importar({ ...recebimento, arquivos: [f] }, true);
        const resultado = r.resultados[0];
        recebimento.vistos.push(f.id);
        if (resultado.salvo) recebimento.recebidas++;
        else if (resultado.erro) { recebimento.erro = resultado.erro; recebimento.ativo = false; }
        if (recebimento.recebidas >= recebimento.quantidade) recebimento.ativo = false;
        salvarRecebimento();
      }
    } catch (e) {
      recebimento.erro = e.message;
      recebimento.ativo = false;
      salvarRecebimento();
    } finally { cuidando = false; }
  }
  if (habilitado) {
    relogio = setInterval(cuidarRecebimento, 3500);
    relogio.unref?.();
  }

  const rotas = {
    'GET /api/flow': () => listar(),
    'GET /api/flow/status': () => status(),
    'GET /api/flow/imagem': async ({ params, res }) => {
      const { dados, ext } = await lerDownload(params.get('nome'), params.get('id'));
      res.writeHead(200, { 'Content-Type': ext === 'jpg' ? 'image/jpeg' : 'image/' + ext, 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' });
      res.end(dados);
    },
    'POST /api/flow/sheet-da-referencia': async ({ req }) => sheetDaReferencia(await lerCorpo(req)),
    'POST /api/flow/preparar': async ({ req }) => preparar(await lerCorpo(req)),
    'POST /api/flow/receber/armar': async ({ req }) => armar(await lerCorpo(req)),
    'POST /api/flow/receber/parar': () => pararRecebimento(),
    'POST /api/flow/referencia': async ({ req, params }) => {
      if (!habilitado || !referencias) throw erro('Pasta de referências indisponível.', 503);
      const dados = await lerBytes(req, MAX_BYTES);
      const ext = tipoImagem(dados);
      const nome = path.parse(path.basename(params.get('nome') || 'referencia')).name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 70);
      const arquivoReferencia = nome + '-' + crypto.randomUUID().slice(0,8) + '.' + ext;
      await fsp.writeFile(path.join(referencias, arquivoReferencia), dados, { flag: 'wx', mode: 0o640 });
      const original = originais?.adicionar({ nome: params.get('nome') || 'referencia.' + ext, tipo: 'referencia', dados });
      return { nome: arquivoReferencia, original };
    },
    'POST /api/flow/importar': async ({ req }) => importar(await lerCorpo(req)),
  };
  return { ...ponte, parar: () => { clearInterval(relogio); ponte.parar(); }, rotas, listar, importar, preparar, armar, cuidarRecebimento };
}
module.exports = { criarFlow };
