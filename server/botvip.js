// Bot do VIP: um bot do Telegram POR MODELO (nome e foto dela), como administrador nos grupos pagos dela (grupos com Tópicos).
// Só faz três coisas: criar tópicos, postar mídias de Entregáveis num tópico e pôr um botão de compra (link).
// Regra: pasta = tópico. Em Entregáveis › <modelo> › <pasta do grupo> › <pasta do tópico>.
// Regra: o bot só exclui um tópico quando o usuário pede e confirma (e só naquele grupo); nunca apaga mensagem solta;
// só renomeia grupo ou tópico quando o usuário pede. Apagar ou renomear pasta só muda o vínculo aqui.
// Os tokens ficam só em biblioteca/bot-vip.json e nunca voltam em nenhuma resposta.
// Também: post com texto formatado e botões coloridos (estilo PostBot), modelos de post (vip-posts.json) e o chat
// simples com quem escreve no privado do bot (vip-conversas.json). Um laço de escuta por bot (getUpdates) cuida dos
// dois: nunca há dois getUpdates ao mesmo tempo no mesmo token (o Telegram responderia 409).
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { limparMetadados } = require('./telegram');
const { ehFoto, ehVideo } = require('./public/destinos');
const { nomeSeguro } = require('./metadados');
const comum = require('../nuvem/comum');
const { API, LIMITE_FOTO, LIMITE_ARQUIVO, LIMITE_LEGENDA, LIMITE_TEXTO, validarToken, criarClienteTelegram, comTentativaSemCor } = comum;
const { erro, lerJson, gravarJson, montarMultipart } = require('./base');
const { arrumarLinkTelegram, MENSAGEM_LINK_RUIM } = require('./link-telegram');

const SEM_NOME = 'Tópico sem nome';
const LINK_VALIDO = /^(https?|tg):\/\/\S+$/i;
const ID_BOT_VENDAS = 'bot-vendas';
const MAX_LINKS = 30;
const TIPOS_TOPICO = ['midias', 'oferta'];
const mesmoNome = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const dormir = comum.esperar;
const erroDeRedeOuTelegram = (e) => e?.tipo === 'rede' || e?.codigo === 429 || (e?.codigo ?? 0) >= 500;

// Cor do botão (campo style do InlineKeyboardButton): Verde, Azul, Vermelho; "normal" fica sem style.
const ESTILO_COR = { verde: 'success', azul: 'primary', vermelho: 'danger' };
const MAX_BOTOES = 3;
const MAX_MENSAGENS = 300;
const ATUALIZACOES_VIP = ['my_chat_member', 'message', 'edited_message'];

// ---------- Texto formatado (HTML do Telegram) ----------
const ENTIDADES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const desescapar = (t) => String(t ?? '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTIDADES[m]);
const escapar = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TAGS_OK = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', a: 'a' };

// Deixa só b, i, u, s, a href (http, https, tg) e quebras de linha (br vira quebra de linha). Qualquer outra tag
// vira texto (aparece escrita), tags abertas são fechadas e fechamentos soltos somem. Devolve o HTML pronto para o Telegram.
function limparHtmlTelegram(html) {
  const entrada = String(html ?? '');
  const pilha = [];
  let saida = '';
  let fim = 0;
  const marca = /<\s*(\/?)\s*([a-zA-Z][\w-]*)([^>]*)>/g;
  for (let m; (m = marca.exec(entrada));) {
    saida += escapar(desescapar(entrada.slice(fim, m.index)));
    fim = marca.lastIndex;
    const [inteiro, barra, nomeBruto, resto] = m;
    const nome = nomeBruto.toLowerCase();
    if (nome === 'br') {
      if (!barra) saida += '\n';
    } else if (!(nome in TAGS_OK)) {
      saida += escapar(inteiro);
    } else if (barra) {
      const k = pilha.lastIndexOf(TAGS_OK[nome]);
      if (k < 0) continue;
      while (pilha.length > k) saida += `</${pilha.pop()}>`;
    } else if (nome === 'a') {
      const h = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(resto);
      const link = desescapar(h?.[1] ?? h?.[2] ?? h?.[3] ?? '').trim();
      // Link sem esquema (@bot, t.me/bot, site.com) é completado; javascript:, data: etc. perdem a tag e o texto fica.
      const arrumado = LINK_VALIDO.test(link) ? link : arrumarLinkTelegram(link);
      if (!arrumado) continue;
      pilha.push('a');
      saida += `<a href="${escapar(arrumado).replace(/"/g, '&quot;')}">`;
    } else {
      pilha.push(TAGS_OK[nome]);
      saida += `<${TAGS_OK[nome]}>`;
    }
  }
  saida += escapar(desescapar(entrada.slice(fim)));
  while (pilha.length) saida += `</${pilha.pop()}>`;
  return saida;
}
// O texto como a pessoa lê (sem as tags): é o que conta no limite da legenda.
const textoVisivel = (html) => desescapar(String(html ?? '').replace(/<[^>]*>/g, ''));

// Texto sem acento, sem emoji e sem caixa, com espaços simples: é como se comparam nomes de tópico e de pasta.
// NFKD também desfaz letras estilizadas (𝐁𝐄𝐌 𝐕𝐈𝐍𝐃𝐎 → BEM VINDO), comuns nos títulos dos grupos.
const semAcento = (t) => String(t ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
const normalizar = (t) => semAcento(t).replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}️‍]/gu, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
const mesmoTopico = (a, b) => { const x = normalizar(a); return !!x && x === normalizar(b); };

// Palavras do título que dizem a região ou o plano do grupo, não o conteúdo.
const REGIOES = ['br', 'gringo'];
const nomeRegiao = (regiao) => (regiao === 'gringo' ? 'Gringo' : 'BR');
const PALAVRAS_GRINGO =new Set(['gringo', 'gringa', 'gringos', 'international', 'english', 'en', 'usa']);
const PALAVRAS_DE_REGIAO = new Set(['br', 'gringo', 'gringa', 'gringos', 'semanal', 'mensal', 'trimestral', 'anual', 'vitalicio']);
const palavrasDe = (t) => normalizar(t).split(/[^a-z0-9]+/).filter(Boolean);
// "BEM VINDO AO VIP DA YAS GRINGO" -> 'gringo'; o resto é 'br'.
const sugerirRegiao = (titulo) => (palavrasDe(titulo).some((p) => PALAVRAS_GRINGO.has(p)) ? 'gringo' : 'br');
const regiaoDe = (g) => (g.regiao === 'gringo' || g.regiao === 'br' ? g.regiao : sugerirRegiao(g.titulo));

// Plano do grupo (texto livre, até 30 caracteres): distingue grupos de mesmo título (semanal x vitalício). A sugestão
// vem de uma palavra do título; PREMIUM e títulos sem palavra de plano ficam sem plano.
const PLANO_MAX = 30;
const PLANOS_DO_TITULO = [['semanal', 'Semanal'], ['mensal', 'Mensal'], ['trimestral', 'Trimestral'], ['anual', 'Anual'], ['vitalicio', 'Vitalício']];
function sugerirPlano(titulo) {
  const palavras = palavrasDe(titulo);
  return PLANOS_DO_TITULO.find(([chave]) => palavras.includes(chave))?.[1] ?? '';
}
// Link para abrir o grupo no Telegram (só supergrupos, ids -100...).
const linkDoGrupo = (g) => (/^-100\d+$/.test(String(g.id)) ? `https://t.me/c/${String(g.id).slice(4)}` : null);

// "👑 BEM VINDO AO VIP PREMIUM DA YAS" vira "VIP PREMIUM" (nome sugerido para a pasta do grupo). Também saem BR, GRINGO,
// SEMANAL, MENSAL e o nome da modelo: "... VIP DA YAS BR" e "... VIP DA YAS GRINGO" dão a mesma pasta, "VIP".
function pastaSugerida(titulo, nomeModelo) {
  let t = String(titulo ?? '').normalize('NFKC').replace(/[\p{Extended_Pictographic}️‍]/gu, ' ');
  t = t.replace(/bem[\s-]*vind[oa]s?\s+(ao|à|a|aos|às)\s+/i, '');
  const nome = normalizar(nomeModelo).split(' ').filter(Boolean);
  const palavras = t.split(/\s+/).filter(Boolean);
  const ehConector = (p) => ['da', 'do', 'de', 'das', 'dos'].includes(semAcento(p).toLowerCase());
  const saida = [];
  for (let i = 0; i < palavras.length; i++) {
    const p = palavras[i];
    const chave = normalizar(p).replace(/[^a-z0-9]/g, '');
    // O nome da modelo (uma ou mais palavras), com o "da/do/de" que vem antes dele.
    if (nome.length && nome.every((n, k) => normalizar(palavras[i + k] ?? '').replace(/[^a-z0-9]/g, '') === n.replace(/[^a-z0-9]/g, ''))) {
      if (saida.length && ehConector(saida[saida.length - 1])) saida.pop();
      i += nome.length - 1;
      continue;
    }
    if (PALAVRAS_DE_REGIAO.has(chave)) continue;
    saida.push(p);
  }
  // Sobras: conector no fim ("VIP DA") e símbolos soltos nas pontas ("-", "|").
  while (saida.length && (ehConector(saida[saida.length - 1]) || !/[\p{L}\p{N}]/u.test(saida[saida.length - 1]))) saida.pop();
  while (saida.length && !/[\p{L}\p{N}]/u.test(saida[0])) saida.shift();
  return saida.join(' ').trim() || 'VIP';
}

// Um bot por modelo: config.bots[<modeloId>] = { token, bot, botId, offset, grupos }.
// espera = segundos de cada getUpdates (long polling); pausa = ms de descanso quando não veio nada.
// pausa = ms entre mídias separadas. "Enviar o que falta" espera mais (o Telegram aceita ~20 mensagens por minuto por grupo):
// 3 s por padrão; quando quem chama pede uma pausa (testes), ela vale para tudo; pausaFalta troca só a do "o que falta".
function criarBotVip(arquivo, { api = API, entregaveis, modelos, ffmpeg, telegram, espera = 25, pausa: pausaPedida, pausaFalta: pausaFaltaPedida } = {}) {
  const pausa = pausaPedida ?? 800;
  const pausaFalta = pausaFaltaPedida ?? pausaPedida ?? 3000;
  const config = lerJson(arquivo, {});
  const gravar = () => gravarJson(arquivo, config);
  // Guardados ao lado do bot-vip.json (dados do usuário, nunca vão para fora).
  const pastaDados = path.dirname(arquivo);
  const arquivoConversas = path.join(pastaDados, 'vip-conversas.json');
  const arquivoPosts = path.join(pastaDados, 'vip-posts.json');
  let conversasLidas = null;
  let postsLidos = null;
  const conversas = () => (conversasLidas ??= lerJson(arquivoConversas, {}));
  const gravarConversas = () => gravarJson(arquivoConversas, conversas());
  const postsGuardados = () => (postsLidos ??= lerJson(arquivoPosts, {}));
  const gravarPosts = () => gravarJson(arquivoPosts, postsGuardados());
  const chamarBase = criarClienteTelegram({ token: () => null, api, tentativas: 3, esperaMaxima: 30, prazo: 5 * 60 * 1000, semToken: 'Ligue o bot do VIP primeiro.' });
  // Cada chamada usa o token do bot dela; sem token cai na mensagem "Ligue o bot do VIP primeiro.".
  const chamar = (b, metodo, corpo, opcoes) => chamarBase(metodo, corpo, { ...opcoes, token: b.token });

  // Formato antigo (um bot só, token no topo) vira o bot de uma modelo. Nunca perde o token: sem nenhuma
  // modelo cadastrada a migração espera e o arquivo fica como está.
  function migrarAntigo() {
    if (config.bots || !('token' in config || 'grupos' in config || 'offset' in config || 'botId' in config)) return;
    const grupos = config.grupos ?? [];
    const modeloId = grupos.find((g) => g.modeloId)?.modeloId ?? modelos.listar()[0]?.id;
    if (!modeloId) return;
    const b = { offset: config.offset ?? 0, grupos };
    for (const k of ['token', 'bot', 'botId']) if (config[k] !== undefined) b[k] = config[k];
    for (const k of ['token', 'bot', 'botId', 'grupos', 'offset']) delete config[k];
    config.bots = { [modeloId]: b };
    gravar();
  }
  migrarAntigo();

  // Um grupo nunca deve ter o mesmo tópico (mesmo id) duas vezes. Junta as repetidas: fica a que tem mais dados (tipo, oferta,
  // botão, pasta, nome) e ela completa o que faltar com a outra. Devolve true se mexeu.
  const dadosDoTopico = (t) => ['tipo', 'oferta', 'botao', 'botoes', 'pasta'].filter((k) => (Array.isArray(t[k]) ? t[k].length : t[k])).length + (t.nome && t.nome !== SEM_NOME ? 1 : 0);
  function juntarTopicosRepetidos(g) {
    const lista = [];
    const posicao = new Map();
    let mudou = false;
    for (const t of g.topicos ?? []) {
      const k = String(t.id);
      if (!posicao.has(k)) {
        posicao.set(k, lista.length);
        lista.push(t);
        continue;
      }
      mudou = true;
      const antiga = lista[posicao.get(k)];
      const [fica, sobra] = dadosDoTopico(t) > dadosDoTopico(antiga) ? [t, antiga] : [antiga, t];
      for (const [campo, valor] of Object.entries(sobra)) {
        const vazio = fica[campo] === undefined || fica[campo] === null || fica[campo] === '' || (campo === 'nome' && fica[campo] === SEM_NOME);
        if (vazio) fica[campo] = valor;
      }
      lista[posicao.get(k)] = fica;
    }
    if (mudou) g.topicos = lista;
    return mudou;
  }
  (() => {
    let mudou = false;
    for (const b of [...Object.values(config.bots ?? {}), ...(config.grupos ? [config] : [])]) {
      for (const g of b.grupos ?? []) if (juntarTopicosRepetidos(g)) mudou = true;
    }
    if (mudou) gravar();
  })();

  const bots = () => {
    migrarAntigo();
    config.bots ??= {};
    return config.bots;
  };
  const botDe = (modeloId) => {
    const b = bots()[modeloId] ??= { offset: 0, grupos: [] };
    b.grupos ??= [];
    b.offset ??= 0;
    return b;
  };
  const idDoToken = (token) => String(token ?? '').split(':', 1)[0];
  const usaBotPrincipal = (b) => {
    const tokenPrincipal = telegram?.token?.();
    return !!tokenPrincipal && !!b?.botId && idDoToken(tokenPrincipal) === String(b.botId);
  };
  const conflitoWebhook = (e) => /can't use getUpdates method while webhook is active/i.test(`${e?.original ?? ''} ${e?.message ?? ''}`);
  const nomeDaModelo = (id) => modelos.obter(id)?.nome ?? '';

  // ---------- Links guardados por modelo (config.links[modeloId] = [{ id, nome, link }]) ----------
  // O link do bot de vendas do cadastro da modelo é o primeiro item, fixo: não é copiado para cá (lido na hora de usar).
  const linkDoBot = (modeloId) => {
    return arrumarLinkTelegram(modelos.obter(modeloId)?.linkBot) ?? '';
  };
  function listaLinks(modeloId) {
    const bot = linkDoBot(modeloId);
    return [
      ...(bot ? [{ id: ID_BOT_VENDAS, nome: 'Bot de vendas', link: bot, fixo: true }] : []),
      ...(config.links?.[modeloId] ?? []).map((x) => ({ id: x.id, nome: x.nome, link: x.link })),
    ];
  }
  const resolverLink = (modeloId, linkId) => listaLinks(modeloId).find((x) => x.id === linkId)?.link ?? null;
  // Onde um link guardado está em uso (botões lembrados dos tópicos, modelos de post e ofertas publicadas).
  function usosDoLink(modeloId, id) {
    const usos = new Set();
    const tem = (lista) => (lista ?? []).some((b) => b?.linkId === id);
    const nomes = new Map();
    for (const { g } of gruposDaModelo(modeloId)) {
      for (const t of g.topicos) {
        if (!t.pasta || !g.pasta) continue;
        nomes.set(chaveBotoes(g.pasta, t.pasta), `${g.pasta}/${t.pasta}`);
        if (tem(t.botoes) || tem(t.botao ? [t.botao] : []) || tem(t.oferta?.botoes) || t.oferta?.sobre?.linkId === id) {
          usos.add(`oferta ou botão do tópico ${g.pasta}/${t.pasta}`);
        }
      }
    }
    for (const [chave, porRegiao] of Object.entries(config.botoesLembrados?.[modeloId] ?? {})) {
      if (REGIOES.some((r) => tem(porRegiao[r]))) usos.add(`botão do tópico ${nomes.get(chave) ?? chave}`);
    }
    for (const p of postsGuardados()[modeloId] ?? []) {
      if (tem(p.botoes) || tem(p.br?.botoes) || tem(p.gringo?.botoes)) usos.add(`modelo de post "${p.nome}"`);
    }
    return [...usos];
  }
  // Botões com o link de hoje: quem guarda linkId segue o link atual da lista.
  const comLinksAtuais = (modeloId, lista) => (lista ?? []).map((x) => ({ ...x, ...(x.linkId ? { link: resolverLink(modeloId, x.linkId) ?? x.link } : {}) }));

  function links({ modeloId }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    return { links: listaLinks(modeloId) };
  }

  function salvarLink({ modeloId, id, nome, link }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const limpo = String(nome ?? '').trim().slice(0, 40);
    if (!limpo) throw erro('Dê um nome ao link.');
    const url = arrumarLinkTelegram(link);
    if (!url) throw erro(MENSAGEM_LINK_RUIM);
    if (id === ID_BOT_VENDAS) throw erro('O "Bot de vendas" vem do cadastro da modelo (Ajustes › Modelos). Mude lá.');
    if (listaLinks(modeloId).some((x) => x.id !== id && mesmoNome(x.nome, limpo))) throw erro('Já existe um link com esse nome.');
    const guardados = ((config.links ??= {})[modeloId] ??= []);
    let item = id ? guardados.find((x) => x.id === id) : null;
    if (id && !item) throw erro('Link não encontrado.', 404);
    if (!item) {
      if (guardados.length >= MAX_LINKS) throw erro(`Use no máximo ${MAX_LINKS} links.`);
      item = { id: crypto.randomUUID(), nome: limpo, link: url };
      guardados.push(item);
    } else {
      Object.assign(item, { nome: limpo, link: url });
    }
    gravar();
    return { ...publico(modeloId), link: { id: item.id, nome: item.nome, link: item.link } };
  }

  function apagarLink({ modeloId, id }) {
    if (id === ID_BOT_VENDAS) throw erro('O "Bot de vendas" vem do cadastro da modelo e não se apaga aqui.');
    const guardados = config.links?.[modeloId] ?? [];
    const k = guardados.findIndex((x) => x.id === id);
    if (k < 0) throw erro('Link não encontrado.', 404);
    const usos = usosDoLink(modeloId, id);
    if (usos.length) throw erro(`Este link está em uso: ${usos.join('; ')}. Troque o link nesses lugares antes de apagar.`, 409);
    guardados.splice(k, 1);
    gravar();
    return publico(modeloId);
  }

  // Acha o grupo (e o bot dono dele) em qualquer bot.
  function acharGrupo(id) {
    for (const [modeloId, b] of Object.entries(bots())) {
      const g = (b.grupos ?? []).find((x) => String(x.id) === String(id));
      if (g) return { modeloId, b, g };
    }
    return null;
  }
  const exigirGrupo = (id) => acharGrupo(id) ?? (() => { throw erro('Grupo não encontrado. Toque em Atualizar grupos.', 404); })();
  // O nome para mostrar é sempre o título real do grupo no Telegram (a categoria aparece ao lado, na tela).
  const nomeDoGrupo = (g) => g.titulo;
  // O grupo como a tela vê nas listas de envio e conversa.
  const grupoVisto = (g) => ({ id: g.id, titulo: g.titulo, nome: nomeDoGrupo(g), plano: g.plano ?? '', regiao: regiaoDe(g) });
  function validarPlano(plano) {
    const limpo = String(plano ?? '').trim();
    if (limpo.length > PLANO_MAX) throw erro(`A categoria pode ter até ${PLANO_MAX} letras.`);
    return limpo;
  }
  // Grupos ligados a uma modelo (com o bot dono de cada um). Depois da migração um bot antigo pode ter
  // grupos de outra modelo: quem manda no grupo é o bot que está dentro dele.
  function gruposDaModelo(modeloId) {
    const r = [];
    for (const b of Object.values(bots())) for (const g of b.grupos ?? []) if (g.modeloId === modeloId) r.push({ b, g });
    return r;
  }
  // Vários grupos da mesma modelo podem usar a mesma pasta: a pasta é o conteúdo (VIP, PREMIUM) e os grupos são os destinos.
  const gruposDaPasta = (modeloId, nomePasta) => gruposDaModelo(modeloId).filter(({ g }) => g.pasta && mesmoNome(g.pasta, nomePasta));
  // Tópico excluído neste grupo (g.excluidos = pastas de tópico): o app não recria, não conta como "falta criar" nem como mídia que falta.
  // Só um toque dele em "Novo tópico" (ou "Criar no Telegram") tira a marca.
  const pastaExcluida = (g, nome) => (g.excluidos ?? []).some((x) => mesmoNome(x, nome) || mesmoTopico(x, nome));
  function reativarPasta(g, ...nomes) {
    if (!g.excluidos) return;
    g.excluidos = g.excluidos.filter((x) => !nomes.some((n) => n && (mesmoNome(x, n) || mesmoTopico(x, n))));
    if (!g.excluidos.length) delete g.excluidos;
  }

  async function definirToken({ modeloId, token }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const t = String(token ?? '').trim();
    if (!validarToken(t)) throw erro('Esse não parece um token de bot. Copie do @BotFather a linha que parece 123456789:AAH…');
    const eu = await chamarBase('getMe', {}, { token: t });
    if (telegram?.token?.() && idDoToken(telegram.token()) === String(eu.id)) {
      throw erro('Esse é o mesmo bot de Ajustes › Telegram. Use outro bot do BotFather no VIP para não disputar as atualizações.', 409);
    }
    for (const [outra, o] of Object.entries(bots())) {
      if (outra !== modeloId && o.botId && o.botId === eu.id) throw erro(`Esse bot já é da ${nomeDaModelo(outra) || 'outra modelo'}.`, 409);
    }
    const b = botDe(modeloId);
    // Outro bot de verdade: os grupos e as atualizações eram do bot anterior (token novo do mesmo bot mantém).
    if (b.botId && b.botId !== eu.id) {
      b.grupos = [];
      b.offset = 0;
    }
    const trocou = b.token !== t;
    Object.assign(b, { token: t, bot: eu.username ?? null, botId: eu.id });
    gravar();
    // Token novo: a escuta antiga sai e a nova começa já com o token certo.
    if (trocou) await pararEscuta(modeloId);
    escutar(modeloId);
    return publico(modeloId);
  }

  // Tira o token; os grupos e vínculos ficam guardados (sem uso até ligar de novo).
  function desligar({ modeloId }) {
    const b = bots()[modeloId];
    if (b) {
      for (const k of ['token', 'bot', 'botId']) delete b[k];
      gravar();
    }
    // A escuta vê que o token saiu e termina sozinha (o que chegar depois dele é descartado).
    const laco = lacos.get(modeloId);
    if (laco) {
      laco.parar = true;
      laco.controle.abort();
    }
    return publico(modeloId);
  }

  // Guarda o tópico visto (nunca troca um nome conhecido por "Tópico sem nome").
  // `icone`: o icon_custom_emoji_id que o Telegram mostrou (undefined = não veio, não mexe; '' = o ícone foi tirado).
  function aprenderTopico(g, id, nome, icone) {
    let t = g.topicos.find((x) => String(x.id) === String(id));
    if (!t) {
      t = { id, nome: nome || SEM_NOME, pasta: null, botao: null };
      g.topicos.push(t);
    } else if (nome && nome !== SEM_NOME) {
      t.nome = nome;
    }
    guardarIcone(t, icone);
  }

  // ---------- Ícones dos tópicos ----------
  // A lista de ícones que o Telegram permite ([{ id, emoji }]) fica em memória por 1 hora (é a mesma para todos os bots).
  const cacheIcones = { quando: 0, lista: [] };
  const emojiDoIcone = (id) => cacheIcones.lista.find((i) => i.id === String(id))?.emoji ?? '';
  async function lerIcones(b) {
    if (cacheIcones.lista.length && Date.now() - cacheIcones.quando < 60 * 60 * 1000) return cacheIcones.lista;
    const r = await chamar(b, 'getForumTopicIconStickers', {});
    const lista = (Array.isArray(r) ? r : []).filter((s) => s?.custom_emoji_id).map((s) => ({ id: String(s.custom_emoji_id), emoji: s.emoji ?? '' }));
    if (lista.length) {
      cacheIcones.lista = lista;
      cacheIcones.quando = Date.now();
    }
    return cacheIcones.lista;
  }
  async function iconesTopico({ modeloId }) {
    const b = bots()[modeloId];
    if (!b?.token) throw erro('Ligue o bot do VIP primeiro.');
    return { icones: await lerIcones(b) };
  }
  // undefined não mexe; vazio tira; id guarda { id, emoji } (o emoji vem da lista quando ela já foi lida).
  function guardarIcone(t, icone) {
    if (icone === undefined || icone === null) return;
    if (!icone) delete t.icone;
    else t.icone = { id: String(icone), emoji: emojiDoIcone(icone) };
  }
  // O ícone como a tela vê: o emoji que faltava é completado pela lista.
  const iconeVisto = (t) => (t.icone?.id ? { id: t.icone.id, emoji: t.icone.emoji || emojiDoIcone(t.icone.id) } : null);

  // Guarda um tópico que o app acabou de criar (ou ligar). Se a escuta já o aprendeu enquanto o app esperava o Telegram
  // (ele manda a mensagem "tópico criado" na mesma hora), atualiza essa entrada em vez de repetir o mesmo id.
  function registrarTopico(g, { id, nome, pasta = null, icone = null }) {
    const existente = g.topicos.find((t) => String(t.id) === String(id));
    if (!existente) {
      const t = { id, nome, pasta, botao: null };
      if (icone?.id) t.icone = { id: String(icone.id), emoji: icone.emoji ?? '' };
      g.topicos.push(t);
      return t;
    }
    if (nome) existente.nome = nome;
    if (pasta) existente.pasta = pasta;
    if (icone?.id) existente.icone = { id: String(icone.id), emoji: icone.emoji ?? '' };
    return existente;
  }

  // O tipo do tópico (oferta) vale para a pasta toda: tópico de um grupo que ainda não tem o tipo copia o dos outros grupos da pasta.
  function herdarTipos(g) {
    if (!g.modeloId || !g.pasta) return;
    const irmaos = gruposDaPasta(g.modeloId, g.pasta).filter((x) => x.g !== g);
    for (const t of g.topicos) {
      if (!t.pasta || t.tipo) continue;
      if (irmaos.some(({ g: o }) => o.topicos.some((x) => x.tipo === 'oferta' && x.pasta && mesmoNome(x.pasta, t.pasta)))) t.tipo = 'oferta';
    }
  }

  // O nome com que o tópico nasce no Telegram: o mesmo (com as mesmas letras) que ele já tem nos outros grupos da pasta.
  function nomeDoTopicoNosIrmaos(g, nomePasta) {
    for (const { g: o } of gruposDaPasta(g.modeloId, g.pasta).filter((x) => x.g !== g)) {
      const t = o.topicos.find((x) => x.pasta && mesmoNome(x.pasta, nomePasta) && x.nome && x.nome !== SEM_NOME);
      if (t) return t.nome;
    }
    return nomePasta;
  }

  // O ícone que o mesmo tópico já tem nos outros grupos da pasta (para o tópico novo nascer igual): { id, emoji } ou null.
  function iconeDosIrmaos(g, nomePasta) {
    if (!g.modeloId || !g.pasta) return null;
    for (const { g: o } of gruposDaPasta(g.modeloId, g.pasta).filter((x) => x.g !== g)) {
      const t = o.topicos.find((x) => x.pasta && mesmoNome(x.pasta, nomePasta) && x.icone?.id);
      if (t) return iconeVisto(t);
    }
    return null;
  }

  // Grupo comum que virou supergrupo (ao ligar Tópicos): o Telegram troca o id. Mantém modelo, pasta e tópicos.
  // Se o id novo já está na lista, junta os dois (fica um só; o antigo vale mais porque tem os ajustes do usuário).
  // Devolve o que ficou.
  function migrar(b, antigo, novo) {
    const porId = (id) => b.grupos.find((x) => String(x.id) === String(id)) ?? null;
    const g = porId(antigo);
    if (!g || String(antigo) === String(novo)) return g ?? porId(novo);
    const ja = porId(novo);
    if (!ja) {
      g.id = novo;
      return g;
    }
    const [fica, sobra] = g.modeloId || !ja.modeloId ? [g, ja] : [ja, g];
    for (const t of sobra.topicos) {
      if (!fica.topicos.some((x) => String(x.id) === String(t.id))) fica.topicos.push(t);
    }
    fica.id = novo;
    fica.titulo = ja.titulo || g.titulo;
    b.grupos = b.grupos.filter((x) => x !== sobra);
    return fica;
  }

  // Pergunta ao Telegram o que o bot é neste grupo (título, Tópicos ligados, administrador e Gerenciar tópicos).
  // Devolve 'saiu' se o bot não está mais lá. Erros do Telegram passam para quem chamou.
  async function conferirPermissoes(b, g) {
    const info = await chamar(b, 'getChat', { chat_id: g.id });
    if (info && typeof info === 'object') {
      if (info.title) g.titulo = info.title;
      g.forum = !!info.is_forum;
    }
    const m = await chamar(b, 'getChatMember', { chat_id: g.id, user_id: b.botId });
    if (['left', 'kicked'].includes(m.status)) return 'saiu';
    g.admin = m.status === 'administrator' || m.status === 'creator';
    g.podeTopicos = m.status === 'creator' || m.can_manage_topics === true;
    return 'ok';
  }

  const msgSemPermissao = (b) => `O bot não pode criar tópicos neste grupo. No Telegram: grupo › Administradores › ${b.bot ? `@${b.bot}` : 'o bot'} › ligue "Gerenciar tópicos".`;

  // Cria o tópico no Telegram. O "pode criar" guardado pode estar velho (o usuário ligou Tópicos ou deu a
  // permissão depois do último Procurar): reconsulta na hora e tenta mesmo assim; a mensagem só sai se o Telegram recusar.
  async function criarTopicoNoTelegram(b, g, nome, iconeId = '') {
    if (!g.podeTopicos) {
      try {
        await conferirPermissoes(b, g);
        gravar();
      } catch (e) {
        if (erroDeRedeOuTelegram(e)) throw e;
      }
    }
    try {
      try {
        return await chamar(b, 'createForumTopic', { chat_id: g.id, name: nome, ...(iconeId ? { icon_custom_emoji_id: String(iconeId) } : {}) });
      } catch (e) {
        // O Telegram recusou só o ícone (ex.: um ícone que ele não aceita mais): cria o tópico sem ele, melhor que não criar.
        if (!iconeId || !/emoji|icon/i.test(e?.original ?? '')) throw e;
        return await chamar(b, 'createForumTopic', { chat_id: g.id, name: nome });
      }
    } catch (e) {
      if (erroDeRedeOuTelegram(e) || g.podeTopicos) throw e;
      throw erro(msgSemPermissao(b));
    }
  }

  // Liga o grupo à modelo do bot, com a pasta e a região sugeridas pelo título. Dois grupos da mesma modelo com o
  // mesmo nome de pasta são de propósito (ex.: VIP BR e VIP GRINGO usam as mesmas mídias): não se troca o nome.
  // Devolve true se o grupo ficou com pasta.
  async function ligarAuto(modeloId, g) {
    g.modeloId = modeloId;
    g.regiao ??= sugerirRegiao(g.titulo);
    g.plano ??= sugerirPlano(g.titulo);
    try {
      g.pasta = await entregaveis.garantirPasta(modeloId, '', pastaSugerida(g.titulo, nomeDaModelo(modeloId)));
    } catch {
      // Nome que o Windows não aceita: o grupo fica da modelo, sem pasta (a engrenagem resolve).
      return false;
    }
    // Só pastas no disco (a tela mostra "faltam N tópicos" e ele cria com um toque); o Telegram não é tocado.
    await garantirPastasDoPadrao(g);
    await criarPastasDe(g).catch(() => {});
    return true;
  }

  // Estrutura padrão (bot-vip.json › padrao): { <nome da pasta>: [nomes de tópicos] }. Só é gravada ao tocar em
  // "Usar como estrutura padrão"; vale para qualquer modelo cujo grupo seja ligado a uma pasta com esse nome.
  const padraoDaPasta = (nomePasta) => {
    const chave = Object.keys(config.padrao ?? {}).find((k) => mesmoNome(k, nomePasta));
    return chave ? config.padrao[chave] : [];
  };

  // Pasta de tópico dentro da pasta do grupo: reaproveita a que já existe com o mesmo nome (sem diferenciar caixa,
  // acento nem emoji) e só cria se não houver. Devolve o nome que ficou no disco.
  async function garantirPastaDeTopico(modeloId, pastaGrupo, nome) {
    const { pastas } = await entregaveis.listar(modeloId, pastaGrupo);
    const achada = pastas.find((p) => mesmoTopico(p.nome, nome));
    return achada ? achada.nome : entregaveis.garantirPasta(modeloId, pastaGrupo, nomeSeguro(String(nome ?? '').normalize('NFKC'), 'Tópico'));
  }

  // As pastas de tópico da estrutura padrão entram na pasta do grupo (só no disco, sem falar com o Telegram).
  async function garantirPastasDoPadrao(g) {
    if (!g.modeloId || !g.pasta) return;
    for (const nome of padraoDaPasta(g.pasta)) {
      try {
        await garantirPastaDeTopico(g.modeloId, g.pasta, nome);
      } catch {
        // Nome que o Windows não aceita: fica de fora.
      }
    }
  }

  // Deixa o grupo igual à pasta dele: liga os tópicos que já existem com o mesmo nome de uma pasta de tópico e cria no
  // Telegram só os que faltam (as pastas do padrão entram na conta). Nunca apaga nem renomeia nada. Um tópico que
  // falha vira aviso e não impede os outros. tentarSempre: tenta criar mesmo se o app acha que o grupo não tem Tópicos.
  async function sincronizarGrupo(b, g, { tentarSempre = false } = {}) {
    const resultado = { criados: [], avisos: [] };
    const modeloId = g.modeloId;
    if (!modeloId || !g.pasta) return resultado;
    await garantirPastasDoPadrao(g);
    await criarPastasDe(g).catch(() => {});
    let pastas = [];
    try {
      pastas = (await entregaveis.listar(modeloId, g.pasta)).pastas;
    } catch (e) {
      resultado.avisos.push(`${g.titulo}: ${e.message}`);
    }
    for (const p of pastas) {
      if (g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.nome))) continue;
      if (pastaExcluida(g, p.nome)) continue;
      if (!b.token) {
        resultado.avisos.push(`${g.titulo}: ligue o bot do VIP para criar o tópico ${p.nome}.`);
        continue;
      }
      if (!g.forum && !tentarSempre) {
        resultado.avisos.push(`${g.titulo}: ligue os Tópicos no grupo para criar ${p.nome}.`);
        continue;
      }
      try {
        const nomeNoTelegram = nomeDoTopicoNosIrmaos(g, p.nome);
        const icone = iconeDosIrmaos(g, p.nome);
        const r = await criarTopicoNoTelegram(b, g, nomeNoTelegram, icone?.id);
        registrarTopico(g, { id: r.message_thread_id, nome: nomeNoTelegram, pasta: p.nome, icone });
        resultado.criados.push({ grupoId: g.id, titulo: g.titulo, nome: p.nome });
      } catch (e) {
        resultado.avisos.push(`${g.titulo}: ${p.nome}: ${e.message}`);
      }
    }
    herdarTipos(g);
    return resultado;
  }

  // ---------- Escuta (getUpdates) ----------
  // Uma rodada de getUpdates por vez em cada bot (fila por modelo): o laço de escuta e o Procurar passam por aqui.
  const filas = new Map();
  const lacos = new Map();
  function rodada(modeloId, { timeout, sinal } = {}) {
    const minha = (filas.get(modeloId) ?? Promise.resolve()).then(() => lerAtualizacoes(modeloId, timeout, sinal));
    filas.set(modeloId, minha.catch(() => {}));
    return minha;
  }

  async function lerAtualizacoes(modeloId, timeout, sinal) {
    const b = botDe(modeloId);
    const token = b.token;
    const lista = await chamar(b, 'getUpdates', { offset: b.offset, timeout, allowed_updates: ATUALIZACOES_VIP }, { sinal, prazo: (timeout + 15) * 1000 });
    // Desligou ou trocou o bot enquanto esperava: o que chegou era de outro bot.
    if (b.token !== token) return 0;
    let conversasMudaram = false;
    for (const u of lista) {
      b.offset = Math.max(b.offset, u.update_id + 1);
      try {
        if (tratarPrivada(modeloId, u)) conversasMudaram = true;
        else tratarGrupo(b, u);
      } catch (e) {
        console.error('VIP:', e);
      }
    }
    if (lista.length) gravar();
    if (conversasMudaram) gravarConversas();
    return lista.length;
  }

  // Liga a escuta contínua do bot da modelo (long polling) enquanto o app está aberto.
  function escutar(modeloId) {
    const b = bots()[modeloId];
    if (!b?.token || lacos.has(modeloId) || usaBotPrincipal(b)) return;
    const token = b.token;
    const laco = { parar: false, controle: new AbortController(), rodada: null, fim: null };
    lacos.set(modeloId, laco);
    laco.fim = (async () => {
      while (!laco.parar && bots()[modeloId]?.token === token) {
        // O Procurar interrompe só a espera desta rodada (a rodada dele roda logo depois, na mesma fila).
        const minha = new AbortController();
        laco.rodada = minha;
        try {
          const n = await rodada(modeloId, { timeout: espera, sinal: AbortSignal.any([laco.controle.signal, minha.signal]) });
          if (!n) await dormir(pausa, laco.controle.signal);
        } catch (e) {
          if (laco.parar) break;
          // Interrompida pelo Procurar: segue para a próxima rodada, sem esperar.
          if (minha.signal.aborted) continue;
          // Token apagado ou trocado no BotFather: para de tentar.
          if (e.codigo === 401 || e.codigo === 404) break;
          // Com webhook não há como fazer long polling; aguarda a tela oferecer a troca explicitamente.
          if (conflitoWebhook(e)) break;
          await dormir(5000, laco.controle.signal);
        } finally {
          laco.rodada = null;
        }
      }
      if (lacos.get(modeloId) === laco) lacos.delete(modeloId);
    })();
  }

  // Para a escuta de uma modelo (ou de todas) e espera ela terminar.
  async function pararEscuta(modeloId) {
    const alvos = (modeloId ? [lacos.get(modeloId)] : [...lacos.values()]).filter(Boolean);
    for (const l of alvos) {
      l.parar = true;
      l.controle.abort();
    }
    await Promise.all(alvos.map((l) => l.fim));
    if (modeloId) lacos.delete(modeloId);
  }

  // Liga a escuta de todos os bots já cadastrados (chamado quando o app abre).
  function iniciar() {
    for (const [id, b] of Object.entries(bots())) if (b.token) escutar(id);
  }

  // Guarda o grupo e o tópico que a atualização mostra (my_chat_member e mensagens de grupo).
  function tratarGrupo(b, u) {
    const porId = (id) => b.grupos.find((x) => String(x.id) === String(id)) ?? null;
    const msg = u.message;
    const chat = u.my_chat_member?.chat ?? msg?.chat;
    if (!chat || !['supergroup', 'group'].includes(chat.type)) return;
    if (msg?.migrate_to_chat_id) {
      migrar(b, chat.id, msg.migrate_to_chat_id);
      return;
    }
    if (msg?.migrate_from_chat_id) migrar(b, msg.migrate_from_chat_id, chat.id);
    let g = porId(chat.id);
    if (!g) {
      g = { id: chat.id, titulo: chat.title ?? String(chat.id), forum: false, admin: false, podeTopicos: false, membros: null, modeloId: null, pasta: null, topicos: [] };
      b.grupos.push(g);
    } else if (chat.title) {
      g.titulo = chat.title;
    }
    if (!msg) return;
    const fio = msg.message_thread_id;
    // Mensagem atrasada de um tópico que ele excluiu: não faz o tópico voltar.
    if ((g.topicosExcluidos ?? []).some((x) => String(x) === String(fio ?? (msg.forum_topic_created ? msg.message_id : '')))) return;
    if (msg.forum_topic_created) {
      aprenderTopico(g, fio ?? msg.message_id, msg.forum_topic_created.name, msg.forum_topic_created.icon_custom_emoji_id);
    } else if (msg.forum_topic_edited) {
      const e = msg.forum_topic_edited;
      // Troca só de ícone vem sem nome; icon_custom_emoji_id vazio quer dizer que o ícone saiu.
      if (fio && (e.name || 'icon_custom_emoji_id' in e)) aprenderTopico(g, fio, e.name, e.icon_custom_emoji_id);
    } else if (msg.is_topic_message && fio) {
      // A criação citada pode ser antiga (o ícone pode ter mudado depois): só vale para um tópico que o app ainda não conhecia.
      const conhecido = g.topicos.some((x) => String(x.id) === String(fio));
      const criacao = msg.reply_to_message?.forum_topic_created;
      aprenderTopico(g, fio, criacao?.name, conhecido ? undefined : criacao?.icon_custom_emoji_id);
    }
  }

  async function procurar({ modeloId }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const b = botDe(modeloId);
    if (usaBotPrincipal(b)) throw erro('Esse bot também está conectado em Ajustes › Telegram. Para o VIP funcionar sem conflito, configure um bot VIP separado.', 409);
    // Sem getUpdates próprio ao mesmo tempo da escuta: interrompe a espera da rodada atual e roda uma rodada curta na mesma fila.
    lacos.get(modeloId)?.rodada?.abort();
    try {
      await rodada(modeloId, { timeout: 0 });
    } catch (e) {
      if (conflitoWebhook(e)) throw erro('Webhook ativo: o Telegram está enviando as atualizações deste bot para outro serviço. O app só consegue buscar os grupos depois de desligar esse webhook.', 409);
      throw e;
    }
    // Confere em cada grupo se o bot ainda está lá e o que ele pode fazer.
    const fora = new Set();
    for (const g0 of [...b.grupos]) {
      let g = g0;
      let saiu = false;
      for (let volta = 0; volta < 2; volta++) {
        try {
          if (await conferirPermissoes(b, g) === 'saiu') {
            fora.add(g);
            saiu = true;
          }
          break;
        } catch (e) {
          // Sem internet ou Telegram fora do ar: para aqui sem tirar nenhum grupo.
          if (erroDeRedeOuTelegram(e)) throw e;
          // Virou supergrupo: troca o id e confere de novo com o id novo, sem tirar o grupo.
          const novo = e?.parametros?.migrate_to_chat_id;
          if (novo && volta === 0) {
            g = migrar(b, g.id, novo);
            continue;
          }
          fora.add(g);
          saiu = true;
          break;
        }
      }
      if (saiu) continue;
      try {
        const n = await chamar(b, 'getChatMemberCount', { chat_id: g.id });
        if (typeof n === 'number') g.membros = n;
      } catch (e) {
        if (erroDeRedeOuTelegram(e)) throw e;
      }
    }
    b.grupos = b.grupos.filter((g) => !fora.has(g));
    // Plano sugerido pelo título só onde ainda não existe (um plano apagado de propósito fica "" e não volta).
    for (const g of b.grupos) g.plano ??= sugerirPlano(g.titulo);
    // Grupo é sempre da modelo do bot: o que chegou sem modelo é ligado sozinho, com pasta sugerida.
    // O Procurar só lê (e guarda as pastas no disco): NUNCA cria tópico no Telegram. Quem cria é um toque dele na tela.
    const novos = [];
    for (const g of b.grupos) {
      if (!g.modeloId && await ligarAuto(modeloId, g)) novos.push(g);
    }
    // Grupos já ligados: tópicos novos ganham a pasta.
    for (const g of b.grupos) {
      if (g.modeloId && g.pasta && !novos.includes(g)) await criarPastasDe(g).catch(() => {});
    }
    // A lista de ícones já fica pronta (para mostrar o emoji dos ícones que a escuta aprendeu); sem ela nada quebra.
    await lerIcones(b).catch(() => {});
    gravar();
    return publico(modeloId);
  }

  // Muda um bot VIP com webhook para a escuta local. Só é chamado depois da confirmação na tela;
  // deleteWebhook mantém as atualizações pendentes no Telegram.
  async function desativarWebhook({ modeloId }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const b = botDe(modeloId);
    if (!b.token) throw erro('Configure o bot VIP primeiro.');
    if (usaBotPrincipal(b)) throw erro('Esse é o bot principal de Ajustes › Telegram. Não vou desligar o webhook dele; configure outro bot para o VIP.', 409);
    await pararEscuta(modeloId);
    try {
      const info = await chamar(b, 'getWebhookInfo', {});
      if (info?.url) await chamar(b, 'deleteWebhook', { drop_pending_updates: false });
      return await procurar({ modeloId });
    } finally {
      escutar(modeloId);
    }
  }

  // Plano do grupo ("Semanal", "Vitalício"...; vazio limpa). Só guarda no app.
  function definirPlano({ grupoId, plano }) {
    const { g, modeloId } = exigirGrupo(grupoId);
    g.plano = validarPlano(plano);
    gravar();
    return publico(modeloId);
  }

  // Muda só o nome guardado no app. Não mexe no Telegram nem na pasta.
  function nomearTopico({ grupoId, topicoId, nome }) {
    const { g, modeloId } = exigirGrupo(grupoId);
    const t = g.topicos.find((x) => String(x.id) === String(topicoId));
    if (!t) throw erro('Tópico não encontrado.', 404);
    const limpo = String(nome ?? '').trim().slice(0, 100);
    if (!limpo) throw erro('Escreva o nome do tópico.');
    t.nome = limpo;
    gravar();
    return publico(modeloId);
  }

  // O Telegram diz que o tópico já não existe (apagado à mão): para o app, é o mesmo que excluído.
  const topicoInexistente = (e) => e?.tipo === 'topico-nao-encontrado' || /TOPIC_ID_INVALID|TOPIC_DELETED|thread not found|topic.*(not found|does not exist|invalid)/i.test(e?.original ?? '');

  // "Excluir tópico": o ÚNICO jeito de o bot apagar algo, e só quando ele pede e confirma. Vale só para ESTE grupo (deleteForumTopic apaga
  // o tópico e todas as mensagens dele no Telegram). No app: o tópico sai da lista, os registros de envio dele neste grupo são tirados e a pasta
  // vira "excluída aqui" (g.excluidos), para nada recriar o tópico sozinho. A pasta em Entregáveis, os arquivos e os outros grupos ficam como estão.
  // `topico` = a pasta do tópico (ou `topicoId`).
  async function excluirTopico({ grupoId, topico, topicoId }) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    const nome = String(topico ?? '').trim();
    const t = topicoId !== undefined && topicoId !== null && topicoId !== ''
      ? g.topicos.find((x) => String(x.id) === String(topicoId))
      : g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, nome));
    if (!t) throw erro('Tópico não encontrado neste grupo.', 404);
    if (String(t.id) === '1') throw erro('O tópico Geral não pode ser excluído.');
    if (trabalhos.get(String(g.id))?.situacao === 'enviando') throw erro('Este grupo está recebendo mídias agora. Toque em Parar antes.', 409);
    try {
      await chamar(b, 'deleteForumTopic', { chat_id: g.id, message_thread_id: t.id });
    } catch (e) {
      if (!topicoInexistente(e)) {
        if (!erroDeRedeOuTelegram(e) && (!g.podeTopicos || /not enough rights|rights|admin|CHAT_ADMIN_REQUIRED/i.test(e?.original ?? ''))) {
          throw erro('O bot não pode excluir tópicos neste grupo. Dê a ele Gerenciar tópicos (e Apagar mensagens).');
        }
        throw e;
      }
    }
    const pasta = t.pasta;
    g.topicos = g.topicos.filter((x) => x !== t);
    (g.topicosExcluidos ??= []).push(String(t.id));
    if (pasta) {
      if (!pastaExcluida(g, pasta)) (g.excluidos ??= []).push(pasta);
      // Os registros de envio daquele tópico neste grupo saem (se ele recriar, as mídias contam como não enviadas).
      try {
        await entregaveis.tirarEnviosDoTopico(g.modeloId, `${g.pasta}/${pasta}`, g.id, t.id);
      } catch {
        // Pasta apagada ou renomeada fora do app: não há o que limpar.
      }
    }
    gravar();
    return { excluido: { id: t.id, nome: t.nome, pasta: pasta ?? null }, ...publico(modeloId) };
  }

  // Cria (ou só liga, se já existe) a pasta de cada tópico sem pasta.
  async function criarPastasDe(g) {
    if (!g.modeloId || !g.pasta) return;
    for (const t of g.topicos) {
      if (t.pasta || t.nome === SEM_NOME) continue;
      try {
        t.pasta = await garantirPastaDeTopico(g.modeloId, g.pasta, t.nome);
      } catch {
        // Nome que o Windows não aceita: o tópico fica sem pasta.
      }
    }
    herdarTipos(g);
  }

  // O grupo é sempre da modelo do bot. Aqui se troca a região (BR/Gringo) e/ou o nome da pasta em Entregáveis. Vários
  // grupos podem usar a mesma pasta. Só trocar a região não fala com o Telegram. Ao ligar a uma pasta nova, o app
  // liga os tópicos que já existem no grupo com o mesmo nome das pastas e cria só os que faltam.
  async function ligarGrupo({ grupoId, pasta, regiao, plano }, { excluidos = null } = {}) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    if (regiao !== undefined && regiao !== null && !['br', 'gringo'].includes(regiao)) throw erro('A região é BR ou Gringo.');
    const novoPlano = plano === undefined || plano === null ? null : validarPlano(plano);
    const pedida = String(pasta ?? '').trim();
    if (!pedida && !regiao && novoPlano === null) throw erro('Escreva o nome da pasta.');
    if (regiao) g.regiao = regiao;
    if (novoPlano !== null) g.plano = novoPlano;
    if (!pedida) {
      gravar();
      return publico(modeloId);
    }
    const nome = await entregaveis.garantirPasta(modeloId, '', pedida);
    // Mudou de pasta: as pastas dos tópicos são refeitas dentro da nova.
    const mudou = g.modeloId !== modeloId || !mesmoNome(g.pasta, nome);
    if (mudou) for (const t of g.topicos) t.pasta = null;
    // Outra pasta: as exclusões eram da pasta de antes (no "Clonar grupo" vêm as do grupo de origem).
    if (mudou) {
      if (excluidos?.length) g.excluidos = [...excluidos];
      else delete g.excluidos;
    }
    g.modeloId = modeloId;
    g.pasta = nome;
    g.regiao ??= sugerirRegiao(g.titulo);
    g.plano ??= sugerirPlano(g.titulo);
    await criarPastasDe(g);
    const sincronizado = mudou ? await sincronizarGrupo(b, g) : null;
    gravar();
    return { ...publico(modeloId), ...(sincronizado?.avisos.length ? { avisos: sincronizado.avisos } : {}) };
  }

  // Liga (se já existe no grupo, mesmo com outra caixa, acento ou emoji) ou cria o tópico de nome `nome` num grupo.
  // Devolve { id, nome, criado } ou lança o erro do Telegram.
  async function garantirTopico(b, g, nome, icone = null) {
    const existente = g.topicos.find((t) => (t.pasta && mesmoNome(t.pasta, nome)) || mesmoTopico(t.nome, nome));
    if (existente) {
      existente.pasta ??= await garantirPastaDeTopico(g.modeloId, g.pasta, nome);
      herdarTipos(g);
      return { id: existente.id, nome: existente.nome, pasta: existente.pasta, criado: false };
    }
    // Sem ícone escolhido, o tópico nasce com o que os irmãos já têm.
    const iconeFinal = icone ?? iconeDosIrmaos(g, nome);
    const r = await criarTopicoNoTelegram(b, g, nome, iconeFinal?.id);
    const t = registrarTopico(g, { id: r.message_thread_id, nome, icone: iconeFinal });
    t.pasta = t.pasta ?? await garantirPastaDeTopico(g.modeloId, g.pasta, nome).catch(() => null);
    reativarPasta(g, t.pasta, nome);
    herdarTipos(g);
    return { id: t.id, nome: t.nome, pasta: t.pasta, criado: true };
  }

  // "+ Novo tópico": cria o tópico em TODOS os grupos da pasta (por grupoId, ou por modeloId + pasta). Quem falha vira aviso;
  // se falhar em todos, o erro do Telegram sobe.
  async function criarTopico({ grupoId, modeloId: modeloDaPasta, pasta, nome, tipo, icone }) {
    const limpo = String(nome ?? '').trim();
    if (!limpo || limpo.length > 100) throw erro('O nome do tópico precisa ter de 1 a 100 letras.');
    const iconeId = String(icone ?? '').trim();
    if (tipo !== undefined && tipo !== null && !TIPOS_TOPICO.includes(tipo)) throw erro('O tipo do tópico é Mídias ou Mensagem com botão.');
    let modeloId = modeloDaPasta;
    let alvos;
    let clicado = null;
    if (grupoId !== undefined && grupoId !== null && grupoId !== '') {
      const achado = exigirGrupo(grupoId);
      modeloId = achado.modeloId;
      clicado = achado.g;
      alvos = achado.g.modeloId && achado.g.pasta ? gruposDaPasta(achado.g.modeloId, achado.g.pasta) : [{ b: achado.b, g: achado.g }];
    } else {
      alvos = gruposDaPasta(modeloId, pasta ?? '');
      if (!alvos.length) throw erro('Pasta não encontrada.', 404);
    }
    const feitos = [];
    const avisos = [];
    let primeiroErro = null;
    // O emoji do ícone escolhido vem da lista (se a lista não puder ser lida agora, o tópico nasce igual e o emoji se completa depois).
    if (iconeId) await lerIcones(alvos.find(({ b }) => b.token)?.b ?? alvos[0].b).catch(() => {});
    const iconeEscolhido = iconeId ? { id: iconeId, emoji: emojiDoIcone(iconeId) } : null;
    for (const { b, g } of alvos) {
      // Excluído neste grupo: só volta se ele pediu o tópico por este grupo; nos outros, avisa e não recria.
      if (pastaExcluida(g, limpo) && g !== clicado) {
        avisos.push(`${g.titulo}: o tópico foi excluído deste grupo e não foi criado de novo.`);
        continue;
      }
      try {
        const feito = await garantirTopico(b, g, limpo, iconeEscolhido);
        feitos.push({ g, ...feito });
        if (tipo === 'oferta') g.topicos.find((x) => String(x.id) === String(feito.id)).tipo = 'oferta';
      } catch (e) {
        primeiroErro ??= e;
        avisos.push(`${g.titulo}: ${e.message}`);
      }
    }
    if (!feitos.length) throw primeiroErro ?? erro(avisos.join(' · ') || 'Não criei nenhum tópico.');
    gravar();
    const t = feitos.find((x) => x.g === clicado) ?? feitos[0];
    return { topico: { id: t.id, nome: t.nome, pasta: t.pasta }, criados: feitos.filter((x) => x.criado).length, ...(avisos.length ? { avisos } : {}), ...publico(modeloId) };
  }

  // Chamado pela rota de Entregáveis depois de criar uma pasta. Nunca lança: a pasta fica de qualquer jeito.
  // Pasta nova dentro da pasta dos grupos cria o tópico em todos eles (ou só liga o que já existe).
  async function aoCriarPasta(modeloId, caminho, nome) {
    try {
      const achados = gruposDaPasta(modeloId, caminho);
      if (!achados.length) return {};
      const topicos = [];
      const avisos = [];
      let mexeu = false;
      for (const { b, g } of achados) {
        if (g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, nome))) continue;
        if (pastaExcluida(g, nome)) {
          avisos.push(`${g.titulo}: o tópico foi excluído deste grupo (use Novo tópico para criar de novo).`);
          continue;
        }
        // Tópico conhecido sem pasta e com o mesmo nome: só liga, sem criar outro no Telegram.
        const conhecido = g.topicos.find((t) => !t.pasta && mesmoTopico(t.nome, nome));
        if (conhecido) {
          conhecido.pasta = nome;
          mexeu = true;
          topicos.push({ grupoId: g.id, id: conhecido.id, nome: conhecido.nome });
          continue;
        }
        if (!b.token) {
          avisos.push(`${g.titulo}: ligue o bot do VIP primeiro.`);
          continue;
        }
        try {
          const nomeNoTelegram = nomeDoTopicoNosIrmaos(g, nome);
          const icone = iconeDosIrmaos(g, nome);
          const r = await criarTopicoNoTelegram(b, g, nomeNoTelegram, icone?.id);
          registrarTopico(g, { id: r.message_thread_id, nome: nomeNoTelegram, pasta: nome, icone });
          mexeu = true;
          topicos.push({ grupoId: g.id, id: r.message_thread_id, nome: nomeNoTelegram });
        } catch (e) {
          avisos.push(`${g.titulo}: ${e.message}`);
        }
      }
      for (const { g } of achados) herdarTipos(g);
      if (mexeu) gravar();
      return {
        ...(topicos.length ? { topico: { id: topicos[0].id, nome: topicos[0].nome }, topicos } : {}),
        ...(avisos.length ? { aviso: `A pasta foi criada, mas o tópico não: ${avisos.join(' · ')}` } : {}),
      };
    } catch (e) {
      return { aviso: `A pasta foi criada, mas o tópico não: ${e.message}` };
    }
  }

  // Só ajusta o vínculo no app (em todos os grupos da pasta); o Telegram não é tocado.
  function aoRenomearPasta(modeloId, caminho, nomeNovo) {
    const partes = String(caminho ?? '').split('/');
    if (partes.length > 2) return;
    const achados = gruposDaPasta(modeloId, partes[0]);
    if (!achados.length) return;
    for (const { g } of achados) {
      if (partes.length === 1) {
        g.pasta = nomeNovo;
      } else {
        const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, partes[1]));
        if (t) t.pasta = nomeNovo;
        // Tópico excluído neste grupo: a marca acompanha o novo nome da pasta.
        else if (g.excluidos) g.excluidos = g.excluidos.map((x) => (mesmoNome(x, partes[1]) ? nomeNovo : x));
      }
    }
    gravar();
  }

  // "Criar no Telegram" num grupo só: cria UM tópico (o que existe no conteúdo e falta neste grupo), com o mesmo nome e ícone dos irmãos.
  // `topico` é a pasta do tópico ("Fotinhas"). Se já existe neste grupo, não faz nada.
  async function criarTopicoNoGrupo({ grupoId, topico }) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    if (!g.modeloId || !g.pasta) throw erro('Ligue o grupo a um conteúdo primeiro.');
    const nome = String(topico ?? '').trim();
    if (!nome) throw erro('Escolha o tópico.');
    if (g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, nome))) return publico(modeloId);
    const solto = g.topicos.find((t) => !t.pasta && mesmoTopico(t.nome, nome));
    if (solto) {
      solto.pasta = nome;
      reativarPasta(g, nome);
      gravar();
      return publico(modeloId);
    }
    const nomeNoTelegram = nomeDoTopicoNosIrmaos(g, nome);
    const icone = iconeDosIrmaos(g, nome);
    const r = await criarTopicoNoTelegram(b, g, nomeNoTelegram, icone?.id);
    registrarTopico(g, { id: r.message_thread_id, nome: nomeNoTelegram, pasta: nome, icone });
    reativarPasta(g, nome);
    herdarTipos(g);
    gravar();
    return { topico: { id: r.message_thread_id, nome: nomeNoTelegram }, ...publico(modeloId) };
  }

  // Troca o ícone de UM tópico em UM grupo (editForumTopic só com o ícone, o nome não muda). Cada grupo é independente: o ícone dos outros
  // grupos não muda. `topico` é a pasta do tópico ("Fotinhas"). `icone` vazio tira o ícone.
  async function definirIconeTopico({ grupoId, topico, icone }) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, String(topico ?? '').trim()));
    if (!t) throw erro('Tópico não encontrado neste grupo.', 404);
    const id = String(icone ?? '').trim();
    if (id) await lerIcones(b).catch(() => {});
    const emoji = id ? emojiDoIcone(id) : '';
    try {
      // Só o ícone: mandar o nome renomearia o tópico.
      await chamar(b, 'editForumTopic', { chat_id: g.id, message_thread_id: t.id, icon_custom_emoji_id: id });
    } catch (e) {
      // Já estava com esse ícone: está certo.
      if (!/not modified/i.test(e?.original ?? '')) {
        const semPermissao = !erroDeRedeOuTelegram(e) && (!g.podeTopicos || /not enough rights|rights|admin/i.test(e?.original ?? ''));
        throw semPermissao ? erro(msgSemPermissao(b).replace('criar tópicos', 'mudar o ícone dos tópicos')) : e;
      }
    }
    guardarIcone(t, id);
    if (id) t.icone.emoji = emoji;
    gravar();
    return publico(modeloId);
  }

  // ---------- Nome do tópico (só no grupo aberto) ----------
  // Troca o nome no Telegram (editForumTopic com `name`) no alvo ({ b, g, t }) e guarda t.nome. A pasta não muda.
  // "not modified" (já estava com esse nome) conta como feito.
  async function renomearEm(alvos, nome) {
    const avisos = [];
    let feitos = 0;
    let primeiroErro = null;
    for (const { b, g, t } of alvos) {
      try {
        await chamar(b, 'editForumTopic', { chat_id: g.id, message_thread_id: t.id, name: nome });
      } catch (e) {
        // O Telegram diz "TOPIC_NOT_MODIFIED" (com sublinhado) quando o nome já era esse.
        if (e?.tipo !== 'nao-modificado' && !/not[ _]modified/i.test(e?.original ?? '')) {
          const semPermissao = !erroDeRedeOuTelegram(e) && (!g.podeTopicos || /not enough rights|rights|admin/i.test(e?.original ?? ''));
          const falha = semPermissao ? erro(msgSemPermissao(b).replace('criar tópicos', 'renomear tópicos')) : e;
          primeiroErro ??= falha;
          avisos.push(`${g.titulo}: ${falha.message}`);
          continue;
        }
      }
      t.nome = nome;
      feitos++;
    }
    return { feitos, avisos, primeiroErro };
  }

  // Renomeia UM tópico em UM grupo (`topico` = a pasta do tópico, "Fotinhas"). Cada grupo é independente: os outros grupos não mudam.
  async function renomearTopico({ grupoId, topico, nome }) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, String(topico ?? '').trim()));
    if (!t) throw erro('Tópico não encontrado neste grupo.', 404);
    const limpo = String(nome ?? '').trim();
    if (!limpo || limpo.length > 128) throw erro('O nome do tópico precisa ter de 1 a 128 letras.');
    const { feitos, primeiroErro } = await renomearEm([{ b, g, t }], limpo);
    if (!feitos) throw primeiroErro;
    gravar();
    return { renomeados: feitos, ...publico(modeloId) };
  }

  // "Usar a estrutura desta modelo como padrão": guarda, para cada pasta ligada a grupos dela, os nomes das pastas de tópico.
  async function definirPadrao({ modeloId }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const nomes = [];
    for (const { g } of gruposDaModelo(modeloId)) if (g.pasta && !nomes.some((n) => mesmoNome(n, g.pasta))) nomes.push(g.pasta);
    if (!nomes.length) throw erro('Ligue os grupos desta modelo a uma pasta primeiro.');
    const padrao = {};
    for (const nome of nomes) {
      try {
        padrao[nome] = (await entregaveis.listar(modeloId, nome)).pastas.map((p) => p.nome);
      } catch {
        // Pasta apagada fora do app: fica de fora.
      }
    }
    config.padrao = padrao;
    gravar();
    return { ...publico(modeloId) };
  }

  // Os grupos da pasta que têm este tópico (a pasta de tópico, "VIP/Fotinhas"): [{ b, g, t }]. Vazio se não for tópico.
  function acharDestinos(modeloId, caminho) {
    const partes = String(caminho ?? '').split('/');
    if (partes.length !== 2) return [];
    return gruposDaPasta(modeloId, partes[0])
      .map(({ b, g }) => ({ b, g, t: g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, partes[1])) }))
      .filter((x) => x.t);
  }

  // Botões lembrados por pasta, tópico e região (config.botoesLembrados). Sem nada guardado: os que o tópico guardava
  // no formato antigo (botoes/botao) e, por fim, o botão padrão com o link do bot de vendas da modelo.
  const chaveBotoes = (pasta, topico) => `${normalizar(pasta)}/${normalizar(topico)}`;
  function botoesLembrados(modeloId, caminho, alvos) {
    const [pasta, topico] = String(caminho).split('/');
    const guardados = config.botoesLembrados?.[modeloId]?.[chaveBotoes(pasta, topico)] ?? {};
    const padrao = () => [{ texto: 'Quero 🔥', link: linkDoBot(modeloId), padrao: true }];
    const saida = {};
    for (const regiao of REGIOES) {
      const antigo = alvos.filter((x) => regiaoDe(x.g) === regiao).map((x) => (x.t.botoes?.length ? x.t.botoes : x.t.botao ? [x.t.botao] : [])).find((l) => l.length);
      const lista = guardados[regiao]?.length ? guardados[regiao] : antigo?.length ? antigo : padrao();
      saida[regiao] = comLinksAtuais(modeloId, lista);
    }
    return saida;
  }

  // Para onde vai o que está na pasta do tópico: os grupos (com a região de cada um) e os botões lembrados por região.
  function destinoDaPasta(modeloId, caminho) {
    const alvos = acharDestinos(modeloId, caminho);
    if (!alvos.length) return null;
    return {
      pasta: String(caminho),
      topico: alvos[0].t.pasta,
      destinos: alvos.map(({ g, t }) => ({ grupo: grupoVisto(g), topico: { id: t.id, nome: t.nome }, oferta: situacaoOferta(t) })),
      botoes: botoesLembrados(modeloId, caminho, alvos),
      tipo: tipoDe(alvos),
      oferta: estadoOferta(modeloId, alvos),
      rascunho: rascunhoDaOferta(modeloId, caminho),
    };
  }

  // A oferta neste tópico de um grupo: 'publicada' (pelo app, com messageId), 'manual' (ele postou à mão e marcou) ou null.
  const situacaoOferta = (t) => (t?.oferta?.messageId ? 'publicada' : t?.oferta?.manual ? 'manual' : null);

  // ---------- Rascunho da oferta ----------
  // O texto, os botões e a mídia da oferta ficam guardados por tópico (config.rascunhosOferta, como os botões lembrados) mesmo antes
  // de publicar. Não fala com o Telegram. Aceita campo meio preenchido (botão sem link): só a publicação confere.
  const rascunhoDaOferta = (modeloId, caminho) => {
    const [pasta, topico] = String(caminho).split('/');
    const r = config.rascunhosOferta?.[modeloId]?.[chaveBotoes(pasta, topico)];
    if (!r) return null;
    return {
      br: { html: r.br?.html ?? '', botoes: comLinksAtuais(modeloId, r.br?.botoes) },
      gringo: { html: r.gringo?.html ?? '', botoes: comLinksAtuais(modeloId, r.gringo?.botoes) },
      midia: r.midia ?? null, atualizadoEm: r.atualizadoEm ?? null,
    };
  };
  const rascunhoTemAlgo = (r) => !!r && (!!r.midia || REGIOES.some((x) => textoVisivel(r[x]?.html).trim()));

  function salvarRascunhoOferta({ modeloId, pasta, textos = {}, arquivo = null }) {
    const alvos = acharDestinos(modeloId, pasta);
    if (!alvos.length) throw erro('Tópico não encontrado.', 404);
    const [pastaGrupo, pastaTopico] = String(pasta).split('/');
    const guardar = (t) => ({
      html: limparHtmlTelegram(t?.html),
      botoes: (Array.isArray(t?.botoes) ? t.botoes : []).slice(0, MAX_BOTOES).map((x) => ({
        texto: String(x?.texto ?? '').trim().slice(0, 64), link: String(x?.link ?? '').trim(),
        ...(x?.linkId ? { linkId: String(x.linkId) } : {}), ...(ESTILO_COR[x?.cor] ? { cor: x.cor } : {}),
      })),
    });
    const doModelo = ((config.rascunhosOferta ??= {})[modeloId] ??= {});
    doModelo[chaveBotoes(pastaGrupo, pastaTopico)] = {
      br: guardar(textos?.br), gringo: guardar(textos?.gringo), midia: arquivo ? String(arquivo) : null, atualizadoEm: new Date().toISOString(),
    };
    gravar();
    return { rascunho: rascunhoDaOferta(modeloId, pasta) };
  }

  // "Já está no grupo" da oferta: ele postou à mão e o app só anota (t.oferta = { manual: true, marcadaEm }, sem messageId). Não mexe
  // numa oferta que o app publicou. desfazer tira só a marca manual.
  function marcarOfertaManual({ modeloId, pasta, grupos: idsGrupos = null, desfazer = false }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Tópico não encontrado.', 404);
    const escolhidos = Array.isArray(idsGrupos) ? todos.filter(({ g }) => idsGrupos.map(String).includes(String(g.id))) : todos;
    if (!escolhidos.length) throw erro('Escolha pelo menos um grupo.');
    const marcadaEm = new Date().toISOString();
    let mudou = 0;
    for (const { t } of escolhidos) {
      if (t.oferta?.messageId) continue;
      if (desfazer) {
        if (t.oferta?.manual) {
          delete t.oferta;
          mudou++;
        }
      } else if (!t.oferta?.manual) {
        t.oferta = { manual: true, marcadaEm };
        mudou++;
      }
    }
    if (mudou) gravar();
    return { marcadas: mudou, destino: destinoDaPasta(modeloId, pasta) };
  }

  // Tipo do tópico: 'midias' (padrão) ou 'oferta'. O tipo vale para a pasta toda (fica em cada grupo; um só com 'oferta' basta).
  const tipoDe = (alvos) => (alvos.some(({ t }) => t.tipo === 'oferta') ? 'oferta' : 'midias');

  // O que a oferta já publicada guarda, para a tela se preencher de novo: onde está (por grupo), a mídia e o texto/botões
  // de cada região e o link diferente por grupo. Sem nada publicado: null.
  function estadoOferta(modeloId, alvos) {
    const comOferta = alvos.filter(({ t }) => t.oferta?.messageId);
    if (!comOferta.length) return null;
    const textos = {};
    for (const regiao of REGIOES) {
      const o = comOferta.find(({ g }) => regiaoDe(g) === regiao)?.t.oferta;
      textos[regiao] = o ? { html: o.html ?? '', botoes: comLinksAtuais(modeloId, o.botoes) } : null;
    }
    const linksPorGrupo = {};
    for (const { g, t } of comOferta) if (t.oferta.sobre) linksPorGrupo[String(g.id)] = t.oferta.sobre;
    return {
      grupos: comOferta.map(({ g, t }) => ({ grupoId: g.id, mensagem: t.oferta.messageId, publicadaEm: t.oferta.publicadaEm, atualizadaEm: t.oferta.atualizadaEm })),
      atualizadaEm: comOferta.map(({ t }) => t.oferta.atualizadaEm).sort().at(-1),
      midia: comOferta[0].t.oferta.midia ?? null,
      textos, linksPorGrupo,
    };
  }

  // A mensagem já não existe (ou não dá mais para editar): o Telegram diz "message to edit not found" / "message can't be edited".
  const mensagemSumiu = (e) => /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i.test(e?.original ?? '');

  // Link escolhido para um grupo ({ linkId } da lista ou { link } digitado): a url final ou erro.
  // Sem escolha (ou link guardado que foi apagado): null, e o grupo usa o link normal do botão. Digitou algo que não é link: erro.
  function resolverLinkDoGrupo(modeloId, ref) {
    if (!ref || typeof ref !== 'object') return null;
    if (ref.linkId) {
      const guardado = resolverLink(modeloId, String(ref.linkId));
      return guardado ? { url: guardado, linkId: String(ref.linkId) } : null;
    }
    const digitado = String(ref.link ?? '').trim();
    if (!digitado) return null;
    const url = arrumarLinkTelegram(digitado);
    if (!url) throw erro(MENSAGEM_LINK_RUIM);
    return { url };
  }

  // Oferta: um post único (1 mídia, ou só texto) com texto e botão. Publica a primeira vez e depois EDITA a mesma mensagem
  // em cada grupo (editMessageCaption/Text; editMessageMedia se a mídia mudou). Nunca apaga mensagem: "publicar de novo" manda
  // uma nova e passa a acompanhar essa. textos = { br: { html, botoes }, gringo: { ... } }. linksPorGrupo = { <grupoId>: { linkId | link } }
  // troca o link do PRIMEIRO botão naquele grupo (ex.: VIP semanal e vitalício apontam para bots diferentes).
  async function publicarOferta({ modeloId, pasta, arquivo = null, textos = {}, grupos: idsGrupos = null, linksPorGrupo = null, novo = false }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Esta pasta não é um tópico do VIP.');
    const escolhidos = Array.isArray(idsGrupos) ? todos.filter(({ g }) => idsGrupos.map(String).includes(String(g.id))) : todos;
    if (!escolhidos.length) throw erro('Escolha pelo menos um grupo.');
    const nome = arquivo ? String(arquivo) : null;
    const item = nome ? (await conferirItens(modeloId, pasta, [nome]))[0] : null;
    // Texto e botões de cada região que tem grupo escolhido (a outra pode estar com sobra e não conta).
    const porRegiao = {};
    for (const regiao of new Set(escolhidos.map(({ g }) => regiaoDe(g)))) {
      const t = textos?.[regiao];
      const html = limparHtmlTelegram(t?.html);
      const visivel = textoVisivel(html);
      const limite = item ? LIMITE_LEGENDA : LIMITE_TEXTO;
      if (visivel.length > limite) throw erro(`O texto ${nomeRegiao(regiao)} passa de ${limite} letras (tem ${visivel.length}). Encurte para publicar.`);
      if (!item && !visivel.trim()) throw erro(`Escreva o texto ${nomeRegiao(regiao)} da mensagem com botão ou escolha uma mídia.`);
      porRegiao[regiao] = { html: visivel.trim() ? html : '', visivel, btns: conferirBotoes(t?.botoes, t?.botao, modeloId, !!linksPorGrupo) };
    }
    // Links por grupo conferidos antes de mandar o primeiro.
    const sobreDe = new Map();
    for (const { g } of escolhidos) {
      const { btns } = porRegiao[regiaoDe(g)];
      if (!btns.length) continue;
      const ref = linksPorGrupo?.[String(g.id)];
      const sobre = ref ? resolverLinkDoGrupo(modeloId, ref) : null;
      if (sobre) sobreDe.set(String(g.id), sobre);
      else if (linksPorGrupo && !btns[0].link) throw erro(`Grupo "${g.titulo ?? g.nome ?? g.id}": escolha para onde o botão leva.`);
    }

    const { material, lembrarArquivo, limpar } = criarMateriais(escolhidos);
    const lote = crypto.randomUUID();
    const avisos = [];
    const porGrupo = [];
    let primeiroErro = null;

    async function paraGrupo({ b, g, t }) {
      const regiao = regiaoDe(g);
      const { html, visivel, btns } = porRegiao[regiao];
      const sobre = sobreDe.get(String(g.id)) ?? null;
      const finais = btns.map((x, k) => {
        if (k || !sobre) return x;
        const { linkId, ...resto } = x;
        return { ...resto, link: sobre.url, ...(sobre.linkId ? { linkId: sobre.linkId } : {}) };
      });
      const teclado = tecladoDe(finais);
      const agora = new Date().toISOString();
      const campoParse = html ? { parse_mode: 'HTML' } : {};
      const marcar = (mensagem) => entregaveis.marcarEnviado(modeloId, item.caminho, {
        chat: g.id, topico: t.id, grupo: g.titulo, nomeTopico: t.nome, mensagem, quando: agora,
        lote, regiao, ordem: 0, legenda: visivel, ...(html !== escapar(visivel) ? { legendaHtml: html } : {}),
        botao: finais[0] ?? null, ...(finais.length ? { botoes: finais } : {}), oferta: true,
      });
      // Mensagem nova no tópico: foto/vídeo com a legenda ou só texto. Devolve o message_id.
      async function mandarNova() {
        if (!item) {
          const msg = await comCor(b, 'sendMessage', { chat_id: g.id, message_thread_id: t.id, text: html, ...campoParse }, teclado);
          return msg.message_id;
        }
        const p = await material(item, b);
        const base = { chat_id: g.id, message_thread_id: t.id, caption: html, ...campoParse, ...dadosDoVideo(p) };
        const metodo = item.video ? 'sendVideo' : 'sendPhoto';
        const campo = item.video ? 'video' : 'photo';
        const msg = p.fileId
          ? await comCor(b, metodo, { ...base, [campo]: p.fileId }, teclado)
          : await comCor(b, metodo, base, teclado, [{ campo, nome: p.nome, dados: p.dados }]);
        lembrarArquivo(item, b, msg);
        await marcar(msg.message_id);
        return msg.message_id;
      }
      // Edita a mensagem que já está no grupo. Sem botões, manda o teclado vazio (senão o Telegram mantém o antigo).
      async function editar(anterior) {
        const tec = teclado ?? { inline_keyboard: [] };
        const base = { chat_id: g.id, message_id: anterior.messageId };
        if (!item) return comCor(b, 'editMessageText', { ...base, text: html, ...campoParse }, tec);
        if (anterior.midia === nome) return comCor(b, 'editMessageCaption', { ...base, caption: html, ...campoParse }, tec);
        const p = await material(item, b);
        const media = { type: item.video ? 'video' : 'photo', media: p.fileId ?? 'attach://arq0', caption: html, ...campoParse, ...dadosDoVideo(p) };
        const msg = p.fileId
          ? await comCor(b, 'editMessageMedia', { ...base, media }, tec)
          : await comCor(b, 'editMessageMedia', { ...base, media }, tec, [{ campo: 'arq0', nome: p.nome, dados: p.dados }]);
        lembrarArquivo(item, b, msg);
        await marcar(anterior.messageId);
        return msg;
      }

      const anterior = t.oferta?.messageId ? t.oferta : null;
      let mensagem = anterior?.messageId ?? null;
      let acao;
      if (!anterior) {
        mensagem = await mandarNova();
        acao = 'publicada';
      } else if (novo) {
        mensagem = await mandarNova();
        acao = 'republicada';
      } else if (!!anterior.midia !== !!item) {
        // Texto não vira mídia (nem o contrário) por edição: manda uma mensagem nova e passa a acompanhar essa.
        mensagem = await mandarNova();
        acao = 'republicada';
        avisos.push(`${nomeDoGrupo(g)}: a mensagem com botão mudou entre com e sem mídia; mandei uma mensagem nova (a antiga continua no grupo).`);
      } else {
        try {
          await editar(anterior);
          acao = 'atualizada';
        } catch (e) {
          if (e.tipo === 'nao-modificado') {
            acao = 'atualizada';
          } else if (mensagemSumiu(e)) {
            mensagem = await mandarNova();
            acao = 'republicada';
            avisos.push(`${nomeDoGrupo(g)}: a mensagem não existia mais no Telegram; publiquei de novo.`);
          } else {
            throw e;
          }
        }
      }
      // Histórico do tópico: a mensagem nova entra; a editada atualiza o registro dela.
      const registro = { tipo: 'botao', mensagem, midia: nome, html, botoes: porRegiao[regiao].btns };
      const antigo = acao === 'atualizada' ? (t.historico ?? []).find((h) => h.tipo === 'botao' && String(h.mensagem) === String(mensagem)) : null;
      if (antigo) Object.assign(antigo, registro, { editadaEm: agora });
      else anotar(t, registro);
      t.oferta = {
        messageId: mensagem, publicadaEm: acao === 'atualizada' ? anterior.publicadaEm : agora, atualizadaEm: agora,
        midia: nome, html, botoes: porRegiao[regiao].btns, ...(sobre ? { sobre: sobre.linkId ? { linkId: sobre.linkId } : { link: sobre.url } } : {}),
      };
      return acao;
    }

    try {
      for (const alvo of escolhidos) {
        const grupo = grupoVisto(alvo.g);
        try {
          porGrupo.push({ grupo, ok: true, erro: null, acao: await paraGrupo(alvo) });
        } catch (e) {
          primeiroErro ??= e;
          porGrupo.push({ grupo, ok: false, erro: e.message });
        }
      }
    } finally {
      limpar();
      gravar();
    }
    if (!porGrupo.some((r) => r.ok)) throw primeiroErro;
    lembrarBotoes(modeloId, pasta, porRegiao);
    gravar();
    return { porGrupo, ...(avisos.length ? { avisos } : {}), destino: destinoDaPasta(modeloId, pasta) };
  }

  // Botão com linkId (link guardado da modelo): vale o link de hoje da lista; guarda o linkId junto. Sem linkId, o link digitado.
  function conferirBotao(botao, modeloId, aceitaSemLink = false) {
    if (!botao || (!botao.texto && !botao.link && !botao.linkId)) return null;
    const texto = String(botao.texto ?? '').trim();
    let link = String(botao.link ?? '').trim();
    let linkId = null;
    if (botao.linkId) {
      const atual = resolverLink(modeloId, String(botao.linkId));
      if (atual) {
        link = atual;
        linkId = String(botao.linkId);
      } else if (!arrumarLinkTelegram(link) && !(aceitaSemLink && !link)) {
        throw erro('O link guardado deste botão não existe mais. Escolha outro link.');
      }
    }
    if (!texto || texto.length > 64) throw erro('O texto do botão precisa ter de 1 a 64 letras.');
    // O que vai ao Telegram (e fica guardado) é o link já completo (https://...).
    // Com link por grupo, o primeiro botão pode ficar sem link aqui: cada grupo traz o seu (conferido em publicarOferta).
    if (!(aceitaSemLink && !link)) {
      link = arrumarLinkTelegram(link);
      if (!link) throw erro(MENSAGEM_LINK_RUIM);
    }
    return { texto, link, ...(linkId ? { linkId } : {}), ...(ESTILO_COR[botao.cor] ? { cor: botao.cor } : {}) };
  }

  // De 1 a 3 botões, um por linha. Aceita a lista nova (botoes) ou o botão único antigo (botao).
  function conferirBotoes(botoes, botao, modeloId, primeiroSemLink = false) {
    const lista = Array.isArray(botoes) ? botoes : botao ? [botao] : [];
    const certos = lista.map((x, k) => conferirBotao(x, modeloId, primeiroSemLink && k === 0)).filter(Boolean);
    if (certos.length > MAX_BOTOES) throw erro(`Use no máximo ${MAX_BOTOES} botões.`);
    return certos;
  }
  const tecladoDe = (btns) => (btns.length
    ? { inline_keyboard: btns.map((x) => [{ text: x.texto, url: x.link, ...(ESTILO_COR[x.cor] ? { style: ESTILO_COR[x.cor] } : {}) }]) }
    : undefined);
  // Se o Telegram recusar a cor do botão, manda de novo sem ela (o cliente de baixo não faz isso sozinho).
  const comCor = (b, metodo, campos, teclado, arquivos) => comTentativaSemCor(
    { ...campos, reply_markup: teclado },
    (corpo) => chamar(b, metodo, arquivos ? montarMultipart(corpo, arquivos) : corpo));
  // Texto da legenda (HTML) limpo, com o limite de 1024 letras que se leem.
  function conferirLegenda(legenda) {
    const html = limparHtmlTelegram(legenda);
    const visivel = textoVisivel(html);
    // Só tags e espaços: não é legenda.
    if (!visivel.trim()) return { html: '', visivel: '' };
    if (visivel.length > LIMITE_LEGENDA) throw erro(`O texto passa de ${LIMITE_LEGENDA} letras (tem ${visivel.length}). Encurte para enviar.`);
    return { html, visivel };
  }

  // Texto e botões de uma região, já conferidos. Região sem nada: só as mídias, sem botões.
  function textoDaRegiao(html, botoes, botao, modeloId) {
    const { html: limpo, visivel } = conferirLegenda(html);
    return { html: limpo, visivel, btns: conferirBotoes(botoes, botao, modeloId) };
  }

  // Confere os arquivos antes de mandar o primeiro: tipo, vazio e tamanho de foto. Devolve [{ nome, caminho, abs, video, tamanho }].
  async function conferirItens(modeloId, pasta, nomes) {
    const itens = [];
    for (const nome of nomes) {
      const caminho = `${pasta}/${nome}`;
      const { abs } = await entregaveis.arquivoParaUso(modeloId, caminho);
      const video = ehVideo(abs);
      if (!video && !ehFoto(abs)) throw erro(`${nome} não é foto nem vídeo.`);
      const tamanho = (await fsp.stat(abs)).size;
      if (!tamanho) throw erro(`${nome} está vazio.`);
      if (!video && tamanho > LIMITE_FOTO) throw erro(`${nome} passa do limite do Telegram para fotos (10 MB).`);
      itens.push({ nome, caminho, abs, video, tamanho });
    }
    return itens;
  }

  const dadosDoVideo = (p) => (p.video ? { supports_streaming: true, ...(p.medidas ? { width: p.medidas.largura, height: p.medidas.altura, duration: p.medidas.duracao } : {}) } : {});

  // Prepara as mídias de um envio: cada arquivo é lido uma vez; depois do primeiro envio vale o file_id do Telegram (por bot).
  // limpar() apaga as cópias temporárias (vídeo comprimido).
  function criarMateriais(escolhidos) {
    const temporarios = [];
    const guardados = new Map();
    const chaveBot = (b) => String(b.botId ?? b.token);
    const mesmoBot = new Set(escolhidos.map(({ b }) => chaveBot(b))).size === 1;
    const registroDe = (i) => {
      if (!guardados.has(i.nome)) guardados.set(i.nome, { ids: new Map(), p: null });
      return guardados.get(i.nome);
    };
    // O que mandar deste arquivo para este bot: { fileId } se já foi, senão os bytes preparados.
    async function material(i, b) {
      const r = registroDe(i);
      const fileId = r.ids.get(chaveBot(b));
      if (fileId) return { fileId, video: i.video, medidas: r.medidas ?? null };
      r.p ??= await preparar(i);
      r.medidas = r.p.medidas;
      return r.p;
    }
    // Guarda o file_id da resposta do Telegram (foto: a maior; vídeo: o vídeo). Sem ele, o próximo grupo reenvia os bytes.
    function lembrarArquivo(i, b, msg) {
      const id = i.video ? msg?.video?.file_id : msg?.photo?.at(-1)?.file_id;
      if (!id) return;
      const r = registroDe(i);
      // Fica o file_id do primeiro envio (os seguintes só o repetem).
      if (r.ids.has(chaveBot(b))) return;
      r.ids.set(chaveBot(b), id);
      // Com um bot só, os bytes não são mais precisos: libera a memória.
      if (mesmoBot) r.p = null;
    }
    // Lê o arquivo sem metadados; vídeo acima de 50 MB vai comprimido numa cópia temporária.
    async function preparar(i) {
      let caminho = i.abs;
      let nome = i.nome;
      if (i.video && i.tamanho > LIMITE_ARQUIVO) {
        const temp = path.join(os.tmpdir(), `vip-${crypto.randomUUID()}.mp4`);
        temporarios.push(temp);
        await ffmpeg.comprimirParaTelegram(i.abs, temp, LIMITE_ARQUIVO);
        caminho = temp;
        nome = `${path.parse(i.nome).name}.mp4`;
      }
      const dados = limparMetadados(await fsp.readFile(caminho), nome);
      if (dados.length > (i.video ? LIMITE_ARQUIVO : LIMITE_FOTO)) throw erro(`${i.nome} passa do limite do Telegram.`);
      const medidas = i.video && ffmpeg ? await ffmpeg.medirVideo(caminho) : null;
      return { campo: i.video ? 'video' : 'photo', nome: path.basename(nome), dados, video: i.video, medidas };
    }
    return { material, lembrarArquivo, limpar: () => { for (const t of temporarios) fs.rmSync(t, { force: true }); } };
  }

  // Lembra os últimos botões usados neste tópico, por região (com o linkId, se vieram da lista de links).
  function lembrarBotoes(modeloId, pasta, porRegiao) {
    const [pastaGrupo, pastaTopico] = String(pasta).split('/');
    for (const regiao of REGIOES) {
      const btns = porRegiao[regiao]?.btns ?? [];
      if (!btns.length) continue;
      const doModelo = ((config.botoesLembrados ??= {})[modeloId] ??= {});
      (doModelo[chaveBotoes(pastaGrupo, pastaTopico)] ??= {})[regiao] = btns;
    }
  }

  // Manda as mídias da pasta do tópico para todos os grupos ligados a ela (ou só para os de `grupos`), cada um com o texto e os
  // botões da região dele. Lê e prepara cada arquivo uma vez; o file_id do primeiro envio vale para os seguintes.
  // textos = { br: { html, botoes }, gringo: { html, botoes } }. Sem textos, vale o formato antigo (legenda, botao, botoes): o
  // mesmo texto para as duas regiões. separadas (padrão true) = uma mensagem por mídia, com texto e botões só na última;
  // false = álbum.
  // Um envio por tópico de cada vez: clique duplo não manda tudo em dobro.
  const enviandoTopico = new Set();
  async function enviar(pedido) {
    const chave = `${pedido?.modeloId}|${pedido?.pasta}`;
    if (enviandoTopico.has(chave)) throw erro('Já estou enviando para este tópico. Espere terminar.', 409);
    enviandoTopico.add(chave);
    try {
      return await enviarAoTopico(pedido);
    } finally {
      enviandoTopico.delete(chave);
    }
  }

  async function enviarAoTopico({ modeloId, pasta, arquivos, textos = null, grupos: idsGrupos = null, legenda = '', botao = null, botoes = null, forcar = false, separadas = true }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Esta pasta não é um tópico do VIP.');
    const escolhidos = Array.isArray(idsGrupos) ? todos.filter(({ g }) => idsGrupos.map(String).includes(String(g.id))) : todos;
    if (!escolhidos.length) throw erro('Escolha pelo menos um grupo.');
    const nomes = Array.isArray(arquivos) ? arquivos.map(String) : [];
    if (!nomes.length) throw erro('Escolha pelo menos um arquivo.');
    const porRegiao = {};
    for (const r of REGIOES) {
      porRegiao[r] = textos ? textoDaRegiao(textos[r]?.html, textos[r]?.botoes, textos[r]?.botao, modeloId) : textoDaRegiao(legenda, botoes, botao, modeloId);
    }

    // Confere todos antes de mandar o primeiro: tipo, tamanho de foto e envio repetido.
    const itens = await conferirItens(modeloId, pasta, nomes);
    if (!forcar) {
      // Cada grupo conta: o mesmo arquivo pode já ter ido para um e não para outro.
      const jaEnviados = [];
      const jaEnviadosGrupos = [];
      for (const i of itens) {
        const ondeJa = [];
        for (const { g, t } of escolhidos) if (await entregaveis.jaEnviado(modeloId, i.caminho, g.id, t.id)) ondeJa.push(nomeDoGrupo(g));
        if (ondeJa.length) {
          jaEnviados.push(i.nome);
          jaEnviadosGrupos.push({ nome: i.nome, grupos: ondeJa });
        }
      }
      if (jaEnviados.length) throw Object.assign(erro('Alguns arquivos já foram enviados para este tópico.', 409), { extras: { jaEnviados, jaEnviadosGrupos }, jaEnviados, jaEnviadosGrupos });
    }

    const { material, lembrarArquivo, limpar } = criarMateriais(escolhidos);
    // lote = um envio inteiro (álbum, botão e legenda, em todos os grupos): a conversa do tópico junta os arquivos pelo lote.
    const lote = crypto.randomUUID();

    // Manda tudo para um grupo, com o texto e os botões da região dele.
    async function enviarParaGrupo({ b, g, t }) {
      const regiao = regiaoDe(g);
      const { html, visivel: texto, btns } = porRegiao[regiao];
      const chat = g.id;
      const topicoId = t.id;
      const marcar = (i, mensagem) => entregaveis.marcarEnviado(modeloId, i.caminho, {
        chat, topico: topicoId, grupo: g.titulo, nomeTopico: t.nome, mensagem, quando: new Date().toISOString(),
        // legenda = texto simples (lista do tópico); legendaHtml = o texto formatado (só quando tem formatação).
        lote, regiao, ordem: itens.indexOf(i), legenda: texto, ...(html !== escapar(texto) ? { legendaHtml: html } : {}),
        botao: btns[0] ?? null, ...(btns.length ? { botoes: btns } : {}),
      });
      const teclado = tecladoDe(btns);
      // Uma mídia como mensagem própria; comTexto = leva a legenda e os botões (nas separadas, só a última).
      async function enviarUma(i, comTexto) {
        const p = await material(i, b);
        const base = {
          chat_id: chat, message_thread_id: topicoId, ...(comTexto ? { caption: html, ...(html ? { parse_mode: 'HTML' } : {}) } : {}), ...dadosDoVideo(p),
        };
        const metodo = i.video ? 'sendVideo' : 'sendPhoto';
        const campo = i.video ? 'video' : 'photo';
        const tec = comTexto ? teclado : undefined;
        // Com file_id o Telegram já tem o arquivo: manda só o código, sem subir os bytes de novo.
        const msg = p.fileId
          ? await comCor(b, metodo, { ...base, [campo]: p.fileId }, tec)
          : await comCor(b, metodo, base, tec, [{ campo, nome: p.nome, dados: p.dados }]);
        lembrarArquivo(i, b, msg);
        await marcar(i, msg.message_id);
      }
      if (itens.length === 1) {
        await enviarUma(itens[0], true);
        return;
      }
      if (separadas !== false) {
        // Uma mensagem por mídia, na ordem escolhida. Cada uma é marcada assim que sai: se uma falhar, as anteriores ficam
        // como enviadas e não se repetem. O 429 já é esperado e repetido pelo cliente do Telegram.
        for (const [n, i] of itens.entries()) {
          if (n) await dormir(pausa);
          try {
            await enviarUma(i, n === itens.length - 1);
          } catch (e) {
            e.message = `Falhou em ${i.nome} (mídia ${n + 1} de ${itens.length}).${n ? ` As ${n} anteriores já foram enviadas para ${nomeDoGrupo(g)}.` : ''} ${e.message}`;
            throw e;
          }
        }
        return;
      }
      // Álbuns de até 10 (nunca sobra um álbum de 1).
      const partes = [];
      for (let resto = itens.slice(); resto.length;) partes.push(resto.splice(0, resto.length === 11 ? 9 : 10));
      // Com botão, a legenda vai na mensagem do botão (álbum não aceita botão); sem botão, no 1º item do 1º álbum.
      for (const [n, parte] of partes.entries()) {
        const prontos = [];
        for (const i of parte) prontos.push(await material(i, b));
        const anexos = [];
        const media = prontos.map((p, k) => {
          let referencia = p.fileId;
          if (!referencia) {
            referencia = `attach://arq${k}`;
            anexos.push({ campo: `arq${k}`, nome: p.nome, dados: p.dados });
          }
          return {
            type: parte[k].video ? 'video' : 'photo', media: referencia, ...dadosDoVideo(p),
            ...(n === 0 && k === 0 && !btns.length && html ? { caption: html, parse_mode: 'HTML' } : {}),
          };
        });
        const corpo = { chat_id: chat, message_thread_id: topicoId, media };
        const msgs = await chamar(b, 'sendMediaGroup', anexos.length ? montarMultipart(corpo, anexos) : corpo);
        for (const [k, i] of parte.entries()) {
          lembrarArquivo(i, b, msgs[k]);
          await marcar(i, msgs[k]?.message_id ?? null);
        }
      }
      if (btns.length) await comCor(b, 'sendMessage', { chat_id: chat, message_thread_id: topicoId, text: texto ? html : '👇', ...(texto ? { parse_mode: 'HTML' } : {}) }, teclado);
    }

    // Um grupo que falha não impede os outros: cada um tem o seu resultado.
    const porGrupo = [];
    let primeiroErro = null;
    try {
      for (const alvo of escolhidos) {
        const grupo = grupoVisto(alvo.g);
        try {
          await enviarParaGrupo(alvo);
          porGrupo.push({ grupo, ok: true, erro: null });
        } catch (e) {
          primeiroErro ??= e;
          porGrupo.push({ grupo, ok: false, erro: e.message });
        }
      }
    } finally {
      limpar();
    }
    // Nenhum grupo recebeu: é erro (a tela não pode dizer "Enviado").
    if (!porGrupo.some((r) => r.ok)) throw primeiroErro;
    lembrarBotoes(modeloId, pasta, porRegiao);
    gravar();
    return { enviados: itens.length, porGrupo, destino: destinoDaPasta(modeloId, pasta) };
  }

  // ---------- "Já está no grupo" ----------
  // As mídias que ele já postou à mão nos grupos: o app marca como enviadas (manual: true) sem falar com o Telegram, para
  // não reenviar. Não repete se o arquivo já consta naquele grupo e tópico. desfazer: tira só as marcas manuais; envio de verdade fica.
  async function marcarJaNoGrupo({ modeloId, pasta, arquivos, grupos: idsGrupos = null, desfazer = false }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Esta pasta não é um tópico do VIP.');
    const escolhidos = Array.isArray(idsGrupos) ? todos.filter(({ g }) => idsGrupos.map(String).includes(String(g.id))) : todos;
    if (!escolhidos.length) throw erro('Escolha pelo menos um grupo.');
    const nomes = Array.isArray(arquivos) ? [...new Set(arquivos.map(String))] : [];
    if (!nomes.length || nomes.length > 1000) throw erro('Escolha pelo menos uma mídia.');
    const lote = crypto.randomUUID();
    const quando = new Date().toISOString();
    let mudou = 0;
    for (const { g, t } of escolhidos) {
      for (const [ordem, nome] of nomes.entries()) {
        const caminho = `${pasta}/${nome}`;
        if (desfazer) {
          mudou += await entregaveis.desmarcarEnviado(modeloId, caminho, g.id, t.id);
        } else if (!await entregaveis.jaEnviado(modeloId, caminho, g.id, t.id)) {
          await entregaveis.marcarEnviado(modeloId, caminho, {
            chat: g.id, topico: t.id, grupo: g.titulo, nomeTopico: t.nome, mensagem: null, quando,
            manual: true, lote, regiao: regiaoDe(g), ordem, legenda: '',
          });
          mudou++;
        }
      }
    }
    return { marcadas: mudou, destino: destinoDaPasta(modeloId, pasta) };
  }

  // ---------- "Enviar o que falta" num grupo ----------
  // Para um grupo da pasta (ex.: um grupo novo): cria os tópicos que faltam e manda, tópico por tópico, na ordem da grade, cada
  // mídia que ainda não consta como enviada ali: uma por mensagem, sem texto. Roda em segundo plano, um trabalho por grupo.
  // Cada mídia é marcada ao sair; se o app fechar ou der erro, o que saiu continua marcado e o trabalho recomeça do que falta.
  const trabalhos = new Map();
  const pendentesClonar = new Map();
  const vistaDoTrabalho = (w) => ({
    grupoId: w.g.id, situacao: w.situacao, feitas: w.feitas, total: w.total, ofertas: w.ofertas, ofertasTotal: w.ofertasTotal, avisos: w.avisos, topico: w.topico, arquivo: w.arquivo,
    parando: w.parar && w.situacao === 'enviando', erro: w.erro,
  });
  const trabalhoDoGrupo = (g) => { const w = trabalhos.get(String(g.id)); return w ? vistaDoTrabalho(w) : null; };

  // Nomes das mídias que servem a uma mensagem com botão neste tópico (a publicada em algum grupo ou a guardada): não saem soltas.
  function midiasDeBotao(modeloId, pastaGrupo, pastaTopico) {
    const usadas = new Set();
    for (const { g } of gruposDaPasta(modeloId, pastaGrupo)) {
      const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, pastaTopico));
      if (t?.oferta?.midia) usadas.add(t.oferta.midia);
    }
    const rasc = rascunhoDaOferta(modeloId, `${pastaGrupo}/${pastaTopico}`);
    if (rasc?.midia) usadas.add(rasc.midia);
    return usadas;
  }

  // As pastas de tópico da pasta do grupo (de qualquer tipo) e, em cada uma, as mídias que ainda faltam neste grupo.
  async function faltaDoGrupo(g) {
    const saida = [];
    // Pasta do grupo apagada ou renomeada fora do app: o grupo conta como vazio (nada falta, nada quebra).
    const { pastas } = await entregaveis.listar(g.modeloId, g.pasta).catch(() => ({ pastas: [] }));
    for (const p of pastas) {
      const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, p.nome));
      if (!t && pastaExcluida(g, p.nome)) continue;
      const usadas = midiasDeBotao(g.modeloId, g.pasta, p.nome);
      const { arquivos } = await entregaveis.listar(g.modeloId, `${g.pasta}/${p.nome}`);
      const faltam = arquivos.filter(ehMidia).filter((a) => !usadas.has(a.nome)).filter((a) => !t || !(a.envios ?? []).some((e) => envioDoTopico(e, g.id, t.id))).map((a) => a.nome);
      if (faltam.length) saida.push({ pasta: p.nome, faltam });
    }
    return saida;
  }

  // A oferta de um tópico de oferta que ainda não está neste grupo (nem publicada pelo app, nem marcada à mão) e tem de onde sair: a que
  // já está publicada nos grupos irmãos ou o rascunho. Devolve null (nada a fazer), { pula } (falta texto) ou { html, botoes, midia, regiao }.
  function ofertaParaGrupo(g, nomeTopico) {
    const caminho = `${g.pasta}/${nomeTopico}`;
    const aqui = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, nomeTopico));
    if (aqui?.oferta?.messageId || aqui?.oferta?.manual) return null;
    const publicada = estadoOferta(g.modeloId, acharDestinos(g.modeloId, caminho).filter((x) => x.g !== g));
    const rascunho = rascunhoDaOferta(g.modeloId, caminho);
    if (!publicada && !rascunhoTemAlgo(rascunho)) return null;
    const regiao = regiaoDe(g);
    const fonte = publicada?.textos?.[regiao] ?? rascunho?.[regiao] ?? { html: '', botoes: [] };
    const midia = publicada ? publicada.midia : rascunho?.midia ?? null;
    const temTexto = !!textoVisivel(fonte.html).trim();
    // O texto Gringo nunca sai em branco; o BR pode sair só com a mídia.
    if (!temTexto && (regiao === 'gringo' || !midia)) return { pula: `Mensagem com botão ${nomeTopico}: falta o texto ${nomeRegiao(regiao)}` };
    return { html: fonte.html ?? '', botoes: fonte.botoes ?? [], midia, regiao };
  }

  async function rodarFalta(w, b) {
    const { g } = w;
    const { modeloId } = g;
    const plano = await faltaDoGrupo(g);
    w.total = plano.reduce((n, p) => n + p.faltam.length, 0);
    // Tópico que o grupo não tem: cria antes (com o mesmo nome estilizado dos outros grupos).
    if (plano.some((p) => !g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.pasta)))) {
      const r = await sincronizarGrupo(b, g, { tentarSempre: true });
      gravar();
      const semTopico = plano.filter((p) => !g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.pasta)));
      if (semTopico.length) throw erro(`Não consegui criar o tópico ${semTopico.map((p) => p.pasta).join(', ')}.${r.avisos.length ? ` ${r.avisos.join(' · ')}` : ''}`);
    }
    let primeira = true;
    // "Clonar grupo": primeiro as mensagens com botão (já com o conteúdo pronto), depois as mídias. Cada uma sai da lista ao ser
    // tratada; o que já está no tópico (publicado pelo app ou marcado à mão) não sai de novo.
    const fila = w.ofertasClonar ?? [];
    while (fila.length) {
      if (w.parar) return;
      const o = fila[0];
      const aqui = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, o.pasta));
      if (!aqui || aqui.oferta?.messageId || aqui.oferta?.manual) {
        fila.shift();
        continue;
      }
      if (!primeira) {
        await dormir(pausaFalta, w.controle.signal);
        if (w.parar) return;
      }
      primeira = false;
      Object.assign(w, { topico: o.pasta, arquivo: o.midia });
      try {
        await publicarOferta({
          modeloId, pasta: `${g.pasta}/${o.pasta}`, arquivo: o.midia, textos: { [o.regiao]: { html: o.html, botoes: o.botoes } }, grupos: [g.id],
          ...(o.sobre ? { linksPorGrupo: { [String(g.id)]: o.sobre } } : {}),
        });
        w.ofertas += 1;
      } catch (e) {
        w.avisos.push(`Mensagem com botão ${o.pasta}: ${e.message}`);
      }
      fila.shift();
    }
    for (const p of plano) {
      const t = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, p.pasta));
      for (const nome of p.faltam) {
        if (w.parar) return;
        const caminho = `${g.pasta}/${p.pasta}`;
        // Marcado à mão (ou enviado por outro caminho) desde que o trabalho começou: não manda de novo.
        if (await entregaveis.jaEnviado(modeloId, `${caminho}/${nome}`, g.id, t.id)) {
          w.total -= 1;
          continue;
        }
        if (!primeira) {
          await dormir(pausaFalta, w.controle.signal);
          if (w.parar) return;
        }
        primeira = false;
        Object.assign(w, { topico: p.pasta, arquivo: nome });
        try {
          await enviar({ modeloId, pasta: caminho, arquivos: [nome], grupos: [g.id], legenda: '', separadas: true });
        } catch (e) {
          if (e.status === 409 && e.jaEnviados?.length) {
            w.total -= 1;
            continue;
          }
          throw e;
        }
        w.feitas += 1;
      }
    }
    // Depois das mídias, só se o pedido veio com `ofertas: true` (nenhum botão da tela manda isso hoje): cada oferta do conteúdo
    // que tem texto guardado (publicado ou rascunho) e ainda não está neste grupo. Por padrão "Enviar o que falta" manda só mídias.
    if (!w.comOfertas) return;
    for (const p of (await entregaveis.listar(modeloId, g.pasta)).pastas) {
      if (w.parar) return;
      if (pastaExcluida(g, p.nome) && !g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.nome))) continue;
      if (!gruposDaPasta(modeloId, g.pasta).some(({ g: o }) => o.topicos.some((x) => x.pasta && mesmoNome(x.pasta, p.nome) && x.tipo === 'oferta'))) continue;
      const o = ofertaParaGrupo(g, p.nome);
      if (!o) continue;
      if (o.pula) {
        w.avisos.push(o.pula);
        continue;
      }
      if (!g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.nome))) {
        await sincronizarGrupo(b, g, { tentarSempre: true });
        gravar();
      }
      if (!primeira) {
        await dormir(pausaFalta, w.controle.signal);
        if (w.parar) return;
      }
      primeira = false;
      Object.assign(w, { topico: p.nome, arquivo: o.midia });
      try {
        await publicarOferta({ modeloId, pasta: `${g.pasta}/${p.nome}`, arquivo: o.midia, textos: { [o.regiao]: { html: o.html, botoes: o.botoes } }, grupos: [g.id] });
        w.ofertas += 1;
      } catch (e) {
        w.avisos.push(`Mensagem com botão ${p.nome}: ${e.message}`);
      }
    }
  }

  // "Já está tudo no grupo": o que falta em todos os tópicos de mídias deste grupo vira "já postado" (manual: true), sem falar com o
  // Telegram. Só este grupo; oferta fica de fora; não repete o que já consta. Tópico que o grupo não tem fica de fora (semTopico).
  async function marcarTudoNoGrupo({ grupoId }) {
    const { g } = exigirGrupo(grupoId);
    if (!g.modeloId || !g.pasta) throw erro('Ligue o grupo a um conteúdo primeiro.');
    if (trabalhos.get(String(g.id))?.situacao === 'enviando') throw erro('Este grupo está recebendo mídias agora. Toque em Parar antes.', 409);
    let marcadas = 0;
    const topicos = [];
    const semTopico = [];
    for (const p of await faltaDoGrupo(g)) {
      if (!g.topicos.some((t) => t.pasta && mesmoNome(t.pasta, p.pasta))) {
        semTopico.push(p.pasta);
        continue;
      }
      const r = await marcarJaNoGrupo({ modeloId: g.modeloId, pasta: `${g.pasta}/${p.pasta}`, arquivos: p.faltam, grupos: [g.id] });
      marcadas += r.marcadas;
      if (r.marcadas) topicos.push(p.pasta);
    }
    return { marcadas, topicos, semTopico };
  }

  // Começa (ou continua, depois de parar ou de um erro) o envio do que falta num grupo da pasta. Devolve o estado na hora.
  function iniciarFalta({ modeloId, pasta, grupoId, ofertas = false }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const alvo = gruposDaPasta(modeloId, pasta ?? '').find(({ g }) => String(g.id) === String(grupoId));
    if (!alvo) throw erro('Grupo não encontrado nesta pasta.', 404);
    const { b, g } = alvo;
    if (!b.token) throw erro('Ligue o bot do VIP primeiro.');
    const atual = trabalhos.get(String(g.id));
    if (atual?.situacao === 'enviando') return { trabalho: vistaDoTrabalho(atual) };
    // Mensagens com botão que o "Clonar grupo" deixou na fila deste grupo (continuam daqui se o envio parou ou deu erro).
    const ofertasClonar = pendentesClonar.get(String(g.id)) ?? [];
    const w = { g, situacao: 'enviando', feitas: 0, total: 0, ofertas: 0, ofertasTotal: ofertasClonar.length, ofertasClonar, comOfertas: ofertas === true, avisos: [], topico: null, arquivo: null, erro: null, parar: false, controle: new AbortController(), fim: null };
    trabalhos.set(String(g.id), w);
    // Nada escapa daqui: qualquer erro vira o estado "erro" (com a mídia e o motivo); o trabalho nunca derruba o servidor.
    w.fim = rodarFalta(w, b)
      .then(() => { w.situacao = w.parar ? 'parado' : 'pronto'; })
      .catch((e) => { w.situacao = 'erro'; w.erro = { arquivo: w.arquivo, mensagem: e?.message ?? String(e) }; })
      .finally(() => { gravar(); });
    return { trabalho: vistaDoTrabalho(w) };
  }

  // Grupo "novo": sem conteúdo ligado, ou ligado a um conteúdo que só ele usa e que ainda não tem nenhum tópico (o Procurar sempre
  // liga o grupo a um nome sugerido pelo título, então um grupo recém-criado quase nunca fica sem pasta).
  async function grupoSemConteudo(g) {
    if (!g.modeloId || !g.pasta) return true;
    if (gruposDaPasta(g.modeloId, g.pasta).some(({ g: o }) => o !== g)) return false;
    try {
      return (await entregaveis.listar(g.modeloId, g.pasta)).pastas.length === 0;
    } catch {
      return true;
    }
  }

  // Botões de uma mensagem com botão de OUTRA modelo: o link vai como está (o link guardado da outra modelo não vale aqui), só o
  // "Bot de vendas" segue o bot de vendas da modelo de destino. `sobre` (link do primeiro botão neste grupo) entra no primeiro botão.
  function botoesParaOutraModelo(deModeloId, modeloId, botoes, sobre) {
    const lista = comLinksAtuais(deModeloId, botoes);
    const urlSobre = sobre?.linkId ? resolverLink(deModeloId, sobre.linkId) : sobre?.link;
    return lista.map((x, k) => {
      const { linkId, ...resto } = x;
      const comSobre = k === 0 && urlSobre ? { ...resto, link: urlSobre } : resto;
      const vendas = k === 0 && urlSobre ? sobre?.linkId === ID_BOT_VENDAS : linkId === ID_BOT_VENDAS;
      return vendas ? { ...comSobre, link: linkDoBot(modeloId), linkId: ID_BOT_VENDAS } : comSobre;
    });
  }

  // As mensagens com botão (a "oferta" de cada tópico) do grupo de origem que o grupo de destino ainda não tem. O app guarda o que
  // publicou em t.oferta (texto da região, botões, mídia e link do grupo), então dá para repetir. Não entram: a marcada à mão e a
  // publicada antes de o app guardar o conteúdo (contam em naoCopiadas), a de outra região (o texto é de outro idioma) e, entre
  // modelas, a que só tem mídia. `comMidia` = entre modelos, a mídia nunca vai (o file_id e os arquivos são de cada bot/modelo).
  function planoDeOfertas(g, de, comMidia) {
    const fila = [];
    let naoCopiadas = 0;
    const regiao = regiaoDe(g);
    for (const t of de.g.topicos) {
      if (!t.pasta || !t.oferta) continue;
      const aqui = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, t.pasta));
      if (!aqui || aqui.oferta?.messageId || aqui.oferta?.manual) continue;
      const o = t.oferta;
      const midia = comMidia ? o.midia ?? null : null;
      const html = typeof o.html === 'string' ? o.html : null;
      if (!o.messageId || html === null || regiaoDe(de.g) !== regiao || (!textoVisivel(html).trim() && !midia)) {
        naoCopiadas += 1;
        continue;
      }
      fila.push(comMidia
        ? { pasta: aqui.pasta, regiao, html, botoes: o.botoes ?? [], midia, sobre: o.sobre ?? null }
        : { pasta: aqui.pasta, regiao, html, botoes: botoesParaOutraModelo(de.modeloId, g.modeloId, o.botoes, o.sobre), midia: null, sobre: null });
    }
    return { fila, naoCopiadas };
  }

  // Entre modelos: cria no grupo os tópicos do outro (mesmo nome e ícone, pasta vazia em Entregáveis desta modelo). Só o que falta.
  async function copiarTopicosDeOutraModelo(b, g, de) {
    const resultado = { criados: 0, avisos: [] };
    for (const t of de.g.topicos) {
      if (!t.pasta || !t.nome || t.nome === SEM_NOME) continue;
      try {
        let aqui = g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, t.pasta));
        if (!aqui) {
          const pasta = await garantirPastaDeTopico(g.modeloId, g.pasta, t.pasta);
          aqui = g.topicos.find((x) => !x.pasta && mesmoTopico(x.nome, t.pasta));
          if (aqui) {
            aqui.pasta = pasta;
          } else {
            const r = await criarTopicoNoTelegram(b, g, t.nome, t.icone?.id);
            aqui = registrarTopico(g, { id: r.message_thread_id, nome: t.nome, pasta, icone: iconeVisto(t) });
            resultado.criados += 1;
          }
        }
        if (t.tipo === 'oferta' && !aqui.tipo) aqui.tipo = 'oferta';
      } catch (e) {
        resultado.avisos.push(`${g.titulo}: ${t.pasta}: ${e.message}`);
      }
    }
    return resultado;
  }

  // "Clonar grupo". Mesma modelo: o grupo passa a usar o mesmo conteúdo do escolhido (se ainda não tem um), cria os tópicos que faltam
  // (nome estilizado, ícone e tipo iguais), copia região e categoria (só na primeira vez, quando o grupo era novo), publica a mensagem
  // com botão de cada tópico e manda as mídias que faltam. Outra modelo: só os tópicos (pastas vazias), região, categoria e as
  // mensagens com botão SEM mídia. Nunca apaga nada; clonar de novo não repete o que já existe.
  async function copiarDeGrupo({ grupoId, deGrupoId }) {
    const { b, g, modeloId } = exigirGrupo(grupoId);
    const de = exigirGrupo(deGrupoId);
    if (String(g.id) === String(de.g.id)) throw erro('Escolha outro grupo para clonar.');
    if (!de.g.pasta) throw erro('O grupo escolhido ainda não tem conteúdo ligado.');
    if (!b.token) throw erro('Ligue o bot do VIP primeiro.');
    if (trabalhos.get(String(g.id))?.situacao === 'enviando') throw erro('Este grupo já está recebendo mídias. Toque em Parar antes.', 409);
    const mesmaModelo = de.modeloId === modeloId;
    let primeiraVez = false;
    let criados = 0;
    // Os tópicos que já existiam: o que aparece a mais depois é o que o clone criou (ligar a pasta já pode criar alguns).
    const jaTinha = new Set(g.topicos.map((t) => String(t.id)));
    const avisos = [];
    if (mesmaModelo) {
      if (!g.pasta || !mesmoNome(g.pasta, de.g.pasta)) {
        if (!await grupoSemConteudo(g)) throw erro(`Este grupo já usa o conteúdo ${g.pasta}. Trocar de conteúdo não é possível por aqui: escolha um grupo do mesmo conteúdo.`, 409);
        await ligarGrupo({ grupoId, pasta: de.g.pasta }, { excluidos: de.g.excluidos });
        primeiraVez = true;
      }
    } else {
      g.modeloId = modeloId;
      if (!g.pasta) {
        if (!await ligarAuto(modeloId, g)) throw erro('Não consegui criar a pasta deste grupo. Escolha o nome da pasta e tente de novo.');
        primeiraVez = true;
      } else {
        primeiraVez = await grupoSemConteudo(g);
      }
    }
    if (primeiraVez) {
      g.regiao = regiaoDe(de.g);
      g.plano = de.g.plano ?? '';
    }
    // Grupo sem nenhum tópico ainda (já ligado ao mesmo conteúdo): herda os tópicos que ele excluiu no grupo de origem.
    if (mesmaModelo && !g.topicos.length && !g.excluidos && de.g.excluidos?.length) g.excluidos = [...de.g.excluidos];
    // 1) tópicos
    if (mesmaModelo) {
      // Os de oferta também (o "Enviar o que falta" só recria os de mídias).
      const r = await sincronizarGrupo(b, g, { tentarSempre: true });
      avisos.push(...r.avisos);
    } else {
      const r = await copiarTopicosDeOutraModelo(b, g, de);
      avisos.push(...r.avisos);
    }
    criados = g.topicos.filter((t) => !jaTinha.has(String(t.id))).length;
    gravar();
    // 2) mensagens com botão e 3) mídias: saem em segundo plano, com a pausa de sempre entre mensagens.
    const { fila, naoCopiadas } = planoDeOfertas(g, de, mesmaModelo);
    const midias = mesmaModelo ? (await faltaDoGrupo(g)).reduce((n, p) => n + p.faltam.length, 0) : 0;
    let trabalho = null;
    if (fila.length || midias) {
      pendentesClonar.set(String(g.id), fila);
      trabalho = iniciarFalta({ modeloId, pasta: g.pasta, grupoId: g.id }).trabalho;
    }
    return {
      ...publico(modeloId), trabalho, criados, clonado: { topicos: criados, ofertas: fila.length, midias, naoCopiadas },
      ...(avisos.length ? { avisos } : {}),
    };
  }

  function estadoFalta({ modeloId, pasta }) {
    return { trabalhos: gruposDaPasta(modeloId, pasta ?? '').map(({ g }) => trabalhoDoGrupo(g)).filter(Boolean) };
  }

  // Para depois da mídia que está saindo. O que já saiu fica marcado; "Enviar o que falta" continua de onde parou.
  function pararFalta({ grupoId }) {
    const w = trabalhos.get(String(grupoId));
    if (!w) throw erro('Esse grupo não tem envio em andamento.', 404);
    if (w.situacao === 'enviando') {
      w.parar = true;
      w.controle.abort();
    }
    return { trabalho: vistaDoTrabalho(w) };
  }

  // O app vai fechar: para os envios e espera a mídia que está saindo terminar.
  async function pararTrabalhos() {
    const todos = [...trabalhos.values()];
    for (const w of todos) {
      w.parar = true;
      w.controle.abort();
    }
    await Promise.all(todos.map((w) => w.fim));
  }

  const envioDoTopico = (e, chat, topico) => String(e.chat) === String(chat) && String(e.topico ?? '') === String(topico ?? '');
  const ehMidia = (a) => a.tipo === 'foto' || a.tipo === 'video';

  // Pasta do tópico (grupo/tópico) e arquivos dela; { pasta: null } se o tópico ainda não tem pasta.
  async function arquivosDoTopico(g, t) {
    if (!g.modeloId || !g.pasta || !t.pasta) return { pasta: null, arquivos: [] };
    const pasta = `${g.pasta}/${t.pasta}`;
    try {
      return { pasta, arquivos: (await entregaveis.listar(g.modeloId, pasta)).arquivos };
    } catch {
      // Pasta apagada ou renomeada fora do app: o tópico fica sem histórico.
      return { pasta, arquivos: [] };
    }
  }

  // O que o app já mandou para o tópico (só o que o app mandou; o que foi postado direto no Telegram não aparece).
  async function conversa({ grupoId, topicoId }) {
    const { g } = exigirGrupo(grupoId);
    const t = g.topicos.find((x) => String(x.id) === String(topicoId));
    if (!t) throw erro('Tópico não encontrado.', 404);
    const { pasta, arquivos } = await arquivosDoTopico(g, t);
    // Os mesmos tópicos nos outros grupos da pasta contam como uma conversa só: o lote aparece uma vez.
    const irmaos = g.modeloId && g.pasta && t.pasta
      ? acharDestinos(g.modeloId, `${g.pasta}/${t.pasta}`)
      : [{ g, t }];
    const dosIrmaos = (e) => irmaos.some((x) => envioDoTopico(e, x.g.id, x.t.id));
    const arq = (a) => ({ nome: a.nome, tipo: a.tipo, url: a.url, caminho: `${pasta}/${a.nome}` });
    const lotes = new Map();
    let solto = 0;
    for (const a of arquivos.filter(ehMidia)) {
      for (const e of a.envios ?? []) {
        if (!dosIrmaos(e)) continue;
        // Envio antigo, sem lote: cada um vira uma mensagem própria.
        const chave = e.lote ?? `antigo-${solto++}`;
        if (!lotes.has(chave)) lotes.set(chave, { lote: chave, quando: e.quando, regioes: {}, grupos: new Map(), itens: new Map() });
        const m = lotes.get(chave);
        if (String(e.quando) < String(m.quando)) m.quando = e.quando;
        // Com o grupo ainda ligado, mostra o nome atual (com plano); senão o título guardado no envio.
        const atual = irmaos.find((x) => String(x.g.id) === String(e.chat))?.g;
        m.grupos.set(String(e.chat), atual ? grupoVisto(atual) : { id: e.chat, titulo: e.grupo ?? String(e.chat), nome: e.grupo ?? String(e.chat), plano: '' });
        // Cada região tem o seu texto; o primeiro envio de cada uma representa o lote.
        const regiao = e.regiao ?? 'br';
        m.regioes[regiao] ??= { legenda: e.legenda ?? '', legendaHtml: e.legendaHtml ?? null, botao: e.botao ?? null, botoes: e.botoes ?? (e.botao ? [e.botao] : []) };
        if (!m.itens.has(a.nome)) m.itens.set(a.nome, { ordem: e.ordem ?? 0, arquivo: arq(a) });
      }
    }
    const mensagens = [...lotes.values()]
      .map((m) => {
        const mostrado = m.regioes.br ?? Object.values(m.regioes)[0];
        return {
          lote: m.lote, quando: m.quando, legenda: mostrado.legenda, legendaHtml: mostrado.legendaHtml, botao: mostrado.botao, botoes: mostrado.botoes,
          regioes: m.regioes, grupos: [...m.grupos.values()],
          arquivos: [...m.itens.values()].sort((x, y) => x.ordem - y.ordem).map((i) => i.arquivo),
        };
      })
      .sort((x, y) => String(x.quando).localeCompare(String(y.quando)));
    // Enviada = já foi para todos os grupos da pasta; enviadaEm = em quantos já foi.
    const usadasDeBotao = g.modeloId && g.pasta && t.pasta ? midiasDeBotao(g.modeloId, g.pasta, t.pasta) : new Set();
    const midias = arquivos.filter(ehMidia).map((a) => {
      const enviosDe = (x) => (a.envios ?? []).filter((e) => envioDoTopico(e, x.g.id, x.t.id));
      const enviadaEm = irmaos.filter((x) => enviosDe(x).length).length;
      // emGrupos = ids dos grupos onde a mídia consta; manualEm = os que só têm a marca "já está no grupo" (dá para desmarcar).
      return {
        ...arq(a), enviado: enviadaEm === irmaos.length && enviadaEm > 0, enviadaEm, usadaEmBotao: usadasDeBotao.has(a.nome),
        emGrupos: irmaos.filter((x) => enviosDe(x).length).map((x) => x.g.id),
        manualEm: irmaos.filter((x) => enviosDe(x).length && enviosDe(x).every((e) => e.manual === true)).map((x) => x.g.id),
        // Quando e em que ordem a mídia saiu em cada grupo (a tela mostra "Neste grupo" na ordem em que foi postada).
        enviosPorGrupo: irmaos.flatMap((x) => enviosDe(x).map((e) => ({ grupoId: x.g.id, quando: e.quando, ordem: e.ordem ?? 0 }))),
      };
    });
    return {
      grupo: { id: g.id, titulo: g.titulo, nome: nomeDoGrupo(g) }, topico: { id: t.id, nome: t.nome }, pasta, mensagens, midias,
      historico: historicoDoTopico(g, t, arquivos),
      grupos: irmaos.map((x) => grupoVisto(x.g)),
    };
  }

  // A conversa pelo nome da pasta do tópico ("VIP/Fotinhas"), sem escolher um grupo.
  function conversaDaPasta({ modeloId, pasta }) {
    const alvos = acharDestinos(modeloId, pasta);
    if (!alvos.length) throw erro('Tópico não encontrado.', 404);
    return conversa({ grupoId: alvos[0].g.id, topicoId: alvos[0].t.id });
  }

  // Visão da pasta: os grupos dela e, por pasta de tópico, em quais grupos o tópico existe, em quais falta, e o que já foi enviado.
  async function resumoPasta({ modeloId, pasta }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const alvos = gruposDaPasta(modeloId, pasta ?? '');
    if (!alvos.length) throw erro('Pasta não encontrada.', 404);
    const nomePasta = alvos[0].g.pasta;
    let pastas = [];
    try {
      pastas = (await entregaveis.listar(modeloId, nomePasta)).pastas;
    } catch {
      // Pasta apagada ou renomeada fora do app: sem tópicos.
    }
    const topicos = [];
    // Por grupo: quantas mídias (e em quantos tópicos de mídias) ainda não constam como enviadas ali: "Enviar o que falta".
    const semEnvio = new Map(alvos.map(({ g }) => [String(g.id), { midias: 0, topicos: 0, ofertas: 0 }]));
    for (const p of pastas) {
      // Tópico excluído num grupo: esse grupo não entra na conta deste tópico (nem como "falta criar").
      const destinos = alvos.map(({ g }) => ({ g, t: g.topicos.find((x) => x.pasta && mesmoNome(x.pasta, p.nome)) })).filter((x) => x.t || !pastaExcluida(x.g, p.nome));
      let arquivos = [];
      try {
        const usadas = midiasDeBotao(modeloId, nomePasta, p.nome);
        arquivos = (await entregaveis.listar(modeloId, `${nomePasta}/${p.nome}`)).arquivos.filter(ehMidia).filter((a) => !usadas.has(a.nome));
      } catch {
        // Pasta sumiu no meio: conta zero.
      }
      let ultimo = null;
      for (const a of arquivos) {
        for (const e of a.envios ?? []) {
          if (destinos.some((x) => x.t && envioDoTopico(e, x.g.id, x.t.id)) && (!ultimo || String(e.quando) > String(ultimo.quando))) ultimo = { quando: e.quando, legenda: e.legenda ?? '', tipo: a.tipo };
        }
      }
      const ehOferta = destinos.some((x) => x.t?.tipo === 'oferta');
      // O estado do tópico em cada grupo (a tela do grupo mostra só o dela): quantas mídias constam ali e quantas faltam.
      // Grupo sem o tópico: falta tudo (é o que "Enviar o que falta" cria e manda).
      const porGrupo = destinos.map(({ g, t }) => {
        const enviadas = t ? arquivos.filter((a) => (a.envios ?? []).some((e) => envioDoTopico(e, g.id, t.id))).length : 0;
        // O último envio de mídia NESTE grupo (a tela mostra a data e "Foto"/"Vídeo" na linha do tópico).
        let ultimoAqui = null;
        if (t) {
          for (const a of arquivos) {
            for (const e of a.envios ?? []) {
              if (envioDoTopico(e, g.id, t.id) && (!ultimoAqui || String(e.quando) > String(ultimoAqui.quando))) ultimoAqui = { quando: e.quando, tipo: a.tipo };
            }
          }
        }
        return {
          grupoId: g.id, topicoId: t?.id ?? null, existe: !!t, ultimo: ultimoAqui,
          nome: t && t.nome !== SEM_NOME ? t.nome : nomeDoTopicoNosIrmaos(g, p.nome),
          icone: t ? iconeVisto(t) : iconeDosIrmaos(g, p.nome),
          naPasta: arquivos.length, enviadas, faltam: arquivos.length - enviadas,
          ofertaPublicadaEm: t?.oferta?.messageId ? (t.oferta.publicadaEm ?? t.oferta.atualizadaEm ?? null) : null,
          ofertaManual: situacaoOferta(t) === 'manual',
        };
      });
      // Oferta que "Enviar o que falta" publicaria neste grupo (tem texto guardado e ainda não está nele).
      if (ehOferta) for (const { g } of destinos) if (ofertaParaGrupo(g, p.nome)?.html !== undefined) semEnvio.get(String(g.id)).ofertas += 1;
      for (const x of porGrupo) {
        if (!x.faltam) continue;
        const conta = semEnvio.get(String(x.grupoId));
        conta.midias += x.faltam;
        conta.topicos += 1;
      }
      topicos.push({
        porGrupo,
        icone: porGrupo.find((x) => x.icone)?.icone ?? null,
        nome: p.nome,
        tipo: ehOferta ? 'oferta' : 'midias',
        grupos: destinos.filter((x) => x.t).map((x) => ({ grupoId: x.g.id, topicoId: x.t.id })),
        faltam: destinos.filter((x) => !x.t).map((x) => ({ grupoId: x.g.id, titulo: x.g.titulo, nome: nomeDoGrupo(x.g) })),
        ultimo, naPasta: arquivos.length,
        enviadas: arquivos.filter((a) => (a.envios ?? []).some((e) => destinos.some((x) => x.t && envioDoTopico(e, x.g.id, x.t.id)))).length,
      });
    }
    // Tópicos dos grupos que ainda não têm pasta (ex.: "Tópico sem nome"): a tela deixa dar nome.
    const semPasta = [];
    for (const { g } of alvos) for (const t of g.topicos) if (!t.pasta) semPasta.push({ grupoId: g.id, grupoTitulo: g.titulo, grupoNome: nomeDoGrupo(g), topicoId: t.id, nome: t.nome });
    return {
      pasta: nomePasta,
      grupos: alvos.map(({ g }) => ({ ...grupoVisto(g), membros: g.membros ?? null, semEnvio: semEnvio.get(String(g.id)), trabalho: trabalhoDoGrupo(g) })),
      topicos, semPasta,
    };
  }

  // Uma linha por tópico do grupo: última coisa enviada e quantas mídias há na pasta. Com o grupo ligado a um conteúdo, cada
  // tópico também diz o estado NESTE grupo (tipo, ícone, enviadas, faltam, oferta publicada) e `naoExistem` lista os tópicos
  // do conteúdo que ainda não existem aqui; `semEnvio` e `trabalho` são os mesmos do resumo do conteúdo.
  async function resumo({ grupoId }) {
    const { g } = exigirGrupo(grupoId);
    const topicos = [];
    let doConteudo = null;
    if (g.modeloId && g.pasta) doConteudo = await resumoPasta({ modeloId: g.modeloId, pasta: g.pasta }).catch(() => null);
    const aqui = (x) => x.porGrupo.find((y) => String(y.grupoId) === String(g.id));
    const doTopico = (t) => {
      const x = doConteudo?.topicos.find((y) => y.porGrupo.some((z) => String(z.grupoId) === String(g.id) && String(z.topicoId) === String(t.id)));
      const e = x ? aqui(x) : null;
      return e ? { tipo: x.tipo, noGrupo: true, enviadas: e.enviadas, faltam: e.faltam, ofertaPublicadaEm: e.ofertaPublicadaEm, ofertaManual: e.ofertaManual } : { tipo: t.tipo === 'oferta' ? 'oferta' : 'midias' };
    };
    for (const t of g.topicos) {
      const { arquivos } = await arquivosDoTopico(g, t);
      let ultimo = null;
      for (const a of arquivos.filter(ehMidia)) {
        for (const e of a.envios ?? []) {
          if (envioDoTopico(e, g.id, t.id) && (!ultimo || String(e.quando) > String(ultimo.quando))) ultimo = { quando: e.quando, legenda: e.legenda ?? '', tipo: a.tipo };
        }
      }
      topicos.push({ id: t.id, nome: t.nome, pasta: t.pasta ?? null, icone: iconeVisto(t), ultimo, naPasta: arquivos.filter(ehMidia).length, ...doTopico(t) });
    }
    const naoExistem = (doConteudo?.topicos ?? []).filter((x) => aqui(x) && !aqui(x).existe).map((x) => ({ pasta: x.nome, ...aqui(x), tipo: x.tipo }));
    return {
      grupo: { ...grupoVisto(g), membros: g.membros ?? null },
      pasta: g.pasta ?? null,
      outros: (doConteudo?.grupos ?? []).filter((x) => String(x.id) !== String(g.id)),
      semEnvio: doConteudo?.grupos.find((x) => String(x.id) === String(g.id))?.semEnvio ?? { midias: 0, topicos: 0, ofertas: 0 },
      trabalho: trabalhoDoGrupo(g),
      topicos, naoExistem,
    };
  }

  // ---------- Histórico do tópico ----------
  // Os envios de mídia estão em entregaveis.json; o que não é arquivo (texto, enquete, mensagem com botão) fica aqui, no tópico:
  // { tipo, quando, mensagem, ... }. No máximo 300 por tópico.
  const MAX_HISTORICO = 300;
  function anotar(t, registro) {
    (t.historico ??= []).push({ quando: new Date().toISOString(), ...registro });
    if (t.historico.length > MAX_HISTORICO) t.historico.splice(0, t.historico.length - MAX_HISTORICO);
  }

  const escolherGrupos = (todos, idsGrupos) => {
    const escolhidos = Array.isArray(idsGrupos) ? todos.filter(({ g }) => idsGrupos.map(String).includes(String(g.id))) : todos;
    if (!escolhidos.length) throw erro('Escolha pelo menos um grupo.');
    return escolhidos;
  };

  // Só texto no tópico (sendMessage, HTML limpo). Um grupo que falha não impede os outros.
  async function enviarTexto({ modeloId, pasta, html, grupos: idsGrupos = null }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Esta pasta não é um tópico do VIP.');
    const escolhidos = escolherGrupos(todos, idsGrupos);
    const limpo = limparHtmlTelegram(html);
    const visivel = textoVisivel(limpo);
    if (!visivel.trim()) throw erro('Escreva o texto da mensagem.');
    if (visivel.length > LIMITE_TEXTO) throw erro(`O texto passa de ${LIMITE_TEXTO} letras (tem ${visivel.length}). Encurte para enviar.`);
    const porGrupo = [];
    let primeiroErro = null;
    for (const { b, g, t } of escolhidos) {
      try {
        const msg = await chamar(b, 'sendMessage', { chat_id: g.id, message_thread_id: t.id, text: limpo, parse_mode: 'HTML' });
        anotar(t, { tipo: 'texto', html: limpo, mensagem: msg?.message_id ?? null });
        porGrupo.push({ grupo: grupoVisto(g), ok: true, erro: null });
      } catch (e) {
        primeiroErro ??= e;
        porGrupo.push({ grupo: grupoVisto(g), ok: false, erro: e.message });
      }
    }
    gravar();
    if (!porGrupo.some((r) => r.ok)) throw primeiroErro;
    return { porGrupo };
  }

  // Enquete no tópico (sendPoll): pergunta, de 2 a 10 opções, várias respostas e anônima.
  async function enviarEnquete({ modeloId, pasta, pergunta, opcoes, multipla = false, anonima = true, grupos: idsGrupos = null }) {
    const todos = acharDestinos(modeloId, pasta);
    if (!todos.length) throw erro('Esta pasta não é um tópico do VIP.');
    const escolhidos = escolherGrupos(todos, idsGrupos);
    const q = String(pergunta ?? '').trim();
    const lista = (Array.isArray(opcoes) ? opcoes : []).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!q || q.length > 300) throw erro('A pergunta precisa ter de 1 a 300 letras.');
    if (lista.length < 2 || lista.length > 10) throw erro('Use de 2 a 10 opções.');
    if (lista.some((x) => x.length > 100)) throw erro('Cada opção pode ter até 100 letras.');
    const porGrupo = [];
    let primeiroErro = null;
    for (const { b, g, t } of escolhidos) {
      try {
        const msg = await chamar(b, 'sendPoll', {
          chat_id: g.id, message_thread_id: t.id, question: q, options: lista.map((text) => ({ text })),
          is_anonymous: anonima !== false, allows_multiple_answers: multipla === true,
        });
        anotar(t, { tipo: 'enquete', pergunta: q, opcoes: lista, multipla: multipla === true, anonima: anonima !== false, mensagem: msg?.message_id ?? null });
        porGrupo.push({ grupo: grupoVisto(g), ok: true, erro: null });
      } catch (e) {
        primeiroErro ??= e;
        porGrupo.push({ grupo: grupoVisto(g), ok: false, erro: e.message });
      }
    }
    gravar();
    if (!porGrupo.some((r) => r.ok)) throw primeiroErro;
    return { porGrupo };
  }

  // Tudo o que já foi postado neste grupo e tópico, do mais antigo ao mais novo: mídias (um lote = um item), texto, enquete e
  // mensagem com botão. As mídias marcadas com "já postei" também entram (manual: true).
  function historicoDoTopico(g, t, arquivos) {
    const itens = [];
    const lotes = new Map();
    let solto = 0;
    for (const a of arquivos.filter(ehMidia)) {
      for (const e of a.envios ?? []) {
        // A mídia de uma mensagem com botão aparece na própria mensagem (registro do tópico), não solta.
        if (!envioDoTopico(e, g.id, t.id) || e.oferta) continue;
        const chave = e.lote ?? `antigo-${solto++}`;
        if (!lotes.has(chave)) {
          const item = { tipo: 'midia', quando: e.quando, ordem: 0, arquivos: [], html: e.legendaHtml ?? escapar(e.legenda ?? ''), botoes: e.botoes ?? (e.botao ? [e.botao] : []), manual: e.manual === true, mensagem: e.mensagem ?? null };
          lotes.set(chave, item);
          itens.push(item);
        }
        lotes.get(chave).arquivos.push({ nome: a.nome, ordem: e.ordem ?? 0 });
      }
    }
    for (const m of lotes.values()) m.arquivos = m.arquivos.sort((x, y) => x.ordem - y.ordem).map((x) => x.nome);
    for (const h of t.historico ?? []) {
      itens.push({ ...h, ordem: 0, editavel: h.tipo === 'botao' && !!h.mensagem && String(t.oferta?.messageId) === String(h.mensagem) });
    }
    return itens.sort((x, y) => String(x.quando).localeCompare(String(y.quando)));
  }

  // ---------- Modelos de post (por modelo) ----------
  const nomePost = (v) => String(v ?? '').trim().slice(0, 60);
  // Um modelo de post guarda o texto e os botões de cada região: { id, nome, br: { html, botoes }, gringo: { html, botoes } }.
  // Os antigos (html e botoes soltos) valem como BR.
  const semTexto = () => ({ html: '', botoes: [] });
  const postNormal = (p) => (p.br || p.gringo
    ? { id: p.id, nome: p.nome, br: p.br ?? semTexto(), gringo: p.gringo ?? semTexto() }
    : { id: p.id, nome: p.nome, br: { html: p.html ?? '', botoes: p.botoes ?? [] }, gringo: semTexto() });
  const listaPosts = (modeloId) => (postsGuardados()[modeloId] ?? []).map(postNormal)
    .map((p) => ({ ...p, br: { ...p.br, botoes: comLinksAtuais(modeloId, p.br.botoes) }, gringo: { ...p.gringo, botoes: comLinksAtuais(modeloId, p.gringo.botoes) } }));

  function posts({ modeloId }) {
    return { posts: listaPosts(modeloId) };
  }

  // Salvar com um nome que já existe troca o modelo antigo (mesmo id). Aceita { br, gringo } ou o formato antigo (html, botoes, botao = BR).
  function salvarPost({ modeloId, nome, br, gringo, html, botoes, botao }) {
    if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
    const limpo = nomePost(nome);
    if (!limpo) throw erro('Escreva um nome para o modelo de post.');
    const regiao = (x) => { const r = textoDaRegiao(x?.html, x?.botoes, x?.botao, modeloId); return { html: r.html, botoes: r.btns }; };
    const textos = br || gringo ? { br: regiao(br), gringo: regiao(gringo) } : { br: regiao({ html, botoes, botao }), gringo: semTexto() };
    const todos = (postsGuardados()[modeloId] ??= []);
    const igual = todos.find((p) => mesmoNome(p.nome, limpo));
    const novo = { id: igual?.id ?? crypto.randomUUID(), nome: limpo, ...textos };
    if (igual) {
      // O registro antigo (html e botoes soltos) sai.
      for (const k of Object.keys(igual)) delete igual[k];
      Object.assign(igual, novo);
    } else {
      todos.push(novo);
    }
    gravarPosts();
    return { posts: listaPosts(modeloId), post: novo };
  }

  function apagarPost({ modeloId, id }) {
    const todos = postsGuardados()[modeloId] ?? [];
    const k = todos.findIndex((p) => p.id === id);
    if (k < 0) throw erro('Modelo de post não encontrado.', 404);
    todos.splice(k, 1);
    gravarPosts();
    return { posts: listaPosts(modeloId) };
  }

  // ---------- Chat com quem escreve no privado do bot ----------
  // Mídia dos leads nunca é baixada nem guardada: vira só o tipo (e a legenda, que vem em texto).
  function dadosDaMensagem(msg) {
    if (msg.photo?.length) return { tipo: 'foto', fileId: null };
    if (msg.video || msg.video_note || msg.animation) return { tipo: 'video', fileId: null };
    if (msg.voice || msg.audio) return { tipo: 'voz', fileId: null };
    if (msg.sticker) return { tipo: 'figurinha', fileId: null };
    if (msg.document) return { tipo: 'arquivo', fileId: null };
    if (msg.text !== undefined) return { tipo: 'texto', fileId: null };
    return { tipo: 'outro', fileId: null };
  }
  const textoDaMensagem = (msg) => msg.text ?? msg.caption ?? (msg.sticker?.emoji ? `${msg.sticker.emoji} (figurinha)` : '');
  const resumoDe = (m) => m.texto || ({ foto: '📷 Foto', video: '🎥 Vídeo', voz: '🎤 Áudio', audio: '🎤 Áudio', figurinha: '🏷️ Figurinha', arquivo: '📎 Arquivo' }[m.tipo] ?? 'Mensagem de outro tipo');

  function guardarMensagem(c, m) {
    c.mensagens.push(m);
    // Só as 300 mais novas ficam (as mais antigas saem).
    if (c.mensagens.length > MAX_MENSAGENS) c.mensagens.splice(0, c.mensagens.length - MAX_MENSAGENS);
  }

  // Mensagem no privado do bot (ou edição dela) vira conversa. Devolve true se mexeu nas conversas.
  function tratarPrivada(modeloId, u) {
    const msg = u.message ?? u.edited_message;
    if (!msg || msg.chat?.type !== 'private') return false;
    const userId = String(msg.chat.id);
    const c = ((conversas()[modeloId] ??= {})[userId] ??= { nome: '', usuario: null, foto: null, naoLidas: 0, mensagens: [] });
    const de = msg.from ?? msg.chat;
    c.nome = [de.first_name, de.last_name].filter(Boolean).join(' ') || c.nome || de.username || userId;
    c.usuario = de.username ?? c.usuario ?? null;
    const antiga = c.mensagens.find((m) => m.id === msg.message_id && m.de === 'lead');
    if (u.edited_message) {
      if (antiga) Object.assign(antiga, { texto: textoDaMensagem(msg), editada: true });
      return true;
    }
    if (antiga) return true;
    guardarMensagem(c, {
      id: msg.message_id, de: 'lead', texto: textoDaMensagem(msg), ...dadosDaMensagem(msg),
      quando: msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
    });
    c.naoLidas = (c.naoLidas ?? 0) + 1;
    return true;
  }

  const conversaDe = (modeloId, userId) => conversas()[modeloId]?.[String(userId)] ?? null;
  const exigirConversa = (modeloId, userId) => conversaDe(modeloId, userId) ?? (() => { throw erro('Conversa não encontrada.', 404); })();
  function exigirBotLigado(modeloId) {
    const b = bots()[modeloId];
    if (!b?.token) throw erro('Ligue o bot do VIP primeiro.');
    return b;
  }
  // A pessoa bloqueou o bot: o Telegram responde 403 ("bot was blocked by the user").
  const erroDoChat = (e) => (e?.codigo === 403 || /blocked by the user|user is deactivated/i.test(e?.original ?? '') ? erro('Essa pessoa bloqueou o bot.', 409) : e);

  // Lista de conversas, a mais recente primeiro, e o total de não lidas. Sem modeloId junta os bots de todas as modelos.
  function chats({ modeloId } = {}) {
    const ids = modeloId ? [modeloId] : Object.keys(conversas());
    const lista = ids.flatMap((id) => Object.entries(conversas()[id] ?? {}).map(([userId, c]) => {
      const ultima = c.mensagens.at(-1) ?? null;
      return {
        modeloId: id, bot: bots()[id]?.bot ?? null, userId, nome: c.nome, usuario: c.usuario ?? null, foto: c.foto ?? null, naoLidas: c.naoLidas ?? 0,
        ultima: ultima ? { texto: resumoDe(ultima), tipo: ultima.tipo, de: ultima.de } : null, quando: ultima?.quando ?? null,
      };
    })).sort((a, b) => String(b.quando ?? '').localeCompare(String(a.quando ?? '')));
    return { chats: lista, naoLidas: lista.reduce((n, c) => n + c.naoLidas, 0) };
  }

  // Abrir a conversa zera as não lidas. Mensagens antigas com arquivo guardado só mostram o tipo (fileId não sai daqui).
  function chat({ modeloId, userId }) {
    const c = exigirConversa(modeloId, userId);
    if (c.naoLidas) {
      c.naoLidas = 0;
      gravarConversas();
    }
    return {
      modeloId, bot: bots()[modeloId]?.bot ?? null, userId: String(userId), nome: c.nome, usuario: c.usuario ?? null,
      mensagens: c.mensagens.map(({ fileId, ...m }) => ({ ...m, texto: m.texto || (m.tipo === 'texto' ? '' : resumoDe(m)) })),
    };
  }

  async function responder({ modeloId, userId, texto }) {
    const c = exigirConversa(modeloId, userId);
    const b = exigirBotLigado(modeloId);
    const limpo = String(texto ?? '').trim();
    if (!limpo) throw erro('Escreva a mensagem.');
    if (limpo.length > 4096) throw erro('A mensagem passa de 4096 letras.');
    let r;
    try {
      r = await chamar(b, 'sendMessage', { chat_id: Number(userId), text: limpo });
    } catch (e) {
      throw erroDoChat(e);
    }
    const mensagem = { id: r.message_id, de: 'ela', texto: limpo, tipo: 'texto', fileId: null, quando: new Date().toISOString() };
    guardarMensagem(c, mensagem);
    gravarConversas();
    return { mensagem };
  }

  // O bot de uma modelo (sem o token). Modelo sem bot: { configurado: false, grupos: [] }.
  function publico(modeloId) {
    const b = bots()[modeloId];
    return {
      modeloId,
      configurado: !!b?.token,
      bot: b?.bot ?? null,
      grupos: (b?.grupos ?? []).map((g) => ({
        id: g.id, titulo: g.titulo, forum: !!g.forum, admin: !!g.admin, podeTopicos: !!g.podeTopicos, membros: g.membros ?? null,
        modeloId: g.modeloId ?? null, pasta: g.pasta ?? null, regiao: regiaoDe(g), plano: g.plano ?? '', nome: nomeDoGrupo(g), link: linkDoGrupo(g),
        topicos: g.topicos.map((t) => ({ id: t.id, nome: t.nome, pasta: t.pasta ?? null, tipo: t.tipo === 'oferta' ? 'oferta' : 'midias', icone: iconeVisto(t), botao: t.botao ?? null, botoes: t.botoes ?? (t.botao ? [t.botao] : []) })),
      })),
      // Links guardados da modelo (o primeiro pode ser o "Bot de vendas" do cadastro, fixo).
      links: listaLinks(modeloId),
      // Estrutura padrão (para modelos novas): { <nome da pasta>: [nomes de tópicos] }.
      padrao: config.padrao ?? {},
    };
  }

  // Um por modelo cadastrada (cartão de Ajustes e aba VIP).
  function publicoTodos() {
    return { modelos: Object.fromEntries(modelos.listar().map((m) => [m.id, publico(m.id)])) };
  }

  return { definirToken, desligar, desativarWebhook, escutar, iniciar, parar: async () => { await pararTrabalhos(); await pararEscuta(); }, procurar, posts, salvarPost, apagarPost, chats, chat, responder, nomearTopico, ligarGrupo, definirPlano, criarTopico, criarTopicoNoGrupo, definirIconeTopico, iconesTopico, definirPadrao, aoCriarPasta, aoRenomearPasta, destinoDaPasta, enviar, enviarTexto, enviarEnquete, marcarJaNoGrupo, marcarTudoNoGrupo, copiarDeGrupo, renomearTopico, excluirTopico, salvarRascunhoOferta, marcarOfertaManual, iniciarFalta, estadoFalta, pararFalta, publicarOferta, links, salvarLink, apagarLink, conversa, conversaDaPasta, resumo, resumoPasta, publico, publicoTodos, pastaSugerida };
}

module.exports = { criarBotVip, pastaSugerida, sugerirRegiao, sugerirPlano, limparHtmlTelegram, textoVisivel };
