// Telegram: o cliente e as regras que o PC (server/) e a nuvem (nuvem/worker.mjs) usam, escritos uma vez só.
// Roda no Node e no worker do Cloudflare: nada de node:, Buffer ou fs. O que aqui conversa com o Telegram
// recebe um `chamar` (feito por criarClienteTelegram) e devolve o que mudou; quem guarda o resultado é cada
// lado (o PC no capture.json e no telegram.json, a nuvem no banco D1).
// O wrangler junta este arquivo ao worker na hora de publicar; a marca da nuvem (versao.js) também o cobre.
const destinos = require('../server/public/destinos.js'); // com ".js": a marca da nuvem (versao.js) segue o caminho

const API = 'https://api.telegram.org';
const DIA = 86400000;
const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

// Destinos que viram aba no grupo da modelo, na ordem das abas.
const DESTINOS = destinos.DE_ABA;

// Botão ✅ Postado de uma mídia e o do carrossel (que marca o conjunto de fotos).
const BOTAO_POSTADO = 'postado';
const BOTAO_ALBUM_POSTADO = 'postado:album';
const BOTOES_POSTADO = { inline_keyboard: [[{ text: '✅ Postado', callback_data: BOTAO_POSTADO }]] };
const BOTOES_ALBUM = { inline_keyboard: [[{ text: '✅ Postado', callback_data: BOTAO_ALBUM_POSTADO }]] };
// O que o bot quer receber (getUpdates no PC, webhook na nuvem).
const ATUALIZACOES = ['message', 'edited_message', 'my_chat_member', 'callback_query'];
const HORA_PADRAO = 9;
// Fuso do Brasil, em minutos em relação ao UTC.
const FUSO_PADRAO = -180;
// Uma prévia que chegou na hora mas não saiu em 3 horas perdeu a hora.
const ATRASO_PREVIA = 3 * 3600000;
// Limites de arquivo dos bots do Telegram.
const LIMITE_FOTO = 10 * 1024 * 1024;
const LIMITE_ARQUIVO = 50 * 1024 * 1024;
const LIMITE_LEGENDA = 1024;
const LIMITE_TEXTO = 4096;
// O que o bot de prévias sabe postar.
const METODOS_PREVIA = ['sendPhoto', 'sendVideo', 'sendPaidMedia', 'sendPoll'];

// Versão que o worker informa e o que cada versão passou a fazer. O PC pergunta pelo nome do recurso.
//  2: entrega o Estoque, marca atrasados, avisa à noite e pergunta do Reels teste (recurso "estoque").
//  4: o Estoque leva carrosséis como álbuns e o botão marca o conjunto.
//  5: posta as prévias aprovadas sozinha (o token do bot de prévias está lá).
//  6: avisa o PC quando a mídia some do Estoque (evento sumiu) e não tira do Estoque a mídia cuja aba foi apagada.
//  7: enquete com resultado (stopPoll). Tirada do código em 2026-12-01; o número 7 continua valendo para a versão.
//  8: posta mídia paga em Estrelas (sendPaidMedia) nas prévias (recurso "estrelas").
//  9: posta enquete (sendPoll) nas prévias, sem mídia e sem reserva, sem resultado (recurso "enquetes").
const VERSAO_NUVEM = 9;
const RECURSOS_NUVEM = { estoque: 2, album: 4, previas: 5, estrelas: 8, enquetes: 9 };
const temRecurso = (versao, recurso) => (versao ?? 0) >= RECURSOS_NUVEM[recurso];

// ---------- Cliente ----------

const esperar = (ms, sinal) => new Promise((ok) => {
  const t = setTimeout(ok, ms);
  sinal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
});

// Espera (ms) antes de tentar de novo depois de falha de rede ou timeout.
const ESPERAS_REDE = [2000, 5000];

const erroDoTelegram = (mensagem, status, extras = {}) => Object.assign(new Error(mensagem), { status, ...extras });

// O tipo de um erro pela descrição que o Telegram manda (as decisões olham o tipo, nunca o texto).
function tipoDoErro(descricao) {
  const d = String(descricao ?? '');
  if (/not modified/i.test(d)) return 'nao-modificado';
  if (/topic.*(not found|does not exist)|message thread not found/i.test(d)) return 'topico-nao-encontrado';
  if (/not found/i.test(d)) return 'nao-encontrado';
  if (/style|button|keyboard/i.test(d)) return 'botao-recusado';
  return null;
}
// A descrição que o Telegram manda, em português para quem usa o app (a original fica em e.original).
function traduzirDescricao(descricao) {
  const d = String(descricao ?? '');
  if (/kicked|bot is not a member/i.test(d)) return 'O bot foi tirado do grupo';
  if (/chat not found/i.test(d)) return 'Grupo ou canal não encontrado';
  if (/not enough rights|have no rights|rights to/i.test(d)) return 'O bot não tem permissão';
  if (/message to (edit|delete) not found/i.test(d)) return 'A mensagem já não existe no Telegram';
  if (/PHOTO_INVALID_DIMENSIONS/i.test(d)) return 'Foto com proporção que o Telegram não aceita';
  if (/file is too big|Request Entity Too Large/i.test(d)) return 'Arquivo grande demais para o Telegram';
  return `Telegram recusou: ${d.replace(/^(Bad Request|Forbidden|Bad Gateway): /i, '')}`;
}
// A mensagem já não existe no Telegram (apagada à mão do Estoque).
const sumiu = (e) => e?.tipo === 'nao-encontrado';

// token: função (o token pode mudar). Corpo: objeto simples vai como JSON; { corpo, tipo } (multipart já
// montado) vai como está. 429 com retry_after: espera até esperaMaxima segundos e tenta de novo.
// prazo em ms (0 = sem limite). Em cada chamada, { sinal, token, prazo } trocam os valores do cliente.
function criarClienteTelegram({ token, api = API, buscar = (...a) => fetch(...a), tentativas = 3, esperaMaxima = 30, prazo = 0, dormir = esperar, semToken = 'Telegram: token do bot não configurado' } = {}) {
  return async function chamar(metodo, corpo, { sinal, token: outro, prazo: prazoDaChamada = prazo } = {}) {
    const chave = outro ?? token();
    if (!chave) throw erroDoTelegram(semToken, 400);
    const multipart = typeof corpo?.tipo === 'string' && corpo.corpo !== undefined;
    for (let tentativa = 0; tentativa < tentativas; tentativa++) {
      const limite = prazoDaChamada ? AbortSignal.timeout(prazoDaChamada) : null;
      const signal = sinal && limite ? AbortSignal.any([sinal, limite]) : (sinal ?? limite ?? undefined);
      let r;
      let dados;
      try {
        r = await buscar(`${api}/bot${chave}/${metodo}`, {
          method: 'POST',
          headers: { 'content-type': multipart ? corpo.tipo : 'application/json' },
          body: multipart ? corpo.corpo : JSON.stringify(corpo ?? {}),
          signal,
        });
        dados = await r.json().catch(() => ({}));
      } catch (e) {
        // Cancelado por quem chamou: não insiste. Falha de rede ou prazo estourado: espera 2 s e 5 s e tenta de novo.
        if (sinal?.aborted) throw e;
        if (tentativa === tentativas - 1) {
          throw erroDoTelegram('Sem conexão com o Telegram. Confira a internet e tente de novo.', 502, { tipo: 'rede', original: String(e?.message ?? e) });
        }
        await dormir(ESPERAS_REDE[Math.min(tentativa, ESPERAS_REDE.length - 1)], sinal);
        continue;
      }
      // Muitos envios seguidos: o Telegram pede para esperar.
      if (r.status === 429 && dados.parameters?.retry_after) {
        if (tentativa === tentativas - 1) {
          throw erroDoTelegram('Telegram: muitos envios seguidos, tente de novo em instantes', 429, { codigo: 429, parametros: dados.parameters, tipo: 'muitos-envios' });
        }
        await dormir(Math.min(dados.parameters.retry_after, esperaMaxima) * 1000, sinal);
        continue;
      }
      if (!dados.ok) {
        const descricao = dados.description ?? `erro ${r.status}`;
        throw erroDoTelegram(traduzirDescricao(descricao), 502, { codigo: r.status, parametros: dados.parameters ?? {}, tipo: tipoDoErro(descricao), original: descricao });
      }
      return dados.result;
    }
  };
}

// Um token de bot: "123456789:AAH…". A mesma regra no app, no bot de prévias e na conferência do pacote.
const PADRAO_TOKEN = '\\d{5,}:[\\w-]{30,}';
const validarToken = (texto) => new RegExp(`^${PADRAO_TOKEN}$`).test(String(texto ?? '').trim());

// ---------- Botão sem cor ----------

// O Telegram pode recusar a cor (style) do botão: o mesmo corpo, sem a cor.
function semCorDoBotao(corpo) {
  if (!corpo?.reply_markup?.inline_keyboard) return corpo;
  return { ...corpo, reply_markup: { inline_keyboard: corpo.reply_markup.inline_keyboard.map((l) => l.map(({ style, ...b }) => b)) } };
}
// Manda com a cor; se o Telegram recusar o botão, manda de novo sem ela. enviar(corpo) devolve a resposta.
async function comTentativaSemCor(corpo, enviar) {
  try {
    return await enviar(corpo);
  } catch (e) {
    if (e.tipo !== 'botao-recusado' || !corpo?.reply_markup) throw e;
    return enviar(semCorDoBotao(corpo));
  }
}

// ---------- Textos e datas ----------

// Sem acento, sem espaço e em minúsculas: para comparar nomes de grupo e de aba.
const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]/g, '').toLowerCase();

const p2 = (n) => String(n).padStart(2, '0');

// Dia, semana (começa na segunda) e mês no fuso do usuário. fuso em minutos (Brasil: -180).
function calendario(t, fuso = FUSO_PADRAO) {
  const desloc = fuso * 60000;
  const l = new Date(t + desloc);
  const [y, m, d] = [l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()];
  const dds = (l.getUTCDay() + 6) % 7;
  const inicioDia = Date.UTC(y, m, d) - desloc;
  const ymd = (ms) => new Date(ms + desloc).toISOString().slice(0, 10);
  const diasNoMes = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const dia = ymd(inicioDia);
  return {
    hora: l.getUTCHours(),
    dds,
    dia,
    inicioDia,
    rotulo: `${DIAS_SEMANA[l.getUTCDay()]}, ${p2(d)}/${p2(m + 1)}`,
    data: `${p2(d)}/${p2(m + 1)}/${y}`,
    periodos: {
      dia: { inicio: inicioDia, chave: dia, restantes: 1 },
      semana: { inicio: inicioDia - dds * DIA, chave: ymd(inicioDia - dds * DIA), restantes: 7 - dds },
      mes: { inicio: Date.UTC(y, m, 1) - desloc, chave: `${y}-${p2(m + 1)}`, restantes: diasNoMes - d + 1 },
    },
  };
}

// O dia do post já chegou? Dias anteriores sim; hoje, só depois da hora do lembrete.
const diaChegou = ({ dia, hoje, hora, horaLembrete }) => dia < hoje || (dia === hoje && hora >= horaLembrete);

const legendaAlbum = (legenda, album) => `Carrossel · ${album.length} fotos${legenda ? '\n' + legenda : ''}`.slice(0, LIMITE_TEXTO);
const legendaPostada = (legenda, data) => `${legenda ? `${legenda.replace(/\n?✅ Postada em .*$/, '')}\n` : ''}✅ Postada em ${data}`.slice(0, LIMITE_LEGENDA);
const legendaAtrasado = (legenda) => `${legenda ?? ''}\n⚠️ Atrasado`.trim().slice(0, LIMITE_LEGENDA);

// ---------- Lugares ----------
// A lista `lugares` é a que o PC monta e manda à nuvem: { modeloId, papel, chat, topico }, uma por aba.

const valido = (l) => l.topico && (DESTINOS.includes(l.papel) || l.papel === 'postadas');
const lugarDa = (lugares, modeloId, papel) => (lugares ?? []).find((l) => l.modeloId === modeloId && l.papel === papel && valido(l)) ?? null;
// A aba do destino no grupo com tópicos da modelo.
const lugarParaPostar = (lugares, modeloId, destino) => (DESTINOS.includes(destino) ? lugarDa(lugares, modeloId, destino) : null);
// De qual modelo e de qual aba é uma mensagem. A modelo sai do grupo, mesmo quando a aba não é conhecida (papel null).
function lugarDaMensagem(lugares, chat, topico) {
  const doChat = (lugares ?? []).filter((l) => String(l.chat) === String(chat) && valido(l));
  if (!doChat.length) return null;
  const aba = topico == null ? null : doChat.find((l) => String(l.topico) === String(topico));
  return { modeloId: doChat[0].modeloId, papel: aba?.papel ?? null };
}

// ---------- Operações que só falam com o Telegram ----------

const lugarDeEnvio = (chat, topico) => ({ chat_id: chat, ...(topico ? { message_thread_id: topico } : {}) });

// Apaga a mensagem. Mais de 48 horas ou sem permissão: ao menos tira o botão (devolve false).
async function apagar(chamar, chat, mensagem) {
  try {
    await chamar('deleteMessage', { chat_id: chat, message_id: mensagem });
    return true;
  } catch {
    await chamar('editMessageReplyMarkup', { chat_id: chat, message_id: mensagem }).catch(() => {});
    return false;
  }
}

// Apaga a mensagem e as fotos do álbum, se houver.
async function apagarEnvio(chamar, { chat, mensagem, album = [] }) {
  for (const id of new Set([mensagem, ...album])) if (id != null) await apagar(chamar, chat, id);
}

// A mensagem de controle do álbum, com o ✅ Postado: devolve o id dela.
async function botaoDoAlbum(chamar, { chat, topico = null, album, legenda = '' }) {
  const m = await chamar('sendMessage', { ...lugarDeEnvio(chat, topico), text: legendaAlbum(legenda, album), reply_markup: BOTOES_ALBUM });
  return m.message_id;
}

// Copia as fotos do álbum (de, ids) para o lugar `para` ({ chat, topico }). botao: põe a mensagem com ✅ Postado
// (grupo 'postar'); sem botão, a legenda vai na primeira foto (grupo 'postadas'). Se algo falha, tira as cópias.
async function copiarAlbum(chamar, { de, ids, para, legenda = '', botao = false }) {
  const topico = para.topico ?? null;
  const copias = await chamar('copyMessages', { ...lugarDeEnvio(para.chat, topico), from_chat_id: de, message_ids: [...ids].sort((a, b) => a - b) });
  const album = copias.map((m) => m.message_id);
  try {
    if (album.length !== ids.length) throw erroDoTelegram('O Telegram não encontrou todas as fotos do álbum.', 400);
    if (botao) {
      const mensagem = await botaoDoAlbum(chamar, { chat: para.chat, topico, album, legenda });
      return { chat: para.chat, topico, mensagem, album, grupo: 'postar', legenda };
    }
    await chamar('editMessageCaption', { chat_id: para.chat, message_id: album[0], caption: legenda }).catch(() => {});
    return { chat: para.chat, topico, mensagem: album[0], album, grupo: 'postadas', legenda };
  } catch (e) {
    await apagarEnvio(chamar, { chat: para.chat, album });
    throw e;
  }
}

// Dia do post: copia a mídia do Estoque (de: { chat, mensagem, album }) para a aba (para: { chat, topico }) com o
// botão ✅ Postado e tira do Estoque. Devolve onde ficou, ou { sumiu: true } se ela já não estava no Estoque.
async function entregar(chamar, { de, para, legenda = '' }) {
  const album = de.album?.length ? de.album : null;
  let novo;
  try {
    if (album) novo = await copiarAlbum(chamar, { de: de.chat, ids: album, para, legenda, botao: true });
    else {
      const copia = await chamar('copyMessage', {
        ...lugarDeEnvio(para.chat, para.topico),
        from_chat_id: de.chat,
        message_id: de.mensagem,
        caption: String(legenda ?? '').slice(0, LIMITE_LEGENDA),
        reply_markup: BOTOES_POSTADO,
      });
      novo = { chat: para.chat, topico: para.topico ?? null, mensagem: copia.message_id, grupo: 'postar', legenda: legenda ?? '' };
    }
  } catch (e) {
    // Apagada à mão do Estoque: não há o que entregar.
    if (sumiu(e)) return { sumiu: true };
    // Aba do destino apagada: a mídia fica no Estoque e tenta de novo depois (quem chamou avisa).
    if (e?.tipo === 'topico-nao-encontrado') throw erroDoTelegram('A aba do destino não existe mais no grupo', 400, { tipo: 'destino-sumiu' });
    throw e;
  }
  if (album) await apagarEnvio(chamar, { chat: de.chat, mensagem: de.mensagem, album });
  else await apagar(chamar, de.chat, de.mensagem);
  return novo;
}

// Passa a mídia postada da aba (chat, mensagem, topico, album) para Postadas (destino). legenda: já com o
// "✅ Postada em". Sem Postadas, só troca a legenda e tira o botão. Devolve onde a mídia ficou.
async function marcarPostada(chamar, { chat, mensagem, topico = null, legenda, album = null, destino = null }) {
  if (album?.length) {
    if (destino) {
      const novo = await copiarAlbum(chamar, { de: chat, ids: album, para: destino, legenda, botao: false });
      await apagarEnvio(chamar, { chat, mensagem, album });
      return novo;
    }
    await chamar('editMessageText', { chat_id: chat, message_id: mensagem, text: legendaAlbum(legenda, album), reply_markup: { inline_keyboard: [] } });
    return { chat, topico, mensagem, album, grupo: 'postar', legenda };
  }
  if (destino) {
    const copia = await chamar('copyMessage', { ...lugarDeEnvio(destino.chat, destino.topico), from_chat_id: chat, message_id: mensagem, caption: legenda });
    await apagar(chamar, chat, mensagem);
    return { chat: destino.chat, topico: destino.topico ?? null, mensagem: copia.message_id, grupo: 'postadas', legenda };
  }
  await chamar('editMessageCaption', { chat_id: chat, message_id: mensagem, caption: legenda });
  return { chat, topico, mensagem, grupo: 'postar', legenda };
}

// Troca a legenda (no Estoque, quando o dia muda; na aba, para marcar atrasado). botao: mantém o ✅ Postado.
// Se a legenda já é essa, o Telegram recusa e isso não é erro.
async function editarLegenda(chamar, { chat, mensagem, legenda, botao = false, album }) {
  const campos = botao && album?.length
    ? { text: legendaAlbum(legenda, album), reply_markup: BOTOES_ALBUM }
    : { caption: String(legenda ?? '').slice(0, LIMITE_LEGENDA), reply_markup: botao ? BOTOES_POSTADO : undefined };
  await chamar(campos.text ? 'editMessageText' : 'editMessageCaption', { chat_id: chat, message_id: mensagem, ...campos })
    .catch((e) => { if (e.tipo !== 'nao-modificado') throw e; });
}

module.exports = {
  API, DIA, DESTINOS, BOTAO_POSTADO, BOTAO_ALBUM_POSTADO, BOTOES_POSTADO, ATUALIZACOES,
  HORA_PADRAO, FUSO_PADRAO, ATRASO_PREVIA, LIMITE_FOTO, LIMITE_ARQUIVO, LIMITE_LEGENDA, LIMITE_TEXTO, METODOS_PREVIA,
  VERSAO_NUVEM, RECURSOS_NUVEM, temRecurso,
  esperar, criarClienteTelegram, tipoDoErro, traduzirDescricao, sumiu, PADRAO_TOKEN, validarToken, semCorDoBotao, comTentativaSemCor,
  normalizar, calendario, diaChegou, legendaAlbum, legendaPostada, legendaAtrasado,
  lugarDa, lugarParaPostar, lugarDaMensagem,
  apagar, apagarEnvio, botaoDoAlbum, entregar, marcarPostada, editarLegenda,
};
