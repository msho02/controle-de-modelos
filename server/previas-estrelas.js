// Prévias gringas com Estrelas: uma fila simples por modelo. Cada mídia entra na próxima vaga livre
// (3 posts por dia, nas faixas da manhã, da tarde e da noite dos EUA, em horário de Brasília). As normais
// saem sem legenda (mais ou menos 1 em cada 3 ganha uma legenda curta em inglês de um banco) e as marcadas
// como pagas saem como mídia paga em Estrelas (sendPaidMedia). Quem posta é a nuvem: este módulo guarda a
// fila em biblioteca/previas-estrelas.json, sobe a mídia para a reserva e monta a lista que o PC manda ao worker.
const crypto = require('node:crypto');
const { erro, lerJson, gravarJson } = require('./base');
const { arrumarLinkTelegram, MENSAGEM_LINK_RUIM } = require('./link-telegram');
const { ATRASO_PREVIA } = require('../nuvem/comum');
const { HUMORES, ENQUETE_PAIS, ENQUETES_PADRAO, sortearHumores } = require('./semana-previas');

// Três vagas por dia (horário de Brasília): manhã, tarde e noite dos EUA.
const FAIXAS = [{ de: '11:02', ate: '11:58' }, { de: '17:02', ate: '17:58' }, { de: '22:02', ate: '22:58' }];
// A enquete tem a sua faixa (vaga 3), que não ocupa vaga de mídia.
const FAIXA_ENQUETE = { de: '14:02', ate: '14:58' };
const VAGA_ENQUETE = 3;
const LIMITE_PERGUNTA = 300;
const LIMITE_OPCAO = 100;
const MAX_DIAS_SEMANA = 7;
const MAX_MIDIAS_SEMANA = 21;
const MAX_ENQUETES_SEMANA = 3;
// A enquete "de onde você é" não se repete antes de 21 dias.
const DIAS_SEM_REPETIR_PAIS = 21;
const MONTAGEM_INTERROMPIDA = 'A montagem foi interrompida. Toque em Montar a semana de novo.';
const LEGENDAS_PADRAO = [
  'good morning ☀️', 'lazy sunday', 'new set soon', 'just woke up', 'miss me?', 'golden hour', 'after gym', "today's mood",
  'coffee first', 'night in', 'feeling cute', 'sun kissed', 'sweet dreams 🌙', 'hi there', 'what do you think?', 'soft day',
  'weekend mode', 'new hair day', 'post workout glow', 'cozy', 'up late', 'thinking of you', 'beach day', 'little preview',
  'fresh out the shower', 'mirror moment', 'sleepy', 'be nice', 'good night', 'say hi',
];
const LIMITE_LEGENDA = 200;
const MAX_LEGENDAS = 200;
// Botão de link para o bot de vendas, embaixo de toda mídia (enquete não leva). Sem texto próprio, gira entre estes.
const CTAS_PADRAO = ['chat with me 💌', 'come say hi 🤍', 'talk to me 🙈', 'message me here 💌', 'see more of me ✨', 'i reply here 🫶'];
const LIMITE_CTA_TEXTO = 40;

// Link do bot: aceita @nome, t.me/nome, site sem https:// etc. Devolve o link completo ou null se não presta.
const urlDoBot = (valor) => arrumarLinkTelegram(valor);
const PRECO_PADRAO = 100;
const PRECO_MAXIMO = 25000;
// Quanto cada Estrela rende em dólar (o dono digita em dólar; a fila guarda Estrelas).
const DOLAR_POR_ESTRELA = 0.013;
const MIN = 60000;
const DIA = 24 * 60 * MIN;
const ADIANTE_MAXIMO = 8 * DIA;
// A vaga precisa estar pelo menos 10 minutos adiante para dar tempo de a nuvem receber.
const FOLGA_VAGA = 10 * MIN;
// Falhou ao subir para a reserva: espera antes de tentar de novo.
const ESPERA_RESERVA = 10 * MIN;
const DIAS_PROCURADOS = 400;

const minutos = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// Minuto dentro da faixa da vaga: fixo por modelo, dia e vaga, nunca múltiplo de 5 (nada de :00, :15, :30).
function horaNaVaga(modeloId, data, vaga) {
  const { de, ate } = vaga === VAGA_ENQUETE ? FAIXA_ENQUETE : FAIXAS[vaga];
  const opcoes = [];
  for (let m = minutos(de); m <= minutos(ate); m++) if (m % 5) opcoes.push(hhmm(m));
  return opcoes[crypto.createHash('sha1').update(`${modeloId}|${data}|${vaga}`).digest().readUInt32BE(0) % opcoes.length];
}

// Horário do item em milissegundos (Brasília, -03:00).
const quandoDe = (item) => Date.parse(`${item.data}T${item.hora}:00-03:00`);

const somarDias = (data, n) => new Date(Date.parse(`${data}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);

function criarPreviasEstrelas({ arquivo, existeModelo, midiaDePrevias, botPrevias, escritor = null, nomeDaModelo = (id) => id, linkDoBot = () => '', relogio = () => new Date(), sorteio = Math.random }) {
  const dados = lerJson(arquivo, { versao: 1, modelos: {} });
  dados.versao = 1;
  dados.modelos ??= {};

  const gravar = () => gravarJson(arquivo, dados);
  // Montagens em andamento (só na memória): modeloId -> promessa.
  const tarefas = new Map();
  const iso = () => relogio().toISOString();
  const agoraMs = () => relogio().getTime();
  // "Hoje" em Brasília.
  const hoje = () => new Date(agoraMs() - 3 * 3600000).toISOString().slice(0, 10);

  function modelo(modeloId) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    return modeloId;
  }

  // Os dados da modelo (criados na primeira vez que alguém mexe; só vão ao arquivo quando gravar() roda).
  function da(modeloId) {
    const d = dados.modelos[modeloId] ??= { preco: PRECO_PADRAO, legendas: null, itens: [] };
    d.preco ??= PRECO_PADRAO;
    d.legendas ??= null;
    d.itens ??= [];
    d.marcas ??= {};
    d.humores ??= {};
    d.montagem ??= null;
    d.motor ??= null;
    d.cta ??= { url: '', texto: '' };
    return d;
  }

  // O link do botão: o digitado nas Prévias; sem ele, o link do bot do cadastro da modelo (Ajustes > Modelos).
  const urlDoCta = (modeloId, d) => urlDoBot(d.cta?.url) ?? urlDoBot(linkDoBot(modeloId));
  // Texto do botão de cada mídia da modelo (item.id -> texto), ou null sem link. O rodízio é fixo pelo id do item
  // (não muda a cada sincronização) e não repete o do item anterior do mesmo dia.
  function botoesDe(modeloId, d) {
    if (!urlDoCta(modeloId, d)) return null;
    const mapa = new Map();
    const proprio = String(d.cta?.texto ?? '').trim();
    let anterior = null;
    for (const item of [...d.itens].filter((i) => !ehEnquete(i)).sort((a, b) => quandoDe(a) - quandoDe(b))) {
      if (proprio) { mapa.set(item.id, proprio); continue; }
      let n = crypto.createHash('sha1').update(item.id).digest().readUInt32BE(0) % CTAS_PADRAO.length;
      if (anterior?.data === item.data && anterior.n === n) n = (n + 1) % CTAS_PADRAO.length;
      mapa.set(item.id, CTAS_PADRAO[n]);
      anterior = { data: item.data, n };
    }
    return mapa;
  }

  // "Escrevendo" no arquivo sem tarefa viva: o app foi fechado no meio, então vira erro.
  function conferirMontagem(modeloId, d) {
    if (d.montagem?.situacao !== 'escrevendo' || tarefas.has(modeloId)) return false;
    d.montagem = { situacao: 'erro', motor: d.montagem.motor, erro: MONTAGEM_INTERROMPIDA, quando: iso() };
    return true;
  }
  let mudouAoCarregar = false;
  for (const [id, d] of Object.entries(dados.modelos)) mudouAoCarregar = conferirMontagem(id, d) || mudouAoCarregar;
  if (mudouAoCarregar) gravar();

  const enviado = (item) => !!item.envio || item.auto?.situacao === 'enviada';
  const ehEnquete = (item) => item.tipo === 'enquete';
  const postadasDe = (modeloId) => midiaDePrevias.postadas?.(modeloId) ?? [];
  const legendasEmUso = (d) => (d.legendas?.length ? d.legendas : LEGENDAS_PADRAO);

  // Primeira vaga (dia + 1 das 3) depois de agora + 10 min que nenhum item da modelo ocupa. Item enviado também ocupa.
  function proximaVaga(modeloId, d, ignorar = null) {
    const limite = agoraMs() + FOLGA_VAGA;
    const ocupadas = new Set(d.itens.filter((i) => i !== ignorar).map((i) => `${i.data}|${i.vaga}`));
    for (let n = 0; n < DIAS_PROCURADOS; n++) {
      const data = somarDias(hoje(), n);
      for (let vaga = 0; vaga < FAIXAS.length; vaga++) {
        if (ocupadas.has(`${data}|${vaga}`)) continue;
        const hora = horaNaVaga(modeloId, data, vaga);
        if (Date.parse(`${data}T${hora}:00-03:00`) > limite) return { data, hora, vaga };
      }
    }
    throw erro('Não achei vaga livre nos próximos dias.');
  }

  // Próximo dia (de hoje em diante) sem enquete, com o horário da enquete ainda adiante.
  function proximaVagaEnquete(modeloId, d, ignorar = null) {
    const limite = agoraMs() + FOLGA_VAGA;
    const comEnquete = new Set(d.itens.filter((i) => i !== ignorar && ehEnquete(i)).map((i) => i.data));
    for (let n = 0; n < DIAS_PROCURADOS; n++) {
      const data = somarDias(hoje(), n);
      if (comEnquete.has(data)) continue;
      const hora = horaNaVaga(modeloId, data, VAGA_ENQUETE);
      if (Date.parse(`${data}T${hora}:00-03:00`) > limite) return { data, hora, vaga: VAGA_ENQUETE };
    }
    throw erro('Não achei dia livre para a enquete nos próximos dias.');
  }

  // A reserva guardada é desta mídia e do canal de reserva atual (a paga também precisa do file_id)?
  function reservaValida(item, reservaChat) {
    const r = item.reserva;
    if (!r?.chat || !r.mensagem) return false;
    if (reservaChat == null || String(r.chat) !== String(reservaChat)) return false;
    if ((r.midiaId ?? null) !== item.midiaId) return false;
    return !item.paga || !!r.fileId;
  }

  function publico(item, reservaChat, botoes) {
    const enquete = ehEnquete(item);
    return {
      // O texto do botão do bot que vai sair embaixo da mídia (null sem link do bot). Enquete não tem.
      ...(enquete ? {} : { botao: botoes?.get(item.id) ?? null }),
      id: item.id, midiaId: item.midiaId, tipo: item.tipo, paga: !!item.paga, legenda: item.legenda ?? '',
      data: item.data, hora: item.hora, quando: quandoDe(item),
      situacao: item.auto?.situacao ?? 'fila', erro: item.auto?.erro ?? null,
      // Enquete não usa a reserva: está sempre "pronta".
      naReserva: enquete ? true : reservaValida(item, reservaChat),
      ...(item.rascunho ? { rascunho: true } : {}),
      ...(enquete ? { pergunta: item.pergunta, opcoes: item.opcoes, tipoEnquete: item.tipoEnquete } : {}),
    };
  }

  // Mídias esperando (prontas e fora da fila), na ordem da biblioteca.
  function esperandoDe(modeloId, d) {
    const usadas = new Set(d.itens.filter((i) => !ehEnquete(i)).map((i) => i.midiaId));
    return midiaDePrevias.fila(modeloId).filter((id) => !usadas.has(id));
  }

  function obter(modeloId) {
    modelo(modeloId);
    const d = da(modeloId);
    let mudou = conferirMontagem(modeloId, d);
    const reservaChat = botPrevias.publico().reserva;
    const botoes = botoesDe(modeloId, d);
    const itens = d.itens.map((i) => publico(i, reservaChat, botoes)).sort((a, b) => a.quando - b.quando);
    const esperando = esperandoDe(modeloId, d);
    // Marca de mídia que não está mais esperando não vale mais.
    for (const id of Object.keys(d.marcas)) {
      if (!esperando.includes(id)) {
        delete d.marcas[id];
        mudou = true;
      }
    }
    if (mudou) gravar();
    // O dólar digitado só vale enquanto ainda bate com as Estrelas guardadas.
    const precoUsd = d.precoUsd != null && Math.round(d.precoUsd / DOLAR_POR_ESTRELA) === d.preco ? d.precoUsd : null;
    return {
      preco: d.preco,
      precoUsd,
      legendas: legendasEmUso(d),
      legendasPadrao: !d.legendas?.length,
      // Botão do bot embaixo de toda mídia: url = a que vale (a digitada ou a do cadastro da modelo), urlPropria = a digitada aqui.
      cta: { url: urlDoCta(modeloId, d) ?? '', urlPropria: d.cta?.url ?? '', texto: d.cta?.texto ?? '', padrao: [...CTAS_PADRAO] },
      itens,
      esperando,
      // Marca de cada mídia esperando: 'normal' (padrão), 'paga' ou 'fora' (não entra na semana).
      marcas: Object.fromEntries(esperando.map((id) => [id, d.marcas[id] ?? 'normal'])),
      humores: { ...d.humores },
      listaHumores: HUMORES.map(({ id, nome, emoji }) => ({ id, nome, emoji })),
      montagem: d.montagem ? { ...d.montagem } : null,
      motor: d.motor,
      rascunhos: d.itens.filter((i) => i.rascunho).length,
      voltam: postadasDe(modeloId).length,
    };
  }

  function sortearLegenda(d, ordenados) {
    if (sorteio() >= 1 / 3) return '';
    const lista = legendasEmUso(d);
    let i = Math.floor(sorteio() * lista.length);
    // Não repete a legenda da última mídia da fila que ganhou uma.
    const anterior = ordenados.filter((x) => x.legenda).at(-1)?.legenda;
    if (lista.length > 1 && lista[i] === anterior) i = (i + 1) % lista.length;
    return lista[i];
  }

  function adicionar({ modeloId, midiaIds, paga }) {
    modelo(modeloId);
    const d = da(modeloId);
    if (tarefas.has(modeloId)) throw erro('Estou montando a semana. Espere terminar para pôr mais mídias na fila.');
    const marcarPaga = !!paga;
    let entrou = 0;
    for (const id of [...new Set(Array.isArray(midiaIds) ? midiaIds : [])]) {
      const m = midiaDePrevias.midia(id);
      if (!m || m.modeloId !== modeloId || m.postada) continue;
      if (d.itens.some((i) => i.midiaId === id && i.auto?.situacao !== 'perdida')) continue;
      const vaga = proximaVaga(modeloId, d);
      const ordenados = [...d.itens].sort((a, b) => quandoDe(a) - quandoDe(b));
      d.itens.push({
        id: `e-${crypto.randomUUID()}`, midiaId: id, tipo: m.tipo === 'video' ? 'video' : 'foto', paga: marcarPaga,
        legenda: marcarPaga ? '' : sortearLegenda(d, ordenados), ...vaga, criadoEm: iso(),
      });
      entrou++;
    }
    if (!entrou) throw erro('Nenhuma mídia nova para pôr na fila.');
    gravar();
    return obter(modeloId);
  }

  function achar(modeloId, id) {
    modelo(modeloId);
    const d = da(modeloId);
    const item = d.itens.find((i) => i.id === id);
    if (!item) throw erro('Essa mídia não está na fila.', 404);
    return { d, item };
  }

  // Opções de enquete: lista ou texto com uma por linha. De 2 a 10, cada uma até 100 letras.
  function opcoesValidas(opcoes) {
    const linhas = typeof opcoes === 'string' ? opcoes.split(/\r?\n/) : opcoes;
    if (!Array.isArray(linhas)) throw erro('As opções precisam ser uma lista.');
    const limpas = linhas.map((o) => String(o ?? '').trim()).filter(Boolean);
    if (limpas.length < 2 || limpas.length > 10) throw erro('A enquete precisa de 2 a 10 opções.');
    if (limpas.some((o) => o.length > LIMITE_OPCAO)) throw erro(`Cada opção vai até ${LIMITE_OPCAO} letras.`);
    return limpas;
  }

  function mudar({ modeloId, id, paga, legenda, pergunta, opcoes }) {
    const { item } = achar(modeloId, id);
    if (enviado(item)) throw erro('Essa já saiu.');
    const enquete = ehEnquete(item);
    if (enquete && (paga !== undefined || legenda !== undefined)) throw erro('Enquete não tem legenda nem é paga.');
    if (!enquete && (pergunta !== undefined || opcoes !== undefined)) throw erro('Só a enquete tem pergunta e opções.');
    let nova;
    if (legenda !== undefined) {
      nova = String(legenda ?? '').trim();
      if (nova.length > LIMITE_LEGENDA) throw erro(`A legenda ficou longa demais (até ${LIMITE_LEGENDA} letras).`);
    }
    let novaPergunta;
    if (pergunta !== undefined) {
      novaPergunta = String(pergunta ?? '').trim();
      if (!novaPergunta) throw erro('A pergunta não pode ficar vazia.');
      if (novaPergunta.length > LIMITE_PERGUNTA) throw erro(`A pergunta ficou longa demais (até ${LIMITE_PERGUNTA} letras).`);
    }
    const novasOpcoes = opcoes !== undefined ? opcoesValidas(opcoes) : undefined;
    if (paga !== undefined) item.paga = !!paga;
    if (nova !== undefined) item.legenda = nova;
    if (novaPergunta !== undefined) item.pergunta = novaPergunta;
    if (novasOpcoes !== undefined) item.opcoes = novasOpcoes;
    gravar();
    return obter(modeloId);
  }

  function tirar({ modeloId, id }) {
    const { d, item } = achar(modeloId, id);
    if (enviado(item)) throw erro('Essa já saiu.');
    d.itens = d.itens.filter((i) => i !== item);
    gravar();
    // A cópia na reserva não serve mais; falhar em apagar não atrapalha.
    if (item.reserva?.mensagem) Promise.resolve(botPrevias.apagarDaReserva(item.reserva)).catch(() => {});
    return obter(modeloId);
  }

  function reagendar({ modeloId, id }) {
    const { d, item } = achar(modeloId, id);
    if (!['perdida', 'erro'].includes(item.auto?.situacao)) throw erro('Só dá para reagendar a que perdeu a hora ou deu erro.');
    Object.assign(item, ehEnquete(item) ? proximaVagaEnquete(modeloId, d, item) : proximaVaga(modeloId, d, item));
    delete item.auto;
    gravar();
    return obter(modeloId);
  }

  function configurar({ modeloId, preco, precoUsd, legendas, ctaUrl, ctaTexto }) {
    modelo(modeloId);
    const d = da(modeloId);
    // Botão do bot: link (vazio apaga) e texto (vazio = rodízio padrão). Valida tudo antes de gravar qualquer coisa.
    let novaUrl;
    let novoCtaTexto;
    if (ctaUrl !== undefined) {
      const bruto = String(ctaUrl ?? '').trim();
      novaUrl = bruto ? urlDoBot(bruto) : '';
      if (novaUrl === null) throw erro(MENSAGEM_LINK_RUIM);
    }
    if (ctaTexto !== undefined) {
      novoCtaTexto = String(ctaTexto ?? '').trim();
      if (novoCtaTexto.length > LIMITE_CTA_TEXTO) throw erro(`O texto do botão vai até ${LIMITE_CTA_TEXTO} letras.`);
    }
    let novoPreco;
    let novoUsd;
    if (precoUsd !== undefined && precoUsd !== null) {
      novoUsd = Math.round(Number(precoUsd) * 100) / 100;
      if (!Number.isFinite(novoUsd) || novoUsd <= 0 || novoUsd > 325) throw erro('O preço vai de US$ 0,01 a US$ 325,00.');
    }
    let novasLegendas;
    if (preco !== undefined) {
      novoPreco = Number(preco);
      if (!Number.isInteger(novoPreco) || novoPreco < 1 || novoPreco > PRECO_MAXIMO) throw erro(`O preço vai de 1 a ${PRECO_MAXIMO} Estrelas.`);
    }
    if (legendas !== undefined) {
      if (legendas === null) novasLegendas = null;
      else {
        const linhas = typeof legendas === 'string' ? legendas.split(/\r?\n/) : legendas;
        if (!Array.isArray(linhas)) throw erro('As legendas precisam ser uma lista.');
        const limpas = [...new Set(linhas.map((l) => String(l ?? '').trim()).filter(Boolean))];
        if (limpas.some((l) => l.length > LIMITE_LEGENDA)) throw erro(`Cada legenda vai até ${LIMITE_LEGENDA} letras.`);
        if (limpas.length > MAX_LEGENDAS) throw erro(`No máximo ${MAX_LEGENDAS} legendas.`);
        novasLegendas = limpas.length ? limpas : null;
      }
    }
    if (novoPreco !== undefined) {
      d.preco = novoPreco;
      // Mudou só em Estrelas: o dólar guardado não vale mais.
      delete d.precoUsd;
    }
    if (novoUsd !== undefined) d.precoUsd = novoUsd;
    if (novasLegendas !== undefined) d.legendas = novasLegendas;
    if (novaUrl !== undefined) d.cta.url = novaUrl;
    if (novoCtaTexto !== undefined) d.cta.texto = novoCtaTexto;
    gravar();
    return obter(modeloId);
  }

  // O cadastro da modelo foi apagado: some a fila dela.
  function esquecerModelo(modeloId) {
    if (!(modeloId in dados.modelos)) return;
    delete dados.modelos[modeloId];
    gravar();
  }

  // Itens que a nuvem pode postar (ou que já deveriam ter reserva): modelo com postar sozinho no canal oficial,
  // ainda sem desfecho e dentro da janela de horário.
  function naJanela() {
    const bp = botPrevias.publico();
    const agora = agoraMs();
    const lista = [];
    for (const [modeloId, d] of Object.entries(dados.modelos)) {
      if (bp.automatico?.[modeloId] !== 'oficial') continue;
      const chat = botPrevias.canalDaModelo(modeloId, 'oficial');
      if (!chat) continue;
      for (const item of d.itens) {
        if (item.rascunho || ['enviada', 'perdida'].includes(item.auto?.situacao) || item.envio) continue;
        const quando = quandoDe(item);
        if (!Number.isFinite(quando) || quando < agora - ATRASO_PREVIA || quando > agora + ADIANTE_MAXIMO) continue;
        lista.push({ modeloId, d, item, chat, quando });
      }
    }
    return { lista, reservaChat: bp.reserva };
  }

  // A lista completa que o PC manda ao worker da nuvem.
  function paraNuvem() {
    const { lista, reservaChat } = naJanela();
    const url = new Map();
    const textos = new Map();
    return lista
      .filter(({ item }) => ehEnquete(item) || reservaValida(item, reservaChat))
      .sort((a, b) => a.quando - b.quando)
      .map(({ modeloId, d, item, chat, quando }) => {
        if (!textos.has(modeloId)) {
          textos.set(modeloId, botoesDe(modeloId, d));
          url.set(modeloId, urlDoCta(modeloId, d));
        }
        // Todo item de mídia leva o botão do bot (se a modelo tem link); a enquete nunca.
        const texto = textos.get(modeloId)?.get(item.id);
        const botao = texto ? { reply_markup: { inline_keyboard: [[{ text: texto, url: url.get(modeloId) }]] } } : {};
        const base = { id: item.id, semana: null, modeloId, chat, quando };
        // Enquete: não tem mídia, então não usa a reserva.
        if (ehEnquete(item)) {
          return { ...base, metodo: 'sendPoll', corpo: { question: item.pergunta, options: item.opcoes.map((text) => ({ text })), is_anonymous: true }, reserva: null };
        }
        const reserva = { chat: item.reserva.chat, mensagem: item.reserva.mensagem };
        if (item.paga) {
          return {
            ...base, metodo: 'sendPaidMedia',
            corpo: { star_count: d.preco, media: [{ type: item.tipo === 'video' ? 'video' : 'photo', media: item.reserva.fileId }], ...(item.legenda ? { caption: item.legenda } : {}), ...botao },
            reserva,
          };
        }
        return { ...base, metodo: item.tipo === 'video' ? 'sendVideo' : 'sendPhoto', corpo: { ...(item.legenda ? { caption: item.legenda } : {}), ...botao }, reserva };
      });
  }

  // Sobe cada mídia que vai sair em breve para o canal de reserva (sem legenda, a cópia sai limpa). Uma por vez.
  async function prepararReservas() {
    const { lista, reservaChat } = naJanela();
    if (!reservaChat) return;
    for (const { item } of lista.sort((a, b) => a.quando - b.quando)) {
      if (ehEnquete(item) || reservaValida(item, reservaChat)) continue;
      if (item.auto?.situacao === 'erro' && item.auto.etapa === 'reserva' && agoraMs() - Date.parse(item.auto.quando) < ESPERA_RESERVA) continue;
      try {
        const m = midiaDePrevias.midia(item.midiaId);
        if (!m) throw erro('A mídia não está mais na biblioteca.');
        const nova = await botPrevias.guardarNaReserva({ arquivo: m.caminho });
        if (item.paga && !nova.fileId) {
          await botPrevias.apagarDaReserva(nova);
          throw erro('O Telegram não devolveu o arquivo da reserva. Tente de novo.');
        }
        if (item.reserva?.mensagem) await botPrevias.apagarDaReserva(item.reserva);
        item.reserva = { ...nova, midiaId: item.midiaId };
        if (item.auto?.etapa === 'reserva') delete item.auto;
      } catch (e) {
        item.auto = { situacao: 'erro', erro: e.message, quando: iso(), etapa: 'reserva' };
      }
      gravar();
    }
  }

  // O que a nuvem fez com um item: postou, falhou ou perdeu a hora. Devolve false se o evento não é daqui.
  async function daNuvem(e) {
    const item = Object.values(dados.modelos).flatMap((d) => d.itens).find((i) => i.id === e.cartao);
    if (!item) return false;
    const quando = Number.isFinite(Number(e.quando)) ? new Date(Number(e.quando)).toISOString() : iso();
    if (e.tipo === 'previa-enviada') {
      item.envio = { chat: e.chat, mensagem: e.mensagem, em: iso() };
      item.auto = { situacao: 'enviada', quando };
      gravar();
      if (!ehEnquete(item)) await midiaDePrevias.marcarPostada(item.midiaId, quando);
    } else if (e.tipo === 'previa-erro') {
      item.auto = { situacao: 'erro', erro: e.erro, quando };
      gravar();
    } else if (e.tipo === 'previa-perdida') {
      item.auto = { situacao: 'perdida', quando };
      gravar();
    }
    return true;
  }

  // ---------- Modelador da semana ----------

  // Marca de uma mídia esperando: 'normal' (apaga a marca), 'paga' (sai em Estrelas) ou 'fora' (não entra na semana).
  function marcar(modeloId, midiaId, marca) {
    modelo(modeloId);
    const d = da(modeloId);
    if (!['normal', 'paga', 'fora'].includes(marca)) throw erro('Marca inválida. Use normal, paga ou fora.');
    if (!esperandoDe(modeloId, d).includes(midiaId)) throw erro('Essa mídia não está esperando.', 404);
    if (marca === 'normal') delete d.marcas[midiaId];
    else d.marcas[midiaId] = marca;
    gravar();
    return obter(modeloId);
  }

  // O plano da semana, feito na hora: dias, vagas, mídias, humores e enquetes. Não mexe em nada.
  function planejar(modeloId, d) {
    const doBanco = esperandoDe(modeloId, d).filter((id) => d.marcas[id] !== 'fora').slice(0, MAX_MIDIAS_SEMANA)
      .map((id) => ({ id, m: midiaDePrevias.midia(id) })).filter((x) => x.m);
    if (!doBanco.length) throw erro('Não tem mídia esperando para montar a semana.');
    const normais = doBanco.filter((x) => d.marcas[x.id] !== 'paga').map((x) => ({ ...x, paga: false }));
    const pagas = doBanco.filter((x) => d.marcas[x.id] === 'paga').map((x) => ({ ...x, paga: true }));

    const ocupadas = new Set(d.itens.filter((i) => !ehEnquete(i)).map((i) => `${i.data}|${i.vaga}`));
    const limite = agoraMs() + FOLGA_VAGA;
    // Primeiro dia: as 3 vagas livres e a primeira ainda adiante.
    let inicio = null;
    for (let n = 0; n < DIAS_PROCURADOS && inicio === null; n++) {
      const data = somarDias(hoje(), n);
      if (FAIXAS.every((_, v) => !ocupadas.has(`${data}|${v}`)) && Date.parse(`${data}T${horaNaVaga(modeloId, data, 0)}:00-03:00`) > limite) inicio = n;
    }
    if (inicio === null) throw erro('Não achei dia livre nos próximos dias.');

    const dias = [];
    for (let k = 0; k < MAX_DIAS_SEMANA && (normais.length || pagas.length); k++) {
      const data = somarDias(hoje(), inicio + k);
      const livres = FAIXAS.map((_, v) => v).filter((v) => !ocupadas.has(`${data}|${v}`));
      if (!livres.length) continue;
      const itens = [];
      let outras = livres;
      // Uma paga na última vaga livre (a da noite).
      if (pagas.length) {
        itens.push({ vaga: livres.at(-1), ...pagas.shift() });
        outras = livres.slice(0, -1);
      }
      for (const vaga of outras) {
        const x = normais.shift() ?? pagas.shift();
        if (!x) break;
        itens.push({ vaga, ...x });
      }
      itens.sort((a, b) => a.vaga - b.vaga);
      dias.push({ data, itens });
    }

    let numero = 0;
    for (const dia of dias) for (const i of dia.itens) i.ref = `M${++numero}`;
    const humores = sortearHumores(dias.map((x) => x.data), sorteio);
    dias.forEach((x, n) => { x.humor = humores[n]; x.enquete = null; });

    // Enquetes: até 3, espalhadas pelos dias; uma por dia, e não no dia que já tem enquete.
    const comEnquete = new Set(d.itens.filter(ehEnquete).map((i) => i.data));
    const limitePais = somarDias(hoje(), -DIAS_SEM_REPETIR_PAIS);
    const paisRecente = d.itens.some((i) => ehEnquete(i) && i.tipoEnquete === 'pais' && i.data >= limitePais);
    const tipos = [paisRecente ? 'boba' : 'pais', 'boba', 'safada'];
    const n = Math.min(MAX_ENQUETES_SEMANA, dias.length);
    let refE = 0;
    for (let i = 0; i < n; i++) {
      const alvo = Math.floor(((2 * i + 1) * dias.length) / (2 * n));
      const ordem = [...dias.keys()].filter((x) => x >= alvo).concat([...dias.keys()].filter((x) => x < alvo).reverse());
      const idx = ordem.find((x) => !comEnquete.has(dias[x].data) && !dias[x].enquete);
      if (idx === undefined) continue;
      dias[idx].enquete = { tipo: tipos[i], ref: tipos[i] === 'pais' ? null : `E${++refE}` };
    }
    return { dias };
  }

  // Uma enquete do banco, sem repetir pergunta já usada pela modelo (se der).
  function enqueteDoBanco(tipo, usadas) {
    const lista = ENQUETES_PADRAO[tipo === 'safada' ? 'safada' : 'boba'];
    const livres = lista.filter((q) => !usadas.has(q.pergunta));
    const pool = livres.length ? livres : lista;
    const escolhida = pool[Math.floor(sorteio() * pool.length) % pool.length];
    usadas.add(escolhida.pergunta);
    return { pergunta: escolhida.pergunta, opcoes: [...escolhida.opcoes] };
  }

  // Roda em segundo plano: escreve (ou sorteia) e só no fim cria os itens, todos em rascunho. Nunca rejeita.
  async function executarMontagem(modeloId, d, plano, motor) {
    await null;
    try {
      let r = { legendas: {}, enquetes: {} };
      if (motor !== 'nenhum') {
        const imagens = {};
        for (const dia of plano.dias) for (const i of dia.itens) if (!i.paga && i.m.caminho) imagens[i.ref] = i.m.caminho;
        r = await escritor.escrever({
          motor, nome: nomeDaModelo(modeloId), imagens,
          dias: plano.dias.map((dia) => ({
            data: dia.data, humor: dia.humor,
            itens: dia.itens.map((i) => ({ ref: i.ref, tipo: i.m.tipo === 'video' ? 'video' : 'foto', paga: i.paga, imagem: null })),
            enquete: dia.enquete?.ref ? { ref: dia.enquete.ref, tipo: dia.enquete.tipo } : null,
          })),
        });
      }
      // A modelo pode ter sido apagada enquanto a IA escrevia.
      if (dados.modelos[modeloId] !== d) return;
      const criados = [];
      const usadas = new Set(d.itens.filter(ehEnquete).map((i) => i.pergunta));
      for (const dia of plano.dias) {
        for (const i of dia.itens) {
          const legenda = motor === 'nenhum'
            ? (i.paga ? '' : sortearLegenda(d, [...d.itens, ...criados].sort((a, b) => quandoDe(a) - quandoDe(b))))
            : (r.legendas?.[i.ref] ?? '');
          criados.push({
            id: `e-${crypto.randomUUID()}`, midiaId: i.id, tipo: i.m.tipo === 'video' ? 'video' : 'foto', paga: i.paga, legenda,
            data: dia.data, hora: horaNaVaga(modeloId, dia.data, i.vaga), vaga: i.vaga, criadoEm: iso(), rascunho: true,
          });
        }
        if (dia.enquete) {
          const { tipo, ref } = dia.enquete;
          let q = tipo === 'pais' ? { pergunta: ENQUETE_PAIS.pergunta, opcoes: [...ENQUETE_PAIS.opcoes] } : (motor !== 'nenhum' ? r.enquetes?.[ref] : null);
          if (q) usadas.add(q.pergunta);
          else q = enqueteDoBanco(tipo, usadas);
          criados.push({
            id: `e-${crypto.randomUUID()}`, tipo: 'enquete', tipoEnquete: tipo, pergunta: q.pergunta, opcoes: q.opcoes, paga: false, legenda: '',
            data: dia.data, hora: horaNaVaga(modeloId, dia.data, VAGA_ENQUETE), vaga: VAGA_ENQUETE, criadoEm: iso(), rascunho: true,
          });
        }
      }
      d.itens.push(...criados);
      for (const dia of plano.dias) {
        d.humores[dia.data] = dia.humor.id;
        for (const i of dia.itens) delete d.marcas[i.id];
      }
      d.montagem = null;
      gravar();
    } catch (e) {
      if (dados.modelos[modeloId] !== d) return;
      d.montagem = { situacao: 'erro', motor, erro: e?.message || 'Não consegui montar a semana.', quando: iso() };
      gravar();
    }
  }

  // Monta a semana (motor: 'claude', 'codex' ou 'nenhum'). Responde na hora; o resto segue em segundo plano.
  function montar(modeloId, { motor } = {}) {
    modelo(modeloId);
    const d = da(modeloId);
    if (!['claude', 'codex', 'nenhum'].includes(motor)) throw erro('Escolha Claude, Codex ou sem IA para montar a semana.');
    conferirMontagem(modeloId, d);
    if (tarefas.has(modeloId)) throw erro('Já estou escrevendo a semana. Espere terminar.');
    if (d.itens.some((i) => i.rascunho)) throw erro('Aprove ou desfaça a semana que está esperando antes de montar outra.');
    if (motor !== 'nenhum' && !escritor) throw erro('A IA que escreve a semana não está ligada neste app.', 500);
    const plano = planejar(modeloId, d);
    d.montagem = { situacao: 'escrevendo', motor, quando: iso() };
    d.motor = motor;
    gravar();
    tarefas.set(modeloId, executarMontagem(modeloId, d, plano, motor).finally(() => tarefas.delete(modeloId)));
    return { ...obter(modeloId), ok: true };
  }

  // Espera a montagem em andamento terminar (para os testes).
  const aguardar = (modeloId) => tarefas.get(modeloId) ?? Promise.resolve();

  // A semana em rascunho passa a valer. Devolve quantos itens foram aprovados.
  function aprovar(modeloId) {
    modelo(modeloId);
    const d = da(modeloId);
    let aprovados = 0;
    for (const i of d.itens) {
      if (i.rascunho) {
        delete i.rascunho;
        aprovados++;
      }
    }
    if (aprovados) gravar();
    return aprovados;
  }

  // Joga fora a semana em rascunho (as mídias voltam a esperar sozinhas) e o aviso de erro da montagem.
  function desfazer(modeloId) {
    modelo(modeloId);
    const d = da(modeloId);
    if (tarefas.has(modeloId)) throw erro('Estou montando a semana. Espere terminar.');
    // A marca de paga volta junto com a mídia, para a próxima montagem não perder o que ele marcou.
    for (const i of d.itens) if (i.rascunho && i.paga && i.midiaId) d.marcas[i.midiaId] = 'paga';
    d.itens = d.itens.filter((i) => !i.rascunho);
    if (d.montagem?.situacao === 'erro') d.montagem = null;
    gravar();
    return obter(modeloId);
  }

  // Recomeçar do zero (troca de canal): limpa a fila inteira e devolve as mídias postadas para "esperando".
  // Preço, legendas e marcas ficam. Nada é apagado no Telegram do canal.
  async function recomecar(modeloId) {
    modelo(modeloId);
    const d = da(modeloId);
    if (tarefas.has(modeloId)) throw erro('Estou montando a semana. Espere terminar para recomeçar.');
    const itens = d.itens.length;
    // As cópias na reserva não servem mais; falhar em apagar não atrapalha.
    for (const item of d.itens) {
      if (!item.reserva?.mensagem) continue;
      try {
        Promise.resolve(botPrevias.apagarDaReserva(item.reserva)).catch(() => {});
      } catch { /* sem a reserva, segue */ }
    }
    d.itens = [];
    d.humores = {};
    d.montagem = null;
    gravar();
    const midias = midiaDePrevias.voltarPostadas ? await midiaDePrevias.voltarPostadas(modeloId) : 0;
    return { itens, midias };
  }

  let postandoLocal = false;
  async function postarLocal() {
    if (postandoLocal) return;
    postandoLocal = true;
    try {
      // Um envio interrompido pode ter chegado ao Telegram. Nunca repita automaticamente.
      for (const d of Object.values(dados.modelos)) {
        for (const item of d.itens) {
          if (item.auto?.situacao === 'enviando') {
            item.auto = { situacao: 'erro', erro: 'Envio interrompido. Confira o canal antes de reagendar.', quando: iso() };
            gravar();
          }
        }
      }
      await prepararReservas();
      const fila = paraNuvem().filter((p) => p.quando <= agoraMs());
      for (const p of fila) {
        const item = dados.modelos[p.modeloId]?.itens.find((i) => i.id === p.id);
        if (!item || item.auto?.situacao === 'erro' || item.envio) continue;
        if (agoraMs() - p.quando > ATRASO_PREVIA) {
          await daNuvem({ tipo: 'previa-perdida', cartao: p.id, quando: agoraMs() });
          continue;
        }
        item.auto = { situacao: 'enviando', quando: iso() };
        gravar();
        try {
          const msg = await botPrevias.publicarLocal(p);
          await daNuvem({ tipo: 'previa-enviada', cartao: p.id, chat: p.chat, mensagem: msg.message_id, quando: agoraMs() });
          if (p.reserva) await botPrevias.apagarDaReserva(p.reserva);
        } catch (e) {
          if (!item.envio) {
            item.auto = { situacao: 'erro', erro: e.message + ' Confira o canal antes de reagendar.', quando: iso() };
            gravar();
          }
          break;
        }
      }
    } finally {
      postandoLocal = false;
    }
  }

  return { obter, adicionar, mudar, tirar, reagendar, configurar, esquecerModelo, paraNuvem, prepararReservas, daNuvem, postarLocal, marcar, montar, aguardar, aprovar, desfazer, recomecar };
}

module.exports = { criarPreviasEstrelas, FAIXAS, FAIXA_ENQUETE, VAGA_ENQUETE, LEGENDAS_PADRAO, CTAS_PADRAO, LIMITE_LEGENDA, PRECO_PADRAO, DOLAR_POR_ESTRELA, horaNaVaga, quandoDe };
