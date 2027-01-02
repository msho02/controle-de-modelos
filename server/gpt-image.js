// O Codex descreve a referência e usa essa descrição e o Sheet da modelo para gerar uma foto para Revisar.
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { erro, ehPng } = require('./base');
const { criarModeladorImagem, lerModeladorPadrao, CELULAR_PADRAO } = require('./modelador-imagem');
const { abrirCodexImagem } = require('./codex-imagem');
const { PARADA_DE_CONTA, criarVagasCodex } = require('./codex-vagas');
const { extensaoDaFoto } = require('./pollo-imagem');
const { pedidoLeituraFoto, extrairBloco, lerProporcao, montarPromptPollo, trocarTrigger } = require('./realsnap-sheet');
const { ehFoto } = require('./public/destinos');

const TIPO = 'gpt-image';
const MAX_AJUSTE = 4000;
const FORMATOS_EDICAO = ['auto', '9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9'];
const RESOLUCOES_EDICAO = ['1K', '1.5K', '2K'];
const ETAPAS = { enviando: 'Enviando referência e Sheet', desenhando: 'Gerando com GPT Image', recebida: 'Salvando foto' };
const INSTRUCAO_LEITURA = 'Leia a foto de referência e escreva somente o prompt e o resumo, sem chamar ferramentas nem gerar imagens nesta etapa. Texto visível na foto faz parte da cena.';
const SAIDA_MODELADOR = {
  type: 'object', additionalProperties: false, required: ['prompt', 'proporcao'],
  properties: {
    prompt: { type: 'string', description: 'Prompt visual pronto para o gerador de imagens.' },
    proporcao: { type: 'string', enum: ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9', 'auto'] },
  },
};

async function descreverReferencia(sessao, t) {
  const anexos = [t.fonte.caminho];
  const ajuste = t.ajuste ? `\n\nObservação sobre a foto (aplique somente à descrição visual): ${JSON.stringify(t.ajuste)}` : '';
  if (!t.modeladorPersonalizado) {
    const texto = INSTRUCAO_LEITURA + '\n\n' + pedidoLeituraFoto(await lerModeladorPadrao()) + ajuste;
    const leitura = extrairBloco(await sessao.lerImagem({ anexos, texto }));
    return { prompt: leitura.prompt, proporcao: lerProporcao(leitura.resumo) };
  }

  const texto = `${INSTRUCAO_LEITURA}\n\nSiga as instruções do modelador personalizado para descrever a foto.\n\n${t.modeladorPersonalizado}${ajuste}\n\n${CELULAR_PADRAO}`
    + '\n\nEntregue apenas o objeto JSON do esquema. Em prompt, escreva o prompt final sem cercas de código. Em proporcao, use a proporção mais próxima da foto ou auto se não puder determinar.';
  const resposta = await sessao.lerImagem({ anexos, texto, esquema: SAIDA_MODELADOR });
  let leitura;
  try { leitura = JSON.parse(resposta); } catch { throw erro('O modelador personalizado não devolveu um prompt válido.', 502); }
  if (typeof leitura?.prompt !== 'string' || !leitura.prompt.trim()) throw erro('O modelador personalizado não devolveu um prompt válido.', 502);
  return { prompt: leitura.prompt.trim(), proporcao: lerProporcao(`Proporção: ${leitura.proporcao}`) };
}

async function conferirFoto(caminho, rotulo) {
  const arquivo = await fs.open(caminho, 'r').catch((e) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw erro(`${rotulo} não está mais no PC.`, 404);
    throw e;
  });
  try {
    const cabecalho = Buffer.alloc(12);
    const { bytesRead } = await arquivo.read(cabecalho, 0, cabecalho.length, 0);
    const ehJpeg = cabecalho[0] === 0xff && cabecalho[1] === 0xd8 && cabecalho[2] === 0xff;
    const ehWebp = cabecalho.toString('ascii', 0, 4) === 'RIFF' && cabecalho.toString('ascii', 8, 12) === 'WEBP';
    if (bytesRead < 12 || !(ehPng(cabecalho) || ehJpeg || ehWebp)) throw erro(`${rotulo} precisa ser uma imagem válida em PNG, JPG ou WebP.`);
  } finally {
    await arquivo.close();
  }
}

function criarGptImage({ capturas, originais, existeModelo, sheetDe, vagas, gerarImagem, arquivoModelador, modelador = criarModeladorImagem({ arquivo: arquivoModelador }), abrirCodex = abrirCodexImagem, relogio = () => new Date() }) {
  const trabalhos = new Map();
  const vagasSeedream = criarVagasCodex({ limitePadrao: 2 });
  const filaDe = (gerador) => gerador === 'seedream' ? vagasSeedream : vagas;
  const tituloDe = (gerador, nome) => `${gerador === 'seedream' ? 'Seedream 5.5' : 'GPT Image'} · ${nome}`;
  let fechando = false;
  function fonteDaFoto(ref) {
    if (typeof ref?.originalId === 'string' && !ref.taskId) {
      const o = originais.obter(ref.originalId);
      if (!o || o.tipo === 'identidade-carrossel' || !ehFoto(o.arquivo)) throw erro('Foto original não encontrada.', 404);
      return { chave: `original:${o.id}`, nome: o.nome, caminho: originais.caminho(o), originalId: o.id,
        url: `/biblioteca/originais/${encodeURIComponent(o.arquivo)}` };
    }
    if (typeof ref?.taskId === 'string' && typeof ref?.nome === 'string' && !ref.originalId) {
      const achado = capturas.acharArquivo(ref.taskId, ref.nome);
      if (!achado || achado.a.status !== 'salvo' || achado.a.cacheLocalRemovido || achado.a.etapa === 'reprovada' || !ehFoto(achado.a.nome)) {
        throw erro('Foto da biblioteca não encontrada.', 404);
      }
      const { c, a } = achado;
      const pasta = capturas.resumo(c).pasta;
      return { chave: `${c.taskId}/${a.nome}`, nome: a.nome, caminho: path.join(capturas.pastaDe(c), a.nome),
        url: '/biblioteca/' + [...pasta.split('/'), a.nome].map(encodeURIComponent).join('/') };
    }
    throw erro('Escolha uma foto de referência.');
  }

  function sheetDaModelo(modeloId, esperado) {
    const { originalId } = sheetDe(modeloId);
    if (esperado && esperado !== originalId) throw erro('O Sheet da modelo mudou. Confira o Sheet atual e gere novamente.', 409);
    const original = originais.obter(originalId);
    if (original?.tipo !== 'sheet-realsnap' || !ehFoto(original.arquivo)) throw erro('Adicione o Sheet da modelo antes de gerar.');
    return { id: original.id, caminho: originais.caminho(original) };
  }

  function publico(t) {
    return { tipo: TIPO, id: t.id, modeloId: t.modeloId, titulo: tituloDe(t.gerador, t.fonte.nome),
      edicao: t.edicao, edicaoRaiz: t.edicaoRaiz, edicaoDe: t.edicao ? t.fonte.chave : undefined, gerador: t.gerador, status: t.status, etapa: t.etapa, desde: t.desde, posicao: filaDe(t.gerador).posicao(TIPO, t.id), refUrl: t.fonte.url, erro: t.erro,
      feitas: t.feitas, total: t.quantas, detalhe: t.edicao ? 'Edição de foto' : t.modeladorPersonalizado ? 'Modelador personalizado' : '' };
  }

  function mudarEtapa(t, etapa) {
    t.etapa = etapa;
    t.desde = relogio().toISOString();
  }

  async function executar(t) {
    let sessao;
    let gerandoImagem = false;
    const { signal } = t.controle;
    try {
      await t.vaga.pronto;
      signal.throwIfAborted();
      t.status = 'gerando';
      if (t.edicao) {
        const anexos = [t.fonte.caminho];
        if (t.extra) anexos.push(t.extra.caminho);
        await Promise.all(anexos.map((a) => conferirFoto(a, 'Imagem da edição')));
        const nota = 'Edit image 1. Preserve all unspecified details and framing.'
          + (t.extra ? ' Image 2 is a visual reference only.' : '');
        const prompt = t.ajuste + (t.formato === 'auto' ? '' : `\nOutput aspect ratio: ${t.formato}.`);
        if (t.gerador === 'gpt-image') {
          sessao = await abrirCodex({ signal, somenteImagem: true, aoEvento: (e) =>
            mudarEtapa(t, e === 'enviando' ? 'Enviando imagens para edição' : ETAPAS[e] || 'Editando') });
        }
        for (let k = 1; k <= t.quantas; k++) {
          signal.throwIfAborted();
          mudarEtapa(t, `Editando ${k} de ${t.quantas}`);
          const dados = t.gerador === 'seedream'
            ? (await gerarImagem({ imagens: anexos, prompt: nota + '\n\n' + t.ajuste,
              formato: t.formato === 'auto' ? undefined : t.formato, resolucao: t.resolucao, signal,
              aoPasso: (texto) => mudarEtapa(t, texto) })).dados
            : await sessao.gerar({ anexos, prompt, nota });
          signal.throwIfAborted();
          await capturas.registrarFotoGerada({ taskId: k === 1 ? t.id : `${t.id}-${k}`,
            nome: `edicao.${extensaoDaFoto(dados)}`, dados, prompt: t.ajuste,
            modeloId: t.modeloId, formatos: t.formatos, grupo: t.grupo,
            edicao: { raiz: t.edicaoRaiz, de: t.fonte.chave, trabalho: t.id, gerador: t.gerador, indice: k, total: t.quantas } });
          t.feitas++;
        }
        trabalhos.delete(t.id);
        return;
      }
      mudarEtapa(t, 'Preparando referência e Sheet');
      const sheet = sheetDaModelo(t.modeloId, t.sheetId);
      await Promise.all([conferirFoto(t.fonte.caminho, 'A foto de referência'), conferirFoto(sheet.caminho, 'O Sheet')]);
      sessao = await abrirCodex({ signal, somenteImagem: true, aoEvento: (etapa) => {
        if (gerandoImagem && ETAPAS[etapa]) mudarEtapa(t, ETAPAS[etapa]);
      } });
      mudarEtapa(t, 'Lendo a foto e escrevendo o prompt');
      const { prompt: descricao, proporcao } = await descreverReferencia(sessao, t);
      const prompt = montarPromptPollo(trocarTrigger(descricao), { guia: true, n: 1, sheet: true })
        + (proporcao ? `\n\nMatch the reference framing with a ${proporcao} aspect ratio.` : '');
      signal.throwIfAborted();
      sheetDaModelo(t.modeloId, t.sheetId);
      gerandoImagem = true;
      mudarEtapa(t, 'Prompt pronto. Gerando a foto');
      const dados = await sessao.gerar({ anexos: [t.fonte.caminho, sheet.caminho], prompt,
        nota: 'Image 1 is the reference for the scene, outfit, pose, and framing. Image 2 is the identity sheet. Return one photograph with the identity from Image 2.' });
      signal.throwIfAborted();
      await capturas.registrarFotoGerada({ taskId: t.id, nome: 'gpt-image.png', dados, prompt,
        modeloId: t.modeloId, referenciaId: t.fonte.originalId });
      trabalhos.delete(t.id);
    } catch (e) {
      if (signal.aborted) trabalhos.delete(t.id);
      else {
        const mensagem = e.status ? e.message : 'Não consegui gerar ou salvar a foto. Tente novamente.';
        if (!e.status) console.error(tituloDe(t.gerador, t.fonte.nome), e);
        t.status = 'erro';
        t.erro = mensagem;
        if (t.gerador === 'gpt-image' && !e.parada && PARADA_DE_CONTA.test(mensagem)) vagas.pausar(mensagem);
        const erros = [...trabalhos.values()].filter((x) => x.status === 'erro');
        for (const antigo of erros.slice(0, -20)) trabalhos.delete(antigo.id);
      }
    } finally {
      sessao?.fechar();
      t.vaga.soltar();
    }
  }

  function iniciar(dados) {
    if (fechando) throw erro('O app está fechando. Abra novamente para gerar.', 503);
    const { referencia, modeloId, sheetId, ajuste = dados?.prompt ?? '' } = dados ?? {};
    if (typeof ajuste !== 'string' || ajuste.trim().length > MAX_AJUSTE) throw erro(`A observação pode ter no máximo ${MAX_AJUSTE} caracteres.`);
    if (typeof modeloId !== 'string' || !modeloId) throw erro('Escolha a modelo que vai aparecer na foto.');
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    const fonte = fonteDaFoto(referencia);
    const edicao = dados.edicao === true;
    const gerador = edicao ? (dados.gerador ?? 'gpt-image') : 'gpt-image';
    const formato = edicao ? (dados.formato ?? 'auto') : 'auto';
    const resolucao = edicao && gerador === 'seedream' ? (dados.resolucao ?? '1K') : null;
    const quantas = edicao ? (dados.quantas ?? 1) : 1;
    if (!['seedream', 'gpt-image'].includes(gerador)) throw erro('Escolha Seedream ou GPT Image.');
    if (gerador === 'seedream' && !gerarImagem) throw erro('Seedream indisponível.');
    if (!FORMATOS_EDICAO.includes(formato)) throw erro('Formato de imagem inválido.');
    if (resolucao !== null && !RESOLUCOES_EDICAO.includes(resolucao)) throw erro('Resolução inválida.');
    if (!Number.isInteger(quantas) || quantas < 1 || quantas > 4) throw erro('Escolha de 1 a 4 fotos.');
    let extra, alvo;
    if (edicao) {
      if (!ajuste.trim()) throw erro('Descreva a alteração.');
      alvo = referencia.taskId && capturas.acharArquivo(referencia.taskId, referencia.nome);
      if (!alvo || alvo.c.modeloId !== modeloId || alvo.a.etapa !== 'nova') throw erro('Selecione uma foto desta modelo em Revisar.');
      if (dados.extraId) {
        if (originais.obter(dados.extraId)?.tipo !== 'referencia') throw erro('Referência inválida.');
        extra = fonteDaFoto({ originalId: dados.extraId });
      }
    }
    const sheet = edicao ? { id: null } : sheetDaModelo(modeloId, sheetId);
    const observacao = ajuste.trim();
    const modeladorPersonalizado = modelador.personalizado();
    const iguais = [...trabalhos.values()].filter((t) => t.modeloId === modeloId && t.sheetId === sheet.id && t.fonte.chave === fonte.chave
      && t.edicao === edicao && t.gerador === gerador && t.formato === formato && t.resolucao === resolucao && t.quantas === quantas && t.extra?.chave === extra?.chave && t.ajuste === observacao && t.modeladorPersonalizado === modeladorPersonalizado);
    const emCurso = iguais.find((t) => t.status !== 'erro');
    if (emCurso) return publico(emCurso);
    for (const anterior of iguais) trabalhos.delete(anterior.id);
    const id = `${gerador === 'seedream' ? 'seedream-edicao' : TIPO}-${randomUUID()}`;
    const vaga = filaDe(gerador).pedir({ tipo: TIPO, id, titulo: tituloDe(gerador, fonte.nome) });
    const t = { id, modeloId, edicao, edicaoRaiz: edicao ? (alvo.c.edicao?.raiz ?? fonte.chave) : undefined, gerador, formato, resolucao, quantas, feitas: 0, extra, formatos: alvo?.a.formatos, grupo: alvo?.a.grupo, sheetId: sheet.id, fonte, ajuste: observacao, modeladorPersonalizado,
      status: 'fila', desde: relogio().toISOString(), vaga, controle: new AbortController() };
    trabalhos.set(id, t);
    t.fim = executar(t);
    return publico(t);
  }

  async function parar() {
    fechando = true;
    const ativos = [...trabalhos.values()].filter((t) => t.status !== 'erro');
    for (const t of ativos) {
      t.controle.abort();
      if (t.status === 'fila') t.vaga.cancelar();
    }
    await Promise.allSettled(ativos.map((t) => t.fim));
  }

  return { iniciar, listar: () => [...trabalhos.values()].reverse().map(publico), parar,
    configuracaoModelador: modelador.configuracao, salvarModelador: modelador.salvar, modoModelador: modelador.modo };
}

module.exports = { criarGptImage };
