// Leitura de ZIPs de fotos pelo RealSnap (legendar para o Dataset ou escrever prompts para o TXT2IMG)
// e o ZIP de fotos do faceswap: o que acontece entre a fila e a janela do RunningHub.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { erro } = require('./base');
const { LEITORES } = require('./cadastros');
const { separarFotos, lerLegendas, lerPromptsSeedream, GATILHO_PADRAO } = require('./legendas');

// Os textos que o Qwen do RealSnap v29 recebe quando o destino é o Seedream (nó 122, regra, e nó 123, instrução).
const ARQUIVO_REGRA_SEEDREAM = path.join(__dirname, 'prompts', 'RealSnap_Qwen_Seedream_regra.md');
const ARQUIVO_INSTRUCAO_SEEDREAM = path.join(__dirname, 'prompts', 'RealSnap_Qwen_Seedream_instrucao.md');

// enviarZip(arquivos, chave): conversa com o RunningHub (os testes trocam).
// `realsnap`: o lote do RealSnap, que recebe os prompts do caminho Seedream.
function criarLeitura({ fila, originais, modelos, workflows, capturas, relogio, chave, enviarZip, realsnap }) {
  const iso = () => relogio().toISOString();

  // O pedido vem lido pela rota (modo, modeloId, workflowId, formatos, proporcao, nome, loteNome; no Seedream também
  // gerador, quantas, formato, resolucao, grupo e modoFoto).
  function enfileirar(zip, { modo: modoPedido, modeloId, workflowId, formatos: formatosDoPedido, proporcao: proporcaoDoPedido, nome: nomeDoZip, loteNome,
    gerador, quantas, formato, resolucao, grupo, modoFoto, soLer }) {
    const seedream = gerador === 'seedream';
    if (soLer && !seedream) throw erro('O modo só ler vale só com o Seedream');
    // O Seedream usa sempre o legendador de prompts, no workflow próprio dele (RealSnap Seedream · Legendar);
    // se ele não existir, cai no de sempre. Krea e Dataset nunca pegam o leitor do Seedream.
    const modo = seedream ? modoPedido || 'leitorprompt' : modoPedido;
    const leitor = (seedream && LEITORES.find((w) => w.tipo === modo && w.gerador === 'seedream'))
      || LEITORES.find((w) => w.tipo === modo && !w.gerador);
    if (!leitor) throw erro('Escolha um legendador');
    if (seedream && modo !== 'leitorprompt') throw erro('O Seedream usa o legendador de prompts');
    const dona = modelos.obter(modeloId);
    if (modelos.listar().length && !dona) throw erro('Escolha a modelo do lote');
    const destino = modo === 'leitorprompt' && !seedream ? workflowId : null;
    if (modo === 'leitorprompt' && !seedream && workflows.obter(destino)?.tipo !== 'txt2img') {
      throw erro('Escolha o workflow TXT2IMG');
    }
    const gatilho = dona?.gatilho?.trim() || GATILHO_PADRAO;
    if (!seedream && !/^[a-z\d_]+(?:-[a-z\d_]+)*$/i.test(gatilho)) {
      throw erro('Use uma palavra-gatilho sem espaços no cadastro da modelo');
    }
    const lote = { id: crypto.randomUUID(), nome: loteNome?.slice(0, 120), criadoEm: iso() };
    const formatos = destino || seedream ? formatosDoPedido : [];
    const proporcao = destino ? proporcaoDoPedido || null : null;
    // Confere antes de guardar as fotos como originais (a fila confere de novo com as mesmas regras).
    fila.conferir(formatos, proporcao);
    // Seedream: a modelo, o Sheet e as escolhas do lote são conferidos agora, antes de guardar fotos e de gastar a leitura.
    let extra = {};
    if (seedream) {
      if (!realsnap) throw erro('O RealSnap não está disponível', 500);
      const opcoes = { quantas: quantas == null || quantas === '' ? 1 : Number(quantas), formato: formato || 'auto', resolucao: resolucao || '1K',
        grupo: grupo || null, modoFoto: modoFoto || null };
      // Só ler: nada será gerado, então não precisa de Sheet.
      if (!soLer) realsnap.conferirPedidoProntos({ modeloId, quantas: opcoes.quantas, formato: opcoes.formato, resolucao: opcoes.resolucao, modo: opcoes.modoFoto });
      extra = { gerador: 'seedream', opcoes, ...(soLer ? { soLer: true } : {}),
        regra: fs.readFileSync(ARQUIVO_REGRA_SEEDREAM, 'utf8').trim(), instrucao: fs.readFileSync(ARQUIVO_INSTRUCAO_SEEDREAM, 'utf8').trim() };
    }
    const partes = separarFotos(zip);
    const itens = partes.map((parte, i) => ({
      origem: `${nomeDoZip || 'ZIP de fotos'} · ${parte.length} fotos${partes.length > 1 ? ` · parte ${i + 1}/${partes.length}` : ''}`,
      leitura: {
        modo, destino, gatilho, lote, ...extra,
        fotos: parte.map(({ nome, indice, origem, dados }) => ({ nome, indice, origem,
          id: originais.adicionar({ nome: origem, tipo: 'referencia', dados }).id })),
      },
    }));
    fila.adicionar(itens, formatos, leitor.id, { modeloId, proporcao, interno: true });
    return { fotos: partes.reduce((n, parte) => n + parte.length, 0), partes: partes.length };
  }

  function arquivoDaFoto(foto) {
    const original = originais.obter(foto.id);
    if (!original) throw erro('Uma foto do lote não foi encontrada', 404);
    return originais.caminho(original);
  }

  async function preparar({ id, tentativa }) {
    const item = fila.leituraEmAndamento(id, tentativa);
    if (item.status === 'feito') throw erro('Este ZIP já foi lido', 409);
    const { fotos, gatilho } = item.leitura;
    const arquivos = await Promise.all(fotos.map(async (f) => ({ nome: f.nome, dados: await fsp.readFile(arquivoDaFoto(f)) })));
    const upload = await enviarZip(arquivos, chave.pegar);
    return { upload, nomes: fotos.map((f) => f.nome).join('\n'), gatilho };
  }

  // ZIP de fotos de um item da fila (faceswap): monta o ZIP na ordem das fotos e envia pela API oficial.
  // Os nomes levam o número da foto e uma marca da geração, para o RunningHub não reaproveitar o cache.
  async function prepararZipFotos({ id }) {
    const item = fila.zipFotosRodando(id);
    const marca = crypto.randomUUID().slice(0, 8);
    const arquivos = await Promise.all(item.zipFotos.map(async (fotoId, n) => {
      const caminho = arquivoDaFoto({ id: fotoId });
      return { nome: `${String(n + 1).padStart(3, '0')}-${marca}${path.extname(caminho).toLowerCase() || '.png'}`, dados: await fsp.readFile(caminho) };
    }));
    return { upload: await enviarZip(arquivos, chave.pegar), fotos: arquivos.length };
  }

  // Teste do leitor (soLer): guarda na memória o texto cru e o que o app aceitou; não vai nada ao RealSnap nem se relê.
  const leituras = [];
  async function concluirSoLer(item, { id, tentativa, taskId, texto, ...extras }) {
    const { fotos, lote } = item.leitura;
    let resultados = [];
    let falha = null;
    const vazio = !String(texto ?? '').trim();
    if (vazio) falha = mensagemSemTexto(extras);
    else try { resultados = lerPromptsSeedream(fotos, texto, { tentativa }); } catch (e) { falha = e.message || String(e); }
    const { erroExecucao, noErro, tipoNoErro, tipoErro, statusQwen } = extras;
    leituras.unshift({ lote: lote?.id, origem: item.origem, quando: iso(), taskId, tentativa, erro: falha, textoCru: String(texto ?? ''),
      erroExecucao, noErro, tipoNoErro, tipoErro, statusQwen,
      fotos: resultados.map(({ id: fotoId, nome, origem, bruto, prompt, resumo, pulada, revisar, motivos }) =>
        ({ id: fotoId, nome, origem, bruto, prompt, resumo, pulada, revisar, motivos })) });
    leituras.length = Math.min(leituras.length, 20);
    fila.atualizar({ id, acao: 'feito', taskId });
    return { ok: true, soLer: true, erro: falha };
  }

  // Legendar foto → Seedream: os prompts válidos entram no lote do RealSnap (com o Sheet da modelo) já escritos, e a foto do ZIP
  // é a referência. Prompt fora das regras é lido de novo uma vez; foto que o READ marca com AGE fora de adult (menor de idade) é pulada e não volta.
  async function concluirSeedream(item, { id, tentativa, taskId, texto }) {
    const { fotos, lote, opcoes = {} } = item.leitura;
    const resultados = lerPromptsSeedream(fotos, texto, { tentativa });
    if (!modelos.obter(item.modeloId)) throw erro('A modelo deste lote foi removida', 409);
    // As fotos que já foram para o RealSnap (a leitura pode terminar por partes) não entram duas vezes.
    const jaNoRealsnap = new Set(realsnap.listar().filter((i) => i.origem === 'Legendar foto').map((i) => i.referenciaId));
    const novas = resultados.filter((f) => !jaNoRealsnap.has(f.id));
    const prontos = novas.filter((f) => !f.pulada && !f.revisar);
    const puladas = novas.filter((f) => f.pulada).map((f) => f.origem);
    if (prontos.length) {
      realsnap.adicionar({ modeloId: item.modeloId, prontos: prontos.map((f) => ({ referenciaId: f.id, prompt: f.prompt, resumo: f.resumo })),
        quantas: opcoes.quantas ?? 1, formato: opcoes.formato ?? 'auto', resolucao: opcoes.resolucao ?? '1K', formatos: item.formatos,
        grupo: opcoes.grupo ?? null, modo: opcoes.modoFoto ?? undefined });
    }
    const semPrompt = novas.filter((f) => f.revisar);
    const notaPuladas = puladas.length ? ` Foto pulada pelo leitor:${puladas.join(', ')}.` : '';
    if (semPrompt.length) {
      const nomes = semPrompt.map((f) => f.origem).join(', ');
      if ((item.leitura.refeita ?? 0) >= 1) {
        throw erro(`O RealSnap não fez um prompt dentro das regras para: ${nomes}. As outras fotos seguiram para o RealSnap (${prontos.length}).${notaPuladas}`, 422);
      }
      fila.adicionar([{
        origem: `${item.origem.split(' · ')[0]} · refazer ${semPrompt.length} ${semPrompt.length === 1 ? 'foto' : 'fotos'}`,
        leitura: { ...item.leitura, refeita: (item.leitura.refeita ?? 0) + 1,
          fotos: semPrompt.map(({ nome, indice, origem, id: fotoId }) => ({ nome, indice, origem, id: fotoId })) },
      }], item.formatos, item.workflowId, { modeloId: item.modeloId, proporcao: item.proporcao, interno: true });
    }
    fila.atualizar({ id, acao: 'feito', taskId });
    return { ok: true, noRealsnap: prontos.length, puladas, refazer: semPrompt.length, lote: lote?.id };
  }

  // Leitura sem texto: mostra o erro real do RunningHub quando ele veio; sem ele, a mensagem de sempre.
  function mensagemSemTexto({ erroExecucao, noErro, tipoNoErro, statusQwen }) {
    let msg = 'O texto do nó 07 · TEXTO FINAL não chegou do RunningHub. Rode o ZIP de novo.';
    if (erroExecucao) {
      const onde = noErro != null || tipoNoErro ? ` no nó ${[noErro, tipoNoErro ? `(${tipoNoErro})` : ''].filter((x) => x != null && x !== '').join(' ')}` : '';
      msg = `O RunningHub terminou a leitura com erro${onde}: ${String(erroExecucao).slice(0, 600)}`;
    }
    const status = String(statusQwen ?? '').trim();
    if (status) msg += ` Qwen: ${status.slice(0, 400)}`;
    return msg;
  }

  async function concluir({ id, tentativa, taskId, texto, regra, erroExecucao, noErro, tipoNoErro, tipoErro, statusQwen }) {
    return capturas.comTrava(`leitura-${id}`, async () => {
      const item = fila.leituraEmAndamento(id, tentativa);
      if (item.status === 'feito') return { ok: true };
      const { fotos, destino, lote, gatilho } = item.leitura;
      const extras = { erroExecucao, noErro, tipoNoErro, tipoErro, statusQwen };
      // No teste "só ler" o texto vazio também é resultado: guarda o erro no registro em vez de falhar o item.
      if (item.leitura.soLer && item.leitura.gerador === 'seedream') return concluirSoLer(item, { id, tentativa, taskId, texto, ...extras });
      // O texto vem pela janela (nó 07 · TEXTO FINAL, nó 125); sem ele não há o que conferir.
      if (!String(texto ?? '').trim()) throw erro(mensagemSemTexto(extras), 502);
      if (item.leitura.gerador === 'seedream') return concluirSeedream(item, { id, tentativa, taskId, texto });
      const resultados = lerLegendas(fotos, texto, { gatilho, regra, tentativa });
      if (item.modeloId && !modelos.obter(item.modeloId)) throw erro('A modelo deste lote foi removida', 409);
      if (destino) {
        if (workflows.obter(destino)?.tipo !== 'txt2img') throw erro('O workflow TXT2IMG do lote não está mais cadastrado', 409);
        // As fotos com prompt seguem para o TXT2IMG; uma foto sem prompt não derruba o lote inteiro.
        const jaNaFila = fila.fotosJaNaFila(id);
        // Só vai para o TXT2IMG o prompt que segue as regras do RealSnap; o resto é lido de novo.
        const pedidos = resultados.filter((f) => f.legenda && !f.revisar && !jaNaFila.has(f.id))
          .map((f) => ({ texto: f.legenda, origem: f.origem, referenciaOrigem: f.id, origemLeitura: id }));
        if (pedidos.length) fila.adicionarComLote(pedidos, item.formatos, destino, { modeloId: item.modeloId, proporcao: item.proporcao, interno: true }, lote);
        const semPrompt = resultados.filter((f) => (!f.legenda || f.revisar) && !jaNaFila.has(f.id));
        if (semPrompt.length) {
          const nomes = semPrompt.map((f) => f.origem).join(', ');
          // Uma nova leitura só com as que faltaram, uma vez. Na segunda falha, a fila para e diz quais foram.
          if ((item.leitura.refeita ?? 0) >= 1) {
            throw erro(`O RealSnap não fez um prompt dentro das regras para: ${nomes}. As outras fotos seguiram para o TXT2IMG.`, 422);
          }
          fila.adicionar([{
            origem: `${item.origem.split(' · ')[0]} · refazer ${semPrompt.length} ${semPrompt.length === 1 ? 'foto' : 'fotos'}`,
            leitura: { ...item.leitura, refeita: (item.leitura.refeita ?? 0) + 1,
              fotos: semPrompt.map(({ nome, indice, origem, id: fotoId }) => ({ nome, indice, origem, id: fotoId })) },
          }], item.formatos, item.workflowId, { modeloId: item.modeloId, proporcao: item.proporcao, interno: true });
        }
      } else {
        const c = capturas.obterOuCriar(`dataset-${id}`);
        if (!c.arquivos.length) {
          await fsp.mkdir(capturas.pastaDe(c), { recursive: true });
          for (const f of resultados) await fsp.copyFile(arquivoDaFoto(f), path.join(capturas.pastaDe(c), f.nome));
          c.workflowNome = 'Dataset · ' + (lote.nome || item.origem.split(' · ')[0]);
          c.modeloId = item.modeloId;
          c.datasetImportadoEm = lote.criadoEm;
          c.datasetLote = lote.id;
          c.arquivos = resultados.map((f) => ({ nome: f.nome, titulo: f.origem, tipo: 'imagem', url: null,
            status: 'salvo', etapa: 'aprovada', formatos: ['dataset'], legenda: f.legenda, gatilhoLegenda: gatilho,
            revisarLegenda: f.revisar, ordemDataset: f.indice, datas: { aprovada: iso() } }));
          await capturas.salvar(c);
        }
      }
      fila.atualizar({ id, acao: 'feito', taskId });
      return { ok: true };
    });
  }

  return { enfileirar, preparar, prepararZipFotos, concluir, leituras: () => leituras };
}

module.exports = { criarLeitura };
