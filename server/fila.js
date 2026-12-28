// Fila de gerações que o RunningHub executa, um item por vez, em ordem de chegada.
// Cada item pertence a um workflow e pode ter prompt, foto de referência e rosto.
const crypto = require('node:crypto');
const { ocupando } = require('./divisao');

const MAX_PROMPT = 20000;
// Proporções que o nó FORMATO do txt2img aceita.
const PROPORCOES = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'];

const { erro, lerJson, gravarJson } = require('./base');
const { ID_VALIDO: LOTE_VALIDO } = require('./lotes');

// Quem a fila consulta fora dela vem por função: lotes (registrar/descontar), tipoDoWorkflow(id), existeWorkflow(id), grupoExiste(id).
function criarFila(arquivo, formatosValidos, existeOriginal, existeModelo, { lotes, tipoDoWorkflow, existeWorkflow, grupoExiste }) {
  let itens = lerJson(arquivo, []);

  const conferirProporcao = (proporcao) => {
    if (proporcao && !PROPORCOES.includes(proporcao)) throw erro('Proporção inválida');
  };
  const conferirFormatos = (formatos) => {
    if (!Array.isArray(formatos) || !formatos.every((f) => formatosValidos.includes(f))) throw erro('Formato inválido');
  };
  // Destino e proporção da fila, conferidos antes de gastar trabalho com o que vai nela (as mesmas regras de adicionar).
  const conferir = (formatos, proporcao) => {
    conferirProporcao(proporcao);
    conferirFormatos(formatos);
  };

  // O workflow precisa estar cadastrado. A rota do ZIP chama antes de ler o arquivo; adicionarComLote confere de novo.
  function conferirWorkflow(workflowId) {
    if (workflowId && !existeWorkflow(workflowId)) throw erro('Workflow não cadastrado');
  }

  function salvar() {
    gravarJson(arquivo, itens);
  }

  function adicionar(entradas, formatos = [], workflowId = null, extras = {}) {
    const proporcao = extras.proporcao || null;
    conferirProporcao(proporcao);
    const modeloId = extras.modeloId || null;
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    const loteId = extras.loteId || null;
    if (!Array.isArray(entradas) || !entradas.length) throw erro('Nenhum item para a fila');
    conferirFormatos(formatos);
    const novos = entradas.map((p) => {
      const texto = typeof p?.texto === 'string' ? p.texto.trim() : '';
      if (texto.length > MAX_PROMPT) throw erro('Há um prompt grande demais');
      const referencia = p?.referencia ?? null;
      const referenciaOrigem = extras.interno ? p?.referenciaOrigem ?? null : null;
      const leitura = extras.interno ? p?.leitura : null;
      const rosto = p?.rosto ?? null;
      // ZIP de fotos que vai inteiro ao nó ZIP do workflow (ex.: faceswap), em vez de uma foto por geração.
      const zipFotos = Array.isArray(p?.zipFotos) && p.zipFotos.length ? p.zipFotos : null;
      if (zipFotos && (zipFotos.length > 500 || zipFotos.some((id) => typeof id !== 'string'))) throw erro('ZIP de fotos inválido');
      if (zipFotos && referencia) throw erro('Use o ZIP ou a foto, não os dois');
      for (const id of [referencia, referenciaOrigem, rosto, ...(zipFotos ?? [])]) {
        if (id && !existeOriginal(id)) throw erro('Foto original não encontrada');
      }
      if (!texto && !referencia && !rosto && !leitura) throw erro('Há um item sem prompt e sem foto');
      return {
        id: crypto.randomUUID(),
        workflowId: workflowId ? String(workflowId) : null,
        texto: texto || null,
        referencia,
        rosto,
        ...(zipFotos ? { zipFotos } : {}),
        ...(referenciaOrigem ? { referenciaOrigem } : {}),
        ...(leitura ? { leitura } : {}),
        ...(extras.interno && p?.origemLeitura ? { origemLeitura: p.origemLeitura } : {}),
        origem: typeof p.origem === 'string' ? p.origem.slice(0, 200) : null,
        formatos: [...new Set(formatos)],
        proporcao,
        modeloId,
        loteId,
        status: 'aguardando',
        taskId: null,
        erro: null,
        criadoEm: new Date().toISOString(),
      };
    });
    itens.push(...novos);
    salvar();
    return novos.length;
  }

  // Cada envio para a fila cria um lote (ou soma ao lote do mesmo clique, se vier o id dele).
  function adicionarComLote(entradas, formatos, workflowId, extras, lote = {}) {
    conferirWorkflow(workflowId);
    const loteId = typeof lote.id === 'string' && LOTE_VALIDO.test(lote.id) ? lote.id : crypto.randomUUID();
    const adicionados = adicionar(entradas, formatos, workflowId, { ...extras, loteId });
    const grupoSheet = lote.grupoSheet && grupoExiste(lote.grupoSheet) ? lote.grupoSheet : undefined;
    lotes.registrar({ id: loteId, nome: lote.nome, quantidade: adicionados, tipo: tipoDoWorkflow(workflowId), grupoSheet });
    return { adicionados, loteId };
  }

  const rodandoAgora = () => itens.filter((i) => ocupando(i)).length;

  // Itens antigos, sem workflow, servem para qualquer um. Com limite, só entrega se houver vaga.
  function proximo(workflowId, limite = Infinity) {
    if (rodandoAgora() >= limite) return null;
    const item = itens.find((i) => i.status === 'aguardando' && (!workflowId || !i.workflowId || i.workflowId === String(workflowId)));
    if (!item) return null;
    item.status = 'rodando';
    item.iniciadoEm = new Date().toISOString();
    if (item.leitura) item.tentativaLeitura = crypto.randomUUID();
    salvar();
    return item;
  }

  function atualizar({ id, acao, taskId, erro: mensagem }) {
    const item = itens.find((i) => i.id === id);
    if (!item) throw erro('Item não encontrado', 404);
    const statusAntes = item.status;
    if (acao === 'remover') {
      itens = itens.filter((i) => i !== item);
      // Item tirado antes de gerar deixa de contar no lote.
      if (statusAntes !== 'feito' && item.loteId) lotes.descontar(item.loteId, tipoDoWorkflow(item.workflowId));
    } else if (acao === 'feito' || acao === 'erro') {
      item.status = acao;
      item.taskId = taskId ?? item.taskId;
      item.erro = acao === 'erro' ? String(mensagem ?? 'Falha na geração') : null;
    } else if (acao === 'aguardando') {
      item.status = 'aguardando';
      item.erro = null;
    } else {
      throw erro('Ação inválida');
    }
    salvar();
    return item;
  }

  function limparFeitos(modeloId) {
    itens = itens.filter((i) => i.status !== 'feito' || (modeloId && i.modeloId !== modeloId));
    salvar();
  }

  // Na partida nenhuma janela do RunningHub está aberta: todo "rodando" é sobra de um app que fechou.
  function encerrarPresos(motivo) {
    let n = 0;
    for (const i of itens) {
      if (i.status !== 'rodando') continue;
      i.status = 'erro';
      i.erro = motivo;
      n++;
    }
    if (n) salvar();
    return n;
  }

  // A leitura de ZIP (legendas) em andamento com esta tentativa: só ela pode pedir o ZIP e mandar o resultado.
  function leituraEmAndamento(id, tentativa) {
    const item = itens.find((i) => i.id === id && i.leitura && i.tentativaLeitura === tentativa);
    if (!tentativa || !item || !['rodando', 'feito'].includes(item.status)) {
      throw erro('Esta leitura não está mais em andamento', 409);
    }
    return item;
  }

  // O item rodando que manda um ZIP de fotos inteiro ao workflow (faceswap).
  function zipFotosRodando(id) {
    const item = itens.find((i) => i.id === id && i.zipFotos?.length);
    if (!item || item.status !== 'rodando') throw erro('Este ZIP não está mais na fila', 409);
    return item;
  }

  // Fotos de uma leitura que já seguiram para a fila (a leitura pode terminar por partes).
  const fotosJaNaFila = (idLeitura) => new Set(itens.filter((i) => i.origemLeitura === idLeitura).map((i) => i.referenciaOrigem));

  return { listar: () => itens, adicionar, adicionarComLote, conferir, conferirWorkflow, leituraEmAndamento, zipFotosRodando, fotosJaNaFila, proximo, atualizar, limparFeitos, rodandoAgora, encerrarPresos };
}

module.exports = { criarFila };
