// Worker do Cloudflare: funciona com o PC desligado.
// - Recebe o Telegram por webhook: o botão ✅ Postado move a mídia do Postar para o Postadas e fica
//   guardado para o app do PC marcar como postada quando abrir.
// - Todo dia, na hora escolhida, manda na Agenda a lista da rotina por modelo,
//   com um botão por item. Cada item vira ✅ sozinho com o ✅ Postado, ou quando você toca nele.
// - Estoque: o PC guarda lá as mídias com o dia do post; na hora do lembrete, o worker copia cada uma
//   para a aba do destino no grupo da modelo (com o ✅ Postado) e marca como atrasado o que ficou de ontem.
// - Às 20h, se faltar algo do dia, avisa na Agenda. Dois dias depois de um Reels teste postado, pergunta
//   na Agenda como foi (🔥 Bombou / 👎 Fraco); o PC anota e, se bombou, prepara a cópia para o Reels.
// - Prévias: o PC manda a lista das prévias aprovadas (com a foto ou o vídeo guardado num canal de reserva).
//   A cada 5 minutos o worker posta, com o bot de prévias, as que chegaram na hora (copiando da reserva),
//   avisa o PC do que saiu, do que falhou ou perdeu a hora (mais de 3 h). Só foto, vídeo e mídia paga em Estrelas.
// - O PC conversa com ele por /pc/... com um segredo que só o PC e o worker conhecem.
// Banco: D1 (SQLite do Cloudflare), ligado como env.DB. Segredos: TELEGRAM_TOKEN, SEGREDO_PC, SEGREDO_WEBHOOK
// e, para as prévias, TOKEN_PREVIAS.

// A lista de destinos é a mesma do app (um arquivo só, empacotado junto com o worker na hora de publicar).
import destinosApp from '../server/public/destinos.js';
// O cliente do Telegram e as regras que o PC também usa (um arquivo só, empacotado junto).
import comum from './comum.js';

const {
  API, DIA, DESTINOS, BOTAO_POSTADO, BOTAO_ALBUM_POSTADO, ATUALIZACOES, FUSO_PADRAO, HORA_PADRAO, ATRASO_PREVIA, METODOS_PREVIA,
  VERSAO_NUVEM, calendario, normalizar, diaChegou, legendaPostada, legendaAtrasado, lugarDa, lugarParaPostar, lugarDaMensagem,
} = comum;
const NOMES_FORMATO = Object.fromEntries(destinosApp.IDS.map((id) => [id, destinosApp.curto(id)]));
const HORA_NOITE = 20;
const ESPERA_TESTE = 2 * DIA;
// Marca de "entregando"/"enviando" mais velha que isso é de uma rodada que morreu no meio.
const MARCA_VELHA = 10 * 60 * 1000;
const lerAlbum = (r) => r?.album ? JSON.parse(r.album) : null;

function gravarAlbum(album) {
  if (album == null) return null;
  if (!Array.isArray(album) || album.length < 2 || album.length > 10 ||
      album.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(album).size !== album.length) {
    throw new Error('Álbum inválido');
  }
  return JSON.stringify(album);
}

const ESQUEMA = [
  'CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS mensagens (chat TEXT NOT NULL, mensagem INTEGER NOT NULL, topico INTEGER, chave TEXT, modelo TEXT, formatos TEXT, postadaEm INTEGER, PRIMARY KEY (chat, mensagem))',
  'CREATE TABLE IF NOT EXISTS eventos (id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT NOT NULL, quando INTEGER NOT NULL, modelo TEXT, formatos TEXT, dados TEXT NOT NULL, noPc INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS agenda (dia TEXT PRIMARY KEY, chat TEXT, mensagem INTEGER, itens TEXT NOT NULL, texto TEXT)',
  'CREATE TABLE IF NOT EXISTS estoque (chat TEXT NOT NULL, mensagem INTEGER NOT NULL, chave TEXT, modelo TEXT, destino TEXT, formatos TEXT, dia TEXT NOT NULL, legenda TEXT, entregando INTEGER, PRIMARY KEY (chat, mensagem))',
  'CREATE TABLE IF NOT EXISTS testes (id INTEGER PRIMARY KEY AUTOINCREMENT, chave TEXT, modelo TEXT, chat TEXT NOT NULL, mensagem INTEGER NOT NULL, postadoEm INTEGER NOT NULL, perguntadoEm INTEGER, resultado TEXT)',
  "CREATE TABLE IF NOT EXISTS previas (id TEXT PRIMARY KEY, semana TEXT, modelo TEXT, chat TEXT NOT NULL, quando INTEGER NOT NULL, metodo TEXT NOT NULL, corpo TEXT NOT NULL, reservaChat TEXT, reservaMsg INTEGER, estado TEXT NOT NULL DEFAULT 'agendada', mensagem INTEGER, erro TEXT, enviadaEm INTEGER, tentativas INTEGER NOT NULL DEFAULT 0)",
];
// Colunas que vieram depois: em banco antigo, o ALTER cria; em banco novo, dá erro de coluna repetida e segue.
const COLUNAS_NOVAS = [
  'ALTER TABLE mensagens ADD COLUMN dia TEXT',
  'ALTER TABLE mensagens ADD COLUMN legenda TEXT',
  'ALTER TABLE mensagens ADD COLUMN atrasado INTEGER',
  'ALTER TABLE mensagens ADD COLUMN album TEXT',
  'ALTER TABLE estoque ADD COLUMN album TEXT',
  'ALTER TABLE agenda ADD COLUMN noite INTEGER',
  'ALTER TABLE previas ADD COLUMN pegouEm INTEGER',
  'ALTER TABLE previas ADD COLUMN condicao TEXT',
  'ALTER TABLE previas ADD COLUMN vencedora INTEGER',
  'ALTER TABLE previas ADD COLUMN votos TEXT',
];

const prontos = new WeakSet();
const escapar = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Dia, semana e mês no fuso do usuário: a conta é a de comum.js (o PC usa a mesma).
export { calendario };

// Destinos de uma mídia que o PC não registrou, lidos da legenda ("Feed · Stories — 10/11").
export function formatosDaLegenda(legenda) {
  return destinosApp.formatosDaLegenda(legenda);
}

// Itens da lista do dia pela rotina da semana.
export function montarItens(estado, contagens, cal, { guardados = [] } = {}) {
  const manual = new Map(guardados.map((i) => [`${i.meta}:${i.tipo}`, !!i.manual]));
  const itens = [];
  for (const m of metasDoDia(estado, cal)) {
    if (m.acao !== 'postar') continue;
    const c = contagens[m.id] ?? { hoje: 0, periodo: 0 };
    const p = cal.periodos[m.periodo] ?? cal.periodos.dia;
    const base = { meta: m.id, modelo: m.modeloId ?? null, formato: m.formato ?? null, periodo: m.periodo, total: m.quantidade, feitoPeriodo: c.periodo };
    const alvo = m.periodo === 'dia' ? m.quantidade : Math.ceil(Math.max(0, m.quantidade - (c.periodo - c.hoje)) / p.restantes);
    const doMeta = [];
    if (alvo > 0) doMeta.push({ ...base, tipo: 'hoje', alvo });
    // A rotina não carrega pendências do dia anterior.
    let resto = c.hoje;
    for (const i of doMeta) {
      i.feito = Math.min(i.alvo, resto);
      resto -= i.feito;
      i.manual = manual.get(`${i.meta}:${i.tipo}`) ?? false;
      itens.push(i);
    }
  }
  const nome = (id) => (id ? estado.modelos?.find((x) => x.id === id)?.nome ?? '' : '￿');
  return itens.sort((a, b) => nome(a.modelo).localeCompare(nome(b.modelo), 'pt-BR'));
}

// A rotina daquele dia gera os itens da lista (id "r:modelo:destino").
export function metasDoDia(estado, cal) {
  const daRotina = [];
  for (const [modeloId, porDestino] of Object.entries(estado.rotina ?? {})) {
    for (const [destino, semana] of Object.entries(porDestino)) {
      if (!DESTINOS.includes(destino)) continue;
      const quantidade = semana?.[cal.dds] ?? 0;
      if (quantidade > 0) daRotina.push({ id: `r:${modeloId}:${destino}`, acao: 'postar', periodo: 'dia', quantidade, formato: destino, modeloId });
    }
  }
  return daRotina;
}

const itemFeito = (i) => i.manual || i.feito >= i.alvo;

function rotuloItem(i) {
  const extra = i.tipo === 'atrasado' ? ' · de ontem'
    : i.periodo === 'semana' ? ` · semana ${Math.min(i.feitoPeriodo, i.total)}/${i.total}`
      : i.periodo === 'mes' ? ` · mês ${Math.min(i.feitoPeriodo, i.total)}/${i.total}` : '';
  return `${NOMES_FORMATO[i.formato] ?? 'Posts'} ${i.feito}/${i.alvo}${extra}`;
}

// Texto e botões da mensagem do dia.
export function desenharAgenda(itens, cal, estado) {
  const nome = (id) => (id ? estado.modelos?.find((x) => x.id === id)?.nome ?? 'Modelo' : 'Todas as modelos');
  const concluido = itens.every(itemFeito);
  const linhas = [concluido ? `<b>✅ Dia concluído</b> — ${cal.rotulo}` : `<b>📋 Postar hoje</b> — ${cal.rotulo}`];
  if (!itens.length) linhas.push('', 'Nada pendente na rotina de hoje. 🎉');
  let atual;
  for (const i of itens) {
    if (i.modelo !== atual) {
      atual = i.modelo;
      linhas.push('', `<b>${escapar(nome(i.modelo))}</b>`);
    }
    linhas.push(`${itemFeito(i) ? '✅' : '⬜'} ${escapar(rotuloItem(i))}`);
  }
  if (!concluido) linhas.push('', 'Toque em ✅ Postado em cada foto do grupo da modelo. Postou por fora? Toque no item aqui embaixo.');
  const teclado = itens.map((i) => [{
    text: `${itemFeito(i) ? '✅' : '⬜'} ${nome(i.modelo)} · ${rotuloItem(i)}`.slice(0, 64),
    callback_data: `i:${cal.dia}:${i.tipo === 'atrasado' ? 'a' : 'h'}:${i.meta}`.slice(0, 64),
  }]);
  return { texto: linhas.join('\n'), teclado };
}

export function criarNuvem(env, { agora = () => Date.now(), buscar = (...a) => fetch(...a), api = env.TELEGRAM_API ?? API } = {}) {
  const db = env.DB;

  async function preparar() {
    if (prontos.has(db)) return;
    await db.batch(ESQUEMA.map((s) => db.prepare(s)));
    for (const s of COLUNAS_NOVAS) await db.prepare(s).run().catch(() => {});
    prontos.add(db);
  }

  // Dois clientes do mesmo Telegram: o bot de controle e o bot de prévias (outro token). O worker tem limite de
  // tempo: 2 tentativas e espera de no máximo 5 s quando o Telegram pede calma.
  const tg = comum.criarClienteTelegram({ token: () => env.TELEGRAM_TOKEN, api, buscar, tentativas: 2, esperaMaxima: 5 });
  const tgPrevias = comum.criarClienteTelegram({ token: () => env.TOKEN_PREVIAS, api, buscar, tentativas: 2, esperaMaxima: 5 });

  const ler = async (chave, padrao = null) => {
    const r = await db.prepare('SELECT valor FROM config WHERE chave = ?').bind(chave).first();
    return r ? JSON.parse(r.valor) : padrao;
  };
  const gravarCmd = (chave, valor) => db.prepare('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').bind(chave, JSON.stringify(valor));
  const gravar = (chave, valor) => gravarCmd(chave, valor).run();

  const lerEstado = async () => (await ler('estado')) ?? { modelos: [], metas: [], lugares: [], grupos: [] };
  const fusoDe = (estado) => (Number.isFinite(estado.fuso) ? estado.fuso : FUSO_PADRAO);

  // A Agenda: a escolhida no app ou, se não tiver, a que o worker achou pelo nome ("Agenda").
  async function chatAgenda(estado) {
    if (estado?.agenda?.chat) return estado.agenda;
    return ler('agendaAuto');
  }

  // ---------- Contagem e lista do dia ----------

  // Quanto já foi postado hoje e no período de cada meta: o que o PC já contou (base) mais os toques no
  // ✅ Postado que o PC ainda não recebeu.
  async function contar(estado, cal) {
    const base = (await ler('base')) ?? {};
    const desde = Math.min(cal.periodos.semana.inicio, cal.periodos.mes.inicio);
    const { results } = await db.prepare("SELECT quando, modelo, formatos FROM eventos WHERE tipo = 'postado' AND noPc = 0 AND quando >= ?").bind(desde).all();
    const eventos = results.map((e) => ({ quando: e.quando, modelo: e.modelo, formatos: JSON.parse(e.formatos ?? '[]') }));
    const res = {};
    for (const m of metasDoDia(estado, cal)) {
      const casa = (e) => (!m.modeloId || e.modelo === m.modeloId) && (!m.formato || e.formatos.includes(m.formato));
      const p = cal.periodos[m.periodo] ?? cal.periodos.dia;
      const b = base.metas?.[m.id] ?? {};
      res[m.id] = {
        hoje: (b.dia === cal.dia ? b.hoje ?? 0 : 0) + eventos.filter((e) => casa(e) && e.quando >= cal.inicioDia).length,
        periodo: (b.chave === p.chave ? b.periodo ?? 0 : 0) + eventos.filter((e) => casa(e) && e.quando >= p.inicio).length,
      };
    }
    return res;
  }

  async function lerAgenda(dia) {
    const r = await db.prepare('SELECT * FROM agenda WHERE dia = ?').bind(dia).first();
    return r ? { ...r, itens: JSON.parse(r.itens) } : null;
  }

  async function itensDeHoje(estado, cal, guardados) {
    return montarItens(estado, await contar(estado, cal), cal, { guardados });
  }

  // Manda a lista de hoje na Agenda. novo = true manda outra mensagem mesmo que a de hoje já exista.
  async function enviarAgenda({ novo = false } = {}) {
    const estado = await lerEstado();
    const agenda = await chatAgenda(estado);
    if (!agenda?.chat) return { enviado: false, motivo: 'Ainda não há grupo Agenda: crie o grupo, ponha o bot como administrador.' };
    const cal = calendario(agora(), fusoDe(estado));
    if (!metasDoDia(estado, cal).some((m) => m.acao === 'postar')) {
      // Pedido à mão (teste ou /hoje): avisa que falta meta. No relógio, não manda nada.
      if (!novo) return { enviado: false, motivo: 'Não há rotina para hoje.' };
      await tg('sendMessage', { chat_id: agenda.chat, text: `📋 A Agenda está ligada.\nAinda não há rotina para hoje: monte a rotina em Semana, e a lista do que postar chega aqui todo dia às ${estado.hora ?? HORA_PADRAO}h.` });
      return { enviado: true, itens: 0 };
    }
    const existente = await lerAgenda(cal.dia);
    if (existente && !novo) return { enviado: false, motivo: 'A lista de hoje já foi enviada.' };
    const itens = await itensDeHoje(estado, cal, existente?.itens ?? []);
    const { texto, teclado } = desenharAgenda(itens, cal, estado);
    const msg = await tg('sendMessage', { chat_id: agenda.chat, text: texto, parse_mode: 'HTML', reply_markup: { inline_keyboard: teclado } });
    await db.prepare('INSERT INTO agenda (dia, chat, mensagem, itens, texto) VALUES (?, ?, ?, ?, ?) ON CONFLICT(dia) DO UPDATE SET chat = excluded.chat, mensagem = excluded.mensagem, itens = excluded.itens, texto = excluded.texto')
      .bind(cal.dia, String(agenda.chat), msg.message_id, JSON.stringify(itens), texto + JSON.stringify(teclado)).run();
    return { enviado: true, itens: itens.length };
  }

  // Refaz a lista de hoje (se já foi enviada) e edita a mensagem quando algo mudou.
  async function atualizarAgenda(mudar = null) {
    const estado = await lerEstado();
    const cal = calendario(agora(), fusoDe(estado));
    const atual = await lerAgenda(cal.dia);
    if (!atual) return null;
    let guardados = atual.itens;
    if (mudar) guardados = guardados.map((i) => (mudar(i) ? { ...i, manual: !itemFeito(i) } : i));
    const itens = await itensDeHoje(estado, cal, guardados);
    const { texto, teclado } = desenharAgenda(itens, cal, estado);
    const assinatura = texto + JSON.stringify(teclado);
    await db.prepare('UPDATE agenda SET itens = ? WHERE dia = ?').bind(JSON.stringify(itens), cal.dia).run();
    if (assinatura !== atual.texto) {
      await tg('editMessageText', { chat_id: atual.chat, message_id: atual.mensagem, text: texto, parse_mode: 'HTML', reply_markup: { inline_keyboard: teclado } })
        .catch((e) => { if (e.tipo !== 'nao-modificado') throw e; });
      // A assinatura nova só vale depois que a edição deu certo; se falhou, a próxima rodada tenta de novo.
      await db.prepare('UPDATE agenda SET texto = ? WHERE dia = ?').bind(assinatura, cal.dia).run();
    }
    return itens;
  }

  // ---------- Telegram (webhook) ----------

  // ✅ Postado: copia para o Postadas da modelo, apaga do Postar e guarda o toque para o PC.
  async function postado(q) {
    const msg = q.message;
    const chat = String(msg.chat.id);
    const topico = msg.message_thread_id ?? null;
    const quando = agora();
    if (q.data === BOTAO_ALBUM_POSTADO) {
      const registro = await db.prepare('SELECT album FROM mensagens WHERE chat = ? AND mensagem = ?').bind(chat, msg.message_id).first();
      if (!registro?.album) return 'O álbum ainda está sendo registrado. Tente de novo em instantes.';
    }
    await db.prepare('INSERT OR IGNORE INTO mensagens (chat, mensagem, topico) VALUES (?, ?, ?)').bind(chat, msg.message_id, topico).run();
    // Só o primeiro toque vale: dois toques seguidos não fazem duas cópias.
    const marcou = await db.prepare('UPDATE mensagens SET postadaEm = ? WHERE chat = ? AND mensagem = ? AND postadaEm IS NULL').bind(quando, chat, msg.message_id).run();
    if (!(marcou.meta?.changes > 0)) return 'Esta já está em Postadas';
    try {
      const estado = await lerEstado();
      const linha = await db.prepare('SELECT * FROM mensagens WHERE chat = ? AND mensagem = ?').bind(chat, msg.message_id).first();
      const origem = lugarDaMensagem(estado.lugares, chat, topico);
      if (origem?.papel === 'postadas') throw Object.assign(new Error('Esta já está em Postadas'), { manter: true });
      const modelo = linha?.modelo ?? origem?.modeloId ?? null;
      const formatos = linha?.formatos ? JSON.parse(linha.formatos) : formatosDaLegenda(msg.caption);
      const cal = calendario(quando, fusoDe(estado));
      const album = lerAlbum(linha);
      const anterior = album ? linha.legenda : msg.caption;
      const legenda = legendaPostada(anterior, cal.data);
      const destino = modelo ? lugarDa(estado.lugares, modelo, 'postadas') : null;
      const novo = await comum.marcarPostada(tg, { chat, mensagem: msg.message_id, topico, legenda, album, destino });
      // Sem Postadas a mídia fica onde está: o id do grupo volta como número, como o PC guarda.
      if (novo.chat === chat) novo.chat = msg.chat.id;
      await db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)')
        .bind('postado', quando, modelo, JSON.stringify(formatos), JSON.stringify({ chat: msg.chat.id, mensagem: msg.message_id, topico, chave: linha?.chave ?? null, legenda: msg.caption ?? '', novo })).run();
      // Reels teste: daqui a dois dias o worker pergunta na Agenda como foi.
      if (formatos.includes('reelsteste')) {
        await db.prepare('INSERT INTO testes (chave, modelo, chat, mensagem, postadoEm) VALUES (?, ?, ?, ?, ?)').bind(linha?.chave ?? null, modelo, String(novo.chat), novo.mensagem, quando).run();
      }
      await atualizarAgenda().catch((e) => console.error('agenda', e));
      return '✅ Marcada como postada';
    } catch (e) {
      if (!e.manter) await db.prepare('UPDATE mensagens SET postadaEm = NULL WHERE chat = ? AND mensagem = ?').bind(chat, msg.message_id).run();
      if (e.manter) return e.message;
      return `Não deu: ${e.message.replace(/^Telegram: /, '')}`.slice(0, 190);
    }
  }

  // Tocou num item da lista: marca ou desmarca à mão.
  async function itemDaAgenda(dados) {
    const [, dia, tipo, ...resto] = dados.split(':');
    const meta = resto.join(':');
    const estado = await lerEstado();
    const cal = calendario(agora(), fusoDe(estado));
    if (dia !== cal.dia) return 'Esta lista é de outro dia; use a de hoje.';
    const alvoTipo = tipo === 'a' ? 'atrasado' : 'hoje';
    let ficou = null;
    const itens = await atualizarAgenda((i) => i.meta === meta && i.tipo === alvoTipo);
    ficou = itens?.find((i) => i.meta === meta && i.tipo === alvoTipo);
    if (!ficou) return 'Item não encontrado';
    return itemFeito(ficou) ? '✅ Feito' : 'Desmarcado';
  }

  // O que não é botão (bot entrou num grupo, aba criada, grupo virou supergrupo...) fica para o PC.
  async function guardarParaPc(u) {
    const estado = await lerEstado();
    const conhecidos = new Set((estado.grupos ?? []).map(String));
    let guardar = null;
    if (u.my_chat_member) {
      const { chat, new_chat_member: membro } = u.my_chat_member;
      guardar = { my_chat_member: { chat, new_chat_member: membro } };
      await detectarAgenda(chat, membro);
    }
    const msg = u.message ?? u.edited_message;
    if (msg && ['group', 'supergroup'].includes(msg.chat?.type)) {
      const enxuta = { chat: msg.chat, message_thread_id: msg.message_thread_id, forum_topic_created: msg.forum_topic_created, forum_topic_edited: msg.forum_topic_edited, migrate_to_chat_id: msg.migrate_to_chat_id };
      if (msg.migrate_to_chat_id || msg.forum_topic_created || msg.forum_topic_edited || !conhecidos.has(String(msg.chat.id))) guardar = { message: JSON.parse(JSON.stringify(enxuta)) };
      if (msg.migrate_to_chat_id) await agendaMigrou(msg.chat.id, msg.migrate_to_chat_id);
      if (/^\/(hoje|agenda)\b/.test(msg.text ?? '')) await pedidoNaAgenda(msg, estado);
    }
    if (guardar) {
      await db.prepare('INSERT INTO eventos (tipo, quando, dados) VALUES (?, ?, ?)').bind('update', agora(), JSON.stringify(guardar)).run();
    }
  }

  // Grupo com "agenda" no nome e o bot dentro: vira a Agenda (se o app ainda não escolheu outra).
  async function detectarAgenda(chat, membro) {
    if (!['group', 'supergroup'].includes(chat?.type)) return;
    const atual = await ler('agendaAuto');
    const fora = ['left', 'kicked'].includes(membro?.status);
    if (fora) {
      if (atual && String(atual.chat) === String(chat.id)) await db.prepare("DELETE FROM config WHERE chave = 'agendaAuto'").run();
      return;
    }
    if (!/agenda/.test(normalizar(chat.title))) return;
    const nova = !atual || String(atual.chat) !== String(chat.id);
    await gravar('agendaAuto', { chat: chat.id, titulo: chat.title ?? 'Agenda' });
    if (nova) {
      const estado = await lerEstado();
      const hora = estado.hora ?? HORA_PADRAO;
      await tg('sendMessage', { chat_id: chat.id, text: `📋 Pronto! Este grupo é a Agenda.\nTodo dia às ${hora}h chega aqui a lista do que postar por modelo. Mande /hoje para ver a de hoje agora.` }).catch(() => {});
    }
  }

  async function agendaMigrou(antigo, novo) {
    const atual = await ler('agendaAuto');
    if (atual && String(atual.chat) === String(antigo)) await gravar('agendaAuto', { ...atual, chat: novo });
    await db.prepare('UPDATE agenda SET chat = ? WHERE chat = ?').bind(String(novo), String(antigo)).run();
  }

  async function pedidoNaAgenda(msg, estado) {
    const agenda = await chatAgenda(estado);
    if (!agenda || String(agenda.chat) !== String(msg.chat.id)) return;
    const r = await enviarAgenda({ novo: true });
    if (!r.enviado) await tg('sendMessage', { chat_id: msg.chat.id, text: r.motivo }).catch(() => {});
  }

  async function webhook(u) {
    if (u.callback_query) {
      const q = u.callback_query;
      let texto = 'Botão desconhecido';
      try {
        if ([BOTAO_POSTADO, BOTAO_ALBUM_POSTADO].includes(q.data) && q.message) texto = await postado(q);
        else if (q.data?.startsWith('i:')) texto = await itemDaAgenda(q.data);
        else if (q.data?.startsWith('t:') && q.message) texto = await respostaDoTeste(q);
      } catch (e) {
        console.error(e);
        texto = `Não deu: ${e.message}`;
      }
      await tg('answerCallbackQuery', { callback_query_id: q.id, text: texto.slice(0, 190) }).catch(() => {});
      return;
    }
    await guardarParaPc(u);
  }

  // ---------- PC ----------

  // O PC manda o que mudou e recebe o que aconteceu no Telegram desde a última vez.
  // estado: modelos, rotina, lugares, grupos, agenda, hora, fuso. base: postagens contadas pelo PC.
  // confirmados: eventos que o PC já aplicou. registrar: mídias enviadas ao Postar. postadas: marcadas no app.
  async function sincronizar(corpo) {
    const cmds = [];
    for (const r of corpo.registrar ?? []) {
      cmds.push(db.prepare('INSERT INTO mensagens (chat, mensagem, topico, chave, modelo, formatos, dia, legenda, album) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(chat, mensagem) DO UPDATE SET topico = excluded.topico, chave = excluded.chave, modelo = excluded.modelo, formatos = excluded.formatos, dia = excluded.dia, legenda = excluded.legenda, album = excluded.album')
        .bind(String(r.chat), Number(r.mensagem), r.topico ?? null, r.chave ?? null, r.modeloId ?? null, JSON.stringify(r.formatos ?? []), r.dia ?? null, r.legenda ?? null, gravarAlbum(r.album)));
    }
    // Estoque: o que espera o dia do post (o dia pode mudar: o PC manda de novo).
    for (const r of corpo.estoque ?? []) {
      if (!r.dia) continue;
      cmds.push(db.prepare('INSERT INTO estoque (chat, mensagem, chave, modelo, destino, formatos, dia, legenda, album) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(chat, mensagem) DO UPDATE SET chave = excluded.chave, modelo = excluded.modelo, destino = excluded.destino, formatos = excluded.formatos, dia = excluded.dia, legenda = excluded.legenda, album = excluded.album')
        .bind(String(r.chat), Number(r.mensagem), r.chave ?? null, r.modeloId ?? null, r.destino ?? null, JSON.stringify(r.formatos ?? []), String(r.dia), r.legenda ?? '', gravarAlbum(r.album)));
    }
    for (const r of corpo.tirar ?? []) {
      if (r.chat == null || r.mensagem == null) continue;
      cmds.push(db.prepare('DELETE FROM estoque WHERE chat = ? AND mensagem = ? AND (entregando IS NULL OR entregando < ?)').bind(String(r.chat), Number(r.mensagem), agora() - MARCA_VELHA));
    }
    for (const p of corpo.postadas ?? []) {
      if (p.chat == null || p.mensagem == null) continue;
      cmds.push(db.prepare('UPDATE mensagens SET postadaEm = COALESCE(postadaEm, ?) WHERE chat = ? AND mensagem = ?').bind(Number(p.quando) || agora(), String(p.chat), Number(p.mensagem)));
    }
    // Prévias: a lista completa. Só mexe no que ainda está agendado; o que já saiu (ou está saindo) não muda.
    if (Array.isArray(corpo.previas)) {
      const validos = corpo.previas.filter((p) => p && typeof p.id === 'string' && p.id && p.chat != null && Number.isFinite(Number(p.quando)) && METODOS_PREVIA.includes(p.metodo) && p.corpo && typeof p.corpo === 'object');
      for (const p of validos) {
        const midia = p.metodo === 'sendPhoto' || p.metodo === 'sendVideo';
        if (midia && (p.reserva?.chat == null || p.reserva?.mensagem == null)) continue;
        // A mídia paga leva a reserva só para apagá-la depois de postar (ela usa o file_id, não copia a mensagem).
        const temReserva = (midia || p.metodo === 'sendPaidMedia') && p.reserva?.chat != null && p.reserva?.mensagem != null;
        cmds.push(db.prepare("INSERT INTO previas (id, semana, modelo, chat, quando, metodo, corpo, reservaChat, reservaMsg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET semana = excluded.semana, modelo = excluded.modelo, chat = excluded.chat, quando = excluded.quando, metodo = excluded.metodo, corpo = excluded.corpo, reservaChat = excluded.reservaChat, reservaMsg = excluded.reservaMsg, estado = 'agendada', erro = NULL, tentativas = CASE WHEN previas.estado = 'agendada' THEN previas.tentativas ELSE 0 END WHERE previas.estado = 'agendada' OR (previas.estado IN ('erro', 'perdida') AND (previas.corpo IS NOT excluded.corpo OR previas.quando IS NOT excluded.quando OR previas.chat IS NOT excluded.chat OR previas.reservaMsg IS NOT excluded.reservaMsg))")
          .bind(p.id, p.semana ?? null, p.modeloId ?? null, String(p.chat), Number(p.quando), p.metodo, JSON.stringify(p.corpo), temReserva ? String(p.reserva.chat) : null, temReserva ? Number(p.reserva.mensagem) : null));
      }
      const noPc = new Set(validos.map((p) => p.id));
      const { results: agendadas } = await db.prepare("SELECT id FROM previas WHERE estado = 'agendada'").all();
      for (const a of agendadas) if (!noPc.has(a.id)) cmds.push(db.prepare("DELETE FROM previas WHERE id = ? AND estado = 'agendada'").bind(a.id));
    }
    if (corpo.estado) cmds.push(gravarCmd('estado', corpo.estado));
    if (corpo.base) cmds.push(gravarCmd('base', corpo.base));
    const confirmados = (corpo.confirmados ?? []).map(Number).filter(Number.isInteger);
    for (let i = 0; i < confirmados.length; i += 50) {
      const parte = confirmados.slice(i, i + 50);
      cmds.push(db.prepare(`UPDATE eventos SET noPc = 1 WHERE id IN (${parte.map(() => '?').join(',')})`).bind(...parte));
    }
    cmds.push(gravarCmd('ultimoPc', agora()));
    await db.batch(cmds);
    if (corpo.estado || corpo.base || confirmados.length) await atualizarAgenda().catch((e) => console.error('agenda', e));
    // Chegou algo para hoje depois da hora do lembrete: entrega já.
    if (corpo.estoque?.length) await entregar().catch((e) => console.error('entregar', e));
    await postarPrevias().catch((e) => console.error('previas', e));
    const { results } = await db.prepare('SELECT id, tipo, quando, modelo, formatos, dados FROM eventos WHERE noPc = 0 ORDER BY id LIMIT 200').all();
    return {
      eventos: results.map((e) => ({ id: e.id, tipo: e.tipo, quando: e.quando, modeloId: e.modelo, formatos: JSON.parse(e.formatos ?? '[]'), ...JSON.parse(e.dados) })),
      ...(await situacao()),
    };
  }

  async function situacao() {
    const estado = await lerEstado();
    const cal = calendario(agora(), fusoDe(estado));
    const hoje = await lerAgenda(cal.dia);
    return {
      // O que cada versão faz está em comum.js (RECURSOS_NUVEM). previas = o token do bot de prévias está aqui.
      versao: VERSAO_NUVEM,
      previas: !!env.TOKEN_PREVIAS,
      marcaCodigo: env.MARCA_CODIGO ?? null,
      agenda: await chatAgenda(estado),
      hora: estado.hora ?? HORA_PADRAO,
      ultimoCron: await ler('ultimoCron'),
      hoje: hoje ? { enviada: true, concluida: hoje.itens.every(itemFeito), itens: hoje.itens.length } : { enviada: false },
    };
  }

  async function ligarWebhook(origem) {
    await tg('setWebhook', { url: `${origem}/telegram`, secret_token: env.SEGREDO_WEBHOOK, allowed_updates: ATUALIZACOES, max_connections: 5 });
    return tg('getWebhookInfo');
  }

  // ---------- Estoque, atrasados, aviso da noite e Reels teste ----------

  // A aba do destino foi apagada: a mídia continua no Estoque. Grava um aviso para o PC (um por mídia, até ele ler).
  async function avisarEntregaErro(r, erro) {
    const dados = JSON.stringify({ chave: r.chave, de: { chat: Number(r.chat), mensagem: r.mensagem }, erro });
    const jaAvisado = await db.prepare("SELECT id FROM eventos WHERE tipo = 'entrega-erro' AND noPc = 0 AND dados = ?").bind(dados).first();
    if (jaAvisado) return;
    await db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)').bind('entrega-erro', agora(), r.modelo, r.formatos, dados).run();
  }

  // Leva do Estoque para a aba do destino o que é de hoje (a partir da hora do lembrete) ou de antes.
  async function entregar() {
    const estado = await lerEstado();
    const cal = calendario(agora(), fusoDe(estado));
    const horaLembrete = estado.hora ?? HORA_PADRAO;
    // Os de hoje ou antes; a regra "o dia chegou" (hoje só depois da hora) é a mesma do PC.
    // Busca em páginas de 40 até juntar 40 que TÊM lugar: as sem lugar (modelo sem grupo/aba) não ocupam as vagas para sempre.
    // Junta tudo antes de entregar, porque entregar apaga linhas e deslocaria as páginas.
    const results = [];
    let comLugar = 0;
    const corte = agora() - MARCA_VELHA;
    for (let pagina = 0; pagina < 10 && comLugar < 40; pagina++) {
      const lote = (await db.prepare('SELECT * FROM estoque WHERE (entregando IS NULL OR entregando < ?) AND dia <= ? ORDER BY dia, mensagem LIMIT 40 OFFSET ?').bind(corte, cal.dia, pagina * 40).all()).results ?? [];
      for (const r of lote) {
        results.push(r);
        if (r.modelo && lugarParaPostar(estado.lugares, r.modelo, r.destino)) comLugar++;
      }
      if (lote.length < 40) break;
    }
    let entregues = 0;
    // Se uma entrega falha, as seguintes do mesmo modelo, destino e dia esperam (senão a sequência sai fora de ordem).
    const falhou = new Set();
    for (const r of results) {
      if (entregues >= 40) break;
      const grupo = `${r.modelo}|${r.destino}|${r.dia}`;
      if (falhou.has(grupo)) continue;
      if (!diaChegou({ dia: r.dia, hoje: cal.dia, hora: cal.hora, horaLembrete })) continue;
      const lugar = r.modelo ? lugarParaPostar(estado.lugares, r.modelo, r.destino) : null;
      if (!lugar) continue;
      // Marca antes de copiar: duas rodadas ao mesmo tempo não entregam duas vezes.
      const pegou = await db.prepare('UPDATE estoque SET entregando = ? WHERE chat = ? AND mensagem = ? AND (entregando IS NULL OR entregando < ?)').bind(agora(), r.chat, r.mensagem, agora() - MARCA_VELHA).run();
      if (!(pegou.meta?.changes > 0)) continue;
      let novo;
      try {
        novo = await comum.entregar(tg, { de: { chat: r.chat, mensagem: r.mensagem, album: lerAlbum(r) }, para: lugar, legenda: r.legenda ?? '' });
      } catch (e) {
        // Erro: tenta de novo na próxima rodada. Aba do destino apagada: também avisa o PC.
        await db.prepare('UPDATE estoque SET entregando = NULL WHERE chat = ? AND mensagem = ?').bind(r.chat, r.mensagem).run();
        console.error('entregar', e.message);
        falhou.add(grupo);
        if (e.tipo === 'destino-sumiu') await avisarEntregaErro(r, e.message);
        continue;
      }
      // Sumiu do Estoque (apagada à mão): esquece e avisa o PC, que tira a mídia do Telegram para mandar de novo.
      if (novo.sumiu) {
        await db.batch([
          db.prepare('DELETE FROM estoque WHERE chat = ? AND mensagem = ?').bind(r.chat, r.mensagem),
          db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)')
            .bind('sumiu', agora(), r.modelo, r.formatos, JSON.stringify({ chave: r.chave, de: { chat: Number(r.chat), mensagem: r.mensagem } })),
        ]);
        continue;
      }
      await db.batch([
        db.prepare('DELETE FROM estoque WHERE chat = ? AND mensagem = ?').bind(r.chat, r.mensagem),
        db.prepare('INSERT OR REPLACE INTO mensagens (chat, mensagem, topico, chave, modelo, formatos, dia, legenda, album) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(String(lugar.chat), novo.mensagem, lugar.topico ?? null, r.chave, r.modelo, r.formatos, r.dia, r.legenda ?? '', gravarAlbum(novo.album)),
        db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)')
          .bind('entregue', agora(), r.modelo, r.formatos, JSON.stringify({ chave: r.chave, de: { chat: Number(r.chat), mensagem: r.mensagem }, novo })),
      ]);
      entregues++;
    }
    return entregues;
  }

  // O que chegou na aba num dia que já passou e não foi postado ganha "⚠️ Atrasado" na legenda.
  async function marcarAtrasados(cal) {
    const { results } = await db.prepare('SELECT chat, mensagem, legenda, album FROM mensagens WHERE postadaEm IS NULL AND atrasado IS NULL AND dia IS NOT NULL AND dia < ? LIMIT 40').bind(cal.dia).all();
    for (const m of results) {
      const legenda = legendaAtrasado(m.legenda);
      // Só grava no banco se o Telegram aceitou; se falhar, tenta de novo na próxima rodada.
      try {
        await comum.editarLegenda(tg, { chat: m.chat, mensagem: m.mensagem, legenda, botao: true, album: lerAlbum(m) });
      } catch (e) {
        console.error('atrasado', e.message);
        // Mensagem ou aba que sumiu ("not found", "chat not found") nunca vai dar certo: marca sem trocar a legenda, para sair da busca.
        if (e?.tipo === 'nao-encontrado' || e?.tipo === 'topico-nao-encontrado') {
          await db.prepare('UPDATE mensagens SET atrasado = 1 WHERE chat = ? AND mensagem = ?').bind(m.chat, m.mensagem).run();
        }
        continue;
      }
      await db.prepare('UPDATE mensagens SET atrasado = 1, legenda = ? WHERE chat = ? AND mensagem = ?').bind(legenda, m.chat, m.mensagem).run();
    }
  }

  // Às 20h: se a lista de hoje não fechou, avisa na Agenda só o que falta.
  async function avisoDaNoite(estado, cal) {
    const atual = await lerAgenda(cal.dia);
    if (!atual || atual.noite) return false;
    const agenda = await chatAgenda(estado);
    if (!agenda?.chat) return false;
    const itens = (await atualizarAgenda()) ?? atual.itens;
    const faltam = itens.filter((i) => !itemFeito(i));
    if (!faltam.length) {
      await db.prepare('UPDATE agenda SET noite = 0 WHERE dia = ?').bind(cal.dia).run();
      return false;
    }
    const nome = (id) => (id ? estado.modelos?.find((x) => x.id === id)?.nome ?? 'Modelo' : 'Todas as modelos');
    const porModelo = new Map();
    for (const i of faltam) porModelo.set(i.modelo, [...(porModelo.get(i.modelo) ?? []), `${NOMES_FORMATO[i.formato] ?? 'Posts'} ${i.alvo - i.feito}`]);
    const linhas = ['<b>🌙 Ainda falta hoje</b>', ''];
    for (const [modelo, partes] of porModelo) linhas.push(`<b>${escapar(nome(modelo))}:</b> ${escapar(partes.join(' · '))}`);
    const msg = await tg('sendMessage', { chat_id: agenda.chat, text: linhas.join('\n'), parse_mode: 'HTML' });
    await db.prepare('UPDATE agenda SET noite = ? WHERE dia = ?').bind(msg.message_id, cal.dia).run();
    return true;
  }

  // Dois dias depois de um Reels teste postado, pergunta na Agenda como foi (de dia, entre o lembrete e as 22h).
  async function perguntarTestes(estado, cal) {
    if (cal.hora < (estado.hora ?? HORA_PADRAO) || cal.hora >= 22) return;
    const agenda = await chatAgenda(estado);
    if (!agenda?.chat) return;
    const { results } = await db.prepare('SELECT * FROM testes WHERE perguntadoEm IS NULL AND postadoEm <= ? LIMIT 10').bind(agora() - ESPERA_TESTE).all();
    for (const t of results) {
      const nome = estado.modelos?.find((x) => x.id === t.modelo)?.nome ?? 'Modelo';
      const legenda = `🧪 Reels teste · ${nome} · postado em ${calendario(t.postadoEm, fusoDe(estado)).data}\nComo foi?`;
      const teclado = { inline_keyboard: [[{ text: '🔥 Bombou', callback_data: `t:b:${t.id}` }, { text: '👎 Fraco', callback_data: `t:f:${t.id}` }]] };
      try {
        await tg('copyMessage', { chat_id: agenda.chat, from_chat_id: t.chat, message_id: t.mensagem, caption: legenda, reply_markup: teclado });
      } catch {
        await tg('sendMessage', { chat_id: agenda.chat, text: legenda, reply_markup: teclado }).catch((e) => console.error('teste', e.message));
      }
      await db.prepare('UPDATE testes SET perguntadoEm = ? WHERE id = ?').bind(agora(), t.id).run();
    }
  }

  async function respostaDoTeste(q) {
    const [, letra, id] = q.data.split(':');
    const resultado = letra === 'b' ? 'bombou' : 'fraco';
    const marcou = await db.prepare('UPDATE testes SET resultado = ? WHERE id = ? AND resultado IS NULL').bind(resultado, Number(id)).run();
    if (!(marcou.meta?.changes > 0)) return 'Já anotado';
    const t = await db.prepare('SELECT * FROM testes WHERE id = ?').bind(Number(id)).first();
    await db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)')
      .bind('teste', agora(), t?.modelo ?? null, '["reelsteste"]', JSON.stringify({ chave: t?.chave ?? null, resultado })).run();
    const anotado = resultado === 'bombou' ? '🔥 Bombou: vai para o Reels' : '👎 Fraco: anotado';
    const antes = String(q.message.caption ?? q.message.text ?? '').replace(/\nComo foi\?$/, '');
    const campo = q.message.caption !== undefined ? 'editMessageCaption' : 'editMessageText';
    await tg(campo, { chat_id: q.message.chat.id, message_id: q.message.message_id, [campo === 'editMessageCaption' ? 'caption' : 'text']: `${antes}\n${anotado}` }).catch(() => {});
    return resultado === 'bombou' ? '🔥 Anotado: o app prepara o Reels' : '👎 Anotado';
  }

  // ---------- Prévias aprovadas, postadas sozinhas ----------

  // O id do cartão vai em "cartao" (o campo "id" do evento é o número dele para o PC confirmar).
  const eventoPrevia = (tipo, p, extra = {}) => db.prepare('INSERT INTO eventos (tipo, quando, modelo, formatos, dados) VALUES (?, ?, ?, ?, ?)')
    .bind(tipo, agora(), p.modelo, '["telegram"]', JSON.stringify({ cartao: p.id, semana: p.semana, modeloId: p.modelo, ...extra })).run();

  // Ids de canal ficam como texto no banco; o Telegram quer número.
  const idTg = (c) => (/^-?\d+$/.test(String(c)) ? Number(c) : c);

  async function mandarPrevia(p) {
    const corpo = JSON.parse(p.corpo);
    const midia = p.metodo === 'sendPhoto' || p.metodo === 'sendVideo';
    // Se o Telegram não aceitar a cor do botão, vai o botão sem cor.
    return comum.comTentativaSemCor(corpo, (campos) => {
      if (midia) return tgPrevias('copyMessage', { chat_id: idTg(p.chat), from_chat_id: idTg(p.reservaChat), message_id: p.reservaMsg, ...campos });
      // Enquete: só o texto e as opções (sem mídia nem reserva).
      if (p.metodo === 'sendPoll') return tgPrevias('sendPoll', { chat_id: idTg(p.chat), ...campos });
      // Mídia paga em Estrelas: o `media` vai como lista no JSON, com o file_id da reserva.
      return tgPrevias('sendPaidMedia', { chat_id: idTg(p.chat), ...campos });
    });
  }

  // Posta o que já chegou na hora (até 3 h de atraso; depois disso, perdeu a hora).
  async function postarPrevias() {
    if (!env.TOKEN_PREVIAS) return;
    const t = agora();
    // Ficou "enviando" por mais de 10 min: a nuvem parou no meio. Não reenvia (poderia duplicar); avisa o PC.
    const { results: presas } = await db.prepare("SELECT * FROM previas WHERE estado = 'enviando' AND COALESCE(pegouEm, quando) < ?").bind(t - MARCA_VELHA).all();
    for (const p of presas) {
      const erro = 'A nuvem parou no meio do envio; confira no canal se saiu.';
      const mudou = await db.prepare("UPDATE previas SET estado = 'erro', erro = ? WHERE id = ? AND estado = 'enviando'").bind(erro, p.id).run();
      if (mudou.meta?.changes > 0) await eventoPrevia('previa-erro', p, { erro });
    }
    const { results } = await db.prepare("SELECT * FROM previas WHERE estado = 'agendada' AND quando <= ? ORDER BY quando LIMIT 20").bind(t).all();
    const chatsComFalha = new Set();
    for (const p of results) {
      if (t - p.quando > ATRASO_PREVIA) {
        const perdeu = await db.prepare("UPDATE previas SET estado = 'perdida' WHERE id = ? AND estado = 'agendada'").bind(p.id).run();
        if (perdeu.meta?.changes > 0) await eventoPrevia('previa-perdida', p);
        continue;
      }
      // Um cartão deste chat falhou nesta rodada: os próximos esperam (continuam agendados) para não sair fora de ordem.
      if (chatsComFalha.has(p.chat)) continue;
      // Marca antes de mandar: duas rodadas ao mesmo tempo não postam duas vezes.
      const pegou = await db.prepare("UPDATE previas SET estado = 'enviando', pegouEm = ? WHERE id = ? AND estado = 'agendada'").bind(agora(), p.id).run();
      if (!(pegou.meta?.changes > 0)) continue;
      try {
        const msg = await mandarPrevia(p);
        // O Telegram já aceitou: falha de banco daqui em diante não pode voltar o cartão para 'agendada' (postaria de novo).
        try {
          await db.prepare("UPDATE previas SET estado = 'enviada', mensagem = ?, enviadaEm = ?, erro = NULL WHERE id = ?").bind(msg.message_id, agora(), p.id).run();
          await eventoPrevia('previa-enviada', p, { chat: msg.chat?.id ?? Number(p.chat), mensagem: msg.message_id });
          if (p.reservaMsg != null) await tgPrevias('deleteMessage', { chat_id: idTg(p.reservaChat), message_id: p.reservaMsg }).catch(() => {});
        } catch (e) {
          console.error('previa enviada, mas o registro falhou', p.id, e.message);
        }
      } catch (e) {
        const tentativas = p.tentativas + 1;
        console.error('previa', p.id, e.message);
        chatsComFalha.add(p.chat);
        if (tentativas < 3) {
          await db.prepare("UPDATE previas SET estado = 'agendada', tentativas = ?, erro = ? WHERE id = ?").bind(tentativas, e.message, p.id).run();
        } else {
          await db.prepare("UPDATE previas SET estado = 'erro', tentativas = ?, erro = ? WHERE id = ?").bind(tentativas, e.message, p.id).run();
          await eventoPrevia('previa-erro', p, { erro: e.message });
        }
      }
    }
  }

  // ---------- Relógio (de hora em hora) ----------

  async function aCadaHora() {
    const estado = await ler('estado');
    await gravar('ultimoCron', agora());
    if (!estado) return;
    const cal = calendario(agora(), fusoDe(estado));
    if (cal.hora >= (estado.hora ?? HORA_PADRAO)) {
      await entregar().catch((e) => console.error('entregar', e));
      await marcarAtrasados(cal).catch((e) => console.error('atrasados', e));
    }
    if (cal.hora >= (estado.hora ?? HORA_PADRAO) && !(await lerAgenda(cal.dia))) {
      const r = await enviarAgenda();
      if (!r.enviado) console.log('agenda:', r.motivo);
    }
    if (cal.hora >= HORA_NOITE) await avisoDaNoite(estado, cal).catch((e) => console.error('noite', e));
    await perguntarTestes(estado, cal).catch((e) => console.error('testes', e));
    // Limpeza: o que o PC já recebeu, depois de 40 dias; mensagens postadas há mais de 90.
    const t = agora();
    await db.batch([
      db.prepare('DELETE FROM eventos WHERE noPc = 1 AND quando < ?').bind(t - 40 * DIA),
      db.prepare('DELETE FROM mensagens WHERE postadaEm IS NOT NULL AND postadaEm < ?').bind(t - 90 * DIA),
      db.prepare('DELETE FROM agenda WHERE dia < ?').bind(calendario(t - 60 * DIA).dia),
      db.prepare('DELETE FROM testes WHERE postadoEm < ?').bind(t - 30 * DIA),
      db.prepare("DELETE FROM previas WHERE estado != 'agendada' AND quando < ?").bind(t - 30 * DIA),
    ]);
  }

  // ---------- Rotas ----------

  const json = (dados, status = 200) => new Response(JSON.stringify(dados), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const igual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || !b || a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return d === 0;
  };

  async function pedido(req) {
    await preparar();
    const url = new URL(req.url);
    if (req.method === 'POST' && url.pathname === '/telegram') {
      if (!igual(req.headers.get('x-telegram-bot-api-secret-token') ?? '', env.SEGREDO_WEBHOOK)) return new Response('não', { status: 401 });
      const u = await req.json().catch(() => null);
      // Responde 200 mesmo com erro, senão o Telegram repete a mesma atualização sem parar.
      if (u) await webhook(u).catch((e) => console.error('webhook', e));
      return new Response('ok');
    }
    if (url.pathname.startsWith('/pc/')) {
      if (!igual((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''), env.SEGREDO_PC)) return json({ erro: 'Segredo errado' }, 401);
      try {
        const corpo = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
        if (url.pathname === '/pc/sincronizar') return json(await sincronizar(corpo));
        if (url.pathname === '/pc/status') return json({ ok: true, ...(await situacao()), webhook: await tg('getWebhookInfo').catch((e) => ({ erro: e.message })) });
        if (url.pathname === '/pc/ligar') {
          await gravar('desligada', false);
          return json({ ok: true, webhook: await ligarWebhook(url.origin) });
        }
        if (url.pathname === '/pc/desligar') {
          // Desligada de verdade: o relógio também para (senão a nuvem e o PC entregariam a mesma mídia).
          await gravar('desligada', true);
          return json({ ok: await tg('deleteWebhook') });
        }
        if (url.pathname === '/pc/lembrete') return json(await enviarAgenda({ novo: true }));
        return json({ erro: 'Rota desconhecida' }, 404);
      } catch (e) {
        console.error(e);
        return json({ erro: e.message }, 500);
      }
    }
    return new Response('Controle de Modelos: nuvem no ar.');
  }

  const desligada = async () => !!(await ler('desligada'));

  return { pedido, desligada, aCadaHora, webhook, sincronizar, enviarAgenda, atualizarAgenda, preparar, entregar, postarPrevias };
}

export default {
  fetch: (req, env) => criarNuvem(env).pedido(req),
  // Roda a cada 5 minutos: as prévias saem sempre; o resto (Agenda, Estoque, avisos) só na virada da hora.
  scheduled: (evento, env, ctx) => {
    const nuvem = criarNuvem(env);
    const naHora = new Date(evento.scheduledTime).getUTCMinutes() < 5;
    ctx.waitUntil(nuvem.preparar().then(async () => {
      if (await nuvem.desligada()) return;
      await nuvem.postarPrevias().catch((e) => console.error('previas', e));
      if (naHora) await nuvem.aCadaHora();
    }));
  },
};
