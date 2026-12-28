// Rotas do Telegram (bot, grupos, enviar), da nuvem (worker do Cloudflare) e do calendário (rotina, agenda, ordem).
const { erro, ymd } = require('../base');
const { criarCacheResposta } = require('../cache-resposta');
const { lerCorpo } = require('../http');

function rotasTelegram({ telegram, nuvem, entrega, rotina, capturas, existeModelo, versao = Math.random, relogio = () => new Date() }) {
  // O plano da Semana depende de capturas, rotina e do dia de hoje; fica pronto até algo disso mudar.
  const semanaPronta = criarCacheResposta({ chave: () => `${versao()}|${ymd(relogio())}`, calcular: () => entrega.semanaPublica() });
  return {
    'POST /api/telegram/token': async ({ req }) => {
      const antes = telegram.publico().bot;
      const r = await telegram.definirToken((await lerCorpo(req)).token);
      // Só esquece a nuvem se o bot mudou de verdade (o mesmo token de novo não desliga nada).
      if (telegram.publico().bot !== antes) nuvem.esquecerBot();
      return r;
    },
    'POST /api/telegram/verificar': () => telegram.verificar(),
    'POST /api/telegram/desconectar': () => {
      const r = telegram.desconectar();
      nuvem.esquecerBot();
      return r;
    },
    'POST /api/telegram/grupo': async ({ req }) => {
      const { chatId, modeloId, agenda, estoque } = await lerCorpo(req);
      if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
      const r = await telegram.ligarGrupo(chatId, { modeloId, agenda, estoque });
      entrega.cuidar();
      return r;
    },
    'POST /api/telegram/grupo/remover': async ({ req }) => telegram.removerGrupo((await lerCorpo(req)).chatId),
    // Enviar ao Telegram: cada mídia vai, sem metadados, ao grupo Postar da modelo dela, com o botão ✅ Postado.
    'POST /api/telegram/enviar': async ({ req }) => {
      const { itens, direto } = await lerCorpo(req);
      if (!Array.isArray(itens) || !itens.length || itens.length > 500) throw erro('Escolha de 1 a 500 arquivos');
      const escolhidos = itens.map(({ taskId, nome }) => {
        const achado = capturas.acharArquivo(taskId, nome);
        if (!achado || achado.a.status !== 'salvo') throw erro('Arquivo não encontrado', 404);
        if (achado.c.tipoCaptura === 'video' && achado.a.etapa === 'aprovada') {
          throw erro('Aprove a versão na aba Vídeos antes de enviar');
        }
        return achado;
      });
      // Só mídia pronta vai ao Telegram: a que já foi postada ou não está na fila fica de fora.
      const prontos = escolhidos.filter(({ a }) => a.etapa === 'pronta');
      if (!prontos.length) throw erro('Só dá para enviar ao Telegram mídia que está na fila (pronta).', 409);
      return entrega.enviarItens(prontos, { direto: direto === true });
    },
    'GET /api/telegram': () => ({ ...telegram.publico(), envioDireto: true }),

    // Nuvem: o ✅ Postado e o lembrete diário com o PC desligado.
    'POST /api/nuvem/sincronizar': () => nuvem.sincronizar(),
    'POST /api/nuvem/hora': async ({ req }) => nuvem.definirHora((await lerCorpo(req)).hora),
    'POST /api/nuvem/lembrete': () => nuvem.lembrete(),
    'POST /api/nuvem/entrar': () => nuvem.entrar(),
    'POST /api/nuvem/login': () => nuvem.verificarLogin(),
    'POST /api/nuvem/publicar': () => nuvem.publicar(),
    'POST /api/nuvem/ligar': () => nuvem.ligar(),
    'POST /api/nuvem/desligar': () => nuvem.desligar(),
    'POST /api/nuvem/status': () => nuvem.status(),
    'GET /api/nuvem': () => nuvem.publico(),

    // Calendário: rotina da semana, prender foto num dia e enviar a semana ao Telegram.
    'POST /api/rotina': async ({ req }) => rotina.salvar(await lerCorpo(req)),
    'POST /api/rotina/hoje-feito': async ({ req }) => entrega.marcarHojeFeito(await lerCorpo(req)),
    'POST /api/rotina/extra': async ({ req }) => entrega.mudarExtraDoDia(await lerCorpo(req)),
    'POST /api/rotina/confirmar': async ({ req }) => entrega.confirmarDia(await lerCorpo(req)),
    'POST /api/agenda/mover': async ({ req }) => entrega.moverNaAgenda(await lerCorpo(req)),
    'POST /api/agenda/limpar-semana': async ({ req }) => entrega.limparSemana(await lerCorpo(req)),
    'POST /api/agenda/distribuir': async ({ req }) => entrega.distribuirItens(await lerCorpo(req)),
    'POST /api/acervo/ordem': async ({ req }) => entrega.ordenarAcervo(await lerCorpo(req)),
    'POST /api/agenda/enviar-semana': async ({ req }) => entrega.enviarSemana(await lerCorpo(req)),
    'GET /api/rotina': () => rotina.obter(),
    'GET /api/semana': () => semanaPronta(),
  };
}

module.exports = { rotasTelegram };
