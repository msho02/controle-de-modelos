// Rotas do bot do VIP (aba VIP e Ajustes): um bot por modelo, grupos, tópicos, envio de Entregáveis para um tópico,
// modelos de post e o chat com quem escreve no privado do bot (ver server/botvip.js).
const { lerCorpo } = require('../http');

function rotasVip({ botVip }) {
  return {
    // Com modeloId: o bot daquela modelo. Sem: { modelos: { <id>: bot } } para o cartão de Ajustes.
    'GET /api/vip': ({ params }) => (params.get('modeloId') ? botVip.publico(params.get('modeloId')) : botVip.publicoTodos()),
    'POST /api/vip/token': async ({ req }) => botVip.definirToken(await lerCorpo(req)),
    'POST /api/vip/desligar': async ({ req }) => botVip.desligar(await lerCorpo(req)),
    'POST /api/vip/procurar': async ({ req }) => botVip.procurar(await lerCorpo(req)),
    'POST /api/vip/webhook/desativar': async ({ req }) => botVip.desativarWebhook(await lerCorpo(req)),
    // As rotas por grupo acham sozinhas o bot dono dele.
    'POST /api/vip/grupo': async ({ req }) => botVip.ligarGrupo(await lerCorpo(req)),
    'POST /api/vip/grupo/plano': async ({ req }) => botVip.definirPlano(await lerCorpo(req)),
    // "Excluir tópico" (deleteForumTopic, só neste grupo): o bot só faz quando ele pede e confirma. O app NÃO muda o nome de nenhum grupo.
    'POST /api/vip/topico/excluir': async ({ req }) => botVip.excluirTopico(await lerCorpo(req)),
    'POST /api/vip/topico':async ({ req }) => botVip.criarTopico(await lerCorpo(req)),
    // Ícones de tópico que o Telegram permite ([{ id, emoji }]) e troca do ícone de um tópico só no grupo (grupoId + topico).
    'GET /api/vip/icones': ({ params }) => botVip.iconesTopico({ modeloId: params.get('modeloId') }),
    'POST /api/vip/topico/icone': async ({ req }) => botVip.definirIconeTopico(await lerCorpo(req)),
    // "Criar no Telegram": um tópico que existe no conteúdo e falta num grupo só.
    'POST /api/vip/grupo/topico': async ({ req }) => botVip.criarTopicoNoGrupo(await lerCorpo(req)),
    'POST /api/vip/topico/nome': async ({ req }) => botVip.nomearTopico(await lerCorpo(req)),
    // Renomeia o tópico NO TELEGRAM, só no grupo (grupoId + topico + nome). A pasta não muda e os outros grupos também não.
    'POST /api/vip/topico/renomear': async ({ req }) => botVip.renomearTopico(await lerCorpo(req)),
    'GET /api/vip/destino': ({ params }) => botVip.destinoDaPasta(params.get('modeloId'), params.get('pasta') ?? ''),
    // A conversa e o resumo valem por grupo (grupoId) ou pela pasta inteira (modeloId + pasta): o histórico junta os grupos.
    'GET /api/vip/conversa': ({ params }) => (params.get('grupoId')
      ? botVip.conversa({ grupoId: params.get('grupoId'), topicoId: params.get('topicoId') })
      : botVip.conversaDaPasta({ modeloId: params.get('modeloId'), pasta: params.get('pasta') ?? '' })),
    'GET /api/vip/resumo': ({ params }) => (params.get('grupoId')
      ? botVip.resumo({ grupoId: params.get('grupoId') })
      : botVip.resumoPasta({ modeloId: params.get('modeloId'), pasta: params.get('pasta') ?? '' })),
    // "Usar como estrutura padrão": guarda as pastas e tópicos desta modelo para as modelos novas.
    'POST /api/vip/padrao': async ({ req }) => botVip.definirPadrao(await lerCorpo(req)),
    // No 409 (já enviado) a resposta leva jaEnviados: o erro carrega isso em extras (ver despacho.js).
    'POST /api/vip/enviar': async ({ req }) => botVip.enviar(await lerCorpo(req)),
    // Texto e enquete no tópico (a caixa de envio da aba VIP): { modeloId, pasta, html, grupos } e { modeloId, pasta, pergunta, opcoes, multipla, anonima, grupos }.
    'POST /api/vip/texto': async ({ req }) => botVip.enviarTexto(await lerCorpo(req)),
    'POST /api/vip/enquete': async ({ req }) => botVip.enviarEnquete(await lerCorpo(req)),
    // "Já está no grupo": marca mídias como enviadas sem falar com o Telegram (e desfaz só essas marcas).
    'POST /api/vip/ja-no-grupo': async ({ req }) => botVip.marcarJaNoGrupo(await lerCorpo(req)),
    'POST /api/vip/ja-no-grupo/desfazer': async ({ req }) => botVip.marcarJaNoGrupo({ ...(await lerCorpo(req)), desfazer: true }),
    // "Já está tudo no grupo": marca o que falta nos tópicos de mídias de UM grupo (grupoId), sem falar com o Telegram.
    'POST /api/vip/grupo/ja-tudo': async ({ req }) => botVip.marcarTudoNoGrupo(await lerCorpo(req)),
    // "Copiar mídias de outro grupo": liga o grupo ao conteúdo do outro, cria os tópicos e começa o "Enviar o que falta" (só mídias).
    'POST /api/vip/grupo/copiar': async ({ req }) => botVip.copiarDeGrupo(await lerCorpo(req)),
    // "Enviar o que falta" num grupo da pasta: começa/continua em segundo plano, estado (a tela consulta a cada 2 s) e parar.
    'POST /api/vip/falta/iniciar': async ({ req }) => botVip.iniciarFalta(await lerCorpo(req)),
    'GET /api/vip/falta/estado': ({ params }) => botVip.estadoFalta({ modeloId: params.get('modeloId'), pasta: params.get('pasta') ?? '' }),
    'POST /api/vip/falta/parar': async ({ req }) => botVip.pararFalta(await lerCorpo(req)),
    // Links guardados por modelo (a lista também vem em GET /api/vip, no campo links). Apagar um link em uso é recusado (409).
    'GET /api/vip/links': ({ params }) => botVip.links({ modeloId: params.get('modeloId') }),
    'POST /api/vip/links': async ({ req }) => botVip.salvarLink(await lerCorpo(req)),
    'POST /api/vip/links/apagar': async ({ req }) => botVip.apagarLink(await lerCorpo(req)),
    // A oferta: publica a primeira vez e depois atualiza a mesma mensagem em cada grupo
    // (novo: true manda uma mensagem nova e passa a acompanhar essa).
    'POST /api/vip/oferta': async ({ req }) => botVip.publicarOferta(await lerCorpo(req)),
    // Oferta que ele postou à mão ("Já está no grupo", e desfazer só a marca) e o rascunho (texto, botões e mídia guardados; sem Telegram).
    'POST /api/vip/oferta/ja-no-grupo': async ({ req }) => botVip.marcarOfertaManual(await lerCorpo(req)),
    'POST /api/vip/oferta/ja-no-grupo/desfazer': async ({ req }) => botVip.marcarOfertaManual({ ...(await lerCorpo(req)), desfazer: true }),
    'POST /api/vip/oferta/rascunho': async ({ req }) => botVip.salvarRascunhoOferta(await lerCorpo(req)),
    // Modelos de post (texto formatado e botões) de cada modelo.
    'GET /api/vip/posts': ({ params }) => botVip.posts({ modeloId: params.get('modeloId') }),
    'POST /api/vip/posts': async ({ req }) => botVip.salvarPost(await lerCorpo(req)),
    'POST /api/vip/posts/apagar': async ({ req }) => botVip.apagarPost(await lerCorpo(req)),
    // Chat com quem escreve no privado do bot da modelo.
    // Sem modeloId: as conversas de todos os bots juntas (popup Mensagens).
    'GET /api/vip/chats': ({ params }) => botVip.chats({ modeloId: params.get('modeloId') || undefined }),
    'GET /api/vip/chat': ({ params }) => botVip.chat({ modeloId: params.get('modeloId'), userId: params.get('userId') }),
    'POST /api/vip/chat/responder': async ({ req }) => botVip.responder(await lerCorpo(req)),
  };
}

module.exports = { rotasVip };
