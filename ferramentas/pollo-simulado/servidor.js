// Página simulada da Pollo: um servidor local que imita pollo.ai/video (página, API e arquivos) para testar o piloto.
// Nada aqui fala com o site real. Os seletores e textos da página seguem o que foi visto no site.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const rodar = promisify(execFile);
const PAGINA = fs.readFileSync(path.join(__dirname, 'video.html'));
const MODOS = ['normal', 'deslogado', 'recusar', 'mudo', 'falhar'];
const AVISO_CREDITO = 'Insufficient credits. Please top up.';
const MENSAGEM_FALHA = 'Sensitive video flagged by the third-party model. Please upload a different video. Credits refunded.';
// Créditos por segundo do Wan 3.0 no site (o Prime cobra mais), como a tabela do servidor do app.
const TAXA_POR_SEGUNDO = { 'wan-v3-0': { '480p': 3, '720p': 6, '1080p': 12 }, 'wan-v3-0-prime': { '480p': 5, '720p': 9, '1080p': 18 } };
const custoDe = (modelo, resolucao, duracao) => (TAXA_POR_SEGUNDO[modelo]?.[resolucao] ?? 0) * duracao;

// Um mp4 de verdade (2 s) para o link /ori/ ser baixável. Gerado uma vez por processo; sem ffmpeg, bytes quaisquer.
let mp4Cache = null;
function mp4() {
  mp4Cache ??= gerarMp4();
  return mp4Cache;
}

async function gerarMp4() {
  const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'pollo-sim-'));
  try {
    const saida = path.join(pasta, 'teste.mp4');
    await rodar('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=10', '-pix_fmt', 'yuv420p', saida], { timeout: 60000 });
    return await fsp.readFile(saida);
  } catch {
    return Buffer.from('mp4 de teste (sem ffmpeg)');
  } finally {
    await fsp.rm(pasta, { recursive: true, force: true });
  }
}

const lerCorpo = (req) => new Promise((resolver, rejeitar) => {
  const partes = [];
  req.on('data', (p) => partes.push(p));
  req.on('end', () => resolver(Buffer.concat(partes)));
  req.on('error', rejeitar);
});

// Sobe a página simulada. `modo` muda como o servidor responde (ver MODOS e definirModo).
// `eco`: o link /ori/ devolve o próprio vídeo enviado (o ref de vídeo do pedido), para testar a junção.
// `saldo`: créditos da conta de teste (padrão 1000); cada pedido criado com sucesso desconta o custo.
async function subirPolloSimulado({ porta = 0, prontoEmMs = 500, modo = 'normal', eco = false, saldo = 1000 } = {}) {
  if (!MODOS.includes(modo)) throw new Error(`Modo desconhecido: ${modo}`);
  const estado = { modo };
  let gasto = 0;
  const pedidos = [];
  const uploads = [];
  // Corpo de cada upload por nome (só guardado no modo eco).
  const corpos = new Map();
  // Visitas à página de pegadinha: o piloto nunca deve chegar aqui.
  const pegadinhas = [];
  // Mais novos por último (ordem de criação); a resposta do histórico inverte.
  const registros = [];
  const timers = new Set();
  let contador = 0;
  const video = await mp4();
  const marcaDagua = Buffer.concat([video, Buffer.from('marca-dagua-simulada')]);

  const base = () => `http://127.0.0.1:${servidor.address().port}`;

  async function criar(corpo, json) {
    const dados = JSON.parse(corpo.toString('utf8') || '{}');
    pedidos.push(dados);
    const modoDoPedido = estado.modo;
    if (modoDoPedido === 'deslogado') return json(401, { erro: 'Sign in required.' });
    if (modoDoPedido === 'recusar') return json(200, { erro: AVISO_CREDITO });
    if (modoDoPedido === 'mudo') return json(200, { ok: true });

    const id = `r${++contador}`;
    const videoId = `video-${id}`;
    const registro = {
      id,
      videoId,
      status: 'waiting',
      createdDate: new Date().toISOString(),
      generateRecord: {
        id: `g${id}`,
        recipe: {
          recipeCode: 'ref2video',
          userInput: {
            model: dados.modelo,
            refs: dados.refs,
            prompt: dados.prompt,
            duration: dados.duracao,
            resolution: dados.resolucao,
            aspectRatio: dados.formato,
            generateAudio: dados.audio,
          },
        },
      },
    };
    registros.push(registro);
    // Pedido que falha é estornado pelo site: só o que vai para a geração desconta.
    if (modoDoPedido !== 'falhar') gasto += custoDe(dados.modelo, dados.resolucao, Number(dados.duracao)) * (Number(dados.quantidade) || 1);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (modoDoPedido === 'falhar') {
        Object.assign(registro, { status: 'failed', failMsg: MENSAGEM_FALHA });
      } else {
        Object.assign(registro, { status: 'succeed', mediaUrl: `${base()}/ori/${videoId}.mp4`, videoUrl: `${base()}/wm/${videoId}.mp4` });
      }
    }, prontoEmMs);
    timers.add(timer);
    return json(200, { ok: true, id });
  }

  // Página seguinte: começa no registro do cursor (que volta repetido, como no site).
  function historico(url, json) {
    const entrada = JSON.parse(url.searchParams.get('input') ?? '{}').json ?? {};
    const tamanho = entrada.pageSize ?? 20;
    const novos = [...registros].reverse();
    const inicio = entrada.cursor ? Math.max(0, novos.findIndex((r) => r.id === entrada.cursor.id)) : 0;
    const fatia = novos.slice(inicio, inicio + tamanho);
    json(200, {
      result: {
        data: {
          json: {
            records: fatia,
            cursor: fatia.length ? fatia[fatia.length - 1].id : null,
            hasMore: novos.length > inicio + tamanho,
          },
        },
      },
    });
  }

  // O corpo do vídeo enviado no pedido cujo registro tem o id do caminho /ori/<videoId>.mp4.
  function arquivoEnviado(caminho) {
    const videoId = decodeURIComponent(caminho.slice('/ori/'.length).replace(/\.mp4$/, ''));
    const registro = registros.find((r) => r.videoId === videoId);
    const ref = registro?.generateRecord?.recipe?.userInput?.refs?.find((r) => r.type === 'video');
    return ref ? corpos.get(ref.name) ?? null : null;
  }

  async function tratar(req, res) {
    const url = new URL(req.url, 'http://x');
    const json = (status, dados) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(dados));
    };
    const deslogado = estado.modo === 'deslogado';

    // /create é o endereço que o piloto usa: a mesma página, com modo e modelo vindos da URL.
    if (req.method === 'GET' && (url.pathname === '/video' || url.pathname === '/create')) {
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGINA);
    }
    if (req.method === 'GET' && url.pathname === '/pegadinha') {
      pegadinhas.push(url.pathname);
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Pegadinha</title><p>Página errada.</p>');
    }
    if (req.method === 'GET' && url.pathname === '/api/auth/session') {
      return json(200, deslogado ? {} : { user: { name: 'Teste', email: 'teste@x' }, expires: '2099-01-01T00:00:00.000Z' });
    }
    if (req.method === 'GET' && url.pathname === '/api/trpc/subUsage.getSubUsage') {
      if (deslogado) return json(401, { error: 'UNAUTHORIZED' });
      return json(200, { result: { data: { json: { usageList: [{ appName: 'Pollo', totalCount: saldo, useCount: gasto }] } } } });
    }
    // Preço de um pedido (tRPC sem lote): o desconto vale igual ao custo aqui.
    if (req.method === 'POST' && url.pathname === '/api/trpc/recipe.estimateTask') {
      if (deslogado) return json(401, { error: { json: { message: 'UNAUTHORIZED' } } });
      const busca = JSON.parse((await lerCorpo(req)).toString('utf8') || '{}').json ?? {};
      const entrada = busca.userInput ?? {};
      const custo = custoDe(busca.modelKey, entrada.resolution, Number(entrada.duration));
      return json(200, { result: { data: { json: { cost: custo, discountCost: custo } } } });
    }
    if (req.method === 'POST' && url.pathname === '/upload') {
      const corpo = await lerCorpo(req);
      const nome = decodeURIComponent(req.headers['x-nome'] ?? '');
      uploads.push({ nome, tamanho: corpo.length });
      if (eco) corpos.set(nome, corpo);
      return json(200, { url: `${base()}/upload/${encodeURIComponent(nome)}` });
    }
    if (req.method === 'POST' && url.pathname === '/api/criar') {
      return criar(await lerCorpo(req), json);
    }
    if (req.method === 'GET' && url.pathname === '/api/trpc/video.fetchGenerations') {
      if (deslogado) return json(401, { error: 'UNAUTHORIZED' });
      return historico(url, json);
    }
    if (req.method === 'POST' && url.pathname === '/api/trpc/video.getVideoNoWatermarkUrl') {
      if (deslogado) return json(401, [{ error: { json: { message: 'UNAUTHORIZED' } } }]);
      const corpo = JSON.parse((await lerCorpo(req)).toString('utf8') || '{}');
      const videoId = corpo['0']?.json?.videoId;
      if (!registros.some((r) => r.videoId === videoId)) return json(404, [{ error: { json: { message: 'Video not found' } } }]);
      return json(200, [{ result: { data: { json: { videoUrlNoWatermark: `${base()}/ori/${videoId}.mp4` } } } }]);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/ori/')) {
      // Modo eco: o próprio vídeo enviado no pedido (o ref de tipo vídeo), se ele ainda estiver guardado.
      const enviado = eco ? arquivoEnviado(url.pathname) : null;
      return res.writeHead(200, { 'content-type': 'video/mp4' }).end(enviado ?? video);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/wm/')) {
      return res.writeHead(200, { 'content-type': 'video/mp4' }).end(marcaDagua);
    }
    res.writeHead(404).end();
  }

  const servidor = http.createServer((req, res) => {
    tratar(req, res).catch((e) => {
      res.writeHead(500).end(String(e?.message ?? e));
    });
  });
  await new Promise((resolver) => servidor.listen(porta, '127.0.0.1', resolver));

  return {
    url: base(),
    pedidos,
    uploads,
    pegadinhas,
    definirModo(novo) {
      if (!MODOS.includes(novo)) throw new Error(`Modo desconhecido: ${novo}`);
      estado.modo = novo;
    },
    fechar: () => new Promise((resolver) => {
      for (const timer of timers) clearTimeout(timer);
      servidor.closeAllConnections();
      servidor.close(() => resolver());
    }),
  };
}

module.exports = { subirPolloSimulado };
