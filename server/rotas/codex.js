// Rotas do Codex: estado da fila, geração pelo GPT Image e retomada depois de um limite de uso ou login barrado.
const { lerCorpo } = require('../http');

// Trabalhos ativos na ordem em que rodam ou esperam uma vaga.
function trabalhosDoCodex({ vagas, carrosseis, realsnap, imagens }) {
  const doCarrossel = carrosseis.listar()
    .filter((c) => c.status === 'gerando' || c.status === 'fila')
    .map((c) => ({
      tipo: 'carrossel', id: c.id, modeloId: c.modeloId, titulo: `Carrossel · ${c.modelo}`, status: c.status,
      etapa: c.etapa ?? '', detalhe: c.detalhe ?? '', desde: c.etapaDesde || c.filaEm || '',
      posicao: vagas.posicao('carrossel', c.id), feitas: c.fotos.length, total: c.quantidade,
    }));
  const doRealsnap = realsnap.listar()
    .filter((i) => i.status === 'fila' || i.status === 'escrevendo' || i.status === 'gerando')
    .map((i) => ({
      tipo: 'realsnap', id: i.id, modeloId: i.modeloId, titulo: `RealSnap · ${i.origem}`, status: i.status,
      etapa: i.etapa ?? '', detalhe: '', desde: i.etapaDesde || i.criadoEm,
      posicao: i.posicao, feitas: i.feitas, total: i.quantas,
    }));
  // Quem está rodando vem primeiro; depois, quem espera pela posição na fila.
  return [...doCarrossel, ...doRealsnap, ...imagens.filter((t) => t.status !== 'erro')].sort((a, b) => (a.status === 'fila' ? 1 : 0) - (b.status === 'fila' ? 1 : 0)
    || (a.posicao ?? 0) - (b.posicao ?? 0));
}

function rotasCodex({ codex, vagas, carrosseis, realsnap, gptImage }) {
  return {
    'GET /api/codex': async () => {
      const conta = await codex.verificar();
      const imagens = gptImage.listar();
      return { ...conta, ...vagas.estado(), trabalhos: trabalhosDoCodex({ vagas, carrosseis, realsnap, imagens }),
        errosGptImage: imagens.filter((t) => t.status === 'erro'), modeladorGptImage: gptImage.modoModelador() };
    },
    'POST /api/codex/imagem': async ({ req }) => gptImage.iniciar(await lerCorpo(req)),
    'GET /api/codex/imagem/modelador': () => gptImage.configuracaoModelador(),
    'POST /api/codex/imagem/modelador': async ({ req }) => gptImage.salvarModelador(await lerCorpo(req)),
    // Depois de um limite de uso ou login: a vaga libera e os trabalhos que a conta barrou voltam a rodar.
    'POST /api/codex/continuar': () => {
      vagas.continuar();
      return { realsnap: realsnap.continuarPausadosPorConta(), carrosseis: carrosseis.continuarPausadosPorConta() };
    },
  };
}

module.exports = { rotasCodex };
