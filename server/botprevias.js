// Bot de prévias: um bot só para publicar as prévias no canal da modelo, separado do bot do Estoque.
// Cada modelo tem um canal de teste e, depois, o oficial. O bot precisa ser administrador do canal com
// permissão de publicar. O token fica só em biblioteca/bot-previas.json.
const fs = require('node:fs');
const path = require('node:path');
const { limparMetadados } = require('./telegram');
const { ehVideo } = require('./public/destinos');
const comum = require('../nuvem/comum');
const { API, LIMITE_FOTO, LIMITE_ARQUIVO, validarToken, normalizar, criarClienteTelegram } = comum;

const PAPEIS = ['teste', 'oficial'];

const { erro, lerJson, gravarJson, montarMultipart } = require('./base');

function criarBotPrevias(arquivo, { api = API } = {}) {
  const config = lerJson(arquivo, {});
  config.canais ??= [];
  config.destinos ??= {};
  config.offset ??= 0;
  config.reserva ??= null;
  config.automatico ??= {};

  function gravar() {
    gravarJson(arquivo, config);
  }

  // O cliente é o mesmo do app e da nuvem. Aqui: 3 tentativas, espera de até 30 s e 5 min por chamada.
  const chamar = criarClienteTelegram({ token: () => config.token, api, tentativas: 3, esperaMaxima: 30, prazo: 5 * 60 * 1000, semToken: 'Ligue o bot de prévias primeiro.' });

  async function definirToken(token) {
    const t = String(token ?? '').trim();
    if (!validarToken(t)) throw erro('Esse não parece um token de bot. Copie do @BotFather a linha que parece 123456789:AAH…');
    const eu = await chamar('getMe', {}, { token: t });
    if (config.token !== t) {
      config.canais = [];
      config.offset = 0;
      config.reserva = null;
    }
    // Só quando é outro bot de verdade: os canais escolhidos e o postar sozinho eram do bot anterior (token novo do mesmo bot mantém).
    if (config.botId && config.botId !== eu.id) {
      config.destinos = {};
      config.automatico = {};
    }
    Object.assign(config, { token: t, bot: eu.username ?? null, botId: eu.id });
    gravar();
    return publico();
  }

  function desligar() {
    for (const k of ['token', 'bot', 'botId']) delete config[k];
    config.canais = [];
    config.offset = 0;
    config.reserva = null;
    config.automatico = {};
    gravar();
    return publico();
  }

  // Canais e grupos onde o bot entrou: vêm pelas atualizações (bot adicionado, ou mensagem no canal).
  async function procurarCanais() {
    const atualizacoes = await chamar('getUpdates', { offset: config.offset, timeout: 0, allowed_updates: ['my_chat_member', 'channel_post', 'message'] });
    const vistos = new Map(config.canais.map((c) => [String(c.id), c]));
    for (const u of atualizacoes) {
      config.offset = Math.max(config.offset, u.update_id + 1);
      const chat = u.my_chat_member?.chat ?? u.channel_post?.chat ?? u.message?.chat;
      if (!chat || chat.type === 'private') continue;
      vistos.set(String(chat.id), { ...vistos.get(String(chat.id)), id: chat.id, titulo: chat.title ?? String(chat.id), tipo: chat.type });
    }
    // Confere em cada um se o bot ainda está lá e pode publicar.
    for (const c of vistos.values()) {
      try {
        const m = await chamar('getChatMember', { chat_id: c.id, user_id: config.botId });
        c.admin = m.status === 'administrator' || m.status === 'creator';
        c.podePostar = c.tipo === 'channel' ? !!(m.can_post_messages || m.status === 'creator') : c.admin || m.status === 'member';
        c.fora = ['left', 'kicked'].includes(m.status);
      } catch (e) {
        // Sem internet ou Telegram fora do ar: para aqui sem tirar nenhum canal (nem desligar o postar sozinho).
        if (e?.tipo === 'rede' || e?.codigo === 429 || (e?.codigo ?? 0) >= 500) throw e;
        c.fora = true;
      }
    }
    config.canais = [...vistos.values()].filter((c) => !c.fora);
    // O canal de reserva sumiu (bot saiu): não vale mais.
    if (config.reserva !== null && !config.canais.some((c) => String(c.id) === String(config.reserva))) config.reserva = null;
    // Canal de teste ou oficial que sumiu (bot saiu): a modelo perde esse canal e o postar sozinho dele desliga.
    for (const [modeloId, destino] of Object.entries(config.destinos)) {
      for (const papel of PAPEIS) {
        if (!destino[papel] || config.canais.some((c) => String(c.id) === String(destino[papel]))) continue;
        delete destino[papel];
        if (config.automatico[modeloId] === papel) delete config.automatico[modeloId];
      }
    }
    // Sem reserva escolhida, um canal com "reserva" no título é pego sozinho.
    if (config.reserva === null) {
      const achado = config.canais.find((c) => c.podePostar && /reserva/.test(normalizar(c.titulo)));
      if (achado) config.reserva = achado.id;
    }
    gravar();
    return publico();
  }

  // Canal de teste ou oficial da modelo (chatId null tira).
  function escolherCanal({ modeloId, papel, chatId }) {
    if (!PAPEIS.includes(papel)) throw erro('Escolha teste ou oficial.');
    if (chatId !== null && !config.canais.some((c) => String(c.id) === String(chatId))) throw erro('Canal não encontrado. Toque em Procurar canais.');
    config.destinos[modeloId] ??= {};
    config.destinos[modeloId][papel] = chatId === null ? null : config.canais.find((c) => String(c.id) === String(chatId)).id;
    gravar();
    return publico();
  }

  const canalDaModelo = (modeloId, papel) => config.destinos[modeloId]?.[papel] ?? null;

  // Canal privado onde a nuvem guarda as fotos e vídeos até a hora de postar (chatId null tira).
  function escolherReserva(chatId) {
    if (chatId !== null && chatId !== undefined) {
      const canal = config.canais.find((c) => String(c.id) === String(chatId));
      if (!canal) throw erro('Canal não encontrado. Toque em Procurar canais.');
      if (!canal.podePostar) throw erro('O bot não pode postar nesse canal. Ponha o bot como administrador.');
      config.reserva = canal.id;
    } else {
      config.reserva = null;
    }
    gravar();
    return publico();
  }

  // Postar sozinho da modelo: 'teste', 'oficial' ou null (desligado). Precisa do canal já escolhido.
  function definirAutomatico({ modeloId, onde }) {
    const alvo = onde ?? null;
    if (alvo !== null && !PAPEIS.includes(alvo)) throw erro('Escolha desligado, teste ou oficial.');
    if (alvo !== null && !canalDaModelo(modeloId, alvo)) throw erro(`Escolha o canal ${alvo === 'teste' ? 'de teste' : 'oficial'} desta modelo primeiro.`);
    if (alvo === null) delete config.automatico[modeloId];
    else config.automatico[modeloId] = alvo;
    gravar();
    return publico();
  }

  // Lê a mídia, tira os metadados escondidos e confere o limite do Telegram para bots. Devolve o arquivo do multipart.
  function prepararMidia(caminho, video) {
    // Confere o tamanho antes de ler: um vídeo enorme não pode encher a memória.
    const limite = video ? LIMITE_ARQUIVO : LIMITE_FOTO;
    if (fs.statSync(caminho).size > limite) {
      throw erro(`${path.basename(caminho)} passa do limite do Telegram para bots (${video ? '50' : '10'} MB).${video ? '' : ''}`);
    }
    const dados = limparMetadados(fs.readFileSync(caminho), caminho);
    return { campo: video ? 'video' : 'photo', nome: path.basename(caminho), dados };
  }

  // Sobe a foto ou o vídeo (sem metadados) para a reserva; a nuvem copia de lá na hora de postar.
  async function guardarNaReserva({ arquivo: caminho, legenda = '' }) {
    if (!config.reserva) throw erro('Escolha o canal de reserva primeiro.');
    if (!caminho || !fs.existsSync(caminho)) throw erro('A mídia não está mais na biblioteca.');
    const video = ehVideo(caminho);
    const msg = await chamar(video ? 'sendVideo' : 'sendPhoto', montarMultipart({ chat_id: config.reserva, ...(legenda ? { caption: legenda } : {}), ...(video ? { supports_streaming: true } : {}) }, [prepararMidia(caminho, video)]));
    // O file_id serve à mídia paga (sendPaidMedia), que não copia a mensagem da reserva.
    return { chat: msg.chat?.id ?? config.reserva, mensagem: msg.message_id, fileId: msg.photo?.at(-1)?.file_id ?? msg.video?.file_id ?? null };
  }

  async function apagarDaReserva({ chat, mensagem }) {
    try {
      await chamar('deleteMessage', { chat_id: chat, message_id: mensagem });
    } catch {}
  }

  // O token só sai daqui para o publicar da nuvem (nunca vai ao publico).
  const token = () => config.token ?? null;

  // O agendador local usa os mesmos métodos e a mesma reserva do worker.
  async function publicarLocal({ chat, metodo, corpo, reserva }) {
    const chatId = /^-?\d+$/.test(String(chat)) ? Number(chat) : chat;
    return comum.comTentativaSemCor(corpo, (campos) => {
      if (metodo === 'sendPhoto' || metodo === 'sendVideo') {
        if (!reserva?.chat || !reserva.mensagem) throw erro('Falta a mídia na reserva.');
        return chamar('copyMessage', { chat_id: chatId, from_chat_id: reserva.chat, message_id: reserva.mensagem, ...campos });
      }
      if (!['sendPoll', 'sendPaidMedia'].includes(metodo)) throw erro('Método de postagem inválido.');
      return chamar(metodo, { chat_id: chatId, ...campos });
    });
  }

  function publico() {
    return {
      configurado: !!config.token,
      bot: config.bot ?? null,
      canais: config.canais.map(({ id, titulo, tipo, admin, podePostar }) => ({ id, titulo, tipo, admin, podePostar })),
      destinos: config.destinos,
      reserva: config.reserva ?? null,
      automatico: config.automatico,
    };
  }

  return { definirToken, desligar, procurarCanais, escolherCanal, canalDaModelo, escolherReserva, definirAutomatico, guardarNaReserva, apagarDaReserva, publicarLocal, token, publico };
}

module.exports = { criarBotPrevias };
