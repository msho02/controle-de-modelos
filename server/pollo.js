// Pollo AI: contas ligadas ao MCP hospedado do Pollo (login pelo navegador, sem chave de API).
// Os acessos ficam só neste PC (biblioteca/pollo.json) e nunca saem para a tela.
const crypto = require('node:crypto');

const MCP_PADRAO = 'https://mcp.pollo.ai/mcp';
const VALIDADE_PENDENTE = 10 * 60_000;
const ENTRE_DE_NOVO = 'Entre de novo nesta conta';
const OCUPADO = /concurrent|too many|limit|busy/i;
const FERRAMENTA_CREDITOS = /credit|balance|credito/i;

const { erro, lerJson: lerArquivoJson, gravarJson } = require('./base');
const base64url = (buf) => buf.toString('base64url');

// urlMcp: só os testes trocam (apontam para um MCP de mentira); no app é sempre o do Pollo.
function criarPollo({ arquivo, urlMcp = MCP_PADRAO, portaRetorno }) {
  const origem = new URL(urlMcp).origin;
  let dados = { contas: [] };
  try {
    const lido = lerArquivoJson(arquivo, null);
    if (Array.isArray(lido?.contas)) dados = lido;
  } catch {}
  const pendentes = new Map(); // state -> { nome, verifier, clientId, redirectUri, tokenEndpoint, ate }
  const sessoes = new Map(); // contaId -> mcp-session-id
  const emAndamento = new Map(); // contaId -> Promise do initialize
  const renovando = new Map(); // contaId -> Promise da renovação em andamento

  function gravar() {
    gravarJson(arquivo, dados);
  }

  const acharConta = (id) => {
    const conta = dados.contas.find((c) => c.id === id);
    if (!conta) throw erro('Conta do Pollo não encontrada.', 404);
    return conta;
  };

  async function lerJson(url, opcoes) {
    const r = await fetch(url, opcoes);
    const texto = await r.text();
    let corpo = null;
    try { corpo = JSON.parse(texto); } catch {}
    return { ok: r.ok, status: r.status, corpo, texto };
  }

  async function descobrir() {
    const { ok, corpo } = await lerJson(`${origem}/.well-known/oauth-authorization-server`);
    if (!ok || !corpo?.authorization_endpoint || !corpo?.token_endpoint || !corpo?.registration_endpoint) {
      throw erro('Não consegui falar com o Pollo agora. Tente de novo em instantes.', 502);
    }
    return corpo;
  }

  async function iniciarConexao(nome) {
    const limpo = String(nome ?? '').trim().slice(0, 60);
    if (!limpo) throw erro('Dê um nome para a conta (ex.: Conta 1).');
    const porta = typeof portaRetorno === 'function' ? portaRetorno() : portaRetorno;
    const redirectUri = `http://127.0.0.1:${porta}/api/pollo/retorno`;
    const meta = await descobrir();
    const registro = await lerJson(meta.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Controle de Modelos',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    if (!registro.ok || !registro.corpo?.client_id) throw erro('O Pollo não aceitou o cadastro do app.', 502);
    const verifier = base64url(crypto.randomBytes(48));
    const state = base64url(crypto.randomBytes(24));
    const agoraMs = Date.now();
    for (const [k, p] of pendentes) if (p.ate < agoraMs) pendentes.delete(k);
    pendentes.set(state, { nome: limpo, verifier, clientId: registro.corpo.client_id, redirectUri, tokenEndpoint: meta.token_endpoint, ate: agoraMs + VALIDADE_PENDENTE });
    const url = new URL(meta.authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: registro.corpo.client_id,
      redirect_uri: redirectUri,
      code_challenge: base64url(crypto.createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      state,
      resource: urlMcp,
    }).toString();
    return { url: url.toString() };
  }

  const guardarAcesso = (conta, t) => {
    conta.acesso = {
      token: t.access_token,
      refresh: t.refresh_token ?? conta.acesso?.refresh ?? null,
      expiraEm: t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : null,
    };
  };

  async function concluirConexao({ code, state } = {}) {
    const p = pendentes.get(state);
    if (!p || p.ate < Date.now()) throw erro('Esta conexão expirou. Volte ao app e toque em Conectar de novo.');
    pendentes.delete(state);
    if (!code) throw erro('O Pollo não devolveu o código de acesso.');
    const r = await lerJson(p.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: p.clientId, redirect_uri: p.redirectUri, resource: urlMcp }).toString(),
    });
    if (!r.ok || !r.corpo?.access_token) throw erro('O Pollo não liberou o acesso. Tente conectar de novo.', 502);
    const conta = { id: crypto.randomBytes(6).toString('hex'), nome: p.nome, clientId: p.clientId, tokenEndpoint: p.tokenEndpoint, acesso: null, ferramentas: [], creditos: null, conectadaEm: new Date().toISOString(), erro: null };
    guardarAcesso(conta, r.corpo);
    dados.contas.push(conta);
    gravar();
    await atualizar(conta.id).catch(() => {});
    return publica(conta);
  }

  // Troca o refresh_token por um acesso novo. Falhou: a conta pede para entrar de novo.
  // Uma renovação só por conta: o refresh_token costuma valer uma vez, então duas ao mesmo tempo derrubariam a conta.
  function renovar(conta) {
    if (!renovando.has(conta.id)) {
      renovando.set(conta.id, renovarAgora(conta).finally(() => renovando.delete(conta.id)));
    }
    return renovando.get(conta.id);
  }

  async function renovarAgora(conta) {
    const refresh = conta.acesso?.refresh;
    if (!refresh) return false;
    try {
      const r = await lerJson(conta.tokenEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: conta.clientId, resource: urlMcp }).toString(),
      });
      // Falha passageira (rede, timeout, 408/429/5xx): devolve null e a conta não é desconectada
      if (r.status === 408 || r.status === 429 || r.status >= 500) return null;
      if (!r.ok || !r.corpo?.access_token) return false;
      guardarAcesso(conta, r.corpo);
      conta.erro = null;
      gravar();
      sessoes.delete(conta.id);
      return true;
    } catch {
      return null;
    }
  }

  const erroPassageiro = () => erro('Não consegui falar com o Pollo agora. Tente de novo em instantes.', 503);

  function exigirEntrarDeNovo(conta) {
    conta.erro = ENTRE_DE_NOVO;
    gravar();
    return erro(ENTRE_DE_NOVO, 401);
  }

  // Lê a resposta do MCP: JSON puro ou SSE; devolve a mensagem com o id pedido.
  function mensagemDaResposta(texto, tipo, id) {
    const candidatas = [];
    if (/text\/event-stream/i.test(tipo)) {
      for (const evento of texto.split(/\r?\n\r?\n/)) {
        const dado = evento.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
        if (!dado.trim()) continue;
        try { candidatas.push(JSON.parse(dado)); } catch {}
      }
    } else {
      try { candidatas.push(JSON.parse(texto)); } catch {}
    }
    const todas = candidatas.flat();
    return todas.find((m) => m && m.id === id) ?? null;
  }

  async function enviarMcp(conta, corpo, { comSessao = true, consulta = false } = {}) {
    const cabecalhos = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${conta.acesso?.token}`,
      'mcp-protocol-version': '2025-06-18',
    };
    if (comSessao && sessoes.get(conta.id)) cabecalhos['mcp-session-id'] = sessoes.get(conta.id);
    const r = await fetch(urlMcp, { method: 'POST', headers: cabecalhos, body: JSON.stringify(corpo), ...(consulta ? { signal: AbortSignal.timeout(60_000) } : {}) });
    const texto = await r.text();
    return { status: r.status, tipo: r.headers.get('content-type') ?? '', sessao: r.headers.get('mcp-session-id'), texto };
  }

  async function iniciarSessao(conta) {
    const id = crypto.randomUUID();
    const r = await enviarMcp(conta, {
      jsonrpc: '2.0', id, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Controle de Modelos', version: '1.0.0' } },
    }, { comSessao: false });
    if (r.status === 401) return r;
    if (r.status >= 400) throw erro(`O Pollo recusou o pedido (${r.status}).`, 502);
    if (r.sessao) sessoes.set(conta.id, r.sessao);
    else sessoes.set(conta.id, null);
    await enviarMcp(conta, { jsonrpc: '2.0', method: 'notifications/initialized' });
    return r;
  }

  async function garantirSessao(conta) {
    if (sessoes.has(conta.id)) return { status: 200 };
    if (!emAndamento.has(conta.id)) {
      emAndamento.set(conta.id, iniciarSessao(conta).finally(() => emAndamento.delete(conta.id)));
    }
    return emAndamento.get(conta.id);
  }

  async function chamar(contaId, metodo, params, _renovou = false, _reabriu = false) {
    const conta = acharConta(contaId);
    if (conta.acesso?.expiraEm && conta.acesso.expiraEm - 30_000 < Date.now() &&!_renovou) {
      const renovada = await renovar(conta);
      if (renovada === null) throw erroPassageiro();
      if (!renovada) throw exigirEntrarDeNovo(conta);
      _renovou = true;
    }
    const aposRenovar = async () => {
      const renovada = _renovou ? false : await renovar(conta);
      if (renovada === null) throw erroPassageiro();
      if (!renovada) throw exigirEntrarDeNovo(conta);
      return chamar(contaId, metodo, params, true);
    };
    const sessao = await garantirSessao(conta);
    if (sessao.status === 401) return aposRenovar();
    const id = crypto.randomUUID();
    // Consulta (não gasta nada) tem prazo de 60 s; o envio de geração não, para não duplicar cobrança.
    const consulta = metodo !== 'tools/call' || /^(get_|estimate_)/.test(params?.name ?? '');
    const r = await enviarMcp(conta, { jsonrpc: '2.0', id, method: metodo, ...(params ? { params } : {}) }, { consulta });
    if (r.status === 401) return aposRenovar();
    if (r.status === 404 && sessoes.get(conta.id) && !_reabriu) { // sessão do MCP caiu: abre outra uma vez
      sessoes.delete(conta.id);
      return chamar(contaId, metodo, params, _renovou, true);
    }
    if (r.status === 429) throw Object.assign(erro('O Pollo está ocupado agora (muitas gerações ao mesmo tempo).', 429), { ocupado: true });
    if (r.status >= 400) throw erro(`O Pollo recusou o pedido (${r.status}).`, 502);
    const msg = mensagemDaResposta(r.texto, r.tipo, id);
    if (!msg) throw erro('O Pollo respondeu algo que não entendi.', 502);
    if (msg.error) throw Object.assign(erro(msg.error.message ?? 'O Pollo devolveu um erro.', 502), { ocupado: OCUPADO.test(msg.error.message ?? '') });
    return msg.result;
  }

  const textoCurto = (resultado) => {
    const textos = Array.isArray(resultado?.content) ? resultado.content.filter((c) => c?.type === 'text').map((c) => c.text) : [];
    return (textos.length ? textos.join(' ') : JSON.stringify(resultado ?? null)).slice(0, 300);
  };

  async function atualizar(contaId) {
    const conta = acharConta(contaId);
    try {
      const ferramentas = [];
      let cursor;
      do {
        const r = await chamar(contaId, 'tools/list', cursor ? { cursor } : {});
        for (const f of r?.tools ?? []) ferramentas.push({ name: f.name, description: f.description ?? '', inputSchema: f.inputSchema ?? {} });
        cursor = r?.nextCursor;
      } while (cursor);
      conta.ferramentas = ferramentas;
      conta.erro = null;
      const credito = ferramentas.find((f) => FERRAMENTA_CREDITOS.test(f.name) && !(f.inputSchema?.required?.length));
      if (credito) {
        try {
          conta.creditos = textoCurto(await chamar(contaId, 'tools/call', { name: credito.name, arguments: {} }));
          conta.creditosEm = new Date().toISOString();
        } catch (e) {
          if (e.message === ENTRE_DE_NOVO) throw e;
        }
      }
    } catch (e) {
      if (e.message !== ENTRE_DE_NOVO) conta.erro = e.message;
      gravar();
      throw e;
    }
    gravar();
    return publica(conta);
  }

  const publica = (c) => ({
    id: c.id,
    nome: c.nome,
    conectada: !c.erro,
    erro: c.erro ?? null,
    ferramentas: c.ferramentas?.length ?? 0,
    creditos: c.creditos ?? null,
    conectadaEm: c.conectadaEm,
    // Pausada: continua logada (o acesso se renova e o saldo se atualiza), mas não é escolhida para gerar
    pausada: c.pausada === true,
  });

  const listarPublico = () => dados.contas.map(publica);
  const ferramentas = (contaId) => acharConta(contaId).ferramentas.map((f) => ({ ...f }));

  function renomear(contaId, nome) {
    const conta = acharConta(contaId);
    const limpo = String(nome ?? '').trim().slice(0, 60);
    if (!limpo) throw erro('Dê um nome para a conta.');
    conta.nome = limpo;
    gravar();
    return publica(conta);
  }

  // Pausa ou volta a usar uma conta. Com `unica`, usar esta pausa todas as outras (sempre uma só em uso).
  // Não mexe no acesso: a conta pausada continua logada.
  function pausar(contaId, pausada, { unica = false } = {}) {
    const conta = acharConta(contaId);
    if (typeof pausada !== 'boolean') throw erro('Diga se é para pausar ou usar a conta.');
    conta.pausada = pausada;
    if (unica && !pausada) for (const outra of dados.contas) if (outra.id !== contaId) outra.pausada = true;
    gravar();
    return publica(conta);
  }

  function remover(contaId) {
    acharConta(contaId);
    dados.contas = dados.contas.filter((c) => c.id !== contaId);
    sessoes.delete(contaId);
    gravar();
    return listarPublico();
  }

  return { iniciarConexao, concluirConexao, chamar, atualizar, listarPublico, ferramentas, renomear, remover, pausar };
}

module.exports = { criarPollo };
