// Despacho das requisições do servidor local: confere quem pede, avisa o espelho e a nuvem depois de cada POST,
// acha a rota pela tabela (método + endereço exato) e, se não houver, serve a biblioteca e os arquivos da tela.
const path = require('node:path');
const { responder, servirArquivo } = require('./http');

const PASTA_PUBLICA = path.join(__dirname, 'public');
// Arquivos da tela: qualquer .js ou .css direto em server/public (sem subpastas).
const ARQUIVO_PUBLICO = /^\/([\w.-]+\.(?:js|css))$/;
// Só foto e vídeo saem da biblioteca pela rota /biblioteca/ (um .html ou .js vindo de um ZIP não roda no app).
const MIDIA_BIBLIOTECA = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi']);

// Apenas as extensões cadastradas podem enviar mídia pela rota de recebimento.
const ORIGEM_MEDIABUYER = 'chrome-extension://amefapjceamjcflegdbdfohnpafaafod';
const ORIGEM_EXTENSAO_INSTA = 'chrome-extension://adnegoemfammfffaidfdcdnheijjdcfe';

// Junta as tabelas de rotas de cada assunto. Dois assuntos com a mesma rota é erro de quem programou.
function juntarRotas(...tabelas) {
  const todas = {};
  for (const tabela of tabelas) {
    for (const [chave, rota] of Object.entries(tabela)) {
      if (chave in todas) throw new Error(`Rota repetida: ${chave}`);
      todas[chave] = rota;
    }
  }
  return todas;
}

// Erro inesperado (sem status) em português simples: o texto cru do Node ("ENOENT: no such file...") não chega à tela.
// Erros do app (com status) e mensagens que já estão em português passam como estão.
const PALAVRAS_PT = /\b(não|nao|de|do|da|para|um|uma|que|com|sem|em|ou|os|as|erro|arquivo|tente|escolha|informe|foi|está|esta|já|ainda)\b/i;
function mensagemParaUsuario(e) {
  if (e?.status) return e.message;
  const codigo = e?.code ?? e?.cause?.code ?? '';
  const texto = String(e?.message ?? '');
  if (codigo === 'ENOENT') return 'Arquivo não encontrado.';
  if (['EACCES', 'EPERM', 'EBUSY'].includes(codigo)) return 'O Windows não deixou mexer no arquivo (ele pode estar aberto em outro programa).';
  if (codigo === 'ENOSPC') return 'Disco cheio.';
  if (['AbortError', 'TimeoutError'].includes(e?.name) || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(codigo) || /timeout|timed out/i.test(texto)) return 'Demorou demais para responder.';
  if (['ECONNRESET', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(codigo) || /fetch failed/i.test(texto)) return 'Sem conexão com a internet.';
  // Mensagem que o app escreveu em português (acentos ou palavras comuns) fica; o resto é técnico.
  const tecnico = e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError || e instanceof ReferenceError;
  if (!tecnico && texto && (/[^\x00-\x7f]/.test(texto) || PALAVRAS_PT.test(texto))) return texto;
  // (o original já foi para o console.error no despacho)
  return 'Algo deu errado. Tente de novo.';
}

// rotas: { 'GET /api/x': ({ req, res, url, params }) => resposta, ... }. A resposta vira JSON 200,
// a não ser que a rota mesma já tenha respondido (arquivo, ZIP) ou lance um erro com status.
function criarDespacho({ rotas, espelho, nuvem, biblioteca, aoTerminarPost = () => {} }) {
  // Qualquer mudança (modelo renomeada, vídeo apagado...) atualiza as pastas por modelo e avisa a nuvem
  // (metas, modelos, grupos, postadas): ela só manda o que de fato mudou. Os rascunhos de prévias e as pastas de
  // Entregáveis não mexem em pastas nem na nuvem; as rotas da própria nuvem também não avisam a nuvem.
  function avisarAoTerminar(res, url) {
    const semAviso = url.pathname.startsWith('/api/previas') || url.pathname.startsWith('/api/entregaveis') || url.pathname.startsWith('/api/vip');
    // Prévia, Entregáveis e VIP não mexem nas pastas espelhadas: sem varrer o espelho.
    const semEspelho = semAviso;
    if (!semEspelho) res.once('finish', () => espelho.agendar());
    if (!semAviso && !url.pathname.startsWith('/api/nuvem/')) res.once('finish', () => nuvem.agendar());
  }

  // Acesso remoto opcional por `tailscale serve 4877`. O servidor continua escutando
  // apenas em 127.0.0.1; o Tailscale Serve autentica o usuário e encaminha estes
  // cabeçalhos de identidade ao app. O Host público pode vir direto, sem X-Forwarded-*.
  function hostDoTailscale(req) {
    const endereco = (req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (endereco !== '127.0.0.1' && endereco !== '::1') return null;
    if (!req.headers['tailscale-user-login']) return null;
    const protocoloEncaminhado = String(req.headers['x-forwarded-proto'] ?? '').trim().toLowerCase();
    if (protocoloEncaminhado && protocoloEncaminhado !== 'https') return null;

    // O Tailscale Serve encaminha o Host da URL .ts.net. Algumas pontes locais podem
    // passar o endereço em X-Forwarded-Host ou, em POSTs, no Origin do navegador.
    const candidatos = [req.headers.host, req.headers['x-forwarded-host'], req.headers.origin];
    for (const candidato of candidatos) {
      const valor = String(candidato ?? '').trim().toLowerCase();
      if (!valor || valor.includes(',')) continue;
      try {
        const url = new URL(/^https?:\/\//i.test(valor) ? valor : `https://${valor}`);
        if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) continue;
        if (url.port && url.port !== '443') continue;
        if (url.hostname.endsWith('.ts.net')) return url.origin;
      } catch {}
    }
    return null;
  }

  return async function despachar(req, res) {
    try {
      // Por padrão só atende o próprio PC. O único acesso remoto aceito é o proxy
      // autenticado do Tailscale Serve, que encaminha para este servidor local.
      const anfitriao = req.headers.host ?? '';
      const origemTailscale = hostDoTailscale(req);
      const hostLocal = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(anfitriao) && !origemTailscale;
      if (!hostLocal && !origemTailscale) return responder(res, 403, { erro: 'Host inválido' });
      const url = new URL(req.url, hostLocal ? `http://${anfitriao}` : origemTailscale);

      if (req.method === 'POST') {
        const origem = req.headers.origin;
        const daExtensao = (origem === ORIGEM_EXTENSAO_INSTA || origem === ORIGEM_MEDIABUYER) && url.pathname === '/api/insta/receber';
        const origemEsperada = origemTailscale ?? `http://${anfitriao}`;
        if ((origemTailscale && origem !== origemEsperada) || (origem && origem !== origemEsperada && !daExtensao)) {
          return responder(res, 403, { erro: 'Origem não permitida' });
        }
        avisarAoTerminar(res, url);
        // Qualquer POST pode ter mudado cadastros, rotina ou capturas: quem guarda resultado pronto refaz depois dele.
        res.once('finish', aoTerminarPost);
      }

      const rota = rotas[`${req.method} ${url.pathname}`];
      if (rota) {
        const resposta = await rota({ req, res, url, params: url.searchParams });
        if (req.method === 'POST') aoTerminarPost(); // já antes de responder: o GET que vem logo depois nunca pega o resultado pronto antigo
        if (!res.headersSent) responder(res, 200, resposta, req);
        return;
      }
      if (req.method !== 'GET') return responder(res, 405, { erro: 'Método não permitido' });

      if (url.pathname.startsWith('/biblioteca/')) {
        let rel;
        try {
          rel = decodeURIComponent(url.pathname.slice('/biblioteca/'.length));
        } catch {
          return responder(res, 404, { erro: 'Não encontrado' });
        }
        // Segredos e cadastros (telegram.json, nuvem.json...) nunca saem por aqui; a tela só pede fotos e vídeos
        // (MIDIA_BIBLIOTECA). Recusa ':' (fluxos do NTFS, como x.json::$DATA) e '\0'.
        const ext = path.extname(rel).toLowerCase();
        if (/[:\0]/.test(rel) || !MIDIA_BIBLIOTECA.has(ext)) return responder(res, 404, { erro: 'Não encontrado' });
        return await servirArquivo(req, res, biblioteca, rel);
      }
      if (url.pathname === '/') {
        res.setHeader('cache-control', 'no-cache');
        return await servirArquivo(req, res, PASTA_PUBLICA, 'index.html');
      }
      if (url.pathname === '/chart.umd.min.js') return await servirArquivo(req, res, path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist'), 'chart.umd.min.js');
      const fonteRubik = /^\/(rubik-latin(?:-ext)?-wght-(?:normal|italic)\.woff2)$/.exec(url.pathname);
      if (fonteRubik) return await servirArquivo(req, res, path.join(__dirname, '..', 'node_modules', '@fontsource-variable', 'rubik', 'files'), fonteRubik[1]);
      const publico = ARQUIVO_PUBLICO.exec(url.pathname);
      if (publico) return await servirArquivo(req, res, PASTA_PUBLICA, publico[1]);
      return responder(res, 404, { erro: 'Não encontrado' });
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!e.status) console.error(e);
      // Arquivo aberto em outro programa (ex.: o CapCut usando o vídeo no projeto): o Windows não deixa apagar nem mover.
      if (e.code === 'EBUSY' || e.code === 'EPERM') {
        const dosVideos = (req.url ?? '').startsWith('/api/videos') || (req.url ?? '').startsWith('/api/arquivo');
        return responder(res, 409, { erro: dosVideos
          ? 'Esse vídeo está aberto em outro programa (provavelmente o CapCut). Feche o CapCut e tente de novo.'
          : 'Um arquivo do app está aberto em outro programa (antivírus ou editor). Tente de novo em instantes.' });
      }
      // Um erro do app pode levar campos a mais para a tela (ex.: jaEnviados) em e.extras.
      responder(res, e.status ?? 500, { ...(e.status ? e.extras : null), erro: mensagemParaUsuario(e) });
    }
  };
}

module.exports = { criarDespacho, juntarRotas, mensagemParaUsuario };
