// Ligação do app com o worker do Cloudflare (pasta nuvem/), que atende o Telegram com o PC desligado.
// Com a nuvem ligada, o bot fala com o worker (webhook) e o app deixa de escutar o Telegram: ele
// sincroniza. Manda ao worker a rotina, as modelos, os grupos e as mídias enviadas, e recebe
// os toques no ✅ Postado (com a hora do toque) e as novidades dos grupos.
// O segredo compartilhado fica só em biblioteca/nuvem.json e nos secrets do worker.
const { marcaDoWorker } = require('../nuvem/versao');
const publicador = require('../nuvem/publicar');

const { erro, lerJson, gravarJson } = require('./base');
const { calendario, HORA_PADRAO, temRecurso } = require('../nuvem/comum');

// Começo e chave do dia, da semana (segunda) e do mês no relógio do PC: a mesma conta do worker (calendario),
// com o fuso do PC.
const periodosLocais = (t = Date.now()) => calendario(t, -new Date(t).getTimezoneOffset()).periodos;

// tokenControle() e tokenPrevias() devolvem o token do bot de controle e o do bot de prévias: o publicar os manda
// como segredo ao worker, sem ler os arquivos dos bots. O nuvem.json só é gravado por aqui.
const falhasDeEvento = new Map(); // id do evento -> quantas vezes falhou ao aplicar

const CINCO_MIN = 5 * 60 * 1000;
const VINTE_MIN = 20 * 60 * 1000;
// Hora guardada como número (milissegundos), texto de número ou data ISO: sempre milissegundos (ou null).
const paraMs = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const d = Date.parse(v);
  return Number.isNaN(d) ? null : d;
};

// O erro guardado vem em linguagem de programador: aqui vira uma frase para quem usa o app.
function explicarErro(texto) {
  const t = String(texto ?? '');
  if (/fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|timeout|aborted/i.test(t)) return 'Sem internet, ou a nuvem não respondeu.';
  if (/Segredo errado|401/i.test(t)) return 'A nuvem não reconheceu este computador. Toque em Atualizar agora.';
  if (/O bot mudou/i.test(t)) return 'O bot do Telegram mudou. Toque em Atualizar agora.';
  if (/token.*não configurado/i.test(t)) return 'Falta o bot do Telegram na nuvem. Toque em Atualizar agora.';
  return t.replace(/^Nuvem:\s*/i, '');
}

// Qual botão resolve cada erro: os de "Atualizar agora" mandam publicar; os outros, testar de novo.
const acaoDoErro = (texto) => (/Segredo errado|401|O bot mudou|token.*não configurado/i.test(String(texto ?? '')) ? 'publicar' : 'testar');

// A única fonte da situação da nuvem (a tela e a Conferência leem daqui). `estado` é o publico() da nuvem
// (mais previasConfiguradas); `webhook` é o resultado da última conferência no Telegram, se houver:
// { ok, pendentes, ultimoErro, quando }.
function saude(estado, webhook = null, agora = Date.now()) {
  const e = estado ?? {};
  const rodando = !!e.tarefa && !e.tarefa.fim;
  const sinc = paraMs(e.ultimaSincronia);
  const semConversa = sinc !== null && agora - sinc > CINCO_MIN;
  const cron = paraMs(e.ultimoCron);
  const conferido = !!webhook;

  let itens = [];
  if (e.publicada) {
    const responde = e.ligada ? (e.erro ? false : sinc === null ? null : !semConversa) : (conferido ? true : null);
    itens = [
      { chave: 'responde', ok: responde, texto: 'A nuvem responde', dica: 'Confira a internet e toque em Testar agora.' },
      { chave: 'telegram', ok: e.ligada ? (conferido ? !!webhook.ok : null) : false, texto: 'O Telegram está falando com a nuvem', dica: 'Toque em Ligar a nuvem.', conferidoEm: webhook?.quando ?? null },
      { chave: 'codigo', ok: !e.desatualizada, texto: 'A nuvem está na mesma versão do app', dica: 'Toque em Atualizar agora.' },
      { chave: 'agenda', ok: e.agenda !== null && e.agenda !== undefined, texto: 'Grupo Agenda encontrado', dica: 'Crie o grupo Agenda no Telegram com o bot como administrador.' },
      { chave: 'relogio', ok: cron === null ? null : agora - cron < VINTE_MIN, texto: 'O relógio da nuvem está rodando', dica: 'Espere alguns minutos e teste de novo; se continuar, toque em Atualizar agora.' },
    ];
    if (e.previasConfiguradas) itens.push({ chave: 'previas', ok: !!e.previasNaNuvem, texto: 'As prévias estão na nuvem', dica: 'Toque em Atualizar agora.' });
    itens.push(e.pendentes > 0
      ? { chave: 'fila', ok: null, texto: `${e.pendentes} ${e.pendentes === 1 ? 'mídia esperando' : 'mídias esperando'} para ir à nuvem`, dica: '' }
      : { chave: 'fila', ok: true, texto: 'Nada esperando para enviar', dica: 'Toque em Testar agora.' });
  }
  const r = (situacao, titulo, detalhe, acao) => ({ situacao, titulo, detalhe, acao, itens });

  if (rodando) return r('ocupada', e.tarefa.tipo === 'login' ? 'Entrando no Cloudflare…' : 'Atualizando…', 'Pode levar uns 2 minutos.', null);
  if (!e.publicada) return r('nao-configurada', 'Ainda não configurada', 'Opcional: serve para postar com o PC desligado.', 'configurar');
  if (!e.ligada) {
    if (e.erro) return r('desligada', 'Desligada', explicarErro(e.erro), acaoDoErro(e.erro) === 'publicar' ? 'publicar' : 'ligar');
    return r('desligada', 'Desligada', 'O ✅ Postado e o lembrete só funcionam com o app aberto.', 'ligar');
  }
  if (e.desatualizada || (e.previasConfiguradas && !e.previasNaNuvem)) return r('atualizar', 'Precisa atualizar', 'O app mudou e a nuvem ainda está na versão antiga.', 'publicar');
  if (e.erro) return r('problema', 'Com problema', explicarErro(e.erro), acaoDoErro(e.erro));
  if (semConversa) return r('problema', 'Com problema', `O app não conversa com a nuvem há ${Math.round((agora - sinc) / 60000)} minutos. Confira a internet.`, 'testar');
  if (conferido && !webhook.ok) return r('problema', 'Com problema', 'O Telegram não está falando com a nuvem.', 'ligar');
  return r('ok', 'Funcionando', 'Com o PC desligado, o ✅ Postado, a lista do dia e as prévias continuam.', 'testar');
}

function criarNuvem({ arquivo, telegram, local = false, tokenControle = () => null, tokenPrevias = () => null, estado, base, pendentes, registrados, aplicar, previas = () => null, buscar = (...a) => fetch(...a), intervalo = 60 * 1000, espera = 1500, publicar = publicador }) {
  const lerArquivo = () => lerJson(arquivo, {});
  // "Ligada" é só daqui. Versões antigas guardavam isso também no arquivo do Telegram (telegram.webhookAntigo): vale só
  // enquanto este arquivo não diz nada.
  const doArquivo = lerArquivo();
  let config = { hora: HORA_PADRAO, ligada: false, fila: [], ...doArquivo };
  if (doArquivo.ligada === undefined && telegram.webhookAntigo === true) {
    config.ligada = true;
    gravarJson(arquivo, config);
  }
  let rodando = null;
  let deNovo = false;
  let relogio = null;
  let adiado = null;
  let enviado = { estado: null, base: null, previas: null };
  let tarefa = null;
  let login = null;
  let info = {};
  // Resultado da última conferência do Telegram na nuvem (POST /api/nuvem/status): fica na memória para a lista da tela
  // não perder o item "O Telegram está falando com a nuvem" a cada atualização. A tela mostra "conferido há X".
  let ultimoWebhook = null;

  function gravar() {
    gravarJson(arquivo, config);
  }

  async function chamar(rota, corpo) {
    if (!config.url || !config.segredoPc) throw erro('Publique a nuvem primeiro');
    const r = await buscar(`${config.url}${rota}`, {
      method: corpo === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${config.segredoPc}`, 'content-type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: AbortSignal.timeout(30 * 1000),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw erro(`Nuvem: ${dados.erro ?? `erro ${r.status}`}`, 502);
    return dados;
  }

  const publico = () => {
    const p = publicoSemSaude();
    return { ...p, saude: saude({ ...p, previasConfiguradas: !!tokenPrevias() }, ultimoWebhook) };
  };

  const publicoSemSaude = () => ({
    local,
    publicada: !!config.url,
    url: config.url ?? null,
    ligada: !!config.ligada,
    hora: config.hora ?? HORA_PADRAO,
    ultimaSincronia: config.ultimaSincronia ?? null,
    erro: config.erro ?? null,
    sincronizando: !!rodando,
    agenda: info.agenda ?? null,
    hoje: info.hoje ?? null,
    ultimoCron: info.ultimoCron ?? null,
    pendentes: config.fila?.length ?? 0,
    // Worker publicado antes do Estoque: o app entrega sozinho até publicar de novo.
    versaoWorker: config.versaoWorker ?? null,
    // O token do bot de prévias já está na nuvem (o worker posta as prévias aprovadas sozinho).
    previasNaNuvem: !!config.previasNaNuvem,
    desatualizada: !!config.url && (!!config.botPreviasMudou || (Object.hasOwn(config, 'marcaWorker') ? config.marcaWorker : config.marcaPublicada) !== marcaDoWorker()),
    login,
    tarefa: tarefa ? { tipo: tarefa.tipo, fim: tarefa.fim, erro: tarefa.erro, log: tarefa.log.slice(-1500) } : null,
  });

  function estadoCompleto() {
    return { ...estado(), hora: config.hora ?? HORA_PADRAO, fuso: -new Date().getTimezoneOffset() };
  }

  // Uma rodada: manda o que mudou, recebe os toques, aplica e confirma. Repete enquanto vierem novidades.
  async function rodar() {
    let confirmar = [];
    for (let volta = 0; volta < 20; volta++) {
      const est = estadoCompleto();
      const bas = base();
      const registrar = pendentes();
      const postadas = [...(config.fila ?? [])];
      const tirar = [...(config.tirar ?? [])];
      const corpo = {
        confirmados: confirmar,
        registrar: registrar.filter((r) => !r.estoque).map(({ ref, estoque, ...r }) => r),
        estoque: registrar.filter((r) => r.estoque).map(({ ref, estoque, ...r }) => r),
        tirar,
        postadas,
      };
      const jEst = JSON.stringify(est);
      const jBas = JSON.stringify(bas);
      if (jEst !== enviado.estado) corpo.estado = est;
      if (jBas !== enviado.base || confirmar.length) corpo.base = bas;
      // Prévias: sempre a lista completa, e só quando mudou desde o último envio aceito (só a nuvem com o recurso "previas" aceita).
      let lista = previas();
      // Nuvem antiga (sem o recurso "estrelas") não sabe postar mídia paga: não recebe esses itens.
      if (lista && !temRecurso(config.versaoWorker, 'estrelas')) lista = lista.filter((p) => p.metodo !== 'sendPaidMedia');
      // Nuvem sem o recurso "enquetes" também não sabe postar enquete.
      if (lista && !temRecurso(config.versaoWorker, 'enquetes')) lista = lista.filter((p) => p.metodo !== 'sendPoll');
      const jPre = lista ? JSON.stringify(lista) : null;
      if (lista && jPre !== enviado.previas) corpo.previas = lista;
      const r = await chamar('/pc/sincronizar', corpo);
      enviado = { estado: jEst, base: jBas, previas: lista && temRecurso(r.versao, 'previas') ? jPre : enviado.previas };
      if (registrar.length) await registrados(registrar);
      config.fila = (config.fila ?? []).filter((p) => !postadas.includes(p));
      config.tirar = (config.tirar ?? []).filter((p) => !tirar.includes(p));
      info = { agenda: r.agenda ?? null, hoje: r.hoje ?? null, ultimoCron: r.ultimoCron ?? null };
      config.versaoWorker = r.versao ?? 1;
      config.marcaWorker = r.marcaCodigo ?? null;
      config.previasNaNuvem = !!r.previas;
      confirmar = [];
      for (const e of r.eventos ?? []) {
        try {
          await aplicar(e);
          confirmar.push(e.id);
          falhasDeEvento.delete(e.id);
        } catch (falha) {
          console.error('Nuvem: evento', e.id, falha.message);
          // Não confirma na hora (senão o evento, ex.: ✅ Postado, se perde): a nuvem manda de novo; desiste na 5ª falha
          const falhas = (falhasDeEvento.get(e.id) ?? 0) + 1;
          if (falhas >= 5) {
            confirmar.push(e.id);
            falhasDeEvento.delete(e.id);
          } else {
            falhasDeEvento.set(e.id, falhas);
          }
        }
      }
      if (!confirmar.length) break;
    }
    config.ultimaSincronia = new Date().toISOString();
    config.erro = null;
    gravar();
  }

  function sincronizar() {
    if (!config.url || !config.ligada) return Promise.resolve(publico());
    if (rodando) {
      deNovo = true;
      return rodando;
    }
    rodando = rodar()
      .catch((e) => {
        config.erro = e.message;
        gravar();
      })
      .then(() => publico())
      .finally(() => {
        rodando = null;
        if (deNovo) {
          deNovo = false;
          agendar(0);
        }
      });
    return rodando;
  }

  // Algo mudou no app: sincroniza daqui a pouco (junta várias mudanças seguidas numa só).
  function agendar(ms = espera) {
    if (!config.ligada) return;
    clearTimeout(adiado);
    adiado = setTimeout(() => sincronizar().catch((e) => console.error('nuvem:', e.message)), ms);
    adiado.unref?.();
  }

  // Marcou como postada no app uma mídia que estava no Postar: o worker fica sabendo.
  function postadaNoApp({ chat, mensagem }) {
    if (!config.ligada) return;
    config.fila = [...(config.fila ?? []), { chat, mensagem, quando: Date.now() }];
    gravar();
    agendar();
  }

  // A mídia saiu do Estoque pelo app: o worker não pode mais entregá-la.
  function tirouDoEstoque({ chat, mensagem }) {
    if (!config.ligada) return;
    config.tirar = [...(config.tirar ?? []), { chat, mensagem }];
    gravar();
    agendar();
  }

  function iniciar() {
    if (config.ligada) {
      telegram.parar();
      sincronizar();
    }
    clearInterval(relogio);
    relogio = setInterval(() => sincronizar().catch((e) => console.error('nuvem:', e.message)), intervalo);
    relogio.unref?.();
  }

  function parar() {
    clearInterval(relogio);
    clearTimeout(adiado);
  }

  // Liga o webhook: daqui em diante o Telegram fala com o worker.
  async function ligar() {
    if (local) throw erro('O agendador desta instalação roda na VPS.');
    // Com webhook o getUpdates não funciona: o app para de escutar.
    telegram.parar();
    try {
      await chamar('/pc/ligar', {});
    } catch (e) {
      telegram.escutar();
      throw e;
    }
    config.ligada = true;
    ultimoWebhook = null;
    enviado = { estado: null, base: null, previas: null };
    gravar();
    await sincronizar();
    return publico();
  }

  // Volta a escutar o Telegram pelo PC (só com o app aberto).
  async function desligar() {
    await chamar('/pc/desligar', {}).catch(() => {});
    config.ligada = false;
    ultimoWebhook = null;
    gravar();
    telegram.escutar();
    return publico();
  }

  // O bot mudou (token novo): o worker ainda tem o antigo; precisa publicar de novo.
  function esquecerBot() {
    if (!config.ligada) return;
    // Para o worker também (o relógio dele continuaria entregando, e o PC voltaria a entregar: mídia em dobro).
    chamar('/pc/desligar', {}).catch(() => {});
    config.ligada = false;
    config.erro = 'O bot mudou: publique a nuvem de novo.';
    gravar();
    // O app volta a escutar o bot novo (a troca de token já tinha tentado, quando a nuvem ainda estava ligada).
    telegram.escutar();
  }

  // O bot de prévias mudou (token novo): o worker ainda tem o token antigo. O resto da nuvem segue valendo, então
  // só fica marcada como desatualizada (a tela pede para publicar de novo, e publicar limpa a marca).
  function esquecerBotPrevias() {
    if (!config.url) return;
    config.botPreviasMudou = true;
    gravar();
  }

  async function definirHora(hora) {
    const h = Number(hora);
    if (!Number.isInteger(h) || h < 0 || h > 23) throw erro('Hora inválida');
    config.hora = h;
    gravar();
    if (config.ligada) await sincronizar();
    return publico();
  }

  async function lembrete() {
    if (!config.ligada) throw erro('Ligue a nuvem primeiro');
    await sincronizar();
    const r = await chamar('/pc/lembrete', {});
    if (!r.enviado) throw erro(r.motivo ?? 'Não deu para mandar');
    await sincronizar();
    return publico();
  }

  async function status() {
    if (!config.url) return publico();
    let s;
    try {
      s = await chamar('/pc/status');
    } catch (e) {
      // Mesmo código de erro, mas em português simples para a tela.
      throw erro(explicarErro(e.message), e.status ?? 502);
    }
    info = { agenda: s.agenda ?? null, hoje: s.hoje ?? null, ultimoCron: s.ultimoCron ?? null };
    config.versaoWorker = s.versao ?? 1;
    config.marcaWorker = s.marcaCodigo ?? null;
    config.previasNaNuvem = !!s.previas;
    gravar();
    const webhook = s.webhook ? { ok: s.webhook.url?.startsWith(config.url) ?? false, pendentes: s.webhook.pending_update_count ?? 0, ultimoErro: s.webhook.last_error_message ?? null } : null;
    ultimoWebhook = webhook ? { ...webhook, quando: new Date().toISOString() } : null;
    return { ...publico(), webhook };
  }

  // Tarefas demoradas (entrar no Cloudflare, publicar): rodam em segundo plano e o app mostra o log.
  function comecar(tipo, fn) {
    if (tarefa && !tarefa.fim) throw erro('Espere terminar o que está rodando');
    tarefa = { tipo, log: '', fim: false, erro: null };
    const t = tarefa;
    fn((texto) => { t.log += texto; })
      .then(() => { t.fim = true; })
      .catch((e) => { t.fim = true; t.erro = e.message; });
    return publico();
  }

  const entrar = () => comecar('login', async (log) => {
    await publicar.entrar(log);
    login = await publicar.logado(() => {});
  });

  const publicarAgora = () => {
    if (local) throw erro('O agendador desta instalação roda na VPS.');
    return comecar('publicar', async (log) => {
    // O publicar devolve o que mudou (endereço, segredos, marca) e este arquivo grava.
    const feito = await publicar.publicar({ nuvem: config, tokens: { controle: tokenControle(), previas: tokenPrevias() }, log });
    Object.assign(config, feito);
    delete config.botPreviasMudou;
    gravar();
    login = true;
    log('Ligando o Telegram na nuvem...\n');
    await ligar();
    if (config.erro) throw new Error(config.erro);
    log('Tudo certo: o ✅ Postado e o lembrete já funcionam com o PC desligado.\n');
    });
  };

  async function verificarLogin() {
    login = await publicar.logado(() => {});
    return publico();
  }

  return { publico, ligada: () => !!config.ligada, sincronizar, agendar, postadaNoApp, tirouDoEstoque, iniciar, parar, ligar, desligar, esquecerBot, esquecerBotPrevias, definirHora, lembrete, status, entrar, publicar: publicarAgora, verificarLogin };
}

module.exports = { criarNuvem, periodosLocais, saude, explicarErro };
