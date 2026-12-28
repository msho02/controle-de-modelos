// Rotas da fila de gerações: encher a fila, a leitura de ZIPs (legendas), o liga/desliga e os lotes.
const { erro } = require('../base');
const { lerBytes, lerCorpo, formatosDaUrl } = require('../http');
const { lerTxtsDoZip, LIMITE_ZIP } = require('../zip');

function rotasFila({ fila, leitura, controle, lotes }) {
  return {
    'POST /api/legendas/zip': async ({ req, url, params }) => leitura.enfileirar(await lerBytes(req, LIMITE_ZIP), {
      modo: params.get('modo'), modeloId: params.get('modeloId'), workflowId: params.get('workflowId'),
      formatos: formatosDaUrl(url), proporcao: params.get('proporcao'), nome: params.get('nome'), loteNome: params.get('loteNome'),
      // Só com gerador=seedream (os prompts vão ao RealSnap): quantas fotos por prompt, formato, qualidade, grupo e modo da foto.
      gerador: params.get('gerador'), quantas: params.get('quantas'), formato: params.get('formato'), resolucao: params.get('resolucao'),
      grupo: params.get('grupo'), modoFoto: params.get('modoFoto'),
      // Só ler: o Qwen lê as fotos e o texto fica guardado em /api/legendas/leituras, sem gerar nada.
      soLer: params.get('soLer') === '1',
    }),
    'GET /api/legendas/leituras': () => ({ leituras: leitura.leituras() }),
    'POST /api/legendas/preparar': async ({ req }) => leitura.preparar(await lerCorpo(req)),
    'POST /api/fila/zip-fotos': async ({ req }) => leitura.prepararZipFotos(await lerCorpo(req)),
    'POST /api/legendas/resultado': async ({ req }) => leitura.concluir(await lerCorpo(req)),
    'POST /api/fila': async ({ req }) => {
      const { itens, formatos, workflowId, proporcao, modeloId, lote } = await lerCorpo(req);
      return fila.adicionarComLote(itens, formatos, workflowId, { proporcao, modeloId }, lote ?? {});
    },
    'POST /api/fila/zip': async ({ req, url, params }) => {
      // O workflow é conferido antes de ler o ZIP (até 300 MB): se não existe, a resposta sai sem ler nada.
      fila.conferirWorkflow(params.get('workflowId'));
      const prompts = lerTxtsDoZip(await lerBytes(req, LIMITE_ZIP));
      if (!prompts.length) throw erro('Nenhum .txt com texto dentro do ZIP');
      const extras = { proporcao: params.get('proporcao'), modeloId: params.get('modeloId') };
      const lote = { id: params.get('loteId'), nome: params.get('loteNome'), grupoSheet: params.get('grupoSheet') };
      return fila.adicionarComLote(prompts, formatosDaUrl(url), params.get('workflowId'), extras, lote);
    },
    // O modo automático só pega item com a fila ligada e com vaga no limite do plano.
    // O botão "Rodar fila" da janela do RunningHub é manual e ignora o liga/desliga.
    'POST /api/fila/proximo': async ({ req }) => {
      const { workflowId, manual } = await lerCorpo(req);
      const { ligado, limite } = controle.obter();
      if (!manual && !ligado) return { item: null };
      if (manual) return { item: fila.proximo(workflowId) };
      return { item: fila.proximo(workflowId, limite) };
    },
    'POST /api/fila/item': async ({ req }) => fila.atualizar(await lerCorpo(req)),
    'POST /api/fila/limpar': ({ params }) => {
      fila.limparFeitos(params.get('modeloId'));
      return { ok: true };
    },
    'POST /api/controle': async ({ req }) => controle.atualizar(await lerCorpo(req)),
    'POST /api/lotes': async ({ req }) => lotes.renomear(await lerCorpo(req)),
    'GET /api/fila': () => fila.listar(),
    'GET /api/lotes': () => lotes.listar(),
    'GET /api/controle': () => ({ ...controle.obter(), rodando: fila.rodandoAgora() }),
  };
}

module.exports = { rotasFila };
