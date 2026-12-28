// Rotas da biblioteca: capturas e mídias (ver, mudar, enviar à mão), baixar e abrir no Explorador.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { erro } = require('../base');
const { criarCacheResposta } = require('../cache-resposta');
const { TIPOS, lerBytes, lerCorpo, formatosDaUrl, responderBaixar } = require('../http');
const { MAX_MIDIA } = require('../zip');
const { nomeSeguro } = require('../metadados');
const { limparMetadados } = require('../telegram');
const { ehFoto, ehVideo } = require('../public/destinos');
const { gruposDaSheet } = require('../grupos');

// Envio à mão aceita até 1 GB (igual à aba Vídeos), gravado por stream; a memória usada é só um pedaço por vez.
const MAX_MANUAL = 1024 * 1024 * 1024;

function rotasBiblioteca({ capturas, itens, videoCurto, miniaturas, originais, espelho, grupos, biblioteca, abrirPasta, mostrarArquivo, relogio, escolherPasta, escolherArquivos, versao = Math.random }) {
  // A lista inteira (ordenada) fica pronta até alguma captura, cadastro ou POST mudar.
  const listaDeCapturas = criarCacheResposta({
    chave: () => versao(),
    calcular: () => capturas.todas()
      .sort((a, b) => (a.criadoEm < b.criadoEm ? 1 : a.criadoEm > b.criadoEm ? -1 : 0))
      .map((c) => capturas.resumo(c))
      .map((c) => {
        const arquivos = c.arquivos.flatMap((a) => {
          const formatos = (a.formatos ?? []).filter((f) => f !== 'dataset');
          return a.formatos?.includes('dataset') && !formatos.length ? [] : [{ ...a, formatos }];
        });
        const formatosPlanejados = (c.formatosPlanejados ?? []).filter((f) => f !== 'dataset');
        return { ...c, ...(c.formatosPlanejados ? { formatosPlanejados } : {}), arquivos };
      })
      .filter((c) => c.arquivos.length || !capturas.obter(c.taskId)?.arquivos.length),
  });
  // Modelo da primeira foto que está no grupo (quando o grupo não tem modelo). Null se não achar.
  function modeloDaPrimeiraFoto(grupoId) {
    for (const c of capturas.todas()) {
      if ((c.arquivos ?? []).some((a) => a.formatos?.includes('sheets') && gruposDaSheet(a).includes(grupoId))) return c.modeloId ?? null;
    }
    return null;
  }

  // Arquivo enviado à mão (Acervo › Adicionar mídias). Foto em Stories pode virar vídeo curto no caminho.
  async function enviarManual(req, url) {
    const params = url.searchParams;
    const formatos = formatosDaUrl(url);
    const nomeManual = params.get('nome') ?? '';
    const curto = params.get('videoCurto');
    const comoDocumento = params.get('documento') === '1';
    // Valida antes de ler o corpo, para o erro sair claro.
    const segundosCurto = curto !== null && curto !== '' ? videoCurto.segundosCurtos(curto) : null;
    // O corpo vai direto para um arquivo temporário (stream) e o hash é calculado no caminho: vídeo de até 1 GB
    // não passa pela memória. Só a foto que vira vídeo curto é lida inteira (limite MAX_MIDIA).
    const temp = path.join(os.tmpdir(), `controle-manual-${crypto.randomUUID()}`);
    try {
      return await processarManual(req, params, formatos, nomeManual, comoDocumento, segundosCurto, temp);
    } finally {
      await fsp.rm(temp, { force: true }).catch(() => {});
    }
  }

  async function processarManual(req, params, formatos, nomeManual, comoDocumento, segundosCurto, temp) {
    const hash = crypto.createHash('sha1');
    let tamanho = 0;
    await pipeline(req, async function* (fonte) {
      for await (const parte of fonte) {
        tamanho += parte.length;
        if (tamanho > MAX_MANUAL) throw erro('Arquivo muito grande (limite de 1 GB)', 413);
        hash.update(parte);
        yield parte;
      }
    }, fs.createWriteStream(temp));
    const hashOrigem = tamanho ? hash.digest('hex') : null;
    if (hashOrigem && params.get('repetir') !== '1') {
      const igual = await capturas.acharRepetido({ length: tamanho }, hashOrigem);
      if (igual) return { repetido: true, ...igual };
    }
    // Sequência de Stories: sai inteira no mesmo dia, na ordem.
    const idSeq = params.get('sequencia') ?? '';
    const posSeq = Number(params.get('posSeq'));
    const totalSeq = Number(params.get('totalSeq'));
    const sequencia = formatos.includes('stories') && /^[\w-]{1,64}$/.test(idSeq) && Number.isInteger(posSeq) && posSeq >= 1 && Number.isInteger(totalSeq) && totalSeq >= 1
      ? { id: idSeq, pos: posSeq, total: totalSeq } : null;
    let nomeFinal = nomeManual;
    let dados;
    if (segundosCurto !== null && formatos.includes('stories') && ehFoto(nomeManual)) {
      if (tamanho > MAX_MIDIA) throw erro('Arquivo muito grande', 413);
      dados = await videoCurto.daFoto(await fsp.readFile(temp), nomeManual, segundosCurto);
      nomeFinal = `${path.parse(nomeSeguro(nomeManual)).name}-story.mp4`;
    } else if (ehFoto(nomeManual) && tamanho > MAX_MIDIA) {
      throw erro('Foto muito grande (limite de 200 MB)', 413);
    }
    const documento = comoDocumento && ehVideo(nomeFinal);
    return capturas.registrarManual({
      nome: nomeFinal,
      ...(dados ? { dados } : { arquivoLocal: temp }),
      formatos,
      extras: documento || sequencia ? { ...(documento ? { documento: true } : {}), ...(sequencia ? { sequencia } : {}) } : undefined,
      hashOrigem,
      origemVideo: params.get('origemVideo'),
      titulo: params.get('titulo'),
      modeloId: params.get('modeloId'),
      grupo: params.get('grupo'),
    });
  }

  return {
    'POST /api/cache/postadas/limpar': async () => {
      const resultado = await capturas.limparCachePostadas();
      await espelho.sincronizar();
      return resultado;
    },
    'POST /api/captura/modelo': async ({ req }) => itens.trocarModelo(await lerCorpo(req)),
    'POST /api/item': async ({ req }) => itens.atualizar(await lerCorpo(req)),
    'POST /api/copiar': async ({ req }) => itens.copiar(await lerCorpo(req)),
    'POST /api/repostar': async ({ req }) => itens.repostar(await lerCorpo(req)),
    'POST /api/manual': ({ req, url }) => enviarManual(req, url),
    'POST /api/stories/video-curto': async ({ req }) => videoCurto.deItem(await lerCorpo(req)),
    'POST /api/stories/sequencia': async ({ req }) => itens.gerenciarSequencia(await lerCorpo(req)),
    // Abre no Explorador a pasta da modelo (ou a pasta Modelos inteira). Com pasta, destino ou grupoId, abre a pasta
    // de dentro dela. Só aceita os valores da lista (nunca caminho livre).
    'POST /api/pastas/abrir': async ({ req }) => {
      const { modeloId, semModelo, pasta: nome, destino, grupoId } = await lerCorpo(req);
      if ([nome, destino, grupoId].filter((v) => v !== undefined).length > 1) throw erro('Pasta inválida', 400);
      let caminho;
      if (nome === undefined && destino === undefined && grupoId === undefined) {
        caminho = modeloId || semModelo ? espelho.pastaDaModelo(modeloId || null) : espelho.raiz;
      } else if (grupoId !== undefined) {
        // Sem grupo ('-') vai para Sheets da modelo. Com grupo, a modelo é a recebida, senão a do grupo, senão a da primeira foto.
        const g = grupoId === '-' ? null : grupos.obter(grupoId);
        if (grupoId !== '-' && !g) throw erro('Pasta inválida', 400);
        const dona = modeloId || g?.modeloId || modeloDaPrimeiraFoto(grupoId) || null;
        caminho = espelho.subpasta(dona, { grupoNome: g?.nome ?? null });
      } else {
        caminho = espelho.subpasta(modeloId || null, { pasta: nome, destino });
      }
      if (!caminho) throw erro('Modelo não encontrada', 404);
      await espelho.sincronizar();
      await fsp.mkdir(caminho, { recursive: true });
      abrirPasta(caminho);
      return { pasta: caminho };
    },
    // Janela do Windows para escolher uma pasta (null se cancelou). Sem o app de desktop, a tela pede o caminho.
    'POST /api/escolher-pasta': async () => ({ pasta: await escolherPasta() }),
    // Janela do Windows para escolher arquivos (lista vazia se cancelou). Sem o app de desktop, a tela usa o seletor do navegador.
    'POST /api/escolher-arquivos': async () => ({ arquivos: (await escolherArquivos()) ?? [] }),
    // Mostra no Explorador um arquivo da biblioteca (captura ou original); nunca aceita caminho livre da tela.
    'POST /api/arquivo/mostrar': async ({ req }) => {
      const { taskId, nome, originalId } = await lerCorpo(req);
      let caminho = null;
      if (originalId) {
        const original = originais.obter(originalId);
        if (original) caminho = originais.caminho(original);
      } else if (typeof taskId === 'string' && typeof nome === 'string' && nome) {
        const c = capturas.obter(taskId);
        // O nome precisa ser de um arquivo da própria captura (nada de capture.json, prompt.txt nem caminho com ..).
        if (c?.arquivos?.some((a) => a.nome === nome)) caminho = path.resolve(capturas.pastaDe(c), nome);
      }
      const dentro = caminho && !path.relative(biblioteca, caminho).startsWith('..') && !path.isAbsolute(path.relative(biblioteca, caminho));
      const info = dentro ? await fsp.stat(caminho).catch(() => null) : null;
      if (!info?.isFile()) throw erro('Arquivo não encontrado', 404);
      mostrarArquivo(caminho);
      return { caminho };
    },
    'GET /api/capturas': () => listaDeCapturas(),
    // Baixar sem metadados internos de geração.
    'GET /api/limpo': async ({ res, params }) => {
      const achado = capturas.acharArquivo(params.get('taskId'), params.get('nome'));
      if (!achado || achado.a.status !== 'salvo' || achado.a.cacheLocalRemovido) throw erro('Não encontrado', 404);
      const { c, a } = achado;
      const dados = limparMetadados(await fsp.readFile(path.join(capturas.pastaDe(c), a.nome)), a.nome);
      responderBaixar(res, a.nome.replace(/[^\w.-]/g, '_'), dados, TIPOS[path.extname(a.nome).toLowerCase()]);
    },
    // Cópia pequena (JPEG) para as grades; sem ffmpeg a tela cai no arquivo inteiro.
    'GET /api/miniatura': async ({ res, params }) => {
      const achado = capturas.acharArquivo(params.get('taskId'), params.get('nome'));
      if (!achado || achado.a.status !== 'salvo' || achado.a.cacheLocalRemovido) throw erro('Não encontrado', 404);
      const pronta = await miniaturas.obter(path.join(capturas.pastaDe(achado.c), achado.a.nome));
      if (!pronta) throw erro('Sem miniatura', 404);
      const dados = await fsp.readFile(pronta);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': dados.length, 'cache-control': 'private, max-age=86400' });
      res.end(dados);
    },
    // Miniatura de uma foto ou vídeo da biblioteca pelo caminho relativo (ex.: o original da importação).
    // Não sai da pasta da biblioteca e não serve nada que comece com ponto (.lixeira, segredos).
    'GET /api/miniatura-arquivo': async ({ res, params }) => {
      const alvo = path.resolve(biblioteca, params.get('rel') ?? '');
      const relativo = path.relative(biblioteca, alvo);
      if (relativo.startsWith('..') || path.isAbsolute(relativo)) throw erro('Caminho inválido', 403);
      if (relativo.split(/[\\/]/).some((pedaco) => pedaco.startsWith('.'))) throw erro('Não encontrado', 404);
      if (!(ehFoto(alvo) || ehVideo(alvo))) throw erro('Não encontrado', 404);
      const pronta = await miniaturas.obter(alvo);
      if (!pronta) throw erro('Sem miniatura', 404);
      const dados = await fsp.readFile(pronta);
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': dados.length, 'cache-control': 'private, max-age=86400' });
      res.end(dados);
    },
  };
}

module.exports = { rotasBiblioteca };
