// Envio para o Telegram: cada modelo tem um grupo com tópicos por destino e Postadas.
// O Estoque recebe as mídias antes do dia e a Agenda recebe a rotina.
// Com a nuvem, o worker atende o bot; sem ela, o app escuta enquanto aberto.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { IDS, curto, ehVideo } = require('./public/destinos');
const ffmpeg = require('./ffmpeg');
// O cliente do Telegram e as regras (legendas, lugares, entregar, marcar postada...) são as mesmas da nuvem.
const comum = require('../nuvem/comum');
const {
  API, DESTINOS, BOTAO_POSTADO, BOTAO_ALBUM_POSTADO, BOTOES_POSTADO, ATUALIZACOES, LIMITE_FOTO, LIMITE_ARQUIVO, LIMITE_LEGENDA,
  normalizar, validarToken, criarClienteTelegram,
} = comum;
// Abas do grupo com tópicos (as que o app cria sozinho).
const PAPEIS = [...DESTINOS, 'postadas'];
// Os destinos vêm da lista única; Postar e Postadas não são destinos.
const NOME_TOPICO = { ...Object.fromEntries(IDS.map((id) => [id, curto(id)])), postar: 'Postar', postadas: 'Postadas' };
// Outros nomes aceitos para uma aba que o usuário já criou.
const OUTROS_NOMES = { telegram: ['Previas Telegram', 'Canal de previas'], stories: ['Storie', 'Story'], reelsteste: ['Reel teste', 'Teste'] };

const { erro, lerJson, gravarJson, montarMultipart } = require('./base');

// Tira dados escondidos do arquivo: no PNG, blocos de texto com informações internas e prompts;
// no JPEG, EXIF, XMP, IPTC e comentários. A imagem em si não muda.
function limparMetadados(dados, nome) {
  if (/\.png$/i.test(nome) && dados.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    const partes = [dados.subarray(0, 8)];
    let p = 8;
    while (p + 12 <= dados.length) {
      const tamanho = dados.readUInt32BE(p);
      const tipo = dados.toString('latin1', p + 4, p + 8);
      const fim = p + 12 + tamanho;
      if (fim > dados.length) break;
      if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(tipo)) partes.push(dados.subarray(p, fim));
      p = fim;
      if (tipo === 'IEND') break;
    }
    return Buffer.concat(partes);
  }
  if (/\.jpe?g$/i.test(nome) && dados[0] === 0xff && dados[1] === 0xd8) {
    const partes = [dados.subarray(0, 2)];
    let p = 2;
    while (p + 4 <= dados.length && dados[p] === 0xff) {
      const marcador = dados[p + 1];
      // Começo da imagem comprimida: o resto vai inteiro.
      if (marcador === 0xda) break;
      const fim = p + 2 + dados.readUInt16BE(p + 2);
      // APP1 (EXIF/XMP), APP13 (IPTC) e COM (comentário) saem; o resto fica.
      if (![0xe1, 0xed, 0xfe].includes(marcador)) partes.push(dados.subarray(p, fim));
      p = fim;
    }
    partes.push(dados.subarray(p));
    return Buffer.concat(partes);
  }
  return dados;
}

const dormir = comum.esperar;

const dataCurta = (d = new Date()) => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

// usaNuvem(): a nuvem está ligada? Quem sabe é a nuvem (server/nuvem.js); com ela ligada o app não escuta o bot.
function criarTelegram(arquivo, { api = API, espera = 25, pausa = 800, aoPostado = async () => null, aoMigrar = () => {}, usaNuvem = () => false } = {}) {
  let config = lerJson(arquivo, {});
  // A versão antiga mandava para conversas privadas ("celulares"); agora são grupos. O bot fica.
  delete config.chats;
  delete config.chatId;
  delete config.chatNome;
  config.grupos ??= [];
  config.offset ??= 0;
  // Versões antigas guardavam aqui se a nuvem estava ligada. Agora quem sabe é a nuvem: o valor antigo só é lido
  // (uma vez, por webhookAntigo) para ela não perder o estado, e sai deste arquivo.
  const webhookAntigo = !!config.webhook;
  delete config.webhook;
  // Grupo comum que virou supergrupo antes de o app ver a migração: o supergrupo de mesmo nome fica, o antigo sai.
  // (Grupo comum tem id negativo curto; supergrupo começa com -100. "papel" é de arquivos antigos, do modo sem
  // tópicos: só é lido aqui, nunca mais gravado.)
  const supergrupo = (g) => String(g.id).startsWith('-100');
  config.grupos = config.grupos.filter((g) => supergrupo(g) || g.modeloId || g.papel
    || !config.grupos.some((x) => x !== g && supergrupo(x) && x.titulo === g.titulo));
  // Grupo "Agenda" que já existia antes da nuvem: vira a Agenda (o que tem o bot administrador primeiro).
  if (!config.grupos.some((g) => g.agenda)) {
    const candidato = config.grupos.filter((g) => !g.fora && !g.modeloId && /agenda/.test(normalizar(g.titulo))).sort((a, b) => Number(!!b.admin) - Number(!!a.admin))[0];
    if (candidato) candidato.agenda = true;
  }
  let avisoEstoque = null;

  let escuta = null;
  let erroEscuta = null;

  function gravar() {
    gravarJson(arquivo, config);
  }

  // O cliente é o mesmo da nuvem. No PC: 3 tentativas, espera de até 30 s quando o Telegram pede calma e 5 min por chamada.
  const chamar = criarClienteTelegram({ token: () => config.token, api, tentativas: 3, esperaMaxima: 30, prazo: 5 * 60 * 1000 });

  const grupo = (id) => config.grupos.find((g) => String(g.id) === String(id)) ?? null;

  // Todos os lugares de envio: { modeloId, papel, chat, topico, nome }. No grupo com tópicos, cada
  // aba é um lugar.
  function lugares() {
    const lista = [];
    for (const g of config.grupos) {
      if (g.fora || !g.modeloId || g.agenda || g.estoque || g.canal) continue;
      if (g.forum) {
        for (const papel of PAPEIS) {
          if (g.topicos?.[papel]) lista.push({ modeloId: g.modeloId, papel, chat: g.id, topico: g.topicos[papel], nome: `${g.titulo} › ${nomeDoTopico(g, g.topicos[papel]) ?? NOME_TOPICO[papel]}` });
        }
      }
    }
    return lista;
  }
  const nomeDoTopico = (g, id) => g.topicosVistos?.find((t) => t.id === id)?.nome ?? null;
  // As regras de achar a aba são as de comum.js (a nuvem usa as mesmas, sobre a mesma lista de lugares).
  const lugarDa = (modeloId, papel) => comum.lugarDa(lugares(), modeloId, papel);
  // Onde vai uma mídia de um destino: a aba do destino.
  const lugarParaPostar = (modeloId, destino) => comum.lugarParaPostar(lugares(), modeloId, destino);
  // De qual modelo e de qual aba é uma mensagem.
  const lugarDaMensagem = (chat, topico) => comum.lugarDaMensagem(lugares(), chat, topico);

  const grupoAgenda = () => config.grupos.find((g) => g.agenda && !g.fora) ?? null;
  const grupoEstoque = () => config.grupos.find((g) => g.estoque && !g.fora) ?? null;

  // O que o app mostra; o token nunca sai do PC.
  const publico = () => ({
    configurado: !!config.token,
    bot: config.bot ?? null,
    conectado: lugares().some((l) => l.papel !== 'postadas'),
    escutando: !!escuta,
    nuvem: usaNuvem(),
    agenda: grupoAgenda() ? { chat: grupoAgenda().id, titulo: grupoAgenda().titulo } : null,
    estoque: grupoEstoque() ? { chat: grupoEstoque().id, titulo: grupoEstoque().titulo, admin: !!grupoEstoque().admin } : null,
    avisoEstoque,
    erroEscuta,
    lugares: lugares(),
    abas: PAPEIS.map((id) => ({ id, nome: NOME_TOPICO[id] })),
    grupos: config.grupos.map((g) => ({
      id: g.id,
      titulo: g.titulo,
      modeloId: g.modeloId,
      forum: !!g.forum,
      canal: !!g.canal,
      topicos: g.forum ? Object.fromEntries(PAPEIS.map((p) => [p, g.topicos?.[p] ?? null])) : null,
      topicosVistos: g.forum ? g.topicosVistos ?? [] : [],
      erroAbas: g.erroAbas ?? null,
      admin: !!g.admin,
      podeApagar: !!g.podeApagar,
      podeTopicos: !!g.podeTopicos,
      fora: !!g.fora,
      agenda: !!g.agenda,
      estoque: !!g.estoque,
    })),
  });

  // Um grupo (ou canal) novo aparece quando o bot entra nele ou quando chega mensagem dele.
  function anotarGrupo(chat, extras = {}) {
    if (!['group', 'supergroup', 'channel'].includes(chat?.type)) return false;
    let g = grupo(chat.id);
    if (!g) {
      g = { id: chat.id, titulo: chat.title ?? 'Grupo', modeloId: null };
      // Um grupo chamado "Agenda" vira o dos lembretes, e um chamado "Estoque" vira o estoque (se ainda não houver outro).
      if (/estoque/.test(normalizar(chat.title)) && !grupoEstoque()) g.estoque = true;
      else if (/agenda/.test(normalizar(chat.title)) && !grupoAgenda()) g.agenda = true;
      config.grupos.push(g);
    }
    g.titulo = chat.title ?? g.titulo;
    g.canal = chat.type === 'channel';
    if (chat.is_forum !== undefined) g.forum = !!chat.is_forum;
    Object.assign(g, extras);
    return true;
  }

  // Os tópicos (abas) que o app já viu em cada grupo, para você escolher.
  function anotarTopico(msg) {
    const g = grupo(msg.chat.id);
    const criado = msg.forum_topic_created ?? msg.forum_topic_edited;
    if (!g || !criado?.name || !msg.message_thread_id) return;
    g.forum = true;
    g.topicosVistos ??= [];
    const t = g.topicosVistos.find((x) => x.id === msg.message_thread_id);
    if (t) t.nome = criado.name;
    else g.topicosVistos.push({ id: msg.message_thread_id, nome: criado.name });
  }

  function migrar(antigo, novo) {
    const g = grupo(antigo);
    if (!g) return;
    const ja = grupo(novo);
    if (ja) {
      // O supergrupo já apareceu sozinho: fica ele, com o que estava ligado no antigo.
      ja.modeloId ??= g.modeloId;
      if (g.agenda) ja.agenda = true;
      if (g.estoque) ja.estoque = true;
      config.grupos = config.grupos.filter((x) => x !== g);
    } else g.id = novo;
    aoMigrar(antigo, novo);
  }

  async function tratarBotao(q) {
    let texto = 'Botão desconhecido';
    if ([BOTAO_POSTADO, BOTAO_ALBUM_POSTADO].includes(q.data) && q.message) {
      try {
        texto = (await aoPostado({ chat: q.message.chat.id, topico: q.message.message_thread_id ?? null, mensagem: q.message.message_id, legenda: q.message.caption ?? '', album: q.data === BOTAO_ALBUM_POSTADO })) ?? 'Pronto';
      } catch (e) {
        texto = e.message.replace(/^Telegram: /, 'Não deu: ');
      }
    }
    await chamar('answerCallbackQuery', { callback_query_id: q.id, text: texto.slice(0, 190) }).catch(() => {});
  }

  async function tratar(u) {
    if (u.my_chat_member) {
      const { chat, new_chat_member: membro } = u.my_chat_member;
      const fora = ['left', 'kicked'].includes(membro?.status);
      anotarGrupo(chat, { admin: membro?.status === 'administrator', podeApagar: membro?.can_delete_messages === true, podeTopicos: membro?.can_manage_topics === true, fora });
    }
    const msg = u.message ?? u.edited_message;
    if (msg) {
      if (msg.migrate_to_chat_id) migrar(msg.chat.id, msg.migrate_to_chat_id);
      else if (anotarGrupo(msg.chat)) anotarTopico(msg);
    }
    if (u.callback_query) await tratarBotao(u.callback_query);
  }

  // Escuta o bot (long polling) enquanto o app está aberto. O que foi tocado com o app fechado
  // fica guardado no Telegram por 24 horas e é tratado quando o app abre.
  function escutar() {
    if (escuta || !config.token || usaNuvem()) return;
    const controle = new AbortController();
    const token = config.token;
    escuta = controle;
    (async () => {
      while (!controle.signal.aborted && config.token === token) {
        try {
          const atualizacoes = await chamar('getUpdates', {
            offset: config.offset,
            timeout: espera,
            allowed_updates: ATUALIZACOES,
          }, { token, sinal: controle.signal, prazo: (espera + 15) * 1000 });
          erroEscuta = null;
          for (const u of atualizacoes) {
            config.offset = u.update_id + 1;
            try {
              await tratar(u);
            } catch (e) {
              console.error('Telegram:', e);
            }
            gravar();
          }
          if (!atualizacoes.length) await dormir(pausa, controle.signal);
        } catch (e) {
          if (controle.signal.aborted) break;
          erroEscuta = e.message;
          // Token apagado ou trocado no BotFather: para de tentar.
          if (e.codigo === 401 || e.codigo === 404) break;
          await dormir(5000, controle.signal);
        }
      }
      if (escuta === controle) escuta = null;
    })();
  }

  function parar() {
    escuta?.abort();
    escuta = null;
  }

  async function definirToken(token) {
    const limpo = String(token ?? '').trim();
    if (!validarToken(limpo)) throw erro('Token inválido. Copie o token inteiro que o BotFather mandou.');
    const eu = await chamar('getMe', undefined, { token: limpo });
    const mesmoBot = config.botId === eu.id;
    // Com webhook ligado, o getUpdates não funciona. Mas com a nuvem ligada e o mesmo bot, o webhook é da nuvem: não mexe.
    if (!(mesmoBot && usaNuvem())) await chamar('deleteWebhook', undefined, { token: limpo }).catch(() => {});
    parar();
    config = { token: limpo, bot: eu.username, botId: eu.id, grupos: mesmoBot ? config.grupos : [], offset: mesmoBot ? config.offset : 0 };
    gravar();
    escutar();
    return publico();
  }

  // Confere cada grupo: nome atual e se o bot é administrador com permissão de apagar.
  async function verificar() {
    if (!config.token) throw erro('Configure o bot primeiro');
    for (const g of config.grupos) {
      try {
        const chat = await chamar('getChat', { chat_id: g.id });
        g.titulo = chat.title ?? g.titulo;
        g.forum = !!chat.is_forum;
        g.canal = chat.type === 'channel';
        const membro = await chamar('getChatMember', { chat_id: g.id, user_id: config.botId });
        g.admin = membro.status === 'administrator';
        g.podeApagar = membro.can_delete_messages === true;
        g.podeTopicos = membro.can_manage_topics === true;
        g.fora = ['left', 'kicked'].includes(membro.status);
      } catch (e) {
        if (e.parametros?.migrate_to_chat_id) migrar(g.id, e.parametros.migrate_to_chat_id);
        else if (e.codigo === 400 || e.codigo === 403) g.fora = true;
      }
    }
    await prepararAbas();
    return publico();
  }

  function liberar(g, modeloId) {
    for (const x of config.grupos) {
      if (x !== g && x.modeloId === modeloId) x.modeloId = null;
    }
  }

  // Grupo com tópicos: usa as abas de cada destino e a Postadas que já existem ou cria as que faltam.
  async function criarTopicos(g) {
    g.topicos ??= {};
    for (const papel of PAPEIS) {
      if (g.topicos[papel]) continue;
      const nomes = [NOME_TOPICO[papel], ...(OUTROS_NOMES[papel] ?? [])].map(normalizar);
      const existente = (g.topicosVistos ?? []).find((t) => nomes.includes(normalizar(t.nome)));
      if (existente) {
        g.topicos[papel] = existente.id;
        continue;
      }
      try {
        const t = await chamar('createForumTopic', { chat_id: g.id, name: NOME_TOPICO[papel] });
        g.topicos[papel] = t.message_thread_id;
        g.topicosVistos ??= [];
        if (!g.topicosVistos.some((x) => x.id === t.message_thread_id)) g.topicosVistos.push({ id: t.message_thread_id, nome: t.name ?? NOME_TOPICO[papel] });
      } catch (e) {
        g.erroAbas = `Não consegui criar a aba ${NOME_TOPICO[papel]}: faça o bot administrador com "Gerenciar tópicos" ligado e tente de novo. (${e.message})`;
        gravar();
        throw erro(g.erroAbas);
      }
    }
  }

  const preparando = new Map();
  async function prepararGrupo(g) {
    if (preparando.has(g.id)) return preparando.get(g.id);
    const tarefa = (async () => {
      try {
        g.topicos ??= {};
        await criarTopicos(g);
        g.erroAbas = null;
        gravar();
      } catch (e) {
        g.erroAbas = `Não consegui preparar as abas. Confira as permissões "Apagar mensagens" e "Gerenciar tópicos" do bot e toque em Conferir grupos. (${e.message})`;
        gravar();
        throw erro(g.erroAbas);
      }
    })();
    preparando.set(g.id, tarefa);
    try { await tarefa; } finally { preparando.delete(g.id); }
  }

  async function prepararAbas(modeloId = null) {
    if (!config.token) return;
    for (const g of config.grupos) {
      if (!g.forum || !g.modeloId || g.fora || g.agenda || g.estoque) continue;
      if (modeloId && g.modeloId !== modeloId) continue;
      await prepararGrupo(g).catch((e) => console.error('Telegram:', e.message));
    }
    gravar();
  }

  // Grupo com tópicos: diz de qual modelo é e quais abas usar. Agenda e Estoque não têm modelo.
  async function ligarGrupo(chatId, { modeloId, agenda, estoque } = {}) {
    const g = grupo(chatId);
    if (!g) throw erro('Grupo não encontrado', 404);
    // Um grupo é a Agenda ou o Estoque (ou de uma modelo), nunca mais de um; e só pode haver uma Agenda e um Estoque.
    if (agenda !== undefined && estoque !== undefined) throw erro('Escolha Agenda ou Estoque, não os dois ao mesmo tempo.');
    const funcao = agenda !== undefined ? 'agenda' : estoque !== undefined ? 'estoque' : null;
    if (funcao) {
      const outra = funcao === 'agenda' ? 'estoque' : 'agenda';
      g[funcao] = !!(agenda ?? estoque);
      if (g[funcao]) {
        for (const x of config.grupos) if (x !== g) x[funcao] = false;
        g[outra] = false;
        g.modeloId = null;
      }
      gravar();
      return publico();
    }
    if (modeloId && g.canal) throw erro('Um canal não serve de grupo da modelo (não tem abas nem o botão ✅ Postado). Use o canal como Estoque.');
    if (modeloId && !g.forum) throw erro('Ligue Tópicos no grupo e toque em Conferir grupos.');
    if (modeloId) {
      g.agenda = false;
      g.estoque = false;
    }
    if (modeloId !== undefined) g.modeloId = modeloId || null;
    if (g.forum) {
      g.topicos ??= {};
      // Só tira a modelo de outro grupo depois que as abas deste existem.
      if (g.modeloId) {
        await prepararGrupo(g);
        liberar(g, g.modeloId);
      }
    }
    gravar();
    return publico();
  }

  function removerGrupo(chatId) {
    config.grupos = config.grupos.filter((g) => String(g.id) !== String(chatId));
    gravar();
    return publico();
  }

  function desconectar() {
    parar();
    config = { grupos: [], offset: 0 };
    gravar();
    return publico();
  }

  // Aba de cada arquivo: a do destino na modelo dele ou, sem modelo e com uma só no app, ela.
  function lugarDoArquivo(a) {
    const daModelo = a.modeloId && lugarParaPostar(a.modeloId, a.destino);
    if (daModelo) return daModelo;
    const modelosComGrupo = [...new Set(lugares().filter((l) => l.papel !== 'postadas').map((l) => l.modeloId))];
    if (!a.modeloId && modelosComGrupo.length === 1) return lugarParaPostar(modelosComGrupo[0], a.destino);
    throw erro(a.modeloId
      ? `${a.modeloNome ?? 'A modelo'} ainda não tem grupo no Telegram. Escolha em Ajustes › Telegram.`
      : 'Esta foto não tem modelo: defina a modelo para saber em qual grupo ela vai.');
  }

  // Confere o tamanho sem ler o arquivo (statSync). Álbum: cada foto até LIMITE_FOTO; vídeo ou documento até LIMITE_ARQUIVO.
  function cabeNoTelegram({ caminho, nome, documento, album } = {}) {
    try {
      if (album) return album.every((f) => fs.statSync(f.caminho).size <= LIMITE_FOTO);
      return fs.statSync(caminho).size <= (ehVideo(nome) || documento ? LIMITE_ARQUIVO : LIMITE_FOTO);
    } catch {
      return true; // arquivo que não dá para medir: o envio mostra o erro de verdade
    }
  }

  // Uma mídia por mensagem. Com Estoque, vai para lá (sem botão) e o app entrega na aba no dia do post;
  // sem Estoque, vai direto à aba do destino com o botão ✅ Postado. Foto vai como foto (entra na galeria);
  // vídeo vai como vídeo. aoEnviar(i, onde) é chamado depois de cada envio, para o app anotar.
  // limiteCompressoes: quantos vídeos acima de 50 MB comprimir nesta chamada (o Estoque automático usa 1; o resto fica para a próxima rodada).
  async function enviar(arquivos, aoEnviar = () => {}, { limiteCompressoes = Infinity } = {}) {
    if (!config.token) throw erro('Configure o Telegram em Ajustes primeiro');
    for (const id of new Set(arquivos.map((a) => a.modeloId).filter(Boolean))) await prepararAbas(id);
    const destinos = arquivos.map(lugarDoArquivo);
    const estoque = grupoEstoque();
    // Confere os tamanhos de todos antes (sem ler); lê e limpa cada arquivo só na hora de enviar.
    const pulados = [];
    const ausentes = new Set();
    for (const [i, a] of arquivos.entries()) {
      try {
        if (a.album) {
          if (a.album.length < 2 || a.album.length > 10) throw erro('Um álbum precisa de 2 a 10 fotos.');
          for (const f of a.album) if (fs.statSync(f.caminho).size > LIMITE_FOTO) throw erro(`${f.nome} passa do limite do Telegram`);
        } else {
          // Vídeo de qualquer tamanho passa aqui: o que passa de 50 MB é comprimido na hora de enviar.
          const limite = ehVideo(a.nome) ? Infinity : a.documento ? LIMITE_ARQUIVO : LIMITE_FOTO;
          if (fs.statSync(a.caminho).size > limite) throw erro(`${a.nome} passa do limite do Telegram`);
        }
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        // Arquivo que sumiu do disco não derruba o lote: o item é pulado e os outros seguem.
        ausentes.add(i);
        pulados.push({ nome: a.nome, motivo: 'O arquivo não está mais no computador', indice: i, tipo: 'ausente' });
      }
    }
    let enviados = 0;
    let comprimidos = 0;
    for (const [i, original] of arquivos.entries()) {
      if (ausentes.has(i)) continue;
      // Um item que falha (ou não comprimir) não derruba o lote: fica de fora e a resposta diz o motivo.
      let temporario = null;
      try {
        let caminho = original.caminho;
        let nome = original.nome;
        let a;
        if (original.album) {
          const album = await Promise.all(original.album.map(async (f) => {
            const dados = limparMetadados(await fsp.readFile(f.caminho), f.nome);
            if (!dados.length || dados.length > LIMITE_FOTO) throw erro(`${f.nome} passa do limite do Telegram`);
            return { nome: f.nome, dados };
          }));
          a = { ...original, album };
        } else {
          const video = ehVideo(original.nome);
          // Vídeo acima de 50 MB vai comprimido: a cópia fica num arquivo temporário, apagado depois do envio.
          if (video && fs.statSync(original.caminho).size > LIMITE_ARQUIVO) {
            // Passou do limite desta rodada: fica para a próxima (não é falha, por isso não vai para pulados).
            if (comprimidos >= limiteCompressoes) continue;
            comprimidos++;
            temporario = path.join(os.tmpdir(), `telegram-${crypto.randomUUID()}.mp4`);
            await ffmpeg.comprimirParaTelegram(original.caminho, temporario, LIMITE_ARQUIVO);
            caminho = temporario;
            nome = `${path.parse(original.nome).name}.mp4`;
          }
          const dados = limparMetadados(await fsp.readFile(caminho), nome);
          if (dados.length > (video || original.documento ? LIMITE_ARQUIVO : LIMITE_FOTO)) throw erro(`${original.nome} passa do limite do Telegram`);
          a = { ...original, nome, dados, video };
        }
        // "direto": o dia do post já chegou, então vai para a aba sem passar pelo Estoque.
        const usaEstoque = estoque && !a.direto;
        const legenda = ((usaEstoque ? a.legendaEstoque ?? a.legenda : a.legenda) ?? '').slice(0, LIMITE_LEGENDA);
        if (a.album) {
          const lugar = usaEstoque ? { chat: estoque.id, topico: null } : destinos[i];
          const corpo = montarMultipart({
            chat_id: lugar.chat,
            message_thread_id: lugar.topico,
            media: a.album.map((f, k) => ({ type: 'photo', media: `attach://foto${k}`, ...(k === 0 && legenda ? { caption: legenda } : {}) })),
          }, a.album.map((f, k) => ({ campo: `foto${k}`, nome: f.nome, dados: f.dados })));
          const msgs = await chamar('sendMediaGroup', corpo);
          const album = msgs.map((m) => m.message_id);
          const onde = await registrarAlbum(lugar, album, a.legenda, !!usaEstoque);
          if (a.antigo) await apagarEnvio(a.antigo);
          await aoEnviar(i, onde);
          enviados++;
          continue;
        }
        const lugar = usaEstoque ? { chat: estoque.id, topico: null } : destinos[i];
        // Documento: vai o arquivo original, sem a compressão do Telegram. Senão, foto como foto e vídeo como vídeo.
        const [campo, metodo] = a.documento ? ['document', 'sendDocument'] : a.video ? ['video', 'sendVideo'] : ['photo', 'sendPhoto'];
        // Vídeo: pode começar a tocar antes de baixar tudo, e leva largura, altura e duração quando dá para ler.
        const medidas = campo === 'video' ? await ffmpeg.medirVideo(caminho) : null;
        const corpo = montarMultipart({
          chat_id: lugar.chat,
          message_thread_id: lugar.topico,
          reply_markup: usaEstoque ? null : BOTOES_POSTADO,
          caption: legenda,
          ...(campo === 'video' ? { supports_streaming: true, ...(medidas ? { width: medidas.largura, height: medidas.altura, duration: medidas.duracao } : {}) } : {}),
        }, [{ campo, nome: path.basename(a.nome), dados: a.dados }]);
        const msg = await chamar(metodo, corpo);
        // Mandou de novo: tira a versão antiga do grupo para não repetir.
        if (a.antigo) await apagarEnvio(a.antigo);
        const onde = { chat: msg.chat?.id ?? lugar.chat, topico: lugar.topico, mensagem: msg.message_id, grupo: usaEstoque ? 'estoque' : 'postar', legenda: a.legenda ?? '' };
        await aoEnviar(i, onde);
        enviados++;
      } catch (e) {
        pulados.push({ nome: original.nome, motivo: e.code === 'ENOENT' ? 'O arquivo não está mais no computador' : e.message, indice: i, tipo: e.tipo ?? (e.code === 'ENOENT' ? 'ausente' : null) });
      } finally {
        if (temporario) fs.rmSync(temporario, { force: true });
      }
    }
    // Nada saiu: é erro de verdade (sem internet, bot fora do grupo...), como antes.
    if (!enviados && pulados.length) {
      const e = erro(pulados.length === 1 ? pulados[0].motivo : `${pulados[0].motivo} (e mais ${pulados.length - 1})`);
      e.pulados = pulados;
      throw e;
    }
    return { enviados, pulados };
  }

  // O álbum já está no grupo: no Estoque vale a primeira foto; na aba entra a mensagem com o ✅ Postado.
  async function registrarAlbum({ chat, topico }, album, legenda = '', estoque = false) {
    if (estoque) return { chat, topico: null, mensagem: album[0], album, grupo: 'estoque', legenda };
    try {
      const mensagem = await comum.botaoDoAlbum(chamar, { chat, topico, album, legenda });
      return { chat, topico, mensagem, album, grupo: 'postar', legenda };
    } catch (e) {
      await apagarEnvio({ chat, album });
      throw e;
    }
  }

  // Dia do post: copia a mídia do Estoque para a aba do destino (com o botão ✅ Postado) e tira do Estoque.
  // Devolve onde ficou; { sumiu: true } se ela já não estava no Estoque (apagada à mão).
  async function entregar({ chat, mensagem, modeloId, destino, legenda, album }) {
    await prepararAbas(modeloId);
    const lugar = lugarParaPostar(modeloId, destino);
    if (!lugar) throw erro('A modelo não tem grupo no Telegram');
    return comum.entregar(chamar, { de: { chat, mensagem, album }, para: lugar, legenda });
  }

  // Troca a legenda (no Estoque, quando o dia muda; na aba, para marcar atrasado). botao: mantém o ✅ Postado.
  const editarLegenda = (chat, mensagem, legenda, { botao = false, album } = {}) => comum.editarLegenda(chamar, { chat, mensagem, legenda, botao, album });

  const definirAvisoEstoque = (texto) => { avisoEstoque = texto || null; };

  const apagarEnvio = (envio) => comum.apagarEnvio(chamar, envio);

  // Passa a mensagem da aba de destino para Postadas da mesma modelo. Sem
  // Postadas, só troca a legenda e tira o botão. Devolve onde a mídia ficou.
  async function mover(chat, mensagem, legenda = '', topico = null, album = null) {
    const origem = lugarDaMensagem(chat, topico);
    if (origem?.papel === 'postadas') throw erro('Esta já está em Postadas');
    const destino = origem?.modeloId ? lugarDa(origem.modeloId, 'postadas') : null;
    return comum.marcarPostada(chamar, { chat, mensagem, topico, album, destino, legenda: comum.legendaPostada(legenda, dataCurta()) });
  }

  // Novidades dos grupos que o worker recebeu e guardou para o app (bot entrou, aba criada...).
  async function aplicarAtualizacao(u) {
    await tratar({ my_chat_member: u.my_chat_member, message: u.message });
    gravar();
  }

  // O token só sai daqui para o publicar da nuvem (nunca vai ao publico).
  const token = () => config.token ?? null;

  return { publico, token, definirToken, verificar, ligarGrupo, removerGrupo, desconectar, enviar, cabeNoTelegram, entregar, editarLegenda, mover, apagarEnvio, escutar, parar, aplicarAtualizacao, prepararAbas, lugarParaPostar, temEstoque: () => !!grupoEstoque(), definirAvisoEstoque, webhookAntigo };
}

module.exports = { criarTelegram, limparMetadados };
