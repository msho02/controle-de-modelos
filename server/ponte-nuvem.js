// Ponte entre o app e a nuvem (worker do Cloudflare): o que o app conta à nuvem (modelos, metas, mensagens do
// Telegram) e o que fazer com o que a nuvem conta de volta (✅ Postado, entrega, resposta do Reels teste).
const { chaveDe } = require('./base');
const { destinoPrincipal } = require('./public/destinos');
const { metasDaRotina } = require('./rotina');
const { periodosLocais } = require('./nuvem');
const { noTelegram } = require('./entrega');

// entrega: { rotinaSemPrevias, nuvemAceitaAlbum, acharPelaMensagem, cuidar } (server/entrega.js).
// previaDaNuvem(e): o que a nuvem fez com uma prévia da fila (server/previas-estrelas.js). Evento de prévia que o app não conhece
// (de uma nuvem ainda não republicada) é só confirmado: daNuvem devolve false e nada quebra.
function criarPonteNuvem({ capturas, telegram, modelos, entrega, previaDaNuvem, relogio }) {
  // O que o worker precisa para o ✅ Postado e o lembrete: modelos, metas de postar, abas e a Agenda.
  function estado() {
    const t = telegram.publico();
    return {
      modelos: modelos.listar().map(({ id, nome }) => ({ id, nome })),
      lugares: t.lugares.map(({ modeloId, papel, chat, topico }) => ({ modeloId, papel, chat, topico })),
      grupos: t.grupos.map((g) => g.id),
      agenda: t.agenda,
      rotina: entrega.rotinaSemPrevias(),
    };
  }

  // Quanto o app já contou em cada meta de postar: hoje e no período (as mesmas contas da tela Metas).
  function baseDasMetas() {
    const p = periodosLocais(relogio().getTime());
    const postadas = [];
    for (const c of capturas.todas()) {
      for (const a of c.arquivos) {
        if (a.etapa === 'postada' && a.datas?.postada) postadas.push({ modeloId: c.modeloId ?? null, formatos: a.formatos ?? [], quando: Date.parse(a.datas.postada) });
      }
    }
    const res = {};
    for (const m of metasDaRotina(entrega.rotinaSemPrevias(), null)) {
      if (m.acao !== 'postar') continue;
      const lista = postadas.filter((x) => (!m.modeloId || x.modeloId === m.modeloId) && (!m.formato || x.formatos.includes(m.formato)));
      const per = p[m.periodo] ?? p.dia;
      res[m.id] = { dia: p.dia.chave, hoje: lista.filter((x) => x.quando >= p.dia.inicio).length, chave: per.chave, periodo: lista.filter((x) => x.quando >= per.inicio).length };
    }
    return { metas: res };
  }

  // Mídias esperando na aba ou no Estoque que o worker ainda não conhece (ou cujo dia mudou).
  function mensagensParaRegistrar() {
    const lista = [];
    const aceitaAlbum = entrega.nuvemAceitaAlbum();
    for (const c of capturas.todas()) {
      for (const a of c.arquivos) {
        const t = a.telegram;
        if (!noTelegram(a) || t.nuvem || (t.album && !aceitaAlbum) || destinoPrincipal(a) === 'telegram' || t.destino === 'telegram') continue;
        lista.push({
          estoque: t.grupo === 'estoque',
          chat: t.chat,
          mensagem: t.mensagem,
          topico: t.topico ?? null,
          chave: chaveDe(c, a),
          modeloId: c.modeloId ?? null,
          formatos: a.formatos ?? [],
          destino: t.destino ?? destinoPrincipal(a),
          dia: t.dia ?? null,
          legenda: t.legenda ?? '',
          ...(t.album ? { album: t.album } : {}),
          ref: { c, a, mensagem: t.mensagem, dia: t.dia ?? null, legenda: t.legenda ?? '' },
        });
      }
    }
    return lista;
  }

  async function marcarRegistrados(lista) {
    const porTarefa = new Map();
    for (const { ref } of lista) porTarefa.set(ref.c, [...(porTarefa.get(ref.c) ?? []), ref]);
    for (const [c, refs] of porTarefa) {
      await capturas.comTrava(c.taskId, async () => {
        // Só marca se a mídia ainda é a que foi enviada (dia ou legenda podem ter mudado durante o envio).
        for (const { a, mensagem, dia, legenda } of refs) {
          const t = a.telegram;
          if (t?.mensagem === mensagem && (t.dia ?? null) === dia && (t.legenda ?? '') === legenda) t.nuvem = true;
        }
        await capturas.salvar(c);
      });
    }
  }

  // O worker levou do Estoque para a aba no dia do post. Se o app já tinha tirado a mídia do Estoque
  // (mudou dia, destino, modelo...), apaga a que chegou na aba.
  async function entregueNaNuvem(e) {
    const achado = capturas.acharPorChave(e.chave);
    // Evento repetido: a mídia já está registrada com esta mensagem. Não apaga a que é a certa.
    const jaAplicado = achado?.a.telegram && String(achado.a.telegram.chat) === String(e.novo?.chat) && achado.a.telegram.mensagem === e.novo?.mensagem;
    if (jaAplicado) return;
    const vale = achado && achado.a.etapa === 'pronta' && achado.a.telegram?.grupo === 'estoque' && String(achado.a.telegram.chat) === String(e.de?.chat) && achado.a.telegram.mensagem === e.de?.mensagem;
    if (!vale) {
      await telegram.apagarEnvio(e.novo).catch(() => {});
      return;
    }
    const { c, a } = achado;
    await capturas.comTrava(c.taskId, async () => {
      a.telegram = { ...e.novo, dia: a.telegram.dia, destino: a.telegram.destino, nuvem: true };
      await capturas.salvar(c);
    });
  }

  // A mensagem sumiu do Estoque (apagada à mão): a mídia deixa de estar no Telegram para o abastecimento mandar
  // de novo. Só mexe se a mídia ainda for a mesma (chat, mensagem e Estoque).
  async function sumiuDaNuvem(e) {
    const daMensagem = (t) => t?.grupo === 'estoque' && String(t.chat) === String(e.de?.chat) && t.mensagem === e.de?.mensagem;
    const achado = capturas.todas().flatMap((c) => c.arquivos.map((a) => ({ c, a }))).find(({ a }) => daMensagem(a.telegram));
    if (!achado) return;
    const { c, a } = achado;
    let mudou = false;
    await capturas.comTrava(c.taskId, async () => {
      if (!daMensagem(a.telegram)) return;
      delete a.telegram;
      delete a.enviadoEm;
      mudou = true;
      await capturas.salvar(c);
    });
    if (mudou) entrega.cuidar();
  }

  // Resposta à pergunta do Reels teste (🔥 Bombou / 👎 Fraco). Bombou: entra uma cópia pronta para o Reels.
  async function resultadoDoTeste(e) {
    const achado = capturas.acharPorChave(e.chave);
    if (!achado) return;
    const { c, a } = achado;
    await capturas.comTrava(c.taskId, async () => {
      if (a.teste?.resultado) return;
      a.teste = { resultado: e.resultado, em: new Date(e.quando).toISOString() };
      if (e.resultado === 'bombou') {
        a.teste.copia = await capturas.copiarParaDestino(c, a, 'reels', { deTeste: a.nome });
      }
      await capturas.salvar(c);
    });
    entrega.cuidar();
  }

  // Um toque no ✅ Postado que o worker atendeu: marca como postada na hora do toque (conta nas metas)
  // e anota onde a mídia ficou. Novidades dos grupos vão para o Telegram do app.
  async function aplicarDaNuvem(e) {
    if (e.tipo === 'update') return telegram.aplicarAtualizacao(e);
    if (e.tipo === 'entregue') return entregueNaNuvem(e);
    if (e.tipo === 'sumiu') return sumiuDaNuvem(e);
    if (e.tipo === 'teste') return resultadoDoTeste(e);
    if (['previa-enviada', 'previa-erro', 'previa-perdida', 'previa-pulada', 'enquete-resultado'].includes(e.tipo)) return previaDaNuvem(e);
    if (e.tipo !== 'postado') return;
    const achado = capturas.acharPorChave(e.chave) ?? entrega.acharPelaMensagem(e.chat, e.mensagem);
    if (!achado) return;
    const { c, a } = achado;
    const quando = new Date(e.quando).toISOString();
    await capturas.comTrava(c.taskId, async () => {
      capturas.marcarPostada(a, quando);
      if (e.novo && String(a.telegram?.chat) === String(e.chat) && a.telegram.mensagem === e.mensagem) {
        a.telegram = { ...e.novo, postadaEm: quando };
      }
      await capturas.salvar(c);
    });
  }

  // Grupo virou supergrupo e o Telegram trocou o número dele.
  async function grupoMigrou(antigo, novo) {
    for (const c of capturas.todas()) {
      const mudou = c.arquivos.filter((a) => String(a.telegram?.chat) === String(antigo));
      if (!mudou.length) continue;
      await capturas.comTrava(c.taskId, async () => {
        mudou.forEach((a) => (a.telegram.chat = novo));
        await capturas.salvar(c);
      });
    }
  }

  return { estado, baseDasMetas, mensagensParaRegistrar, marcarRegistrados, aplicarDaNuvem, grupoMigrou };
}

module.exports = { criarPonteNuvem };
