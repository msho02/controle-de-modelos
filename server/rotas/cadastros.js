// Rotas dos cadastros: modelos, grupos de Sheets, arquivos originais e RealSnap.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro } = require('../base');
const { TIPOS, lerBytes, lerCorpo } = require('../http');
const { lerTxtsDoZip, lerArquivosDoZip, MAX_MIDIA, LIMITE_ZIP } = require('../zip');
const { EXT_ORIGINAL } = require('../cadastros');
const { ehFoto } = require('../public/destinos');

// Endereço de uma foto de Originais para a tela (a biblioteca de originais é servida por esta rota).
const urlDoOriginal = (arquivo) => `/biblioteca/originais/${arquivo}`;
const resumoOriginal = (o) => ({ ...o, url: urlDoOriginal(o.arquivo) });

// A foto de identidade do carrossel só entra pela tela de referências do carrossel, nunca pelos originais comuns.
function recusarIdentidade(tipo) {
  if (tipo === 'identidade-carrossel') throw erro('Anexe a foto em Referências do carrossel.');
}

function rotasCadastros({ modelos, grupos, itens, originais, realsnap, ideias, cenaFixa, capturas, primeirosPassos, rotina, previasEstrelas }) {
  function atualizarReferencias(ids) {
    if (!ids.length) return { modelosAtualizados: 0, tarefasMarcadas: 0, ideiasRemovidas: 0 };
    const modelosAtualizados = modelos.desanexarOriginais?.(ids) ?? 0;
    const fila = realsnap.desanexarOriginais?.(ids) ?? { tarefasMarcadas: 0, sheetsRemovidos: 0 };
    const ideiasRemovidas = ideias.removerPorReferencia?.(ids) ?? 0;
    return { modelosAtualizados, ...fila, ideiasRemovidas };
  }
  function limparOriginaisAusentes() {
    const removidos = originais.limparAusentes?.() ?? [];
    return { removidos, ...atualizarReferencias(removidos.map((o) => o.id)) };
  }
  return {
    'POST /api/modelos': async ({ req }) => {
      const dados = await lerCorpo(req);
      const modelo = modelos.salvar(dados);
      // Modelo nova (sem id no pedido) herda a rotina da primeira que já tem uma.
      if (!dados?.id) rotina.herdar(modelo.id);
      return modelo;
    },
    'POST /api/modelos/remover': async ({ req }) => {
      const { id } = await lerCorpo(req);
      modelos.remover(id);
      rotina.limpar();
      previasEstrelas.esquecerModelo(id);
      return { ok: true };
    },
    'GET /api/modelos': () => modelos.listar(),

    'POST /api/sheets/grupos': async ({ req }) => grupos.salvar(await lerCorpo(req)),
    'POST /api/sheets/grupos/remover': async ({ req }) => {
      await itens.removerGrupo((await lerCorpo(req)).id);
      return { ok: true };
    },
    'GET /api/sheets/grupos': () => grupos.listar(),

    // Envio de originais: um arquivo solto (nome na URL) ou um ZIP com várias fotos ou vídeos.
    'POST /api/originais': async ({ req, params }) => {
      const tipo = params.get('tipo');
      recusarIdentidade(tipo);
      const nome = params.get('nome') ?? '';
      return resumoOriginal(originais.adicionar({ nome, tipo, dados: await lerBytes(req, MAX_MIDIA) }));
    },
    'POST /api/originais/zip': async ({ req, params }) => {
      const tipo = params.get('tipo');
      recusarIdentidade(tipo);
      const zip = await lerBytes(req, LIMITE_ZIP);
      const arquivos = lerArquivosDoZip(zip, (n) => EXT_ORIGINAL.test(n), MAX_MIDIA, { maxTotal: LIMITE_ZIP });
      if (!arquivos.length) throw erro('Nenhuma foto ou vídeo dentro do ZIP');
      // Um .txt com o mesmo nome da foto vira o prompt dela. Lê antes de gravar, para não falhar depois de gravar as fotos.
      const textos = Object.fromEntries(lerTxtsDoZip(zip).map((t) => [t.origem.replace(/\.txt$/i, ''), t.texto]));
      const lista = arquivos.map(({ origem, dados }) => resumoOriginal(originais.adicionar({ nome: origem, tipo, dados })));
      return { originais: lista, textos };
    },
    'GET /api/originais': () => {
      limparOriginaisAusentes();
      return originais.listar().map(resumoOriginal);
    },
    'POST /api/originais/limpar-ausentes': () => {
      const resultado = limparOriginaisAusentes();
      return { removidos: resultado.removidos.map((o) => ({ id: o.id, nome: o.nome, tipo: o.tipo })), tarefasMarcadas: resultado.tarefasMarcadas };
    },
    'POST /api/originais/remover': async ({ req }) => {
      const { id } = await lerCorpo(req);
      const original = originais.obter(id);
      if (!original || !['referencia', 'rosto', 'avatar', 'sheet-realsnap'].includes(original.tipo)) throw erro('Imagem não encontrada ou removida por outra tela.', 404);
      realsnap.validarRemocaoOriginal?.(id);
      const compartilhado = originais.listar().some((o) => o.id !== id && o.arquivo === original.arquivo);
      if (!compartilhado) {
        try { await fsp.unlink(originais.caminho(original)); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      const removido = originais.remover(id);
      const referencias = atualizarReferencias([id]);
      return { ok: Boolean(removido), nome: original.nome, tarefasMarcadas: referencias.tarefasMarcadas, ideiasRemovidas: referencias.ideiasRemovidas };
    },
    // Entrega os arquivos originais cadastrados para telas que precisam deles.
    'GET /api/originais/arquivo': async ({ params }) => {
      limparOriginaisAusentes();
      const original = originais.obter(params.get('id'));
      if (!original || original.tipo === 'identidade-carrossel') throw erro('Original não encontrado', 404);
      let dados;
      try { dados = await fsp.readFile(originais.caminho(original)); }
      catch (e) {
        if (e.code !== 'ENOENT') throw e;
        limparOriginaisAusentes();
        throw erro('Arquivo original não encontrado; referências ausentes foram limpas.', 404);
      }
      const mime = TIPOS[path.extname(original.arquivo).toLowerCase()] ?? 'application/octet-stream';
      return { nome: original.nome, mime, base64: dados.toString('base64') };
    },

    // RealSnap: o Sheet e as fotos da identidade de cada modelo (a identidade no Seedream).
    'POST /api/realsnap/sheet': async ({ req }) => {
      const { modeloId, originalId } = await lerCorpo(req);
      return realsnap.definirSheet(modeloId, originalId);
    },
    'GET /api/realsnap/sheet': ({ params }) => realsnap.sheetDe(params.get('modeloId')),
    // Fotos da identidade (0 a 4; sem fotos vale o Sheet), o modo padrão ('duas' ou 'unica': a foto de referência entra ou não no Seedream)
    // e o cabelo fixo da modelo. Campo que não vier no POST não mexe no que está guardado. `guia` (sim/não) ainda é aceito.
    'GET /api/realsnap/identidade': ({ params }) => realsnap.identidadeDe(params.get('modeloId')),
    'POST /api/realsnap/identidade': async ({ req }) => {
      const { modeloId, originalIds, guia, modoPadrao, cabelo } = await lerCorpo(req);
      return realsnap.definirIdentidade(modeloId, { originalIds, guia, modoPadrao, cabelo });
    },
    // Quem lê a foto e a ideia (Codex ou Claude): uma escolha geral, guardada em realsnap.json.
    'GET /api/realsnap/leitor': () => ({ leitor: realsnap.leitorDe() }),
    'POST /api/realsnap/leitor': async ({ req }) => realsnap.definirLeitor((await lerCorpo(req)).leitor),
    // Lote: fotos de referência e prompts colados viram itens no servidor (sobrevivem a fechar o app).
    'GET /api/realsnap/lote': () => ({ itens: realsnap.listar() }),
    'POST /api/realsnap/lote': async ({ req }) => ({ itens: realsnap.adicionar(await lerCorpo(req)) }),
    // Reaproveita as mesmas referências em todas as modelos que já têm Sheet.
    'POST /api/realsnap/lote/todas': async ({ req }) => {
      const { referencias, formatos = [], ...opcoes } = await lerCorpo(req);
      if (!Array.isArray(referencias) || !referencias.length || referencias.length > 200 || new Set(referencias).size !== referencias.length) {
        throw erro('Escolha de 1 a 200 fotos de referência diferentes.');
      }
      if (!Array.isArray(formatos) || formatos.length !== 1 || !['feed', 'stories'].includes(formatos[0])) {
        throw erro('Escolha Feed ou Stories como destino para gerar em todas as modelos.');
      }
      for (const id of referencias) {
        const original = originais.obter(id);
        if (!original || original.tipo !== 'referencia') throw erro('Foto de referência não encontrada.', 404);
      }
      const todasModelos = modelos.listar();
      const comSheet = todasModelos.filter((m) => realsnap.identidadeDe(m.id).usaSheet);
      const semSheet = todasModelos.filter((m) => !realsnap.identidadeDe(m.id).usaSheet).map((m) => m.nome);
      if (!comSheet.length) throw erro('Nenhuma modelo tem Sheet configurado. Configure os Sheets em Ajustes antes de gerar.');
      // Valida tudo que poderia interromper a criação antes de enfileirar para a primeira modelo.
      if (opcoes.quantas !== undefined && (!Number.isInteger(opcoes.quantas) || opcoes.quantas < 1 || opcoes.quantas > 4)) throw erro('Escolha de 1 a 4 fotos por prompt.');
      if (opcoes.formato !== undefined && !['auto', '9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9'].includes(opcoes.formato)) throw erro('Formato de imagem inválido.');
      if (opcoes.resolucao !== undefined && !['1K', '1.5K', '2K'].includes(opcoes.resolucao)) throw erro('Resolução de imagem inválida.');
      if (opcoes.modo !== undefined && opcoes.modo !== 'character-swap') throw erro('Modo inválido.');
      let enfileirados = 0;
      if (opcoes.gerador !== undefined && !['seedream', 'gpt-image'].includes(opcoes.gerador)) throw erro('Escolha Seedream 5.5 ou GPT Image.');
      for (const m of comSheet) {
        enfileirados += realsnap.adicionar({
          modeloId: m.id,
          referencias,
          modo: opcoes.modo ?? realsnap.identidadeDe(m.id).modoPadrao,
          quantas: opcoes.quantas,
          formato: opcoes.formato,
          resolucao: opcoes.resolucao,
          gerador: opcoes.gerador,
          formatos: Array.isArray(formatos) ? formatos : [],
          gerarSozinho: true,
          soGuardar: false,
        }).length;
      }
      return { enfileirados, modelos: comSheet.map((m) => m.nome), ignoradas: semSheet };
    },
    'POST /api/realsnap/lote/item': async ({ req }) => realsnap.acao(await lerCorpo(req)),
    // Gera de uma vez os prontos da modelo no modo escolhido ('duas', 'unica' ou 'ambos'); `ids` limita a escolha.
    'POST /api/realsnap/lote/gerar': async ({ req }) => {
      const { modeloId, modo, ids, gerador } = await lerCorpo(req);
      return realsnap.gerarProntos({ modeloId, modo, ids, gerador });
    },
    'POST /api/realsnap/lote/limpar': async ({ req }) => ({ removidos: realsnap.limpar(await lerCorpo(req)) }),
    // Ideias salvas: as fotos com o prompt pronto. Fazer põe as escolhidas na fila da modelo (com o Sheet dela).
    'GET /api/ideias': () => ({ ideias: ideias.listar(), promptsUsados: ideias.listarPromptsUsados() }),
    // Prompts do txt2img (Criar › Reaproveitar) que entraram na fila da modelo: marcados como mandados para ela.
    'POST /api/ideias/prompts-usados': async ({ req }) => {
      const { modeloId, chaves } = await lerCorpo(req);
      if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
      if (!Array.isArray(chaves) || chaves.length > 200) throw erro('Mande até 200 prompts de uma vez.');
      return { marcados: ideias.marcarPromptsUsados(chaves, modeloId) };
    },
    'POST /api/ideias/remover': async ({ req }) => {
      ideias.remover((await lerCorpo(req)).id);
      return { ok: true };
    },
    'POST /api/ideias/fazer': async ({ req }) => {
      const { modeloId, ids, resolucao, modo } = await lerCorpo(req);
      return { itens: realsnap.adicionarDeIdeias({ modeloId, ids, resolucao, modo }) };
    },
    // Fazer na outra modelo (fotos já geradas): a mesma foto vira referência da outra modelo e entra na fila do RealSnap dela,
    // no modo padrão dela e com os destinos da foto de origem. Tudo é conferido antes de gravar, para não ficar pela metade.
    'POST /api/realsnap/de-capturas': async ({ req }) => {
      const { modeloId, itens: pedidos } = await lerCorpo(req);
      if (!modelos.obter(modeloId)) throw erro('Modelo não encontrada.', 404);
      // Mesma frase que o RealSnap usa quando a modelo não tem Sheet (ela barraria o pedido depois de gravar as fotos).
      if (!realsnap.identidadeDe(modeloId).usaSheet) throw erro('Esta modelo ainda não tem o Sheet. Solte o Sheet em Ajustes da modelo, na tela do RealSnap.');
      if (!Array.isArray(pedidos) || !pedidos.length) throw erro('Escolha pelo menos uma foto.');
      const lidas = [];
      for (const { taskId, nome } of pedidos) {
        const achado = capturas.acharArquivo(String(taskId ?? ''), String(nome ?? ''));
        if (!achado || !ehFoto(achado.a.nome)) throw erro('Foto não encontrada.', 404);
        lidas.push({ nome: achado.a.nome, dados: await fsp.readFile(path.join(capturas.pastaDe(achado.c), achado.a.nome)), formatos: achado.a.formatos ?? [] });
      }
      // Uma chamada do RealSnap por grupo de destinos (a fila guarda os destinos por item, então fotos de destinos diferentes não se misturam).
      const grupos = new Map();
      for (const { nome, dados, formatos } of lidas) {
        const chave = JSON.stringify([...formatos].sort());
        const grupo = grupos.get(chave) ?? { formatos, referencias: [] };
        grupo.referencias.push(originais.adicionar({ nome, tipo: 'referencia', dados }).id);
        grupos.set(chave, grupo);
      }
      const modo = realsnap.identidadeDe(modeloId).modoPadrao;
      const criados = [];
      for (const grupo of grupos.values()) {
        criados.push(...realsnap.adicionar({ modeloId, referencias: grupo.referencias, modo, quantas: 1, gerarSozinho: true,
          formatos: grupo.formatos, formato: 'auto', resolucao: '1K' }));
      }
      return { itens: criados };
    },

    // Mesmo lugar: os lugares (fotos do lugar vazio) servem a qualquer modelo. Com `limpar` (padrão), cada foto é limpada ao mesmo tempo
    // (3 créditos cada); sem ele, as próprias fotos já são o lugar vazio. Nome e fotos são conferidos antes de qualquer crédito.
    'GET /api/realsnap/lugares': () => ({ lugares: realsnap.lugares() }),
    'POST /api/realsnap/lugares': async ({ req }) => {
      const { nome, referencias, limpar = true } = await lerCorpo(req);
      realsnap.conferirLugar({ nome, fundos: referencias });
      const fundos = limpar ? await Promise.all(referencias.map(async (id) => (await cenaFixa.limpar({ originalId: id })).id)) : referencias;
      return realsnap.criarLugar({ nome, fundos });
    },
    'POST /api/realsnap/lugares/remover': async ({ req }) => {
      realsnap.removerLugar((await lerCorpo(req)).id);
      return { ok: true };
    },

    // Cenário fixo: limpar a foto do lugar (vira original novo) e gerar a modelo nesse cenário. As duas esperam o Seedream.
    'POST /api/cena/limpar': async ({ req }) => resumoOriginal(await cenaFixa.limpar(await lerCorpo(req))),
    'POST /api/cena/gerar': async ({ req }) => cenaFixa.gerar(await lerCorpo(req)),

    'GET /api/primeiros-passos': () => primeirosPassos.listar(),
  };
}

module.exports = { rotasCadastros, urlDoOriginal };
