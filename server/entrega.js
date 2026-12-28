// Entrega pelo PC: manda a mídia ao Telegram (Estoque e abas por destino), leva do Estoque para a aba no dia
// do post, move para o Postadas e cuida do calendário de postagem. Com a nuvem publicada, quem entrega é ela.
const path = require('node:path');
const { erro, chaveDe, ymd } = require('./base');
const { legendaDestinos, destinoPrincipal, ehVideo } = require('./public/destinos');
const { planejar, DIA_VALIDO, presaDoUsuario } = require('./rotina');
const { HORA_PADRAO, diaChegou, legendaAtrasado, temRecurso } = require('../nuvem/comum');

// Quantas mídias cabem numa reordenação do Acervo.
const LIMITE_ORDENAR = 5000;

// Esperando no Telegram (no Estoque ou na aba), sem ter sido postada.
const noTelegram = (a) => ['estoque', 'postar'].includes(a.telegram?.grupo) && !a.telegram.postadaEm;

// Legenda curta de cada mídia na aba: destinos e o dia do post ("Stories — 📅 qua 12/11").
const rotuloDia = (dia) => {
  const d = new Date(`${dia}T12:00:00`);
  return `📅 ${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][d.getDay()]} ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`;
};

const hashtag = (nome) => `#${String(nome ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}_]/gu, '') || 'SemModelo'}`;

// prepararReservas: sobe a mídia das prévias para a reserva (vem de server/previas-estrelas.js).
function criarEntrega({ capturas, telegram, nuvem, carrosseis, feed, rotina, modelos, prepararReservas, relogio }) {
  const iso = () => relogio().toISOString();
  const hoje = () => ymd(relogio());
  const { baseReservada, carrosselNoFeed, erroBase } = feed;
  // Mídias com envio em andamento (toque repetido não manda duas vezes): mídia -> quantos envios.
  const enviosEmAndamento = new Map();
  const enviando = (a) => enviosEmAndamento.has(a);

  // ---------- Legendas ----------

  // Para mídia baixada do Instagram, preserve a legenda original; as outras continuam com destino e data.
  // ordem ({ n, total }): a posição do Stories no dia, para postar em sequência ("Stories 2/5").
  function legendaTelegram(a, dia, ordem = null) {
    if (typeof a.legendaInstagram === 'string' && a.legendaInstagram.trim()) return a.legendaInstagram.trim();
    return [legendaDestinos(a.formatos, ordem), rotuloDia(dia ?? hoje())].filter(Boolean).join(' — ');
  }

  // No Estoque, com a modelo na frente para achar pela hashtag ("#Yas · Stories — 📅 qua 12/11").
  const legendaEstoque = (c, a, dia, ordem = null) => `${hashtag(modelos.obter(c.modeloId)?.nome)} · ${legendaTelegram(a, dia, ordem)}`;

  // Posição do Stories na lista do dia da modelo (as postadas hoje contam primeiro).
  function ordemNoDia(c, a, dia, plano) {
    if (destinoPrincipal(a) !== 'stories') return null;
    const d = plano.modelos.find((m) => m.modeloId === c.modeloId)?.destinos.find((x) => x.destino === 'stories');
    const col = d?.colunas.find((x) => x.dia === dia);
    if (!col) return null;
    const lista = [...col.postadas, ...col.itens];
    const n = lista.indexOf(chaveDe(c, a));
    return n < 0 ? null : { n: n + 1, total: lista.length };
  }

  // ---------- Calendário de postagem ----------

  // Prévias têm fila própria (Postar › Prévias): a linha de Prévias da rotina não vale mais.
  const rotinaSemPrevias = () => Object.fromEntries(Object.entries(rotina.obter()).map(([id, d]) => {
    const { telegram: _, ...resto } = d;
    return [id, resto];
  }));
  const planoAtual = () => planejar({
    capturas: capturas.todas(),
    rotina: rotinaSemPrevias(),
    agora: relogio(),
    diasFeitos: rotina.diasFeitos(),
    diasExtras: rotina.diasExtras(),
    diasConfirmados: rotina.diasConfirmados(),
  });

  function semanaPublica() {
    const { datasDe, ...plano } = planoAtual();
    return plano;
  }

  // Passagem única (primeira subida depois que a Semana virou só manual): o que o encaixe automático tinha
  // colocado em cada dia fica preso nesse mesmo dia, na mesma posição. Nada sai do Estoque nem do Telegram.
  // Modelos que já estavam no Manual não mudam. A marca de "já feito" fica em modo-semana.json.
  async function passarSemanaParaManual() {
    if (!rotina.passagemPendente()) return 0;
    const doAutomatico = Object.fromEntries(Object.entries(rotinaSemPrevias()).filter(([id]) => !rotina.jaEraManual(id)));
    const plano = planejar({
      capturas: capturas.todas(), rotina: doAutomatico, agora: relogio(), diasFeitos: rotina.diasFeitos(),
      diasExtras: rotina.diasExtras(), diasConfirmados: rotina.diasConfirmados(), preencherDias: true,
    });
    let presos = 0;
    for (const m of plano.modelos) {
      for (const d of m.destinos) {
        for (const col of d.colunas) {
          for (const [pos, chave] of col.itens.entries()) {
            const { c, a } = capturas.acharPorChave(chave) ?? {};
            if (!a) continue;
            // Já preso por ele neste dia: não mexe. Na aba de hoje: o dia dele já é hoje, sem prender.
            if (presaDoUsuario(a) && a.agenda.dia === col.dia) continue;
            if (a.telegram?.grupo === 'postar' && !a.telegram.postadaEm) continue;
            await capturas.comTrava(c.taskId, async () => {
              a.agenda = { dia: col.dia, fixa: true, pos };
              await capturas.salvar(c);
            });
            presos++;
          }
        }
      }
    }
    rotina.concluirPassagem(iso());
    return presos;
  }

  // "Hoje já postei por fora": o dia de hoje conta como feito para a modelo (só hoje; amanhã some sozinho).
  function marcarHojeFeito({ modeloId, feito }) {
    rotina.marcarDiaFeito(modeloId, feito === true ? hoje() : null);
    cuidar();
    return semanaPublica();
  }

  // "+" num dia da Semana: um post a mais (ou a menos) de um destino só naquele dia.
  function mudarExtraDoDia({ modeloId, dia, destino, delta }) {
    rotina.mudarExtra({ modeloId, dia, destino, delta, hoje: hoje() });
    cuidar();
    return semanaPublica();
  }

  // "Confirmar" num dia da Semana: só dia confirmado sai sozinho para o Estoque. Desfazer tira do Estoque
  // o que é daquele dia (o que já está na aba do grupo fica).
  async function confirmarDia({ modeloId, dia, confirmado }) {
    rotina.marcarConfirmado({ modeloId, dia, confirmado, hoje: hoje() });
    if (confirmado === false) {
      const plano = planoAtual();
      for (const c of capturas.todas()) {
        if (c.modeloId !== modeloId) continue;
        for (const a of c.arquivos) {
          if (!noTelegram(a) || a.telegram.grupo !== 'estoque') continue;
          const diaNoPlano = plano.datasDe.get(chaveDe(c, a));
          if (a.telegram.dia === dia || diaNoPlano === dia) await tirarDoTelegram(c, a);
        }
      }
    }
    cuidar();
    return semanaPublica();
  }

  // ---------- Nuvem ----------

  // A nuvem publicada já tem esse recurso (ver RECURSOS_NUVEM em nuvem/comum.js)? Pergunta pelo publico() da nuvem.
  const nuvemTem = (recurso) => temRecurso(nuvem.publico().versaoWorker, recurso);
  const nuvemAceitaAlbum = () => !telegram.publico().nuvem || nuvemTem('album');

  // ---------- Enviar ----------

  // Dia do post de um arquivo: o que foi preso, senão o do calendário, senão hoje (nunca antes de hoje).
  function diaDoPost(c, a, plano = null) {
    const dia = (presaDoUsuario(a) && a.agenda.dia) || (plano ?? planoAtual()).datasDe.get(chaveDe(c, a)) || hoje();
    return dia < hoje() ? hoje() : dia;
  }

  // Manda ao Telegram, na ordem, e anota onde cada mídia ficou. Com Estoque, vai para lá e o bot leva
  // para a aba do destino no dia do post; sem Estoque, vai direto para a aba.
  // limiteCompressoes: só o Estoque automático limita (1 vídeo grande por rodada); o envio à mão comprime todos.
  async function enviarItens(pedidos, { limiteCompressoes, direto = false } = {}) {
    // Só mídia pronta e salva vai ao Telegram: o resto (aprovada, postada, reprovada) fica como está.
    const todosProntos = pedidos.filter(({ a }) => a.etapa === 'pronta' && a.status === 'salvo');
    if (!todosProntos.length) return { enviados: 0, naAba: 0, noEstoque: 0 };
    const plano = planoAtual();
    const semVagaNoPlano = (c, a) => {
      if (presaDoUsuario(a)) return false;
      const destino = destinoPrincipal(a);
      const linha = plano.modelos.find((m) => m.modeloId === c.modeloId)?.destinos.find((d) => d.destino === destino);
      // Destino na rotina mas esta mídia ainda não tem dia na Semana: espera você escolher o dia (nunca cai como hoje).
      return !!linha?.semData?.includes(chaveDe(c, a));
    };
    const escolhidos = [];
    let aguardandoVaga = 0;
    for (const x of todosProntos) {
      if (!direto && !x.dia && semVagaNoPlano(x.c, x.a)) { aguardandoVaga++; continue; }
      escolhidos.push(x);
    }
    if (!escolhidos.length) {
      throw erro('Essas mídias ainda não têm dia na Semana: escolha o dia no + (ou arraste para um dia) e envie de novo.', 409);
    }
    // Base de carrossel e mídia já em envio não param o lote: pulam e voltam em `pulados` com o motivo.
    // Se não sobrar nada para enviar, o erro volta como antes.
    const ignorados = [];
    const validos = [];
    for (const x of escolhidos) {
      x.conjunto = carrosselNoFeed(x.c, x.a);
      let problema = null;
      if (!x.conjunto && baseReservada(x.c, x.a)) problema = erroBase();
      else if (x.conjunto && (x.a.etapa !== 'pronta' || (noTelegram(x.a) && !(direto && x.a.telegram?.grupo === 'estoque')) || enviando(x.a))) {
        problema = erro('O carrossel já está no Telegram ou sendo enviado.', 409);
      } else if (enviando(x.a)) {
        // Toque repetido: um envio por vez para a mesma mídia (senão sobram cópias órfãs no Estoque).
        problema = erro('Essa mídia já está sendo enviada. Espere terminar.', 409);
      }
      if (problema) ignorados.push({ x, problema });
      else validos.push(x);
    }
    if (!validos.length) throw ignorados[0].problema;
    escolhidos.splice(0, escolhidos.length, ...validos);
    const puladosAntes = ignorados.map(({ x, problema }) => ({ nome: x.a.nome, motivo: problema.message, tipo: null, chave: chaveDe(x.c, x.a) }));
    for (const x of escolhidos) {
      if (x.conjunto && !nuvemAceitaAlbum()) {
        throw erro('Para enviar carrosséis ao Telegram, use Ajustes › Telegram › Publicar a nuvem.', 409);
      }
      x.dia ??= diaDoPost(x.c, x.a, plano);
      x.destino = destinoPrincipal(x.a);
      if (x.destino === 'telegram') throw erro('As prévias saem pela fila, em Postar › Prévias');
      if (!x.destino) throw erro('Escolha um destino de post (Feed, Stories, Reels...) antes de mandar ao Telegram');
    }
    const dataHoje = hoje();
    const horaLembrete = nuvem.publico().hora ?? HORA_PADRAO;
    const horaAtual = relogio().getHours();
    const arquivos = escolhidos.map(({ c, a, dia, destino, conjunto }) => {
      const ordem = ordemNoDia(c, a, dia, plano);
      return {
        legenda: legendaTelegram(a, dia, ordem),
        legendaEstoque: legendaEstoque(c, a, dia, ordem),
        caminho: path.join(capturas.pastaDe(c), a.nome),
        nome: a.nome,
        modeloId: c.modeloId ?? null,
        modeloNome: modelos.obter(c.modeloId)?.nome,
        destino,
        // Envio manual "agora" ignora o Estoque; o envio normal segue a data e hora agendadas.
        direto: direto || diaChegou({ dia, hoje: dataHoje, hora: horaAtual, horaLembrete }),
        documento: !!a.documento,
        ...(conjunto ? { album: carrosseis.arquivosFeed(conjunto) } : {}),
        antigo: noTelegram(a) ? a.telegram : null,
      };
    });
    for (const { a } of escolhidos) enviosEmAndamento.set(a, (enviosEmAndamento.get(a) ?? 0) + 1);
    try {
      let naAba = 0;
      let noEstoque = 0;
      const agendados = new Map();
      const comChave = (lista) => lista.map((p) => ({ nome: p.nome, motivo: p.motivo, tipo: p.tipo, chave: escolhidos[p.indice] ? chaveDe(escolhidos[p.indice].c, escolhidos[p.indice].a) : null }));
      const { enviados, pulados } = await telegram.enviar(arquivos, async (i, onde) => {
        const { c, a, dia, destino } = escolhidos[i];
        if (onde.grupo === 'postar') naAba++;
        else if (onde.grupo === 'estoque') {
          noEstoque++;
          agendados.set(dia, (agendados.get(dia) ?? 0) + 1);
        }
        if (arquivos[i].antigo?.grupo === 'estoque') nuvem.tirouDoEstoque(arquivos[i].antigo);
        await capturas.comTrava(c.taskId, async () => {
          a.enviadoEm = iso();
          a.telegram = { ...onde, dia, destino, documento: !!a.documento };
          // Preso pelo envio (automático). Quem já era presa do usuário continua presa dele.
          a.agenda = presaDoUsuario(a) ? { dia, fixa: true } : { dia, fixa: true, auto: true };
          await capturas.salvar(c);
        });
      }, { limiteCompressoes }).catch((e) => {
        // Nada saiu: o erro leva os itens com a chave, para o Estoque saber qual vídeo não comprimiu.
        if (e.pulados) e.pulados = comChave(e.pulados);
        throw e;
      });
      cuidar();
      // Foi direto para a aba: o worker registra a mensagem para o ✅ Postado valer na hora.
      if (naAba) nuvem.agendar(0);
      return {
        enviados, naAba, noEstoque,
        ...(agendados.size ? { agendados: [...agendados].map(([dia, quantidade]) => ({ dia, quantidade })) } : {}),
        ...(aguardandoVaga ? { aguardandoVaga } : {}),
        ...(pulados.length || puladosAntes.length ? { pulados: [...puladosAntes, ...comChave(pulados)] } : {}),
      };
    } finally {
      for (const { a } of escolhidos) {
        const n = enviosEmAndamento.get(a) - 1;
        if (n) enviosEmAndamento.set(a, n);
        else enviosEmAndamento.delete(a);
      }
    }
  }

  // Tira a mídia do Telegram (do Estoque ou da aba) quando ela não vale mais: reprovada, destino, modelo
  // ou dia mudaram. A rotina de abastecer manda de novo, se for o caso.
  async function tirarDoTelegram(c, a) {
    if (!noTelegram(a)) return;
    const t = a.telegram;
    await telegram.apagarEnvio(t).catch(() => {});
    if (t.grupo === 'estoque') nuvem.tirouDoEstoque(t);
    else nuvem.postadaNoApp({ chat: t.chat, mensagem: t.mensagem });
    await capturas.comTrava(c.taskId, async () => {
      if (a.telegram === t) {
        delete a.telegram;
        delete a.enviadoEm;
        await capturas.salvar(c);
      }
    });
  }

  // O que tem dia no calendário dos próximos 7 dias e ainda não está no Telegram; com soConfirmados, só dos dias confirmados.
  function paraOEstoque({ modeloId = null, limite = Infinity, soConfirmados = false } = {}) {
    const plano = planoAtual();
    const aceitaAlbum = nuvemAceitaAlbum();
    const ate = plano.dias[6].dia;
    const escolhidos = [];
    for (const m of plano.modelos) {
      if (modeloId && m.modeloId !== modeloId) continue;
      const confirmados = new Set(m.confirmados ?? []);
      for (const d of m.destinos) {
        for (const col of d.colunas) {
          if (col.dia > ate) continue;
          if (soConfirmados && !confirmados.has(col.dia)) continue;
          for (const chave of col.itens) {
            const { c, a } = capturas.acharPorChave(chave) ?? {};
            if (!a || noTelegram(a) || enviando(a)) continue;
            const conjunto = carrosselNoFeed(c, a);
            if (conjunto ? !aceitaAlbum : baseReservada(c, a)) continue;
            escolhidos.push({ c, a, dia: col.dia });
          }
        }
      }
    }
    return escolhidos.sort((x, y) => x.dia.localeCompare(y.dia)).slice(0, limite);
  }

  // Envia ao Telegram as fotos dos próximos 7 dias, na ordem das datas, e grava o dia de cada uma
  // (automático: se o calendário mudar, o Estoque acompanha).
  async function enviarSemana({ modeloId } = {}) {
    const escolhidos = paraOEstoque({ modeloId });
    if (!escolhidos.length) return { enviados: 0 };
    const { enviados, agendados, pulados } = await enviarItens(escolhidos);
    return { enviados, ...(agendados?.length ? { agendados } : {}), ...(pulados?.length ? { pulados } : {}) };
  }

  // ---------- Agenda e ordem ----------

  // Troca o dia de uma mídia que está no Estoque: a legenda de lá ganha o dia novo. Se não der, sai do Telegram.
  // agendaAuto: o dia novo vira automático (o calendário pode mudar de novo e o Estoque acompanha).
  async function trocarDiaNoEstoque(c, a, novo, plano, { agendaAuto = false } = {}) {
    try {
      const ordem = ordemNoDia(c, a, novo, plano);
      await telegram.editarLegenda(a.telegram.chat, a.telegram.mensagem, legendaEstoque(c, a, novo, ordem));
      await capturas.comTrava(c.taskId, async () => {
        a.telegram = { ...a.telegram, dia: novo, legenda: legendaTelegram(a, novo, ordem), nuvem: false };
        if (agendaAuto) a.agenda = { dia: novo, fixa: true, auto: true };
        await capturas.salvar(c);
      });
    } catch (e) {
      // Falha passageira não tira do Estoque (senão a mensagem fica órfã e a mídia sobe em dobro); a próxima rodada tenta de novo.
      if (e?.tipo === 'rede' || e?.tipo === 'muitos-envios') return;
      await tirarDoTelegram(c, a);
    }
  }

  // Prende a foto num dia (ou solta: dia null volta a ser automático). No Estoque, só troca o dia da
  // legenda; já na aba, volta para o Estoque se o dia novo for depois de hoje.
  async function aplicarDiaNaAgenda({ taskId, nome, dia }, cuidarDepois = true) {
    const achado = capturas.acharArquivo(taskId, nome);
    if (!achado) throw erro('Item não encontrado', 404);
    const { c, a } = achado;
    if (dia !== null && !DIA_VALIDO.test(String(dia))) throw erro('Dia inválido');
    await capturas.comTrava(c.taskId, async () => {
      if (dia === null) delete a.agenda;
      else a.agenda = { dia, fixa: true };
      await capturas.salvar(c);
    });
    if (noTelegram(a)) {
      const novo = diaDoPost(c, a);
      if (a.telegram.grupo === 'estoque' && novo !== a.telegram.dia) {
        await trocarDiaNoEstoque(c, a, novo, planoAtual());
      } else if (a.telegram.grupo === 'postar' && novo > hoje() && telegram.temEstoque()) {
        await tirarDoTelegram(c, a);
      }
      if (cuidarDepois) cuidar();
    }
    return { taskId, nome, dia };
  }

  async function moverNaAgenda({ taskId, nome, dia }) {
    await aplicarDiaNaAgenda({ taskId, nome, dia });
    return semanaPublica();
  }

  // Remove da Semana as mídias prontas que aparecem nos próximos sete dias. As mensagens ativas do bot saem
  // do Telegram e os arquivos continuam no Controle, prontos e sem dia marcado.
  async function limparSemana({ itens: pedidos } = {}) {
    if (!Array.isArray(pedidos) || !pedidos.length || pedidos.length > 500) throw erro('Escolha de 1 a 500 mídias para limpar.');
    const unicos = new Set();
    const escolhidos = pedidos.map((x) => {
      const achado = capturas.acharArquivo(String(x?.taskId ?? ''), String(x?.nome ?? ''));
      if (!achado) throw erro('Uma das mídias não foi encontrada.', 404);
      const chave = chaveDe(achado.c, achado.a);
      if (unicos.has(chave)) throw erro('A mesma mídia foi escolhida mais de uma vez.');
      unicos.add(chave);
      if (achado.a.status !== 'salvo' || achado.a.etapa !== 'pronta' || (!noTelegram(achado.a) && achado.a.agenda === undefined)) {
        throw erro('A Semana mudou. Atualize e tente limpar de novo.', 409);
      }
      return { taskId: achado.c.taskId, nome: achado.a.nome };
    });
    const limpas = [];
    const falhas = [];
    for (const item of escolhidos) {
      const atual = capturas.acharArquivo(item.taskId, item.nome);
      if (!atual || atual.a.status !== 'salvo' || atual.a.etapa !== 'pronta' || (!noTelegram(atual.a) && atual.a.agenda === undefined)) {
        falhas.push({ nome: item.nome, motivo: 'A mídia mudou antes de ser limpa.' });
        continue;
      }
      try {
        const { c, a } = atual;
        if (noTelegram(a)) await tirarDoTelegram(c, a);
        await capturas.comTrava(c.taskId, async () => {
          if (a.status !== 'salvo' || a.etapa !== 'pronta') throw erro('A mídia mudou antes de ser limpa.', 409);
          if (a.agenda !== undefined) {
            delete a.agenda;
            await capturas.salvar(c);
          }
        });
        limpas.push(item);
      } catch (e) { falhas.push({ nome: item.nome, motivo: e.message }); }
    }
    if (limpas.length) cuidar();
    return { limpas: limpas.length, falhas, semana: semanaPublica() };
  }

  // Programa imagens aprovadas no Feed ou Stories. A capacidade é independente da rotina semanal,
  // mas considera os posts já presos no dia e limita cada modelo/destino a três.
  async function distribuirItens({ itens: pedidos, modo = 'manual', dias: diasPedidas, quantidades = [] } = {}) {
    if (!Array.isArray(pedidos) || !pedidos.length || pedidos.length > 500) throw erro('Escolha de 1 a 500 imagens.');
    if (!['manual', 'aleatorio'].includes(modo)) throw erro('Escolha distribuição manual ou aleatória.');
    if (!Array.isArray(diasPedidas) || !diasPedidas.length || diasPedidas.length > 14 || new Set(diasPedidas).size !== diasPedidas.length) {
      throw erro('Escolha de 1 a 14 dias diferentes.');
    }
    const diasDoPlano = new Set(planoAtual().dias.map((d) => d.dia));
    if (diasPedidas.some((d) => !DIA_VALIDO.test(String(d)) || !diasDoPlano.has(d))) throw erro('Algum dia escolhido já passou ou está fora dos próximos 14 dias.');

    const selecionados = new Map();
    const grupos = new Map();
    for (const pedido of pedidos) {
      const achado = capturas.acharArquivo(String(pedido?.taskId ?? ''), String(pedido?.nome ?? ''));
      if (!achado) throw erro('Uma das imagens selecionadas não foi encontrada.', 404);
      const { c, a } = achado;
      const chave = chaveDe(c, a);
      if (selecionados.has(chave)) throw erro('A mesma imagem foi selecionada mais de uma vez.');
      if (a.status !== 'salvo' || a.etapa !== 'pronta' || ehVideo(a.nome) || !c.modeloId || !['feed', 'stories'].includes(destinoPrincipal(a))) {
        throw erro('Distribuição automática aceita apenas imagens prontas do Feed ou Stories, com modelo definida. Reels continuam manuais.');
      }
      if (a.carrosselId || a.sequencia) throw erro('Remova as imagens de carrossel ou de sequência antes de distribuí-las.');
      selecionados.set(chave, achado);
      const destino = destinoPrincipal(a);
      const idGrupo = `${c.modeloId}\0${destino}`;
      if (!grupos.has(idGrupo)) grupos.set(idGrupo, { modeloId: c.modeloId, destino, itens: [] });
      grupos.get(idGrupo).itens.push(achado);
    }

    const hojeAtual = hoje();
    const ocupacaoPorDia = new Map();
    for (const c of capturas.todas()) for (const a of c.arquivos ?? []) {
      if (a.status !== 'salvo' || !c.modeloId || !['feed', 'stories'].includes(destinoPrincipal(a)) || selecionados.has(chaveDe(c, a))) continue;
      const destino = destinoPrincipal(a);
      const diasDaItem = new Set();
      if (a.etapa === 'pronta') {
        if (a.agenda?.fixa) diasDaItem.add(a.agenda.dia);
        if (a.telegram?.grupo === 'postar' && !a.telegram.postadaEm) diasDaItem.add(hojeAtual);
      }
      if (a.etapa === 'postada' && a.datas?.postada) diasDaItem.add(ymd(new Date(a.datas.postada)));
      for (const dia of diasDaItem) {
        const chave = `${c.modeloId}\0${destino}\0${dia}`;
        ocupacaoPorDia.set(chave, (ocupacaoPorDia.get(chave) ?? 0) + 1);
      }
    }
    const ocupacao = (modeloId, destino, dia) => ocupacaoPorDia.get(`${modeloId}\0${destino}\0${dia}`) ?? 0;

    const quantidadesPorChave = new Map();
    if (modo === 'manual') {
      if (!Array.isArray(quantidades)) throw erro('Informe quantas imagens vão em cada dia.');
      for (const q of quantidades) {
        if (!q || typeof q.modeloId !== 'string' || !['feed', 'stories'].includes(q.destino) || !diasPedidas.includes(q.dia) ||
          !Number.isInteger(q.quantidade) || q.quantidade < 0 || q.quantidade > 3) throw erro('Cada quantidade por dia precisa ser um número entre 0 e 3.');
        const k = `${q.modeloId}\0${q.destino}\0${q.dia}`;
        if (quantidadesPorChave.has(k)) throw erro('Há uma quantidade repetida para o mesmo modelo, destino e dia.');
        quantidadesPorChave.set(k, q.quantidade);
      }
      for (const q of quantidadesPorChave.keys()) {
        const [modeloId, destino] = q.split('\0');
        if (![...grupos.values()].some((g) => g.modeloId === modeloId && g.destino === destino)) throw erro('A quantidade informada não corresponde às imagens selecionadas.');
      }
    }

    const planos = [];
    const embaralhar = (lista) => {
      for (let i = lista.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [lista[i], lista[j]] = [lista[j], lista[i]];
      }
      return lista;
    };
    for (const grupo of grupos.values()) {
      const vagas = new Map(diasPedidas.map((dia) => [dia, Math.max(0, 3 - ocupacao(grupo.modeloId, grupo.destino, dia))]));
      let slots = [];
      if (modo === 'manual') {
        const totalPedido = diasPedidas.reduce((soma, dia) => soma + (quantidadesPorChave.get(`${grupo.modeloId}\0${grupo.destino}\0${dia}`) ?? 0), 0);
        if (totalPedido > grupo.itens.length) throw erro(`A soma de ${grupo.destino === 'feed' ? 'Feed' : 'Stories'} desta modelo não pode passar das ${grupo.itens.length} imagens selecionadas.`);
        for (const dia of diasPedidas) {
          const quantidade = quantidadesPorChave.get(`${grupo.modeloId}\0${grupo.destino}\0${dia}`) ?? 0;
          const livre = vagas.get(dia) ?? 0;
          if (quantidade > livre) throw erro(`No dia ${dia}, ${grupo.destino === 'feed' ? 'Feed' : 'Stories'} só tem espaço para ${livre} imagem(ns) desta modelo sem passar de 3.`);
          for (let i = 0; i < quantidade; i++) slots.push(dia);
        }
      } else {
        for (const dia of diasPedidas) for (let i = 0; i < (vagas.get(dia) ?? 0); i++) slots.push(dia);
        if (slots.length < grupo.itens.length) throw erro(`Não há espaço suficiente para todas as imagens de ${grupo.destino === 'feed' ? 'Feed' : 'Stories'} desta modelo nos dias escolhidos (limite de 3 por dia).`);
        embaralhar(slots);
        slots = slots.slice(0, grupo.itens.length);
      }
      grupo.itens.slice(0, slots.length).forEach((item, i) => planos.push({ taskId: item.c.taskId, nome: item.a.nome, dia: slots[i], modeloId: grupo.modeloId, destino: grupo.destino }));
    }

    if (!planos.length) throw erro('Escolha pelo menos uma imagem para programar.');
    const programados = new Set(planos.map((i) => `${i.taskId}/${i.nome}`));
    for (const { c, a } of selecionados.values()) {
      if (!programados.has(`${c.taskId}/${a.nome}`)) await aplicarDiaNaAgenda({ taskId: c.taskId, nome: a.nome, dia: null }, false);
    }
    for (const item of planos) await aplicarDiaNaAgenda(item, false);
    cuidar();
    const resumo = {};
    for (const item of planos) {
      const chave = `${item.modeloId}\0${item.destino}`;
      resumo[chave] ??= { modeloId: item.modeloId, destino: item.destino, dias: {} };
      resumo[chave].dias[item.dia] = (resumo[chave].dias[item.dia] ?? 0) + 1;
    }
    return { total: planos.length, semDia: selecionados.size - planos.length, distribuicao: Object.values(resumo), semana: semanaPublica() };
  }

  // Ordem escolhida no Acervo: grava a posição de cada uma. Com preservarPresas, mantém os dias presos pelo usuário
  // nas mídias que não foram movidas (soltarPresas traz as que ele moveu). O Estoque reenvia o que mudou de posição.
  async function ordenarAcervo({ modeloId, destino, chaves, preservarPresas = false, soltarPresas = [] }) {
    if (Array.isArray(chaves) && chaves.length > LIMITE_ORDENAR) throw erro(`Dá para reordenar no máximo ${LIMITE_ORDENAR} mídias de uma vez.`);
    if (!Array.isArray(chaves) || !chaves.length || new Set(chaves).size !== chaves.length) throw erro('Informe as mídias na ordem desejada');
    const itens = chaves.map(capturas.acharPorChave);
    if (!modeloId || itens.some((x) => !x || x.c.modeloId !== modeloId || x.a.status !== 'salvo' || x.a.etapa !== 'pronta' ||
      !destino || destino === 'telegram' || destinoPrincipal(x.a) !== destino || x.a.telegram?.grupo === 'postar')) {
      throw erro('Só dá para ordenar mídias prontas da mesma modelo e categoria, que ainda não estão na aba do grupo');
    }
    const soltar = new Set(Array.isArray(soltarPresas) ? soltarPresas : []);
    for (const [i, { c, a }] of itens.entries()) {
      const chave = chaveDe(c, a);
      await capturas.comTrava(c.taskId, async () => {
        // Só grava se algo mudou
        const soltarAgenda = (!preservarPresas || !presaDoUsuario(a) || soltar.has(chave)) && a.agenda !== undefined;
        if (a.ordem === i + 1 && !soltarAgenda) return;
        a.ordem = i + 1;
        if (soltarAgenda) delete a.agenda;
        await capturas.salvar(c);
      });
    }
    try {
      await reenviarEstoqueNaOrdem(modeloId, destino);
    } catch (e) {
      // A ordem já está gravada; o Estoque se acerta na próxima.
      console.error('Telegram:', e.message);
      telegram.definirAvisoEstoque(`Não consegui reorganizar o Estoque: ${e.message}`);
    }
    cuidar();
    return semanaPublica();
  }

  // Compara, dia a dia, a ordem do plano com a ordem em que as mídias estão no Estoque (id da mensagem)
  // e manda de novo, na ordem nova, a partir da primeira que mudou.
  async function reenviarEstoqueNaOrdem(modeloId, destino) {
    const linha = planoAtual().modelos.find((m) => m.modeloId === modeloId)?.destinos.find((d) => d.destino === destino);
    if (!linha) return;
    const noEstoque = (a) => noTelegram(a) && a.telegram.grupo === 'estoque' && destinoPrincipal(a) === destino;
    const refazer = [];
    for (const col of linha.colunas) {
      // Carrossel no Estoque não pode ser reenviado (é um álbum só): fica onde está.
      const novos = col.itens.map(capturas.acharPorChave).filter((x) => x && noEstoque(x.a) && !carrosselNoFeed(x.c, x.a));
      if (!novos.length) continue;
      const antigos = [];
      for (const c of capturas.todas()) {
        if (c.modeloId !== modeloId) continue;
        for (const a of c.arquivos) if (noEstoque(a) && a.telegram.dia === col.dia && !carrosselNoFeed(c, a)) antigos.push(a);
      }
      antigos.sort((x, y) => x.telegram.mensagem - y.telegram.mensagem);
      const k = novos.findIndex((x, i) => x.a !== antigos[i]);
      if (k < 0) continue;
      refazer.push(...novos.slice(k).map(({ c, a }) => ({ c, a, dia: col.dia })));
    }
    if (!refazer.length) return;
    const { pulados } = await enviarItens(refazer);
    if (pulados?.length) telegram.definirAvisoEstoque(`"${pulados[0].nome}" não foi ao Telegram: ${pulados[0].motivo}${pulados.length > 1 ? ` (e mais ${pulados.length - 1})` : ''}`);
  }

  // ---------- Estoque: abastecer e entregar ----------

  // Com Estoque, tudo o que tem dia na semana vai sozinho para lá. Sem a nuvem, o próprio app leva do
  // Estoque para a aba no dia do post (na hora do lembrete) e marca o que ficou para trás como atrasado.
  let cuidando = null;
  let cuidarDeNovo = false;
  let adiadoCuidar = null;
  let relogioDoMinuto = null;
  let parado = false;
  function cuidar(ms = 1500) {
    if (parado) return;
    clearTimeout(adiadoCuidar);
    adiadoCuidar = setTimeout(() => {
      if (cuidando) {
        cuidarDeNovo = true;
        return;
      }
      cuidando = cuidarAgora()
        .catch((e) => console.error('Telegram:', e.message))
        .finally(() => {
          cuidando = null;
          if (cuidarDeNovo) {
            cuidarDeNovo = false;
            cuidar();
          }
        });
    }, ms);
    adiadoCuidar.unref?.();
  }

  const falhasEstoque = new Map();
  const SEIS_HORAS = 6 * 60 * 60 * 1000;
  async function cuidarAgora() {
    const t = telegram.publico();
    if (!t.configurado) return;
    await arrumarTelegram();
    if (t.estoque) {
      // Só manda o que a modelo tem onde receber.
      // Sozinho, só o que está em dia confirmado.
      // O filtro vem antes do teto: modelo sem grupo não ocupa vaga das outras. O teto é em rodízio entre as modelos.
      const todos = escolherLote(
        paraOEstoque({ soConfirmados: true }).filter(({ c, a }) => telegram.lugarParaPostar(c.modeloId, destinoPrincipal(a))),
        200,
      );
      // Foto que passa do limite do Telegram não entra no lote (senão ficaria na frente para sempre e derrubaria o envio).
      // Vídeo grande não fica de fora: é comprimido na hora de enviar (telegram.enviar), um por rodada.
      const grandes = todos.filter(({ c, a }) => {
        if (ehVideo(a.nome)) return false;
        const conjunto = carrosselNoFeed(c, a);
        return !telegram.cabeNoTelegram({ caminho: path.join(capturas.pastaDe(c), a.nome), nome: a.nome, documento: !!a.documento, ...(conjunto ? { album: carrosseis.arquivosFeed(conjunto) } : {}) });
      });
      // Vídeo que não comprimiu espera 6 horas: não comprime de novo a cada minuto. Erro passageiro (rede, 429) tenta na próxima rodada.
      const agoraMs = Date.now();
      for (const [k, quando] of falhasEstoque) if (agoraMs - quando > SEIS_HORAS) falhasEstoque.delete(k);
      const candidatos = todos.filter((x) => !grandes.includes(x) && !falhasEstoque.has(chaveDe(x.c, x.a)));
      const lista = escolherLote(candidatos, 20);
      try {
        const envio = lista.length ? await enviarItens(lista, { limiteCompressoes: 1 }) : null;
        for (const p of envio?.pulados ?? []) if (p.chave && (p.tipo === 'compressao' || p.tipo === 'ausente')) falhasEstoque.set(p.chave, agoraMs);
        const pulado = envio?.pulados?.[0];
        const avisos = [];
        if (grandes.length) avisos.push(`"${grandes[0].a.nome}" passa do limite do Telegram (foto até 10 MB): diminua o arquivo ou mande à mão.${grandes.length > 1 ? ` (e mais ${grandes.length - 1})` : ''}`);
        if (pulado) avisos.push(`"${pulado.nome}" não foi ao Telegram: ${pulado.motivo}`);
        telegram.definirAvisoEstoque(avisos.join(' ') || null);
      } catch (e) {
        for (const p of e.pulados ?? []) if (p.chave && (p.tipo === 'compressao' || p.tipo === 'ausente')) falhasEstoque.set(p.chave, agoraMs);
        telegram.definirAvisoEstoque(`Não consegui mandar ao Estoque: ${e.message}`);
      }
    }
    // Prévias da fila com "Postar sozinho": a mídia sobe para a reserva antes de a nuvem precisar dela.
    if (t.nuvem) await prepararReservas().catch((e) => console.error('Prévias:', e.message));
    // Com a nuvem (versão nova), quem entrega é ela; com a nuvem antiga ou sem nuvem, o app.
    if (t.nuvem) nuvem.agendar(0);
    // (Versão ainda desconhecida: conta como nuvem nova.)
    if (t.nuvem && (nuvem.publico().versaoWorker == null || nuvemTem('estoque'))) return;
    await entregarDoPc();
  }

  // O que espera no Telegram mas não vale mais (mudou por outro caminho, como trocar a versão de um vídeo):
  // postada vai para Postadas; o resto sai do Telegram. O que está no Estoque e mudou de dia no calendário
  // (rotina, "hoje já postei", + do dia) troca de dia lá também.
  async function arrumarTelegram() {
    const plano = planoAtual();
    for (const c of capturas.todas()) {
      for (const a of c.arquivos) {
        if (!noTelegram(a)) continue;
        if (destinoPrincipal(a) === 'telegram' || a.telegram.destino === 'telegram') { await tirarDoTelegram(c, a); continue; }
        if (a.etapa === 'postada' && a.telegram.grupo === 'postar') {
          await moverNoTelegram(c, a).catch((e) => console.error('Telegram:', e.message));
          continue;
        }
        const mudouDestino = a.telegram.destino && destinoPrincipal(a) !== a.telegram.destino;
        if (a.etapa !== 'pronta' || a.status !== 'salvo' || !c.modeloId || mudouDestino) {
          await tirarDoTelegram(c, a);
          continue;
        }
        // Sem dia no calendário (ninguém escolheu um dia para ela): fica como está.
        const novo = plano.datasDe.get(chaveDe(c, a));
        if (a.telegram.grupo === 'estoque' && novo) {
          const mudouDia = novo !== a.telegram.dia;
          // Mudou a posição no dia ("Stories 2/5"): refaz a legenda, mas só se o texto for outro (não edita à toa).
          const mudouLegenda = !mudouDia && !!a.telegram.legenda && legendaTelegram(a, novo, ordemNoDia(c, a, novo, plano)) !== a.telegram.legenda;
          if (mudouDia || mudouLegenda) await trocarDiaNoEstoque(c, a, novo, plano, { agendaAuto: mudouDia && (!a.agenda || !!a.agenda.auto) });
        }
      }
    }
  }

  async function entregarDoPc() {
    const dataHoje = hoje();
    const horaAtual = relogio().getHours();
    const horaLembrete = nuvem.publico().hora ?? HORA_PADRAO;
    // Na ordem em que entraram no Estoque (a do calendário): os Stories do dia chegam em sequência.
    const fila = capturas.todas().flatMap((c) => c.arquivos.filter(noTelegram).map((a) => ({ c, a })))
      .sort((x, y) => (x.a.telegram.mensagem ?? 0) - (y.a.telegram.mensagem ?? 0));
    // Se uma entrega falha, as seguintes do mesmo modelo, destino e dia esperam (a sequência não sai fora de ordem).
    const falhou = new Set();
    for (const { c, a } of fila) {
      const t = a.telegram;
      const dia = t.dia ?? a.agenda?.dia ?? dataHoje;
      const chegou = diaChegou({ dia, hoje: dataHoje, hora: horaAtual, horaLembrete });
      const grupo = `${c.modeloId}|${t.destino ?? destinoPrincipal(a)}|${dia}`;
      if (t.grupo === 'estoque' && chegou && !falhou.has(grupo)) {
        try {
          const onde = await telegram.entregar({ chat: t.chat, mensagem: t.mensagem, album: t.album, modeloId: c.modeloId, destino: t.destino ?? destinoPrincipal(a), legenda: t.legenda || legendaTelegram(a, dia) });
          await capturas.comTrava(c.taskId, async () => {
            // Apagada à mão do Estoque: não há mais o que entregar. O abastecimento manda de novo, se ainda valer.
            if (onde.sumiu) {
              delete a.telegram;
              delete a.enviadoEm;
            } else a.telegram = { ...onde, dia, destino: t.destino ?? destinoPrincipal(a) };
            await capturas.salvar(c);
          });
        } catch (e) {
          console.error('Telegram: entregar', a.nome, e.message);
          falhou.add(grupo);
        }
      } else if (t.grupo === 'postar' && t.dia && t.dia < dataHoje && !t.atrasado && horaAtual >= horaLembrete) {
        const legenda = legendaAtrasado(t.legenda);
        try {
          await telegram.editarLegenda(t.chat, t.mensagem, legenda, { botao: true, album: t.album });
          await capturas.comTrava(c.taskId, async () => {
            a.telegram = { ...a.telegram, legenda, atrasado: true };
            await capturas.salvar(c);
          });
        } catch (e) {
          console.error('Telegram: atrasado', a.nome, e.message);
          // Mensagem apagada à mão no Telegram: não adianta tentar de novo a cada minuto.
          if (e.tipo === 'nao-encontrado') {
            await capturas.comTrava(c.taskId, async () => {
              a.telegram = { ...a.telegram, atrasado: true };
              await capturas.salvar(c);
            });
          }
        }
      }
    }
  }

  // ---------- Postado ----------

  function acharPelaMensagem(chat, mensagem) {
    for (const c of capturas.todas()) {
      for (const a of c.arquivos) {
        if (String(a.telegram?.chat) === String(chat) && a.telegram.mensagem === mensagem) return { c, a };
      }
    }
    return null;
  }

  const movendo = new Set();
  async function moverNoTelegram(c, a) {
    const t = a.telegram;
    const chave = chaveDe(c, a);
    if (!t || t.grupo !== 'postar' || t.postadaEm || movendo.has(chave)) return;
    movendo.add(chave);
    try {
      const onde = await telegram.mover(t.chat, t.mensagem, t.legenda, t.topico ?? null, t.album);
      await capturas.comTrava(c.taskId, async () => {
        a.telegram = { ...onde, postadaEm: iso() };
        await capturas.salvar(c);
      });
    } finally {
      movendo.delete(chave);
    }
  }

  // Tocaram em ✅ Postado no grupo: marca como postada (conta nas metas) e move para o Postadas.
  async function postadoNoTelegram({ chat, topico, mensagem, legenda, album }) {
    const achado = acharPelaMensagem(chat, mensagem);
    if (!achado) {
      if (album) return 'O álbum ainda está sendo registrado. Tente de novo em instantes.';
      await telegram.mover(chat, mensagem, legenda, topico);
      return 'Movida para Postadas (esta mídia não está no app)';
    }
    const { c, a } = achado;
    if (a.telegram.grupo === 'postadas') return 'Esta já está em Postadas';
    await capturas.comTrava(c.taskId, async () => {
      if (capturas.marcarPostada(a)) await capturas.salvar(c);
    });
    await moverNoTelegram(c, a);
    return '✅ Marcada como postada';
  }

  // ---------- Começar e parar ----------

  // A cada minuto: abastece o Estoque e, sem a nuvem, entrega o que é do dia.
  function iniciar() {
    relogioDoMinuto = setInterval(() => cuidar(0), 60 * 1000);
    relogioDoMinuto.unref?.();
  }

  // Para os relógios e espera o cuidado que estiver em andamento terminar.
  async function parar() {
    parado = true;
    clearInterval(relogioDoMinuto);
    clearTimeout(adiadoCuidar);
    await cuidando;
  }

  return {
    enviando, nuvemAceitaAlbum, rotinaSemPrevias, semanaPublica,
    enviarItens, tirarDoTelegram, enviarSemana, marcarHojeFeito, mudarExtraDoDia, confirmarDia, passarSemanaParaManual,
    moverNaAgenda, limparSemana, distribuirItens, ordenarAcervo, cuidar, acharPelaMensagem, moverNoTelegram, postadoNoTelegram, iniciar, parar,
  };
}

// Monta o lote de uma rodada: uma mídia de cada modelo por vez (rodízio), mantendo a ordem de cada uma, até o teto.
// Assim uma modelo com muita mídia não faz as outras esperarem várias rodadas.
function escolherLote(itens, teto) {
  const porModelo = new Map();
  for (const x of itens) {
    const k = x.c?.modeloId ?? '';
    if (!porModelo.has(k)) porModelo.set(k, []);
    porModelo.get(k).push(x);
  }
  const filas = [...porModelo.values()];
  const lote = [];
  for (let i = 0; lote.length < teto; i++) {
    let algum = false;
    for (const f of filas) {
      if (i < f.length && lote.length < teto) { lote.push(f[i]); algum = true; }
    }
    if (!algum) break;
  }
  return lote;
}

module.exports = { criarEntrega, noTelegram, escolherLote };
