// Rotina da semana e calendário de postagem.
// A rotina diz, para cada modelo e destino, quantos posts em cada dia da semana (segunda a domingo).
// A Semana é só manual: só entra num dia a foto que você prendeu nele (no + ou arrastando). O resto fica "sem dia".
// O dia que o envio ao Telegram grava é automático: o "hoje já postei" mexe nele.
// Quem já está na aba do grupo fica no dia de hoje.
// Preso num dia que já passou e não postou: vai para "sem dia" até você escolher outro dia.
// Um dia pode ter posts a mais só nele (botão + na Semana), sem mudar a rotina.
// Com o Estoque, só o que está em dia confirmado (botão Confirmar na Semana) sai sozinho para o Telegram.

const DIAS_SEMANA = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
const { POSTAVEIS, destinoPrincipal } = require('./public/destinos');
// Destino que manda na data de uma foto com mais de um destino: a ordem da lista única de destinos.
const ORDEM_DESTINOS = POSTAVEIS;
const DIAS_PLANO = 14;

const { erro, chaveDe, p2, ymd, lerJson, gravarJson } = require('./base');
const DIA_VALIDO = /^\d{4}-\d{2}-\d{2}$/;

// Dia da semana com segunda = 0.
const diaDaSemana = (d) => (d.getDay() + 6) % 7;

// Foto presa pelo usuário (arrastando ou escolhendo o dia). O dia que o envio ao Telegram grava é automático.
const presaDoUsuario = (a) => !!(a.agenda?.fixa && !a.agenda.auto);

function criarRotina(arquivo, { existeModelo = () => true, arquivoFeitos, arquivoExtras, arquivoConfirmados, arquivoModo }) {
  let dados = lerJson(arquivo, {});
  // Dia que cada modelo marcou como "hoje já postei por fora" ({ [modeloId]: 'AAAA-MM-DD' }).
  let feitos = lerJson(arquivoFeitos, {});
  // Posts a mais só num dia ({ [modeloId]: { 'AAAA-MM-DD': { [destino]: n } } }).
  let extras = lerJson(arquivoExtras, {});
  // Dias confirmados para o Estoque ({ [modeloId]: ['AAAA-MM-DD', ...] }).
  let confirmados = lerJson(arquivoConfirmados, {});
  // Passagem única do encaixe automático para a Semana só manual. O arquivo era { [modeloId]: true } (modelos
  // que já estavam no Manual); a marca "passagemFeita" diz que o que o automático tinha colocado já foi preso nos dias.
  let passagem = lerJson(arquivoModo, {});

  function gravar() {
    gravarJson(arquivo, dados);
  }

  function gravarFeitos() {
    gravarJson(arquivoFeitos, feitos);
  }

  function gravarExtras() {
    gravarJson(arquivoExtras, extras);
  }

  function gravarConfirmados() {
    gravarJson(arquivoConfirmados, confirmados);
  }

  // Muda a linha de um destino de uma modelo: 7 números, de segunda a domingo.
  function salvar({ modeloId, destino, dias }) {
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (!ORDEM_DESTINOS.includes(destino)) throw erro('Destino inválido');
    if (!Array.isArray(dias) || dias.length !== 7) throw erro('Informe os 7 dias');
    const limpos = dias.map((n) => Math.max(0, Math.min(50, Math.round(Number(n) || 0))));
    dados[modeloId] ??= {};
    if (limpos.some((n) => n > 0)) dados[modeloId][destino] = limpos;
    else delete dados[modeloId][destino];
    if (!Object.keys(dados[modeloId]).length) delete dados[modeloId];
    gravar();
    return dados;
  }

  // Tira da rotina as modelos que não existem mais (e os posts a mais delas).
  function limpar() {
    const antes = Object.keys(dados).length;
    for (const id of Object.keys(dados)) if (!existeModelo(id)) delete dados[id];
    if (Object.keys(dados).length !== antes) gravar();
    const antesExtras = Object.keys(extras).length;
    for (const id of Object.keys(extras)) if (!existeModelo(id)) delete extras[id];
    if (Object.keys(extras).length !== antesExtras) gravarExtras();
    const antesConfirmados = Object.keys(confirmados).length;
    for (const id of Object.keys(confirmados)) if (!existeModelo(id)) delete confirmados[id];
    if (Object.keys(confirmados).length !== antesConfirmados) gravarConfirmados();
  }

  // "+" num dia da Semana: põe (delta 1) ou tira (delta -1) um post a mais de um destino só naquele dia.
  function mudarExtra({ modeloId, dia, destino, delta, hoje }) {
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    // Prévias têm fila própria (Postar › Prévias): não entram aqui.
    if (!ORDEM_DESTINOS.includes(destino) || destino === 'telegram') throw erro('Destino inválido');
    if (!DIA_VALIDO.test(dia ?? '') || (hoje && dia < hoje)) throw erro('Dia inválido');
    if (delta !== 1 && delta !== -1) throw erro('Use +1 ou -1');
    // Dias que já passaram somem de todas as modelos.
    if (hoje) {
      for (const id of Object.keys(extras)) {
        for (const d of Object.keys(extras[id])) if (d < hoje) delete extras[id][d];
        if (!Object.keys(extras[id]).length) delete extras[id];
      }
    }
    const n = Math.max(0, Math.min(20, (extras[modeloId]?.[dia]?.[destino] ?? 0) + delta));
    if (n > 0) {
      extras[modeloId] ??= {};
      extras[modeloId][dia] ??= {};
      extras[modeloId][dia][destino] = n;
    } else if (extras[modeloId]?.[dia]) {
      delete extras[modeloId][dia][destino];
    }
    if (extras[modeloId]?.[dia] && !Object.keys(extras[modeloId][dia]).length) delete extras[modeloId][dia];
    if (extras[modeloId] && !Object.keys(extras[modeloId]).length) delete extras[modeloId];
    gravarExtras();
    return extras;
  }

  // Confirma (ou desfaz) um dia da Semana: só dia confirmado sai sozinho para o Estoque.
  function marcarConfirmado({ modeloId, dia, confirmado, hoje }) {
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (!DIA_VALIDO.test(dia ?? '') || (hoje && dia < hoje)) throw erro('Dia inválido');
    if (typeof confirmado !== 'boolean') throw erro('Diga se confirma ou desfaz');
    // Dias que já passaram somem de todas as modelos (quando veio hoje); modelo sem dias some.
    if (hoje) {
      for (const id of Object.keys(confirmados)) {
        confirmados[id] = confirmados[id].filter((d) => d >= hoje);
        if (!confirmados[id].length) delete confirmados[id];
      }
    }
    const lista = new Set(confirmados[modeloId] ?? []);
    if (confirmado) lista.add(dia);
    else lista.delete(dia);
    if (lista.size) confirmados[modeloId] = [...lista].sort();
    else delete confirmados[modeloId];
    gravarConfirmados();
    return confirmados;
  }

  // Marca (ou desmarca, com dia null) o dia de hoje como feito para uma modelo. Dias passados somem.
  function marcarDiaFeito(modeloId, dia) {
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (dia !== null && !DIA_VALIDO.test(dia)) throw erro('Dia inválido');
    if (dia === null) delete feitos[modeloId];
    else {
      for (const id of Object.keys(feitos)) if (feitos[id] < dia) delete feitos[id];
      feitos[modeloId] = dia;
    }
    gravarFeitos();
    return feitos;
  }

  // Passagem única: ainda falta prender nos dias o que o encaixe automático tinha colocado?
  const passagemPendente = () => !passagem.passagemFeita;
  // Modelos que já estavam no Manual: nada a prender nelas.
  const jaEraManual = (modeloId) => passagem[modeloId] === true;
  function concluirPassagem(quando) {
    passagem.passagemFeita = quando;
    gravarJson(arquivoModo, passagem);
  }

  // Modelo nova (sem rotina ainda) ganha a grade (quantos por dia e destino) da primeira modelo que já tem uma.
  // Não copia os dias confirmados, feitos nem os extras: isso é de cada modelo.
  function herdar(modeloId) {
    if (!modeloId || !existeModelo(modeloId) || dados[modeloId]) return false;
    const origem = Object.keys(dados).find((id) => existeModelo(id));
    if (!origem) return false;
    dados[modeloId] = structuredClone(dados[origem]);
    gravar();
    return true;
  }

  return { obter: () => dados, salvar, limpar, herdar, marcarDiaFeito, mudarExtra, marcarConfirmado, passagemPendente, jaEraManual, concluirPassagem, diasFeitos: () => feitos, diasExtras: () => extras, diasConfirmados: () => confirmados };
}

// Monta o calendário dos próximos dias. capturas: lista de capturas do app.
// Só entra num dia o que o usuário prendeu (+ ou arrastando) ou já está na aba de hoje; o resto fica sem dia.
// preencherDias (só a passagem única do automático para o manual, ver entrega.passarSemanaParaManual): encaixa
// sozinho o que não está preso, como o app fazia antes, para saber o que o automático tinha colocado em cada dia.
function planejar({ capturas, rotina, agora = new Date(), diasFeitos = {}, diasExtras = {}, diasConfirmados = {}, preencherDias = false }) {
  const inicio = new Date(agora);
  inicio.setHours(0, 0, 0, 0);
  const datas = Array.from({ length: DIAS_PLANO }, (_, i) => {
    const d = new Date(inicio);
    d.setDate(d.getDate() + i);
    return { dia: ymd(d), dds: diaDaSemana(d), rotulo: `${DIAS_SEMANA[diaDaSemana(d)]} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}` };
  });
  const hoje = datas[0].dia;
  const posicao = new Map(datas.map((d, i) => [d.dia, i]));
  const lista = [...capturas];

  // Fotos de cada modelo e destino: as prontas (a encaixar) e as postadas hoje (já ocupam vaga de hoje).
  const grupos = new Map();
  const grupo = (modeloId, destino) => {
    const k = `${modeloId}|${destino}`;
    if (!grupos.has(k)) grupos.set(k, { prontas: [], postadasHoje: [] });
    return grupos.get(k);
  };
  for (const c of lista) {
    if (!c.modeloId) continue;
    for (const a of c.arquivos) {
      const destino = destinoPrincipal(a);
      if (!destino || a.status !== 'salvo') continue;
      if (a.etapa === 'pronta') grupo(c.modeloId, destino).prontas.push({ c, a });
      else if (a.etapa === 'postada' && a.datas?.postada && ymd(new Date(a.datas.postada)) === hoje) grupo(c.modeloId, destino).postadasHoje.push({ c, a });
    }
  }

  const datasDe = new Map();
  const modelos = [];
  for (const [modeloId, porDestino] of Object.entries(rotina)) {
    const destinos = [];
    // Hoje já postado por fora: as vagas de hoje não contam e tudo encaixa a partir de amanhã.
    const hojeFeito = diasFeitos[modeloId] === hoje;
    const extrasDa = diasExtras[modeloId] ?? {};
    for (const destino of ORDEM_DESTINOS) {
      const extraDe = (dia) => destino === 'telegram' ? 0 : Math.max(0, Math.round(Number(extrasDa[dia]?.[destino]) || 0));
      const temExtra = datas.some((d) => extraDe(d.dia) > 0);
      const { prontas, postadasHoje } = grupo(modeloId, destino);
      const temDiaPreso = prontas.some(({ a }) => presaDoUsuario(a));
      if (!porDestino[destino]?.some((n) => n > 0) && !temExtra && !temDiaPreso && !postadasHoje.length) continue;
      const semana = porDestino[destino] ?? Array(7).fill(0);
      const colunas = datas.map((d, i) => {
        const extra = extraDe(d.dia);
        return { dia: d.dia, capacidade: (i === 0 && hojeFeito ? 0 : (semana[d.dds] ?? 0)) + extra, extra, postadas: i === 0 ? postadasHoje.map(({ c, a }) => chaveDe(c, a)) : [], itens: [] };
      });
      // Presas num dia de hoje em diante ficam lá (mesmo passando da conta do dia).
      // Dentro do mesmo dia, quem tem ordem escolhida vem na frente, na ordem dela.
      // agenda.pos só existe nas presas da passagem única (guarda a posição que o automático tinha no dia).
      const porOrdem = (x, y) => (x.a.ordem ?? Infinity) - (y.a.ordem ?? Infinity) || (x.a.agenda?.pos ?? -1) - (y.a.agenda?.pos ?? -1) || 0;
      // Já na aba do grupo (não postada): fica no dia de hoje, mesmo sem vaga e mesmo que o dia dela tenha passado.
      const naAba = prontas.filter(({ a }) => a.telegram?.grupo === 'postar' && !a.telegram.postadaEm);
      for (const x of [...naAba].sort(porOrdem)) colunas[0].itens.push(chaveDe(x.c, x.a));
      const sobra = prontas.filter((x) => !naAba.includes(x));
      const presas = sobra.filter(({ a }) => presaDoUsuario(a) && posicao.has(a.agenda.dia));
      for (const x of [...presas].sort(porOrdem)) {
        colunas[posicao.get(x.a.agenda.dia)].itens.push(chaveDe(x.c, x.a));
      }
      // O resto entra na ordem: atrasadas (presas num dia que passou), depois as que têm ordem escolhida
      // no Acervo, depois as prontas mais antigas. As presas automáticas entram aqui, pelo dia que tinham.
      const quando = ({ c, a }) => Date.parse(a.datas?.pronta ?? c.criadoEm ?? 0) || 0;
      const resto = sobra.filter((x) => !presas.includes(x)).sort((x, y) => {
        const ax = x.a.agenda?.fixa ? x.a.agenda.dia : '9999';
        const ay = y.a.agenda?.fixa ? y.a.agenda.dia : '9999';
        const temX = Number.isFinite(x.a.ordem);
        const temY = Number.isFinite(y.a.ordem);
        return ax.localeCompare(ay) || (temX && temY ? x.a.ordem - y.a.ordem : temX ? -1 : temY ? 1 : 0) || quando(x) - quando(y);
      });
      const vagas = (col) => Math.max(0, col.capacidade - col.itens.length - col.postadas.length);
      // Unidades: cada avulso vale 1; os itens de uma sequência de Stories formam uma unidade só, na ordem
      // de 'pos', no lugar do primeiro membro. Presas do usuário continuam avulsas.
      const unidades = [];
      const porSequencia = new Map();
      for (const x of resto) {
        const id = x.a.sequencia?.id;
        if (id && !presaDoUsuario(x.a)) {
          if (!porSequencia.has(id)) {
            const u = [];
            porSequencia.set(id, u);
            unidades.push(u);
          }
          porSequencia.get(id).push(x);
        } else unidades.push([x]);
      }
      for (const u of unidades) u.sort((x, y) => (x.a.sequencia?.pos ?? 0) - (y.a.sequencia?.pos ?? 0));
      const maiorCapacidade = Math.max(...colunas.map((col) => col.capacidade));
      const semDataItens = [];
      for (const u of unidades) {
        if (!preencherDias) {
          semDataItens.push(...u);
          continue;
        }
        // Coluna mais cedo com vagas para a unidade inteira; grande demais para qualquer dia: dia ainda vazio.
        const col = u.length > maiorCapacidade
          ? colunas.find((k) => k.capacidade > 0 && !k.itens.length && !k.postadas.length)
          : colunas.find((k) => vagas(k) >= u.length);
        if (col) for (const { c, a } of u) col.itens.push(chaveDe(c, a));
        else semDataItens.push(...u);
      }
      for (const col of colunas) for (const k of col.itens) datasDe.set(k, col.dia);
      // Até quando está garantido: o último dia seguido, a partir de hoje, sem vaga vazia.
      let garantidoAte = null;
      for (const col of colunas) {
        if (vagas(col)) break;
        garantidoAte = col.dia;
      }
      destinos.push({
        destino,
        semana,
        colunas: colunas.map((col) => ({ ...col, vagas: vagas(col) })),
        garantidoAte,
        faltam7: colunas.slice(0, 7).reduce((s, col) => s + vagas(col), 0),
        semData: semDataItens.map(({ c, a }) => chaveDe(c, a)),
      });
    }
    // Dias confirmados (Confirmar na Semana): só esses saem sozinhos para o Estoque.
    const confirmados = (diasConfirmados[modeloId] ?? []).filter((d) => posicao.has(d));
    if (destinos.length) modelos.push({ modeloId, destinos, hojeFeito, confirmados });
  }
  return { hoje, dias: datas, modelos, datasDe };
}

// Metas de postar de um dia, tiradas da rotina (para o lembrete e as contas da nuvem).
function metasDaRotina(rotina, dds) {
  const metas = [];
  for (const [modeloId, porDestino] of Object.entries(rotina)) {
    for (const [destino, semana] of Object.entries(porDestino)) {
      const quantidade = dds === null ? Math.max(...semana) : semana[dds];
      if (quantidade > 0) metas.push({ id: `r:${modeloId}:${destino}`, acao: 'postar', periodo: 'dia', quantidade, formato: destino, modeloId, rotina: true });
    }
  }
  return metas;
}

module.exports = { criarRotina, planejar, metasDaRotina, presaDoUsuario, DIA_VALIDO };
