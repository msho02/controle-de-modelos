// Mudanças numa mídia da biblioteca pela tela (etapa, destinos, legenda, nome, grupos, reprovar/desfazer) e a
// cópia para outro destino. Mexe na captura (server/capturas.js) e, quando preciso, avisa o Telegram (server/entrega.js).
const crypto = require('node:crypto');
const { erro, chaveDe, ymd } = require('./base');
const { IDS: FORMATOS, DE_ABA, temCopiaAtiva, destinoPrincipal } = require('./public/destinos');
const { gruposDaSheet, definirGruposDaSheet } = require('./grupos');
const { noTelegram } = require('./entrega');

const ETAPAS = ['nova', 'aprovada', 'pronta', 'postada', 'reprovada'];

// Data de postagem escolhida (YYYY-MM-DD, dia que não é futuro) vira o meio-dia local daquele dia.
// Meio-dia evita que o fuso troque o dia ao ler a data de volta.
function dataDePostagem(texto, agora) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof texto === 'string' ? texto : '');
  if (!m) throw erro('Data de postagem inválida');
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const quando = new Date(ano, mes - 1, dia, 12);
  const existe = quando.getFullYear() === ano && quando.getMonth() === mes - 1 && quando.getDate() === dia;
  if (!existe || m[0] > ymd(agora)) throw erro('Data de postagem inválida');
  return quando.toISOString();
}

function criarItens({ capturas, grupos, feed, entrega, nuvem, existeModelo, relogio }) {
  const iso = () => relogio().toISOString();
  const { baseReservada, carrosselNoFeed, erroBase } = feed;

  // Quando uma foto sai de uma sequência de Stories (excluída ou movida), renumera as que sobraram; com 1 só, desfaz.
  async function arrumarSequencia(modeloId, seqId) {
    if (!seqId) return;
    const membros = [];
    for (const c of capturas.todas()) {
      if (c.modeloId !== modeloId) continue;
      for (const a of c.arquivos) {
        if (a.status === 'salvo' && a.etapa === 'pronta' && a.formatos.includes('stories') && a.sequencia?.id === seqId) {
          membros.push({ c, a });
        }
      }
    }
    membros.sort((x, y) => (x.a.sequencia?.pos ?? 0) - (y.a.sequencia?.pos ?? 0));
    if (membros.length < 2) {
      if (membros.length === 1) {
        const { c, a } = membros[0];
        await capturas.comTrava(c.taskId, async () => {
          if (a.sequencia?.id === seqId) { delete a.sequencia; await capturas.salvar(c); }
        });
      }
      return;
    }
    for (const [i, { c, a }] of membros.entries()) {
      const pos = i + 1;
      const total = membros.length;
      if (a.sequencia?.pos === pos && a.sequencia?.total === total) continue;
      await capturas.comTrava(c.taskId, async () => {
        if (a.sequencia?.id === seqId) { a.sequencia = { id: seqId, pos, total }; await capturas.salvar(c); }
      });
    }
  }

  async function atualizar(msg) {
    const achado = capturas.acharArquivo(msg.taskId, msg.nome);
    if (!achado) throw erro('Item não encontrado', 404);
    const { c, a: arquivo } = achado;
    const { etapa, formatos, legenda, titulo, grupo, documento, postadaEm } = msg;
    if (arquivo.cacheLocalRemovido && arquivo.etapa === 'postada' && etapa === 'pronta') {
      throw erro('O arquivo local desta mídia foi limpo. O histórico continua em Postadas, mas para repostar é preciso adicionar o arquivo novamente.', 409);
    }
    // Data de postagem só vale quando o item fica (ou já está) postado; fora disso é ignorada.
    const postadaQuando = postadaEm !== undefined && (etapa ?? arquivo.etapa) === 'postada' ? dataDePostagem(postadaEm, relogio()) : null;
    if (documento !== undefined && typeof documento !== 'boolean') throw erro('Escolha mídia ou documento');
    if (msg.desfazer !== undefined && typeof msg.desfazer !== 'boolean') throw erro('Desfazer inválido');
    if (c.tipoCaptura === 'video' && arquivo.etapa === 'aprovada' && ['pronta', 'postada'].includes(etapa)) {
      throw erro('Aprove a versão na aba Vídeos');
    }
    if (grupo !== undefined && grupo !== null && !grupos.obter(grupo)) throw erro('Grupo não encontrado');
    if (etapa !== undefined && !ETAPAS.includes(etapa)) throw erro('Etapa inválida');
    if (titulo !== undefined && (typeof titulo !== 'string' || titulo.length > 120)) {
      throw erro('Nome inválido');
    }
    if (legenda !== undefined && (typeof legenda !== 'string' || legenda.length > 5000)) {
      throw erro('Legenda inválida');
    }
    if (formatos !== undefined && !(Array.isArray(formatos) && formatos.every((f) => FORMATOS.includes(f)))) {
      throw erro('Formato inválido');
    }

    const restaurar = await capturas.comTrava(c.taskId, async () => {
      if (baseReservada(c, arquivo) && (etapa !== undefined || formatos !== undefined)) {
        const conjunto = carrosselNoFeed(c, arquivo);
        if (!conjunto || formatos !== undefined || !['pronta', 'postada'].includes(etapa)) throw erroBase();
      }
      if (arquivo.carrosselId && documento !== undefined) throw erroBase();
      const formatosFinais = formatos ?? arquivo.formatos;
      if (msg.grupos !== undefined && (!formatosFinais.includes('sheets') || !Array.isArray(msg.grupos) ||
        msg.grupos.some((id) => typeof id !== 'string' || !grupos.obter(id)))) {
        throw erro('Escolha grupos existentes para a foto de Sheets');
      }
      if (['pronta', 'postada'].includes(etapa ?? arquivo.etapa) && !formatosFinais.length) {
        throw erro('Escolha ao menos um formato');
      }
      let baixar = false;
      if (etapa === 'reprovada' && arquivo.etapa !== 'reprovada') {
        await capturas.enviarParaLixeira(c, arquivo);
      } else if (etapa && etapa !== 'reprovada' && arquivo.etapa === 'reprovada') {
        baixar = await capturas.devolverDaLixeira(c, arquivo);
      }
      // A data de cada etapa alimenta as metas. Desfazer (ou voltar da reprovada) não mexe na data que já existia.
      if (etapa && etapa !== arquivo.etapa) {
        const manterData = msg.desfazer === true || arquivo.etapa === 'reprovada';
        if (!(manterData && arquivo.datas?.[etapa])) arquivo.datas = { ...arquivo.datas, [etapa]: iso() };
      }
      // Postou em outro dia e marcou agora: vale a data escolhida (conta no dia certo das metas).
      if (postadaQuando) arquivo.datas = { ...arquivo.datas, postada: postadaQuando };
      if (etapa) arquivo.etapa = etapa;
      if (legenda !== undefined) {
        arquivo.legenda = legenda.trim();
        arquivo.revisarLegenda = false;
      }
      if (msg.grupos !== undefined) definirGruposDaSheet(arquivo, msg.grupos);
      else if (grupo !== undefined) definirGruposDaSheet(arquivo, grupo ? [grupo] : []);
      if (documento === true) arquivo.documento = true;
      else if (documento === false) delete arquivo.documento;
      // Nome dado pelo usuário (ex.: o nome de uma sheet); vazio volta ao nome do arquivo.
      if (titulo !== undefined) {
        if (titulo.trim()) arquivo.titulo = titulo.trim();
        else delete arquivo.titulo;
      }
      const seqAntes = arquivo.sequencia?.id ?? null;
      const principalAntes = destinoPrincipal(arquivo);
      arquivo.formatos = [...new Set(formatosFinais)];
      // Mudou o destino principal: a posição na fila e o dia preso eram do destino antigo (furariam a fila do novo).
      if (destinoPrincipal(arquivo) !== principalAntes) {
        delete arquivo.ordem;
        delete arquivo.agenda;
      }
      const saiuDeStories = !arquivo.formatos.includes('stories') || !['pronta', 'postada'].includes(arquivo.etapa);
      if (seqAntes && saiuDeStories) delete arquivo.sequencia;
      await capturas.salvar(c);
      return { baixar, renumerarSeq: seqAntes && saiuDeStories ? seqAntes : null };
    });
    if (restaurar.renumerarSeq) await arrumarSequencia(c.modeloId, restaurar.renumerarSeq);
    if (restaurar.baixar) capturas.baixarPendentes(c).catch((e) => console.error(`[${c.taskId}]`, e));
    // Marcou como postada no app: no Telegram, a mídia sai da aba e vai para o Postadas (do Estoque, só sai).
    if (etapa === 'postada') {
      if (arquivo.telegram?.grupo === 'estoque') await entrega.tirarDoTelegram(c, arquivo);
      const noPostar = arquivo.telegram?.grupo === 'postar' && !arquivo.telegram.postadaEm ? { ...arquivo.telegram } : null;
      await entrega.moverNoTelegram(c, arquivo).catch((e) => console.error('Telegram:', e.message));
      if (noPostar) nuvem.postadaNoApp(noPostar);
    }
    // Reprovou, voltou para aprovada ou trocou o destino principal do que estava esperando no Telegram: tira de lá.
    // Postada na aba (a cópia para o Postadas falhou): fica lá, e a entrega tenta mover de novo.
    const postadaNaAba = arquivo.etapa === 'postada' && arquivo.telegram?.grupo === 'postar';
    if (noTelegram(arquivo) && !postadaNaAba && (arquivo.etapa !== 'pronta' || (arquivo.telegram.destino && destinoPrincipal(arquivo) !== arquivo.telegram.destino))) {
      await entrega.tirarDoTelegram(c, arquivo);
    } else if (documento !== undefined && noTelegram(arquivo) && !!arquivo.telegram.documento !== !!arquivo.documento) {
      // Trocou mídia ↔ documento do que já está no Telegram: manda de novo do jeito novo (no mesmo dia) e tira o antigo.
      const r = await entrega.enviarItens([{ c, a: arquivo, dia: arquivo.telegram.dia }]).catch((e) => { console.error('Telegram:', e.message); return null; });
      if (r?.pulados?.length) console.warn(`Telegram: "${r.pulados[0].nome}" não foi ao Telegram: ${r.pulados[0].motivo}`);
    }
    entrega.cuidar();
    return arquivo;
  }

  // Cria uma nova cópia pronta para repostar (ou copiar entre destinos na Semana) sem tirar a original de Postadas.
  // No caso de carrossel já postado, reativa o álbum inteiro no Feed.
  async function repostar({ taskId, nome, destino }) {
    const achado = capturas.acharArquivo(taskId, nome);
    if (!achado) throw erro('Item não encontrado', 404);
    const { c, a } = achado;
    const alvo = destino || destinoPrincipal(a);
    const destinosAceitos = [...DE_ABA, 'telegram'];
    if (!alvo || !destinosAceitos.includes(alvo)) throw erro('Escolha um destino válido para repostar.');
    const resultado = await capturas.comTrava(c.taskId, async () => {
      if (a.status !== 'salvo' || a.cacheLocalRemovido || !['postada', 'pronta', 'aprovada'].includes(a.etapa)) {
        throw erro('Só dá para repostar uma mídia salva.', 409);
      }
      const conjunto = carrosselNoFeed(c, a);
      if (conjunto) {
        if (alvo !== 'feed') throw erro('O carrossel inteiro só pode ser postado no Feed.', 409);
        if (a.etapa !== 'postada') throw erro('Este carrossel já está na fila do Feed.', 409);
        a.etapa = 'pronta';
        a.datas = { ...a.datas, pronta: iso() };
        delete a.telegram;
        delete a.enviadoEm;
        delete a.agenda;
        await capturas.salvar(c);
        return { taskId: c.taskId, nome: a.nome, chave: chaveDe(c, a), reativado: true };
      }
      // Cópia do mesmo destino ainda esperando para ser postada: não cria outra igual.
      const antigaEsperando = temCopiaAtiva(a, alvo, c.arquivos) ? c.arquivos.find((x) => x.nome === a.copias[alvo]) : null;
      if (antigaEsperando && ['pronta', 'aprovada'].includes(antigaEsperando.etapa)) throw erro('Esta mídia já tem uma cópia esperando para ser postada.', 409);
      if (baseReservada(c, a) || a.carrosselId) throw erroBase();
      const copia = await capturas.copiarParaDestino(c, a, alvo, {
        repostDe: a.nome,
        ...(a.documento ? { documento: true } : {}),
      });
      a.copias = { ...a.copias, [alvo]: copia };
      await capturas.salvar(c);
      return { taskId: c.taskId, nome: copia, chave: chaveDe(c, { nome: copia }) };
    });
    entrega.cuidar();
    return resultado;
  }

  // Por que a mídia não pode ser copiada (null se pode). Chamar dentro da trava da geração.
  function motivoSemCopia(c, a) {
    if (a.status !== 'salvo' || a.cacheLocalRemovido || !['aprovada', 'pronta', 'postada'].includes(a.etapa)) {
      return 'Só dá para copiar uma mídia salva, aprovada, pronta ou postada.';
    }
    if (a.carrosselId || baseReservada(c, a) || carrosselNoFeed(c, a)) return 'Carrossel: use Repostar no Feed.';
    return null;
  }

  // Copia um lote de mídias para outro destino. Sem modelo (ou a mesma): a cópia fica na própria geração, como o "+ Stories".
  // Outra modelo: uma geração nova para o lote inteiro. Um item que não pode vira erro dele e os outros seguem.
  async function copiar({ itens: lista, destino, modeloId }) {
    if (!Array.isArray(lista) || lista.length < 1 || lista.length > 200) throw erro('Escolha de 1 a 200 mídias.');
    if (![...DE_ABA, 'telegram'].includes(destino)) throw erro('Escolha um destino válido para a cópia.');
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    const copiados = [];
    const erros = [];
    const outra = [];
    for (const item of lista) {
      const achado = capturas.acharArquivo(item?.taskId, item?.nome);
      if (!achado) {
        erros.push({ nome: item?.nome, motivo: 'Item não encontrado' });
        continue;
      }
      const { c, a } = achado;
      try {
        if (modeloId && modeloId !== (c.modeloId ?? null)) {
          await capturas.comTrava(c.taskId, async () => {
            const motivo = motivoSemCopia(c, a);
            if (motivo) throw erro(motivo, 409);
            outra.push({ c, a });
          });
          continue;
        }
        const nome = await capturas.comTrava(c.taskId, async () => {
          const motivo = motivoSemCopia(c, a);
          if (motivo) throw erro(motivo, 409);
          if (a.formatos.includes(destino) && a.etapa !== 'postada') throw erro('Já está nesse destino.', 409);
          const antiga = temCopiaAtiva(a, destino, c.arquivos) ? c.arquivos.find((x) => x.nome === a.copias[destino]) : null;
          if (antiga && antiga.etapa !== 'postada') throw erro('Já tem uma cópia esperando nesse destino.', 409);
          const copia = await capturas.copiarParaDestino(c, a, destino, { copiaDe: a.nome, ...(a.documento ? { documento: true } : {}) });
          a.copias = { ...a.copias, [destino]: copia };
          await capturas.salvar(c);
          return copia;
        });
        copiados.push({ taskId: c.taskId, nome });
      } catch (e) {
        if (!e.status) console.error(e);
        erros.push({ nome: item?.nome, motivo: e.message });
      }
    }
    if (outra.length) {
      try {
        const nova = await capturas.copiarParaModelo(outra, { modeloId, destino });
        for (const x of nova.copias) copiados.push({ taskId: nova.taskId, nome: x.nome });
        erros.push(...nova.falhas);
      } catch (e) {
        console.error(e);
        for (const { a } of outra) erros.push({ nome: a.nome, motivo: e.message });
      }
    }
    entrega.cuidar();
    if (!copiados.length && erros.length) throw erro(erros[0].motivo, 409);
    return { copiados, erros };
  }

  // Troca (ou tira) a modelo de toda a geração.
  async function trocarModelo({ taskId, modeloId }) {
    const c = capturas.obter(taskId);
    if (!c) throw erro('Geração não encontrada', 404);
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    let mudou;
    await capturas.comTrava(taskId, async () => {
      mudou = (c.modeloId ?? null) !== (modeloId || null);
      if (mudou && c.arquivos.some((a) => baseReservada(c, a))) throw erroBase();
      c.modeloId = modeloId || null;
      // Tirou a modelo de propósito: fica sem modelo mesmo com uma só cadastrada.
      if (modeloId) delete c.semModelo;
      else c.semModelo = true;
      await capturas.salvar(c);
    });
    // Trocou a modelo: o que esperava no Telegram estava no grupo da outra.
    if (mudou) for (const a of c.arquivos) await entrega.tirarDoTelegram(c, a);
    entrega.cuidar();
    return capturas.resumo(c);
  }

  // Apaga um grupo de Sheets. Retira apenas este grupo das fotos: os outros grupos e o arquivo continuam.
  async function removerGrupo(id) {
    grupos.remover(id);
    for (const c of capturas.todas()) {
      if (!c.arquivos.some((a) => gruposDaSheet(a).includes(id))) continue;
      await capturas.comTrava(c.taskId, async () => {
        for (const a of c.arquivos) {
          const atuais = gruposDaSheet(a);
          if (atuais.includes(id)) definirGruposDaSheet(a, atuais.filter((grupo) => grupo !== id));
        }
        await capturas.salvar(c);
      });
    }
  }

  // Fila atual de Stories (prontas, salvas e fora da aba do grupo), na ordem em que o calendário as encaixa hoje.
  function filaStoriesDaModelo(modeloId) {
    const lista = [];
    for (const c of capturas.todas()) {
      if (c.modeloId !== modeloId) continue;
      for (const a of c.arquivos) {
        if (a.status === 'salvo' && a.etapa === 'pronta' && destinoPrincipal(a) === 'stories' && !(a.telegram?.grupo === 'postar' && !a.telegram.postadaEm)) {
          lista.push(chaveDe(c, a));
        }
      }
    }
    const s = entrega.semanaPublica();
    const linha = s.modelos.find((m) => m.modeloId === modeloId)?.destinos.find((d) => d.destino === 'stories');
    const ordemPlano = new Map();
    for (const col of linha?.colunas ?? []) for (const k of col.itens) ordemPlano.set(k, ordemPlano.size);
    for (const k of linha?.semData ?? []) ordemPlano.set(k, ordemPlano.size);
    return lista.sort((x, y) => {
      const px = ordemPlano.get(x) ?? 1e9;
      const py = ordemPlano.get(y) ?? 1e9;
      if (px !== py) return px - py;
      const ax = capturas.acharPorChave(x)?.a;
      const ay = capturas.acharPorChave(y)?.a;
      return (ax?.ordem ?? 1e9) - (ay?.ordem ?? 1e9);
    });
  }

  // Junta mídias prontas de Stories numa sequência (mesmo dia), separa uma sequência ou muda a ordem dentro dela.
  async function gerenciarSequencia({ acao, modeloId, chaves }) {
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (!Array.isArray(chaves) || !chaves.length || chaves.length > 50 || new Set(chaves).size !== chaves.length) {
      throw erro('Escolha mídias válidas de Stories.');
    }
    const escolhidos = chaves.map(capturas.acharPorChave);
    if (escolhidos.some((x) => !x || x.c.modeloId !== modeloId || x.a.status !== 'salvo' || x.a.etapa !== 'pronta' ||
      destinoPrincipal(x.a) !== 'stories' || (x.a.telegram?.grupo === 'postar' && !x.a.telegram.postadaEm))) {
      throw erro('Só dá para mexer na sequência de mídias prontas de Stories que ainda não estão na aba do grupo.');
    }

    if (acao === 'juntar') {
      if (escolhidos.length < 2) throw erro('Escolha pelo menos 2 mídias para juntar numa sequência.');
      const antigas = new Set(escolhidos.map((x) => x.a.sequencia?.id).filter(Boolean));
      const id = `seq-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      for (const [i, { c, a }] of escolhidos.entries()) {
        await capturas.comTrava(c.taskId, async () => {
          a.sequencia = { id, pos: i + 1, total: escolhidos.length };
          delete a.agenda;
          await capturas.salvar(c);
        });
      }
      for (const antigo of antigas) await arrumarSequencia(modeloId, antigo);
      const fila = filaStoriesDaModelo(modeloId);
      const onde = Math.max(0, fila.findIndex((k) => chaves.includes(k)));
      const semElas = fila.filter((k) => !chaves.includes(k));
      semElas.splice(Math.min(onde, semElas.length), 0, ...chaves);
      const semana = await entrega.ordenarAcervo({ modeloId, destino: 'stories', chaves: semElas, preservarPresas: true, soltarPresas: chaves });
      return { ok: true, id, semana };
    }

    if (acao === 'separar') {
      const antigas = new Set(escolhidos.map((x) => x.a.sequencia?.id).filter(Boolean));
      for (const { c, a } of escolhidos) {
        await capturas.comTrava(c.taskId, async () => {
          delete a.sequencia;
          await capturas.salvar(c);
        });
      }
      for (const antigo of antigas) await arrumarSequencia(modeloId, antigo);
      entrega.cuidar();
      return { ok: true, semana: entrega.semanaPublica() };
    }

    if (acao === 'ordenar') {
      if (escolhidos.length < 2) throw erro('A sequência precisa ter pelo menos 2 mídias.');
      const id = escolhidos[0].a.sequencia?.id;
      if (!id || escolhidos.some((x) => x.a.sequencia?.id !== id)) throw erro('Essas mídias não são da mesma sequência.');
      for (const [i, { c, a }] of escolhidos.entries()) {
        await capturas.comTrava(c.taskId, async () => {
          a.sequencia = { id, pos: i + 1, total: escolhidos.length };
          await capturas.salvar(c);
        });
      }
      const fila = filaStoriesDaModelo(modeloId);
      const onde = Math.max(0, fila.findIndex((k) => chaves.includes(k)));
      const semElas = fila.filter((k) => !chaves.includes(k));
      semElas.splice(Math.min(onde, semElas.length), 0, ...chaves);
      const semana = await entrega.ordenarAcervo({ modeloId, destino: 'stories', chaves: semElas, preservarPresas: true });
      return { ok: true, id, semana };
    }

    throw erro('Ação inválida.');
  }

  return { atualizar, copiar, repostar, trocarModelo, removerGrupo, gerenciarSequencia };
}

module.exports = { criarItens };
