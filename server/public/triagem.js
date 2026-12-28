// Galeria de Escolha ("Adicionar de fora" com ZIP, pasta, fotos e vídeos) e Mesa de Organizar por Dias (Stories e outros destinos).
// Usa os ajudantes globais do index.html e o leitor leve de ZIP (/zip-leitor.js).

const EXT_FOTOS_TRIAGEM = ['.png', '.jpg', '.jpeg', '.webp'];
const EXT_VIDEOS_TRIAGEM = ['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi'];
const EXT_TODAS_TRIAGEM = [...EXT_FOTOS_TRIAGEM, ...EXT_VIDEOS_TRIAGEM];
const ACEITA_ARQUIVOS_TRIAGEM = [...EXT_TODAS_TRIAGEM, '.zip'].join(',');

const MIME_POR_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
};

const MAX_ENVIO_TRIAGEM = 1024 * 1024 * 1024; // acima de 1 GB o servidor não aceita
const MAX_MINIATURA_TRIAGEM = 360; // lado maior da miniatura, em pixels
const MAX_CACHE_BYTES_TRIAGEM = 40 * 1024 * 1024;
const MAX_CACHE_ITENS_TRIAGEM = 30;
const POR_PAGINA_TRIAGEM = 120;

// Guarda só os últimos arquivos extraídos do ZIP (o mais antigo sai); o resto é extraído de novo quando preciso.
const cacheExtraidosTriagem = new Map(); // id -> File
function guardarNoCacheTriagem(id, arquivo) {
  if (arquivo.size > MAX_CACHE_BYTES_TRIAGEM) return;
  cacheExtraidosTriagem.delete(id);
  cacheExtraidosTriagem.set(id, arquivo);
  let total = 0;
  for (const a of cacheExtraidosTriagem.values()) total += a.size;
  for (const chave of cacheExtraidosTriagem.keys()) {
    if (total <= MAX_CACHE_BYTES_TRIAGEM && cacheExtraidosTriagem.size <= MAX_CACHE_ITENS_TRIAGEM) break;
    total -= cacheExtraidosTriagem.get(chave).size;
    cacheExtraidosTriagem.delete(chave);
  }
}

function extMinuscula(nome) {
  const m = /\.[^.]+$/.exec(String(nome ?? '').toLowerCase());
  return m ? m[0] : '';
}

function midiaAceitaNaTriagem(nome) {
  return EXT_TODAS_TRIAGEM.includes(extMinuscula(nome));
}

function mimeDaMidia(nome) {
  return MIME_POR_EXT[extMinuscula(nome)] ?? '';
}

// Tira a pasta raiz comum quando todos os arquivos vieram de uma única pasta solta/escolhida.
function normalizarCaminhosPacote(itens) {
  if (!itens.length || !itens.every((x) => x.caminho.includes('/'))) return itens;
  const topo = itens[0].caminho.split('/')[0];
  if (!topo || !itens.every((x) => x.caminho.split('/')[0] === topo)) return itens;
  return itens.map((x) => {
    const caminho = x.caminho.slice(topo.length + 1);
    return { ...x, caminho, pasta: pastaDe(caminho) };
  });
}

// Lê recursivamente entradas de pastas soltas no navegador (webkitGetAsEntry).
function lerEntradaDataTransfer(entrada, prefixo, brutos) {
  return new Promise((resolve) => {
    if (!entrada) return resolve();
    if (entrada.isFile) {
      entrada.file((f) => {
        brutos.push({ file: f, caminho: prefixo + f.name });
        resolve();
      }, () => resolve());
    } else if (entrada.isDirectory) {
      const leitor = entrada.createReader();
      const filhos = [];
      const varrer = () => leitor.readEntries(async (lote) => {
        if (!lote.length) {
          for (const filho of filhos) await lerEntradaDataTransfer(filho, `${prefixo}${entrada.name}/`, brutos);
          return resolve();
        }
        filhos.push(...lote);
        varrer();
      }, () => resolve());
      varrer();
    } else resolve();
  });
}

// Transforma arquivos soltos, pastas ou arquivos .zip numa lista uniforme pronta para pré-visualizar sem gastar memória.
let contadorItemTriagem = 0;
async function carregarItensDeFontes(fonte) {
  let brutos = [];
  if (fonte && typeof DataTransfer !== 'undefined' && fonte instanceof DataTransfer) {
    const entradas = [...(fonte.items ?? [])].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    if (entradas.length) {
      for (const e of entradas) await lerEntradaDataTransfer(e, '', brutos);
    } else {
      brutos = [...(fonte.files ?? [])].map((f) => ({ file: f, caminho: f.name }));
    }
  } else if (Array.isArray(fonte)) {
    brutos = fonte.map((x) => (x instanceof File ? { file: x, caminho: x.webkitRelativePath || x.name } : x));
  }

  const resultado = [];
  const avisosZip = [];
  const avulsos = [];

  for (const b of brutos) {
    const f = b?.file;
    if (!f) continue;
    const caminho = String(b.caminho || f.webkitRelativePath || f.name).replace(/\\/g, '/').replace(/^\/+/, '');
    const base = caminho.split('/').pop() ?? f.name;
    if (base.startsWith('._') || caminho.startsWith('__MACOSX/') || /^(thumbs\.db|desktop\.ini)$/i.test(base)) continue;

    if (/\.zip$/i.test(base)) {
      try {
        const entradasZip = await ZIP_LEITOR.listarZip(f, midiaAceitaNaTriagem);
        const prefixoZip = brutos.length > 1 ? base.replace(/\.zip$/i, '') : '';
        if (!entradasZip.length) {
          avisosZip.push(`${base}: nenhuma foto ou vídeo encontrado lá dentro.`);
          continue;
        }
        if (entradasZip.naoLidas) avisosZip.push(`${base}: ${plural(entradasZip.naoLidas, 'arquivo não pôde ser lido', 'arquivos não puderam ser lidos')} (senha ou formato).`);
        for (const ez of entradasZip) {
          const pasta = [prefixoZip, ez.pasta].filter(Boolean).join('/');
          const caminhoFinal = [pasta, ez.nome].filter(Boolean).join('/');
          const idItem = `tri-${++contadorItemTriagem}`;
          resultado.push({
            id: idItem,
            nome: ez.nome,
            caminho: caminhoFinal,
            pasta,
            ehVideo: ehVideo(ez.nome),
            tamanho: ez.tamanho,
            origemZip: base,
            // semCache: a miniatura não ocupa a memória do cache (só envio e palco guardam).
            obterArquivo: async (semCache = false) => {
              const guardado = cacheExtraidosTriagem.get(idItem);
              if (guardado) return guardado;
              const novo = await ZIP_LEITOR.extrairEntradaZip(f, ez, mimeDaMidia(ez.nome));
              if (!semCache) guardarNoCacheTriagem(idItem, novo);
              return novo;
            },
            urlPrevia: null,
            enviadoPara: [],
          });
        }
      } catch (e) {
        avisosZip.push(`${base}: ${e.message}`);
      }
    } else if (midiaAceitaNaTriagem(base)) {
      avulsos.push({
        id: `tri-${++contadorItemTriagem}`,
        nome: f.name,
        caminho,
        pasta: pastaDe(caminho),
        ehVideo: ehVideo(f.name),
        tamanho: f.size,
        origemZip: null,
        obterArquivo: async () => f,
        urlPrevia: null,
        enviadoPara: [],
      });
    }
  }

  const avulsosLimpos = normalizarCaminhosPacote(avulsos);
  const todos = [...resultado, ...avulsosLimpos].sort((a, b) => a.caminho.localeCompare(b.caminho, 'pt-BR', { numeric: true }));
  return { itens: todos, avisosZip };
}

// Captura entradas de um evento drop imediatamente (o navegador limpa o DataTransfer depois de um await).
async function capturarDropDeArquivos(evento) {
  const dt = evento.dataTransfer;
  const entradas = [...(dt?.items ?? [])].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (entradas.length) {
    const brutos = [];
    for (const ent of entradas) await lerEntradaDataTransfer(ent, '', brutos);
    return carregarItensDeFontes(brutos);
  }
  return carregarItensDeFontes([...(dt?.files ?? [])]);
}

// Liga uma zona (coluna de Postar ou faixa Sem lugar) para aceitar arquivos/ZIP/pastas vindos do PC.
function aceitarArquivosExternosNoQuadro(elemento, destinoId) {
  const ehArquivoExterno = (e) => !arrastoQuadro && e.dataTransfer?.types?.includes('Files');
  elemento.addEventListener('dragover', (e) => {
    if (!ehArquivoExterno(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    elemento.classList.add('alvo-arquivo');
  });
  elemento.addEventListener('dragleave', (e) => {
    if (elemento.contains(e.relatedTarget)) return;
    elemento.classList.remove('alvo-arquivo');
  });
  elemento.addEventListener('drop', async (e) => {
    if (!ehArquivoExterno(e)) return;
    e.preventDefault();
    e.stopPropagation();
    elemento.classList.remove('alvo-arquivo');
    avisar('Lendo arquivos…');
    const pacote = await capturarDropDeArquivos(e);
    abrirGaleriaImportacao(destinoId, pacote);
  });
}

// ---------- Operações rápidas de Sequência e Ordem na fila ----------

async function acaoSequenciaStories(acao, modeloId, chaves, mensagemOk) {
  try {
    const r = await postar('/api/stories/sequencia', { acao, modeloId, chaves });
    if (r.semana) estado.semana = r.semana;
    await atualizar(true);
    if (mensagemOk) avisar(mensagemOk);
    return true;
  } catch (e) {
    avisar(e.message);
    return false;
  }
}

// Move uma unidade (foto avulsa ou sequência inteira) para o índice de unidade desejado (0 = topo).
async function moverUnidadeNaFila(modeloId, destino, chavesUnidade, novoIndiceUnidade) {
  const unidades = unidadesDoQuadro(ordemDoDestino(modeloId, destino));
  const semEla = unidades.filter((u) => !u.some((i) => chavesUnidade.includes(chaveDe(i))));
  const movida = unidades.find((u) => u.some((i) => chavesUnidade.includes(chaveDe(i))));
  if (!movida) return;
  const alvo = Math.max(0, Math.min(novoIndiceUnidade, semEla.length));
  semEla.splice(alvo, 0, movida);
  await salvarOrdemAcervo(modeloId, destino, semEla.flat().map(chaveDe), chavesUnidade);
}

// Move várias mídias selecionadas (na ordem em que foram clicadas) para o topo da fila do destino.
async function trazerSelecionadasParaTopo(modeloId, destino, itensEscolhidos) {
  const chavesMovidas = itensEscolhidos.map(chaveDe);
  const unidadesRestantes = unidadesDoQuadro(ordemDoDestino(modeloId, destino))
    .map((u) => u.filter((i) => !chavesMovidas.includes(chaveDe(i))))
    .filter((u) => u.length);
  const novaLista = [...chavesMovidas, ...unidadesRestantes.flat().map(chaveDe)];
  await salvarOrdemAcervo(modeloId, destino, novaLista, chavesMovidas);
}

// Abre uma janelinha rápida ao clicar no número da posição (#12) para ir direto ao topo, fim ou número exato.
function escolherPosicaoNaFila(modeloId, destino, chavesUnidade, indiceAtual, totalUnidades, aoMover = null) {
  const numero = el('input', { type: 'number', className: 'campo larg-120 peso-7 t-m', min: 1, max: totalUnidades, value: String(indiceAtual + 1) });
  const irParaNumero = async (pos1) => {
    const limpo = Math.max(1, Math.min(totalUnidades, Math.round(Number(pos1) || 1)));
    $('formulario').close();
    if (limpo - 1 !== indiceAtual) {
      await moverUnidadeNaFila(modeloId, destino, chavesUnidade, limpo - 1);
      aoMover?.();
    }
  };
  numero.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); irParaNumero(numero.value); } };
  const atalhos = el('div', { className: 'chips' },
    indiceAtual > 0 ? botao('Mandar para 1º (Topo)', 'pequeno neutro', () => irParaNumero(1), { icone: 'topo' }) : null,
    indiceAtual > 0 ? botao('Subir 1', 'pequeno neutro', () => irParaNumero(indiceAtual), { icone: 'cima' }) : null,
    indiceAtual < totalUnidades - 1 ? botao('Descer 1', 'pequeno neutro', () => irParaNumero(indiceAtual + 2), { icone: 'baixo' }) : null,
    indiceAtual < totalUnidades - 1 ? botao(`Mandar para o fim (${totalUnidades}º)`, 'pequeno neutro', () => irParaNumero(totalUnidades)) : null);
  folha(`Posição em ${nomeDestino(destino)}`, [
    el('p', { className: 'suave pequeno-texto m-0', textContent: `Na posição ${indiceAtual + 1} de ${totalUnidades}. Para onde levar?` }),
    atalhos,
    campo(`Ou digite a posição (1 a ${totalUnidades})`, numero),
  ], [
    botao('Cancelar', 'neutro', () => $('formulario').close()),
    botao('Mover para posição', 'azul', () => irParaNumero(numero.value), { icone: 'check' }),
  ]);
  setTimeout(() => { numero.focus(); numero.select(); }, 30);
}

// ---------- Galeria de Escolha ("Adicionar de fora") ----------

const DESTINOS_ESPECIAIS_TRIAGEM = [
  { id: 'aba-videos', nome: 'Vídeos (Wan / Concat)', cor: 'var(--laranja)' },
  { id: 'entregaveis', nome: 'Entregáveis', cor: 'var(--ciano)' },
];

function abrirGaleriaImportacao(destinoInicial = '', pacoteInicial = null, opcoes = {}) {
  if (!estado.modelos.length) {
    avisar('Cadastre uma modelo para adicionar mídias.');
    return formularioModelo();
  }

  // Sem modelo no topo e com mais de uma cadastrada: não escolhe uma em silêncio.
  if (!opcoes.modeloFixa && !estado.modeloAtivo && estado.modelos.length > 1) return avisar('Escolha a modelo lá em cima primeiro.');

  const dialogo = $('triagem');
  const urlsCriadas = new Set();
  let fechada = false;
  let guardando = false;
  let itens = [];
  const ordemMarcadas = []; // ids na ordem exata do clique (1, 2, 3…)
  let ultimoClicadoId = null;
  let filtroTipo = 'tudo'; // 'tudo' | 'fotos' | 'videos' | 'marcadas'
  let filtroPasta = '';
  let ocultarGuardadas = false;
  let ampliadoId = null; // id do item aberto grande no palco interno
  let limiteDesenhados = POR_PAGINA_TRIAGEM; // quantos cartões a grade desenha agora
  let chaveFiltroAnterior = '';

  let modeloEscolhida = opcoes.modeloFixa || (estado.modeloAtivo ?? (estado.modelos.length === 1 ? estado.modelos[0].id : estado.modelos[0]?.id ?? ''));
  const diaFixo = opcoes.diaFixo || null;
  let destinoEscolhido = DESTINOS_APP.IDS.includes(destinoInicial) ? destinoInicial : 'stories';
  let grupoSheetEscolhido = '';
  let destinoPlanejadoVideo = 'reels';
  let colocarNoTopo = false;
  let juntarComoSequencia = false;
  let pastaViraSequencia = false; // começa desmarcado: ZIP grande não vira sequência gigante sem querer
  let converterCurto = false;
  let duracaoCurto = duracaoCurtoSalva();
  let videoComoDoc = lerLocal('videoDocumento', false) === true;
  let permitirRepetidas = false;
  let mensagemBarra = '';

  // Miniaturas pequenas (JPEG de até 360 px) feitas conforme os cartões aparecem, no máximo 2 ao mesmo tempo.
  const filaMiniatura = [];
  let extraindoAgora = 0;
  const observador = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entradas) => {
      for (const ent of entradas) {
        if (!ent.isIntersecting) continue;
        observador.unobserve(ent.target);
        const item = itens.find((x) => x.id === ent.target.dataset.triId);
        if (item) pedirMiniatura(item, ent.target);
      }
    }, { rootMargin: '320px' })
    : null;

  function blobDoCanvas(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Sem miniatura'))), 'image/jpeg', 0.8));
  }

  function desenharReduzido(canvas, fonte, larg, alt) {
    const escala = Math.min(1, MAX_MINIATURA_TRIAGEM / Math.max(larg, alt, 1));
    canvas.width = Math.max(1, Math.round(larg * escala));
    canvas.height = Math.max(1, Math.round(alt * escala));
    canvas.getContext('2d').drawImage(fonte, 0, 0, canvas.width, canvas.height);
  }

  // Foto: reduz num canvas. Vídeo: captura um quadro com um <video> temporário que some logo depois.
  async function gerarMiniaturaBlob(item) {
    const arq = await item.obterArquivo(true);
    const canvas = document.createElement('canvas');
    if (!item.ehVideo) {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(arq);
        try { desenharReduzido(canvas, bmp, bmp.width, bmp.height); } finally { bmp.close?.(); }
      } else {
        const u = URL.createObjectURL(arq);
        try {
          const img = new Image();
          img.src = u;
          await img.decode();
          desenharReduzido(canvas, img, img.naturalWidth, img.naturalHeight);
        } finally { URL.revokeObjectURL(u); }
      }
      return blobDoCanvas(canvas);
    }
    const u = URL.createObjectURL(arq);
    const v = document.createElement('video');
    try {
      v.muted = true;
      v.preload = 'metadata';
      v.playsInline = true;
      await new Promise((resolve, reject) => {
        const limite = setTimeout(() => reject(new Error('Sem prévia')), 10000);
        v.onerror = () => { clearTimeout(limite); reject(new Error('Sem prévia')); };
        v.onloadedmetadata = () => { try { v.currentTime = Math.min(0.1, (v.duration || 0.2) / 2); } catch { clearTimeout(limite); reject(new Error('Sem prévia')); } };
        v.onseeked = () => { clearTimeout(limite); resolve(); };
        v.src = u;
      });
      desenharReduzido(canvas, v, v.videoWidth, v.videoHeight);
      return await blobDoCanvas(canvas);
    } finally {
      v.onerror = v.onloadedmetadata = v.onseeked = null;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(u);
    }
  }

  async function bombearMiniaturas() {
    while (!fechada && extraindoAgora < 2 && filaMiniatura.length) {
      const { item, cartao } = filaMiniatura.shift();
      if (item.urlPrevia) { aplicarMiniaturaNoCartao(item, cartao); continue; }
      extraindoAgora++;
      try {
        const blob = await gerarMiniaturaBlob(item);
        if (fechada) break;
        const url = URL.createObjectURL(blob);
        urlsCriadas.add(url);
        item.urlPrevia = url;
        aplicarMiniaturaNoCartao(item, cartao);
      } catch {
        const caixa = cartao.querySelector('.tri-midia');
        if (caixa) trocarFilhos(caixa, el('div', { className: 'sem-capa', textContent: item.ehVideo ? 'Sem prévia' : 'Não abriu' }));
      } finally {
        extraindoAgora--;
      }
    }
  }

  // Joga fora as miniaturas dos cartões que saíram da página atual.
  function liberarMiniaturasForaDaPagina(desenhados) {
    for (const x of itens) {
      if (!x.urlPrevia || desenhados.has(x.id)) continue;
      URL.revokeObjectURL(x.urlPrevia);
      urlsCriadas.delete(x.urlPrevia);
      x.urlPrevia = null;
    }
  }

  // O vídeo de verdade só existe com o mouse em cima do cartão e some ao sair (src zerado, URL revogada).
  function ligarVideoAoPassarMouse(item, cartao, caixa) {
    let geracao = 0;
    let timer = null;
    let video = null;
    let url = null;
    const parar = () => {
      geracao++;
      clearTimeout(timer);
      if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.remove(); video = null; }
      if (url) { URL.revokeObjectURL(url); urlsCriadas.delete(url); url = null; }
    };
    cartao.onmouseenter = () => {
      parar();
      const minha = geracao;
      timer = setTimeout(async () => {
        try {
          const arq = await item.obterArquivo();
          if (fechada || minha !== geracao) return;
          url = URL.createObjectURL(arq);
          urlsCriadas.add(url);
          video = el('video', { src: url, muted: true, loop: true, playsInline: true, className: 'absoluto preenche' });
          caixa.append(video);
          video.play().catch(() => {});
        } catch {}
      }, 300);
    };
    cartao.onmouseleave = parar;
  }

  function pedirMiniatura(item, cartao) {
    if (item.urlPrevia) return aplicarMiniaturaNoCartao(item, cartao);
    if (!filaMiniatura.some((x) => x.item === item)) filaMiniatura.push({ item, cartao });
    bombearMiniaturas();
  }

  function aplicarMiniaturaNoCartao(item, cartao) {
    const caixa = cartao?.querySelector('.tri-midia');
    if (!caixa || caixa.dataset.pronta === '1') return;
    caixa.dataset.pronta = '1';
    trocarFilhos(caixa, el('img', { src: item.urlPrevia, alt: item.nome, loading: 'lazy' }));
    if (item.ehVideo) ligarVideoAoPassarMouse(item, cartao, caixa);
  }

  // Seletores ocultos para adicionar arquivos/ZIP ou pastas a qualquer momento.
  const inputArquivos = el('input', { type: 'file', accept: ACEITA_ARQUIVOS_TRIAGEM, multiple: true, hidden: true });
  const inputPasta = el('input', { type: 'file', multiple: true, hidden: true });
  inputPasta.webkitdirectory = true;

  async function absorverPacote(pacote) {
    if (!pacote) return;
    const { itens: novos, avisosZip = [] } = pacote;
    if (avisosZip.length) avisar(avisosZip.slice(0, 3).join(' '));
    if (!novos.length) {
      if (!avisosZip.length) avisar('Nenhuma foto, vídeo ou ZIP válido encontrado.');
      desenharTudo();
      return;
    }
    itens = [...itens, ...novos];
    // Se só veio vídeo e o destino era Sheets, ajusta para Reels automaticamente.
    if (SEM_POST.includes(destinoEscolhido) && novos.every((x) => x.ehVideo)) destinoEscolhido = 'reels';
    mensagemBarra = `${plural(novos.length, 'arquivo carregado', 'arquivos carregados')}. Toque nos que quer usar.`;
    desenharTudo();
  }

  inputArquivos.onchange = async () => {
    const arqs = [...inputArquivos.files];
    inputArquivos.value = '';
    if (arqs.length) await absorverPacote(await carregarItensDeFontes(arqs));
  };
  inputPasta.onchange = async () => {
    const arqs = [...inputPasta.files];
    inputPasta.value = '';
    if (arqs.length) await absorverPacote(await carregarItensDeFontes(arqs));
  };

  function pastasDisponiveis() {
    const mapa = new Map();
    for (const x of itens) {
      if (!x.pasta) continue;
      if (ocultarGuardadas && x.enviadoPara.length) continue;
      mapa.set(x.pasta, (mapa.get(x.pasta) ?? 0) + 1);
    }
    return [...mapa.entries()];
  }

  function itensFiltrados() {
    return itens.filter((x) => {
      if (ocultarGuardadas && x.enviadoPara.length && !ordemMarcadas.includes(x.id)) return false;
      if (filtroPasta && x.pasta !== filtroPasta) return false;
      if (filtroTipo === 'fotos' && x.ehVideo) return false;
      if (filtroTipo === 'videos' && !x.ehVideo) return false;
      if (filtroTipo === 'marcadas' && !ordemMarcadas.includes(x.id)) return false;
      return true;
    });
  }

  function posicaoMarcada(id) {
    const idx = ordemMarcadas.indexOf(id);
    return idx >= 0 ? idx + 1 : 0;
  }

  function alternarMarca(item, comShift = false) {
    if (guardando) return;
    const visiveis = itensFiltrados();
    if (comShift && ultimoClicadoId && ultimoClicadoId !== item.id) {
      const a = visiveis.findIndex((x) => x.id === ultimoClicadoId);
      const b = visiveis.findIndex((x) => x.id === item.id);
      if (a >= 0 && b >= 0) {
        const [ini, fim] = a < b ? [a, b] : [b, a];
        for (let k = ini; k <= fim; k++) {
          const id = visiveis[k].id;
          if (!ordemMarcadas.includes(id)) ordemMarcadas.push(id);
        }
        ultimoClicadoId = item.id;
        atualizarEstadoVisualSelecao();
        return;
      }
    }
    const idx = ordemMarcadas.indexOf(item.id);
    if (idx >= 0) ordemMarcadas.splice(idx, 1);
    else ordemMarcadas.push(item.id);
    ultimoClicadoId = item.id;
    atualizarEstadoVisualSelecao();
  }

  // Atualiza os números 1, 2, 3… e o rodapé na mesma frame, sem recriar as miniaturas já carregadas!
  let gradeAtualEl = null;
  let rodapeEl = null;
  let topoContagensEl = null;
  let palcoInternoEl = null;

  function atualizarEstadoVisualSelecao() {
    if (gradeAtualEl) {
      for (const cartao of gradeAtualEl.querySelectorAll('.tri-cartao')) {
        const id = cartao.dataset.triId;
        const pos = posicaoMarcada(id);
        cartao.classList.toggle('marcado', pos > 0);
        const bolinha = cartao.querySelector('.tri-ordem');
        if (bolinha) bolinha.textContent = pos > 0 ? String(pos) : '';
      }
    }
    desenharContagensTopo();
    desenharRodape();
    if (ampliadoId) desenharPalcoInterno();
  }

  function itensMarcadosNaOrdem() {
    const porId = new Map(itens.map((x) => [x.id, x]));
    return ordemMarcadas.map((id) => porId.get(id)).filter(Boolean);
  }

  // ---------- Envio das marcadas para o destino escolhido ----------

  async function executarEnvio() {
    const escolhidas = itensMarcadosNaOrdem();
    if (guardando || !escolhidas.length) return;
    if (!modeloEscolhida) { avisar('Escolha a modelo lá em cima primeiro.'); return; }
    if (!destinoEscolhido) { avisar('Escolha para onde mandar.'); return; }

    if (destinoEscolhido === 'aba-videos' && escolhidas.some((x) => !x.ehVideo)) {
      avisar('A aba Vídeos só recebe vídeos. Desmarque as fotos.');
      return;
    }
    if (SEM_POST.includes(destinoEscolhido) && escolhidas.some((x) => x.ehVideo)) {
      avisar('Sheets aceita só fotos (PNG, JPG ou WebP).');
      return;
    }

    let caminhoEntregavel = null;
    if (destinoEscolhido === 'entregaveis') {
      caminhoEntregavel = await escolherPastaEntregaveis(modeloEscolhida, { titulo: 'Guardar marcadas em Entregáveis' });
      if (caminhoEntregavel === null) return;
    }

    // Sequências de Stories: ou uma sequência única com todas as marcadas, ou uma por subpasta.
    const mapaSeq = new Map();
    if (destinoEscolhido === 'stories') {
      if (juntarComoSequencia && escolhidas.length >= 2) {
        const idSeq = 'seq-' + (globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 12) ?? Math.random().toString(36).slice(2, 12));
        escolhidas.forEach((x, idx) => mapaSeq.set(x.id, { sequencia: idSeq, posSeq: String(idx + 1), totalSeq: String(escolhidas.length) }));
      } else if (pastaViraSequencia) {
        const porPasta = new Map();
        for (const x of escolhidas) if (x.pasta) porPasta.set(x.pasta, [...(porPasta.get(x.pasta) ?? []), x]);
        for (const listaPasta of porPasta.values()) {
          if (listaPasta.length < 2) continue;
          const idSeq = 'seq-' + (globalThis.crypto?.randomUUID?.().replaceAll('-', '').slice(0, 12) ?? Math.random().toString(36).slice(2, 12));
          listaPasta.forEach((x, idx) => mapaSeq.set(x.id, { sequencia: idSeq, posSeq: String(idx + 1), totalSeq: String(listaPasta.length) }));
        }
      }
      // Sequência grande sai inteira no mesmo dia: confirma antes de enviar.
      const tamanhos = new Map();
      for (const s of mapaSeq.values()) tamanhos.set(s.sequencia, Number(s.totalSeq));
      const maior = Math.max(0, ...tamanhos.values());
      if (maior > 3 && !confirm(`Uma sequência de ${maior} Stories sai inteira no mesmo dia. Continuar?`)) return;
    }

    guardando = true;
    desenharRodape();
    const rotuloDestino = DESTINOS_ESPECIAIS_TRIAGEM.find((d) => d.id === destinoEscolhido)?.nome ?? nomeDestino(destinoEscolhido);
    const rotuloCurto = destinoEscolhido === 'aba-videos' ? 'Vídeos' : destinoEscolhido === 'entregaveis' ? 'Entregáveis' : nomeDestino(destinoEscolhido);

    const chavesCriadas = [];
    const puladas = [];
    const falhas = [];

    for (const [n, item] of escolhidas.entries()) {
      mensagemBarra = `Guardando ${n + 1} de ${escolhidas.length} em ${rotuloCurto}…`;
      desenharRodape();
      try {
        // Passou de 1 GB o servidor não aceita: avisa pelo nome e segue com as outras.
        if (item.tamanho > MAX_ENVIO_TRIAGEM) throw new Error('maior que 1 GB, não entra');
        const arquivo = await item.obterArquivo();
        if (destinoEscolhido === 'entregaveis') {
          const q = new URLSearchParams({ modeloId: modeloEscolhida, caminho: caminhoEntregavel ?? '', nome: arquivo.name });
          await enviarArquivo('/api/entregaveis/arquivo?' + q, arquivo);
          if (!item.enviadoPara.includes(rotuloCurto)) item.enviadoPara.push(rotuloCurto);
          chavesCriadas.push(item.id);
        } else if (destinoEscolhido === 'aba-videos') {
          const titulo = arquivo.name.replace(/\.[^.]+$/, '').slice(0, 120);
          const q = new URLSearchParams({
            nome: arquivo.name, titulo, modeloId: modeloEscolhida,
            ...(destinoPlanejadoVideo ? { formatos: destinoPlanejadoVideo } : {}),
          });
          await enviarArquivo('/api/videos?' + q, arquivo);
          if (!item.enviadoPara.includes(rotuloCurto)) item.enviadoPara.push(rotuloCurto);
          chavesCriadas.push(item.id);
        } else {
          const seq = mapaSeq.get(item.id);
          const q = new URLSearchParams({
            nome: arquivo.name,
            modeloId: modeloEscolhida,
            formatos: destinoEscolhido,
            ...(destinoEscolhido === 'sheets' && grupoSheetEscolhido ? { grupo: grupoSheetEscolhido } : {}),
            ...(DESTINOS_APP.DE_ABA.includes(destinoEscolhido) && videoComoDoc ? { documento: '1' } : {}),
            ...(destinoEscolhido === 'stories' && converterCurto && !item.ehVideo ? { videoCurto: String(duracaoCurto) } : {}),
            ...(permitirRepetidas ? { repetir: '1' } : {}),
            ...(seq ?? {}),
          });
          const c = await enviarArquivo('/api/manual?' + q, arquivo);
          if (c.repetido) {
            puladas.push(`${item.nome}${c.onde ? ` (${c.onde})` : ''}`);
            if (!item.enviadoPara.includes('Já no app')) item.enviadoPara.push('Já no app');
          } else {
            const chave = `${c.taskId}/${c.arquivos[0].nome}`;
            chavesCriadas.push(chave);
            if (!item.enviadoPara.includes(rotuloCurto)) item.enviadoPara.push(rotuloCurto);
          }
        }
      } catch (e) {
        falhas.push(`${item.nome}: ${e.message}`);
      }
    }

    if (destinoEscolhido === 'entregaveis') estado.entregaveis = semEntregaveis();
    definirModeloAtivo(modeloEscolhida, false);
    await atualizar(true);

    // Se abriu a partir de uma vaga de um dia na Semana, já prende as recém-criadas naquele dia!
    if (diaFixo && chavesCriadas.length && DESTINOS_APP.DE_ABA.includes(destinoEscolhido)) {
      for (const k of chavesCriadas) {
        const sep = k.indexOf('/');
        if (sep > 0) {
          try { await postar('/api/agenda/mover', { taskId: k.slice(0, sep), nome: k.slice(sep + 1), dia: diaFixo }); } catch {}
        }
      }
      await atualizar(true);
    }

    let falhaOrdem = '';
    // Garante a ordem exata 1, 2, 3… na fila do destino (no fim ou no topo, conforme escolhido).
    if (chavesCriadas.length && DESTINOS_APP.DE_ABA.includes(destinoEscolhido)) {
      const filaAtual = ordemDoDestino(modeloEscolhida, destinoEscolhido).map(chaveDe).filter((k) => !chavesCriadas.includes(k));
      const ordemFinal = colocarNoTopo ? [...chavesCriadas, ...filaAtual] : [...filaAtual, ...chavesCriadas];
      if (ordemFinal.length) {
        try {
          estado.semana = await postar('/api/acervo/ordem', {
            modeloId: modeloEscolhida,
            destino: destinoEscolhido,
            chaves: ordemFinal,
            preservarPresas: true,
          });
          await atualizar(true);
        } catch (e) {
          // As mídias já entraram; só a ordem 1, 2, 3… não foi guardada.
          falhaOrdem = e.message || 'erro desconhecido';
        }
      }
    }

    // Prévias: abre a tela da modelo; as mídias novas aparecem em "Esperando para entrar".
    if (chavesCriadas.length && destinoEscolhido === 'telegram') await abrirPrevias(modeloEscolhida);

    guardando = false;
    // Limpa a seleção do que acabou de ser processado (mantém selecionadas apenas as que falharam).
    const falhouNomes = new Set(falhas.map((f) => f.split(':')[0]));
    const manter = escolhidas.filter((x) => falhouNomes.has(x.nome)).map((x) => x.id);
    ordemMarcadas.splice(0, ordemMarcadas.length, ...manter);

    const resumo = [
      chavesCriadas.length ? `${plural(chavesCriadas.length, 'adicionada', 'adicionadas')} em ${rotuloDestino}` : null,
      puladas.length ? `${plural(puladas.length, 'já estava no app (pulada)', 'já estavam no app (puladas)')}` : null,
      falhas.length ? `${plural(falhas.length, 'falhou', 'falharam')}: ${falhas.slice(0, 2).join('; ')}` : null,
      falhaOrdem ? `A ordem 1, 2, 3 não foi guardada: ${falhaOrdem}` : null,
    ].filter(Boolean).join('. ');

    const faltamGarimpar = itens.some((x) => !x.enviadoPara.length);
    if (!faltamGarimpar && !falhas.length && !falhaOrdem) {
      fecharGaleria();
      if (diaFixo) irPara('semana');
      else if (destinoEscolhido === 'aba-videos') irPara('videos');
      else if (destinoEscolhido === 'sheets') { estado.grupoAberto = grupoSheetEscolhido || '-'; irPara('sheets'); }
      else if (destinoEscolhido !== 'entregaveis' && destinoEscolhido !== 'telegram') irParaAcervo();
      avisar(resumo || 'Concluído.');
      return;
    }

    mensagemBarra = resumo + (faltamGarimpar ? '. Escolha mais ou toque em Concluir.' : '');
    desenharTudo();
    if (chavesCriadas.length) avisar(resumo);
  }

  // ---------- Palco interno para olhar foto/vídeo grande sem sair da galeria ----------

  // O arquivo inteiro do palco tem URL própria, solta quando o palco muda ou fecha (o vídeo é parado e some).
  let urlPalco = null;
  let tokenPalco = 0;
  function liberarPalco() {
    tokenPalco++;
    palcoInternoEl?.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); });
    if (urlPalco) { URL.revokeObjectURL(urlPalco); urlsCriadas.delete(urlPalco); urlPalco = null; }
  }

  function desenharPalcoInterno() {
    if (!palcoInternoEl) return;
    liberarPalco();
    const meuToken = tokenPalco;
    const visiveis = itensFiltrados();
    const item = itens.find((x) => x.id === ampliadoId);
    if (!item) {
      palcoInternoEl.hidden = true;
      palcoInternoEl.replaceChildren();
      return;
    }
    palcoInternoEl.hidden = false;
    const idx = visiveis.findIndex((x) => x.id === item.id);
    const pos = posicaoMarcada(item.id);
    const caixaMidia = el('div', { className: 'tri-palco-midia' }, el('div', { className: 'sem-capa', textContent: 'Carregando…' }));
    (async () => {
      try {
        const arq = await item.obterArquivo();
        if (fechada || meuToken !== tokenPalco) return;
        urlPalco = URL.createObjectURL(arq);
        urlsCriadas.add(urlPalco);
        trocarFilhos(caixaMidia, item.ehVideo
          ? el('video', { src: urlPalco, controls: true, autoplay: true, loop: true })
          : el('img', { src: urlPalco, alt: item.nome }));
      } catch (e) {
        trocarFilhos(caixaMidia, el('div', { className: 'sem-capa', textContent: e.message }));
      }
    })();

    const irVizinho = (passo) => {
      if (idx < 0) return;
      const alvo = visiveis[idx + passo];
      if (alvo) { ampliadoId = alvo.id; desenharPalcoInterno(); }
    };

    trocarFilhos(palcoInternoEl,
      el('div', { className: 'tri-palco-topo' },
        el('strong', { textContent: item.caminho }),
        el('span', { className: 'suave pequeno-texto', textContent: `${tamanhoLegivel(item.tamanho)}${idx >= 0 ? `, ${idx + 1} de ${visiveis.length}` : ''}` }),
        el('span', { className: 'espaco cresce' }),
        botao(pos ? `Marcada (#${pos}) — tirar` : 'Marcar para adicionar', pos ? 'azul' : 'neutro', () => alternarMarca(item), pos ? { icone: 'check' } : {}),
        botao('Voltar à grade (Esc)', 'neutro pequeno', () => { ampliadoId = null; desenharPalcoInterno(); }, { icone: 'x' })),
      el('div', { className: 'tri-palco-corpo' },
        caixaMidia,
        idx > 0 ? botao('', 'redondo navegar anterior', () => irVizinho(-1), { icone: 'esquerda', title: 'Anterior (←)' }) : null,
        idx >= 0 && idx < visiveis.length - 1 ? botao('', 'redondo navegar proximo', () => irVizinho(1), { icone: 'direita', title: 'Próxima (→)' }) : null));
  }

  // ---------- Desenho da Galeria ----------

  function desenharContagensTopo() {
    if (!topoContagensEl) return;
    const base = itens.filter((x) => !(ocultarGuardadas && x.enviadoPara.length && !ordemMarcadas.includes(x.id)) && (!filtroPasta || x.pasta === filtroPasta));
    const nFotos = base.filter((x) => !x.ehVideo).length;
    const nVideos = base.filter((x) => x.ehVideo).length;
    const jaGuardadas = itens.filter((x) => x.enviadoPara.length).length;
    const visiveis = itensFiltrados();
    const todasVisiveisMarcadas = visiveis.length > 0 && visiveis.every((x) => ordemMarcadas.includes(x.id));

    trocarFilhos(topoContagensEl,
      segmentado([
        ['tudo', `Tudo · ${base.length}`],
        ['fotos', `Fotos · ${nFotos}`],
        ['videos', `Vídeos · ${nVideos}`],
        ['marcadas', `Marcadas · ${ordemMarcadas.length}`],
      ], filtroTipo, (v) => { filtroTipo = v; desenharTudo(); }),
      jaGuardadas ? el('label', { className: 'linha-form pequeno-texto suave gap-2 clicavel' },
        Object.assign(el('input', { type: 'checkbox', checked: ocultarGuardadas }), {
          onchange: (e) => { ocultarGuardadas = e.target.checked; desenharTudo(); },
        }), `Ocultar já guardadas (${jaGuardadas})`) : null,
      el('span', { className: 'espaco cresce' }),
      visiveis.length ? botao(todasVisiveisMarcadas ? 'Desmarcar visíveis' : `Marcar visíveis (${visiveis.length})`, 'pequeno neutro', () => {
        if (todasVisiveisMarcadas) {
          const tirar = new Set(visiveis.map((x) => x.id));
          const restam = ordemMarcadas.filter((id) => !tirar.has(id));
          ordemMarcadas.splice(0, ordemMarcadas.length, ...restam);
        } else {
          for (const x of visiveis) if (!ordemMarcadas.includes(x.id)) ordemMarcadas.push(x.id);
        }
        atualizarEstadoVisualSelecao();
      }) : null,
      ordemMarcadas.length ? botao('Limpar seleção', 'pequeno neutro', () => {
        ordemMarcadas.length = 0;
        atualizarEstadoVisualSelecao();
      }) : null);
  }

  function desenharRodape() {
    if (!rodapeEl) return;
    const marcadas = itensMarcadosNaOrdem();
    const n = marcadas.length;
    const temVideoMarcado = marcadas.some((x) => x.ehVideo);
    const temFotoMarcada = marcadas.some((x) => !x.ehVideo);
    const temPastasMarcadas = new Set(marcadas.map((x) => x.pasta).filter(Boolean)).size > 0;
    const todosDestinos = [...DESTINOS, SHEETS, ...DESTINOS_ESPECIAIS_TRIAGEM];

    const chipsDestino = el('div', { className: 'chips' }, ...todosDestinos.map((d) => {
      const b = el('button', { type: 'button', className: 'chip', style: `--cor:${d.cor}` },
        el('span', { className: 'ponto', style: `background:${d.cor}` }), d.nome);
      b.setAttribute('aria-pressed', destinoEscolhido === d.id);
      b.disabled = guardando;
      b.onclick = () => { destinoEscolhido = d.id; desenharRodape(); };
      return b;
    }));

    const opcoesExtras = [];
    if (DESTINOS_APP.DE_ABA.includes(destinoEscolhido)) {
      opcoesExtras.push(segmentado([[false, 'No fim da fila'], [true, 'No topo (sair 1º)']], colocarNoTopo, (v) => { colocarNoTopo = v; desenharRodape(); }));
    }
    if (destinoEscolhido === 'stories') {
      if (n >= 2) {
        const chkUnica = el('input', { type: 'checkbox', checked: juntarComoSequencia, disabled: guardando });
        chkUnica.onchange = () => { juntarComoSequencia = chkUnica.checked; desenharRodape(); };
        opcoesExtras.push(el('label', { className: 'tri-opcao', title: 'As marcadas saem juntas no mesmo dia.' }, chkUnica, 'Juntar numa sequência'));
      }
      if (temPastasMarcadas && !juntarComoSequencia) {
        const chkPasta = el('input', { type: 'checkbox', checked: pastaViraSequencia, disabled: guardando });
        chkPasta.onchange = () => { pastaViraSequencia = chkPasta.checked; };
        opcoesExtras.push(el('label', { className: 'tri-opcao' }, chkPasta, 'Cada pasta = 1 sequência'));
      }
      if (temFotoMarcada || !n) {
        const chkCurto = el('input', { type: 'checkbox', checked: converterCurto, disabled: guardando });
        chkCurto.onchange = () => { converterCurto = chkCurto.checked; desenharRodape(); };
        const selDur = converterCurto ? el('select', { className: 'tri-select-curto', disabled: guardando },
          ...DURACOES_CURTO.map(([v, rot]) => el('option', { value: String(v), textContent: rot }))) : null;
        if (selDur) {
          selDur.value = String(duracaoCurto);
          selDur.onchange = () => { duracaoCurto = Number(selDur.value); gravarLocal('duracaoCurto', duracaoCurto); };
        }
        opcoesExtras.push(el('label', { className: 'tri-opcao' }, chkCurto, 'Fotos → vídeo curto'), selDur);
      }
    }
    if (DESTINOS_APP.DE_ABA.includes(destinoEscolhido) && (temVideoMarcado || converterCurto)) {
      opcoesExtras.push(segmentado([[false, 'Vídeo: Mídia'], [true, 'Vídeo: Documento']], videoComoDoc, (v) => {
        videoComoDoc = v;
        gravarLocal('videoDocumento', v);
        desenharRodape();
      }));
    }
    if (destinoEscolhido === 'aba-videos') {
      const selDest = el('select', { className: 'tri-select-curto', disabled: guardando },
        ...DESTINOS.filter((d) => d.id !== 'telegram').map((d) => el('option', { value: d.id, textContent: `Postar depois em: ${d.nome}` })));
      selDest.value = destinoPlanejadoVideo;
      selDest.onchange = () => { destinoPlanejadoVideo = selDest.value; };
      opcoesExtras.push(selDest);
    }
    if (destinoEscolhido === 'sheets') {
      const selGrupo = el('select', { className: 'tri-select-curto', disabled: guardando },
        el('option', { value: '', textContent: 'Grupo: Sem grupo' }),
        ...(estado.gruposSheets ?? []).filter((g) => !g.modeloId || g.modeloId === modeloEscolhida).map((g) => el('option', { value: g.id, textContent: `Grupo: ${g.nome}` })));
      selGrupo.value = grupoSheetEscolhido;
      selGrupo.onchange = () => { grupoSheetEscolhido = selGrupo.value; };
      opcoesExtras.push(selGrupo);
    }
    if (destinoEscolhido !== 'entregaveis' && destinoEscolhido !== 'aba-videos') {
      const chkRep = el('input', { type: 'checkbox', checked: permitirRepetidas, disabled: guardando });
      chkRep.onchange = () => { permitirRepetidas = chkRep.checked; };
      opcoesExtras.push(el('label', { className: 'tri-opcao suave' }, chkRep, 'Aceitar repetidas'));
    }

    const rotuloAlvo = destinoEscolhido === 'aba-videos' ? 'Vídeos'
      : destinoEscolhido === 'entregaveis' ? 'Entregáveis…'
        : nomeDestino(destinoEscolhido);
    const textoBotao = guardando ? 'Guardando…'
      : !n ? 'Clique nas mídias para marcar'
        : destinoEscolhido === 'entregaveis' ? `Escolher pasta e guardar ${n}`
          : `Adicionar ${n} em ${rotuloAlvo}`;

    const jaGuardouAlguma = itens.some((x) => x.enviadoPara.length);
    trocarFilhos(rodapeEl,
      el('div', { className: 'linha-form gap-2' },
        el('span', { className: 'pequeno-texto suave', textContent: 'Mandar para:' }),
        chipsDestino),
      el('div', { className: 'linha-form gap-3 entre' },
        el('div', { className: 'linha-form gap-2 cresce' },
          ...opcoesExtras,
          mensagemBarra ? el('span', { className: 'pequeno-texto suave', textContent: mensagemBarra }) : null),
        el('div', { className: 'linha-form gap-2' },
          botao(jaGuardouAlguma ? 'Concluir' : 'Fechar', 'neutro', fecharGaleria, { disabled: guardando }),
          botao(textoBotao, 'azul grande', executarEnvio, { icone: 'check', disabled: guardando || !n }))));
  }

  function desenharTudo() {
    if (fechada) return;
    const seletorModelo = el('select', { className: 'campo larg-auto minw-160 p-2-3', disabled: guardando },
      ...estado.modelos.map((m) => el('option', { value: m.id, textContent: `Modelo: ${m.nome}` })));
    seletorModelo.value = modeloEscolhida;
    seletorModelo.onchange = () => { modeloEscolhida = seletorModelo.value; desenharRodape(); };

    const topoCabeca = el('div', { className: 'tri-topo' },
      el('div', { className: 'linha-form gap-3 larg-100p' },
        el('h2', { textContent: itens.length ? `Escolher mídias · ${itens.length}` : 'Adicionar de fora', className: 'm-0' }),
        seletorModelo,
        diaFixo ? el('span', { className: 'etiqueta rodando' }, icone('pino', 12), ` Para ${diaCurto(diaFixo)}`) : null,
        el('span', { className: 'espaco cresce' }),
        itens.length ? botao('Arquivos ou ZIP', 'pequeno neutro', () => inputArquivos.click(), { icone: 'mais', disabled: guardando }) : null,
        itens.length ? botao('Pasta', 'pequeno neutro', () => inputPasta.click(), { icone: 'pasta', disabled: guardando }) : null,
        botao('', 'redondo neutro', fecharGaleria, { icone: 'x', title: 'Fechar (Esc)', disabled: guardando })));

    if (!itens.length) {
      const zona = el('div', { className: 'tri-vazio-soltar' },
        icone('baixar', 38, 1.6),
        el('strong', { className: 't-l', textContent: 'Solte um .ZIP, pasta ou fotos e vídeos' }),
        el('span', { className: 'suave', textContent: 'Clique nas melhores na ordem 1, 2, 3 antes de guardar.' }),
        el('div', { className: 'linha-form mt-2 centro' },
          botao('Arquivos ou .ZIP', 'azul grande', () => inputArquivos.click(), { icone: 'mais' }),
          botao('Pasta', 'neutro grande', () => inputPasta.click(), { icone: 'pasta' })));
      trocarFilhos(dialogo, topoCabeca, el('div', { className: 'tri-corpo-vazio' }, zona));
      return;
    }

    topoContagensEl = el('div', { className: 'linha-form gap-3 larg-100p' });
    topoCabeca.append(topoContagensEl);

    const pastas = pastasDisponiveis();
    if (filtroPasta && !pastas.some(([p]) => p === filtroPasta)) filtroPasta = '';
    if (pastas.length) {
      const barraPastas = el('div', { className: 'chips larg-100p' },
        (() => {
          const b = el('button', { type: 'button', className: 'chip pequeno-texto', textContent: 'Todas as pastas' });
          b.setAttribute('aria-pressed', filtroPasta === '');
          b.onclick = () => { filtroPasta = ''; desenharTudo(); };
          return b;
        })(),
        ...pastas.map(([p, qtd]) => {
          const b = el('button', { type: 'button', className: 'chip pequeno-texto' }, icone('pasta', 13), `${p} · ${qtd}`);
          b.setAttribute('aria-pressed', filtroPasta === p);
          b.onclick = () => { filtroPasta = filtroPasta === p ? '' : p; desenharTudo(); };
          return b;
        }),
        filtroPasta ? botao(`Marcar pasta "${filtroPasta}" na ordem`, 'pequeno azul', () => {
          for (const x of itensFiltrados()) if (!ordemMarcadas.includes(x.id)) ordemMarcadas.push(x.id);
          atualizarEstadoVisualSelecao();
        }) : null);
      topoCabeca.append(barraPastas);
    }

    const visiveis = itensFiltrados();
    // Muda o filtro: volta para a primeira página de cartões.
    const chaveFiltro = `${filtroTipo}|${filtroPasta}|${ocultarGuardadas}`;
    if (chaveFiltro !== chaveFiltroAnterior) { chaveFiltroAnterior = chaveFiltro; limiteDesenhados = POR_PAGINA_TRIAGEM; }
    const criarCartao = (item) => {
      const pos = posicaoMarcada(item.id);
      const midiaBox = el('div', { className: 'tri-midia' }, el('div', { className: 'sem-capa', textContent: item.ehVideo ? '▶ Vídeo' : '…' }));
      const bolinha = el('span', { className: 'tri-ordem', textContent: pos > 0 ? String(pos) : '' });
      const lupa = el('button', { type: 'button', className: 'tri-lupa', title: 'Ver grande / tocar vídeo' }, icone(item.ehVideo ? 'play' : 'olho', 14, 2));
      lupa.onclick = (e) => { e.stopPropagation(); ampliadoId = item.id; desenharPalcoInterno(); };

      const etiquetas = el('div', { className: 'tri-selos' },
        item.ehVideo ? el('span', { className: 'selo-vidro' }, icone('play', 10, 2.4), tamanhoLegivel(item.tamanho)) : null,
        item.pasta && !filtroPasta ? el('span', { className: 'selo-vidro', textContent: item.pasta }) : null,
        ...item.enviadoPara.map((dest) => el('span', { className: 'selo-vidro tri-selo-guardado' }, icone('check', 12, 2.5), ` ${dest}`)));

      const cartao = el('div', { className: `tri-cartao${pos > 0 ? ' marcado' : ''}${item.enviadoPara.length ? ' ja-guardado' : ''}` },
        midiaBox, bolinha, lupa, etiquetas,
        el('div', { className: 'tri-nome', title: item.caminho, textContent: item.nome }));
      cartao.dataset.triId = item.id;
      cartao.onclick = (e) => alternarMarca(item, e.shiftKey);
      cartao.ondblclick = (e) => { e.stopPropagation(); ampliadoId = item.id; desenharPalcoInterno(); };

      if (item.urlPrevia) aplicarMiniaturaNoCartao(item, cartao);
      else if (observador) observador.observe(cartao);
      else pedirMiniatura(item, cartao);
      return cartao;
    };

    const desenhados = visiveis.slice(0, limiteDesenhados);
    liberarMiniaturasForaDaPagina(new Set(desenhados.map((x) => x.id)));
    gradeAtualEl = el('div', { className: 'tri-grade' }, ...desenhados.map(criarCartao));
    const gradeDestaVez = gradeAtualEl;
    // Botão que desenha mais cartões sem refazer a grade (a rolagem fica onde está).
    const botaoMais = el('div', { className: 'linha-form centro p-3-0' });
    const atualizarBotaoMais = () => {
      const faltam = visiveis.length - limiteDesenhados;
      if (faltam <= 0) botaoMais.replaceChildren();
      else {
        trocarFilhos(botaoMais, botao(`Mostrar mais ${Math.min(POR_PAGINA_TRIAGEM, faltam)} (faltam ${faltam})`, 'neutro', () => {
          const novos = visiveis.slice(limiteDesenhados, limiteDesenhados + POR_PAGINA_TRIAGEM);
          limiteDesenhados += POR_PAGINA_TRIAGEM;
          if (gradeAtualEl === gradeDestaVez) gradeDestaVez.append(...novos.map(criarCartao));
          atualizarBotaoMais();
        }));
      }
    };
    atualizarBotaoMais();

    const corpo = el('div', { className: 'tri-corpo' },
      visiveis.length ? gradeAtualEl : el('div', { className: 'vazio' }, el('strong', { textContent: 'Nada neste filtro' }), el('span', { textContent: 'Troque o filtro acima ou adicione mais arquivos.' })),
      visiveis.length ? botaoMais : null);

    rodapeEl = el('div', { className: 'tri-rodape' });
    palcoInternoEl = el('div', { className: 'tri-palco', hidden: true });

    trocarFilhos(dialogo, topoCabeca, corpo, rodapeEl, palcoInternoEl);
    desenharContagensTopo();
    desenharRodape();
    if (ampliadoId) desenharPalcoInterno();
  }

  // Soltar mais arquivos/ZIP a qualquer hora dentro da janela.
  dialogo.ondragover = (e) => {
    if (guardando || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dialogo.classList.add('arrastando-arquivo');
  };
  dialogo.ondragleave = (e) => {
    if (dialogo.contains(e.relatedTarget)) return;
    dialogo.classList.remove('arrastando-arquivo');
  };
  dialogo.ondrop = async (e) => {
    if (guardando || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dialogo.classList.remove('arrastando-arquivo');
    mensagemBarra = 'Lendo arquivos soltos…';
    if (rodapeEl) desenharRodape();
    await absorverPacote(await capturarDropDeArquivos(e));
  };

  // Teclado no palco interno (← → navegam, Espaço/A marcam, Esc fecha só o palco interno sem fechar a galeria).
  const aoTeclar = (e) => {
    if (!dialogo.open || $('formulario').open) return;
    if (ampliadoId) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ampliadoId = null; desenharPalcoInterno(); return; }
      const visiveis = itensFiltrados();
      const idx = visiveis.findIndex((x) => x.id === ampliadoId);
      if (e.key === 'ArrowRight' && idx >= 0 && idx < visiveis.length - 1) { e.preventDefault(); ampliadoId = visiveis[idx + 1].id; desenharPalcoInterno(); }
      else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); ampliadoId = visiveis[idx - 1].id; desenharPalcoInterno(); }
      else if (e.key === ' ' || e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const atual = itens.find((x) => x.id === ampliadoId);
        if (atual) alternarMarca(atual);
      }
      return;
    }
    if (e.key === 'Escape' && guardando) e.preventDefault();
  };
  const aoCancelar = (e) => {
    if (guardando) { e.preventDefault(); return; }
    if (ampliadoId) { e.preventDefault(); ampliadoId = null; desenharPalcoInterno(); }
  };

  function limparRecursos() {
    if (fechada) return;
    fechada = true;
    observador?.disconnect();
    filaMiniatura.length = 0;
    liberarPalco();
    cacheExtraidosTriagem.clear();
    for (const u of urlsCriadas) URL.revokeObjectURL(u);
    urlsCriadas.clear();
    dialogo.ondragover = dialogo.ondragleave = dialogo.ondrop = null;
    document.removeEventListener('keydown', aoTeclar, true);
    dialogo.removeEventListener('cancel', aoCancelar);
    desenhar();
  }

  function fecharGaleria() {
    if (guardando) return;
    if (dialogo.open) dialogo.close();
    limparRecursos();
  }

  document.addEventListener('keydown', aoTeclar, true);
  dialogo.addEventListener('cancel', aoCancelar);
  // 'close' chega atrasado: se o diálogo já foi reaberto (outra galeria), ignora e espera o fechamento de verdade.
  const aoFecharGaleria = () => {
    if (dialogo.open) return;
    dialogo.removeEventListener('close', aoFecharGaleria);
    limparRecursos();
  };
  dialogo.addEventListener('close', aoFecharGaleria);

  desenharTudo();
  if (!dialogo.open) dialogo.showModal();
  if (pacoteInicial) absorverPacote(pacoteInicial);
}

// ---------- Mesa de Organizar por Dias (Stories e outros destinos lado a lado) ----------

function abrirOrganizadorDestino(modeloId, destino = 'stories') {
  const dialogo = $('triagem');
  const selecionadasMesa = []; // chaves clicadas na ordem (1, 2, 3…)
  let arrastandoMesa = null; // { chaves }

  function fecharMesa() {
    if (dialogo.open) dialogo.close();
    desenhar();
  }

  function alternarSelecaoMesa(chave) {
    const idx = selecionadasMesa.indexOf(chave);
    if (idx >= 0) selecionadasMesa.splice(idx, 1);
    else selecionadasMesa.push(chave);
    desenharMesa();
  }

  function desenharMesa() {
    if (!dialogo.open && arrastandoMesa === 'fechado') return;
    const dona = modelo(modeloId);
    const f = formato(destino);
    const prontas = estado.itens.filter((i) => i.c.modeloId === modeloId && i.etapa === 'pronta' && i.status === 'salvo' && destinoPrincipal(i) === destino && !naAbaDoGrupo(i));
    const { lista: ordenada, dias } = ordenarFilaAcervo(prontas, modeloId, destino);
    const unidades = unidadesDoQuadro(ordenada);
    const totalUnidades = unidades.length;

    // Agrupa as unidades por dia do calendário (Hoje, Amanhã, …) + coluna "Próximos na fila".
    const linhaPlano = estado.semana?.modelos.find((m) => m.modeloId === modeloId)?.destinos.find((d) => d.destino === destino);
    const diasCalendario = estado.semana?.dias ?? [];
    const colunasDia = [];
    const usadas = new Set();

    if (linhaPlano) {
      // Mostra os próximos 7 dias (e qualquer dia entre 8 e 14 que já tenha mídia encaixada).
      linhaPlano.colunas.forEach((col, idxDia) => {
        const unidadesDoDia = unidades.filter((u) => !usadas.has(u) && u.some((item) => dias.get(chaveDe(item)) === col.dia));
        if (idxDia >= 7 && !unidadesDoDia.length) return;
        unidadesDoDia.forEach((u) => usadas.add(u));
        const infoDia = diasCalendario[idxDia] ?? { dia: col.dia, rotulo: col.dia };
        const tituloDia = idxDia === 0 ? `Hoje · ${infoDia.rotulo}` : idxDia === 1 ? `Amanhã · ${infoDia.rotulo}` : infoDia.rotulo;
        const ocupadas = col.postadas.length + col.itens.length;
        colunasDia.push({
          chaveColuna: col.dia,
          titulo: tituloDia,
          subtitulo: `${ocupadas}/${col.capacidade}${col.vagas ? ` · falta ${col.vagas}` : ' · completo'}`,
          completo: col.capacidade > 0 && col.vagas === 0,
          unidades: unidadesDoDia,
        });
      });
    }

    const restantes = unidades.filter((u) => !usadas.has(u));
    if (restantes.length || !colunasDia.length) {
      colunasDia.push({
        chaveColuna: 'fila-seguinte',
        titulo: linhaPlano ? 'Próximos na fila' : 'Fila de postagem',
        subtitulo: linhaPlano ? `${plural(restantes.flat().length, 'mídia aguardando', 'mídias aguardando')} vaga` : 'Monte a rotina na Semana para ver os dias',
        completo: false,
        unidades: restantes,
      });
    }

    // Índice global (0..totalUnidades-1) de cada unidade, para saber exatamente onde soltar ao arrastar entre colunas!
    const indiceGlobalDaUnidade = new Map(unidades.map((u, idx) => [u, idx]));

    const elColunas = colunasDia.map((col, idxCol) => {
      const corpoCol = el('div', { className: 'mesa-coluna-lista' });

      for (const u of col.unidades) {
        const idxGlobal = indiceGlobalDaUnidade.get(u) ?? 0;
        const chavesU = u.map(chaveDe);
        const cartoesMembro = u.map((item, idxMembro) => {
          const k = chaveDe(item);
          const posSel = selecionadasMesa.indexOf(k) + 1;
          const posGlobal = ordenada.indexOf(item) + 1;
          const img = ehVideo(item.nome)
            ? el('video', { src: urlDe(item) + '#t=0.1', muted: true, playsInline: true, preload: 'metadata' })
            : miniatura(item);
          const selBtn = el('button', { type: 'button', className: `mesa-marcar${posSel ? ' ativo' : ''}`, title: 'Selecionar (na ordem 1, 2, 3…)' },
            posSel ? String(posSel) : icone('check', 12, 2.5));
          selBtn.onclick = (e) => { e.stopPropagation(); alternarSelecaoMesa(k); };

          const botoesInternosSeq = u.length > 1 ? el('div', { className: 'linha-form gap-1' },
            idxMembro > 0 ? botao('', 'pequeno neutro mesa-mini-btn', (e) => {
              e?.stopPropagation?.();
              const nova = [...chavesU];
              [nova[idxMembro - 1], nova[idxMembro]] = [nova[idxMembro], nova[idxMembro - 1]];
              acaoSequenciaStories('ordenar', modeloId, nova).then(desenharMesa);
            }, { icone: 'cima', title: 'Subir dentro da sequência' }) : null,
            idxMembro < u.length - 1 ? botao('', 'pequeno neutro mesa-mini-btn', (e) => {
              e?.stopPropagation?.();
              const nova = [...chavesU];
              [nova[idxMembro], nova[idxMembro + 1]] = [nova[idxMembro + 1], nova[idxMembro]];
              acaoSequenciaStories('ordenar', modeloId, nova).then(desenharMesa);
            }, { icone: 'baixo', title: 'Descer dentro da sequência' }) : null) : null;

          const card = el('div', { className: `mesa-item${posSel ? ' marcado' : ''}` },
            el('div', { className: 'mesa-thumb', onclick: () => abrir(item) },
              img, selBtn,
              ehVideo(item.nome) ? el('span', { className: 'mesa-badge-video' }, icone('play', 10, 2.4)) : null),
            el('div', { className: 'mesa-item-info' },
              el('button', {
                type: 'button', className: 'ordem-pilula', title: 'Clique para escolher a posição na fila',
                textContent: `#${posGlobal}`,
                onclick: () => escolherPosicaoNaFila(modeloId, destino, chavesU, idxGlobal, totalUnidades, desenharMesa),
              }),
              u.length > 1 ? el('span', { className: 'suave pequeno-texto', textContent: `Seq. ${idxMembro + 1}/${u.length}` }) : null,
              item.telegram?.grupo === 'estoque' ? el('span', { className: 'suave pequeno-texto', textContent: 'No Telegram' }) : null,
              el('span', { className: 'espaco cresce' }),
              botoesInternosSeq,
              u.length === 1 && idxGlobal > 0 ? botao('', 'pequeno neutro mesa-mini-btn', () => moverUnidadeNaFila(modeloId, destino, chavesU, 0).then(desenharMesa), { icone: 'topo', title: 'Mandar para 1º da fila' }) : null,
              u.length === 1 && idxGlobal > 0 ? botao('', 'pequeno neutro mesa-mini-btn', () => moverUnidadeNaFila(modeloId, destino, chavesU, idxGlobal - 1).then(desenharMesa), { icone: 'esquerda', title: 'Subir 1 posição' }) : null,
              u.length === 1 && idxGlobal < totalUnidades - 1 ? botao('', 'pequeno neutro mesa-mini-btn', () => moverUnidadeNaFila(modeloId, destino, chavesU, idxGlobal + 1).then(desenharMesa), { icone: 'direita', title: 'Descer 1 posição' }) : null));
          return card;
        });

        const caixaUnidade = u.length > 1
          ? el('div', { className: 'mesa-seq mesa-ord' },
            el('div', { className: 'linha-form gap-2 entre' },
              el('strong', { className: 'pequeno-texto', textContent: `Sequência · ${u.length} juntas` }),
              el('div', { className: 'linha-form gap-1' },
                idxGlobal > 0 ? botao('', 'pequeno neutro mesa-mini-btn', () => moverUnidadeNaFila(modeloId, destino, chavesU, 0).then(desenharMesa), { icone: 'topo', title: 'Mandar sequência para 1º' }) : null,
                botao('Separar', 'pequeno neutro mesa-mini-btn', () => acaoSequenciaStories('separar', modeloId, chavesU, 'Sequência separada.').then(desenharMesa)))),
            ...cartoesMembro)
          : Object.assign(cartoesMembro[0], { className: cartoesMembro[0].className + ' mesa-ord' });

        caixaUnidade.dataset.indiceGlobal = String(idxGlobal);
        caixaUnidade.draggable = true;
        caixaUnidade.ondragstart = (e) => {
          arrastandoMesa = { chaves: chavesU, deIndice: idxGlobal };
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', chavesU.join('\n'));
          caixaUnidade.classList.add('arrastando');
        };
        caixaUnidade.ondragend = () => {
          arrastandoMesa = null;
          caixaUnidade.classList.remove('arrastando');
          dialogo.querySelectorAll('.alvo, .solta-antes, .solta-depois').forEach((x) => x.classList.remove('alvo', 'solta-antes', 'solta-depois'));
        };
        corpoCol.append(caixaUnidade);
      }

      if (!col.unidades.length) {
        corpoCol.append(el('div', { className: 'suave pequeno-texto p-4-2 texto-centro', textContent: 'Arraste mídias para cá' }));
      }

      const caixaCol = el('section', { className: 'cartao mesa-coluna' },
        el('div', { className: 'mesa-coluna-topo' },
          el('strong', { textContent: col.titulo }),
          el('span', { className: `etiqueta ${col.completo ? 'feito' : ''}`, textContent: col.subtitulo })),
        corpoCol);

      // Cálculo do índice global ao soltar nesta coluna da mesa.
      const calcularAlvoNaColuna = (clientY) => {
        const ords = [...corpoCol.querySelectorAll(':scope > .mesa-ord:not(.arrastando)')];
        const quantosAcima = ords.filter((x) => { const r = x.getBoundingClientRect(); return clientY > r.top + r.height / 2; }).length;
        if (ords.length) {
          if (quantosAcima < ords.length) return { ords, posVisual: quantosAcima, indiceAlvo: Number(ords[quantosAcima].dataset.indiceGlobal) };
          return { ords, posVisual: quantosAcima, indiceAlvo: Number(ords.at(-1).dataset.indiceGlobal) + 1 };
        }
        // Coluna vazia: entra logo depois da última unidade das colunas anteriores!
        let ultimoAntes = -1;
        for (let c = 0; c < idxCol; c++) {
          for (const uAnt of colunasDia[c].unidades) ultimoAntes = Math.max(ultimoAntes, indiceGlobalDaUnidade.get(uAnt) ?? -1);
        }
        return { ords: [], posVisual: 0, indiceAlvo: ultimoAntes + 1 };
      };

      caixaCol.ondragover = (e) => {
        if (!arrastandoMesa) return;
        e.preventDefault();
        caixaCol.classList.add('alvo');
        corpoCol.querySelectorAll('.solta-antes, .solta-depois').forEach((x) => x.classList.remove('solta-antes', 'solta-depois'));
        const { ords, posVisual } = calcularAlvoNaColuna(e.clientY);
        if (posVisual < ords.length) ords[posVisual].classList.add('solta-antes');
        else ords.at(-1)?.classList.add('solta-depois');
      };
      caixaCol.ondragleave = (e) => {
        if (caixaCol.contains(e.relatedTarget)) return;
        caixaCol.classList.remove('alvo');
        corpoCol.querySelectorAll('.solta-antes, .solta-depois').forEach((x) => x.classList.remove('solta-antes', 'solta-depois'));
      };
      caixaCol.ondrop = async (e) => {
        if (!arrastandoMesa) return;
        e.preventDefault();
        const { chaves, deIndice } = arrastandoMesa;
        arrastandoMesa = null;
        const { indiceAlvo } = calcularAlvoNaColuna(e.clientY);
        caixaCol.classList.remove('alvo');
        const ajuste = indiceAlvo > deIndice ? indiceAlvo - 1 : indiceAlvo;
        await moverUnidadeNaFila(modeloId, destino, chaves, Math.max(0, ajuste));
        desenharMesa();
      };

      return caixaCol;
    });

    // Barra de ações para os itens marcados dentro da própria Mesa!
    const itensSel = selecionadasMesa.map(itemPorChave).filter(Boolean);
    const barraSelMesa = itensSel.length ? el('div', { className: 'tri-rodape' },
      el('div', { className: 'linha-form gap-2 entre' },
        el('strong', { textContent: `${plural(itensSel.length, 'marcada', 'marcadas')} na ordem 1→${itensSel.length}` }),
        el('div', { className: 'linha-form gap-2' },
          botao('Trazer para o topo (1º)', 'azul pequeno', async () => {
            await trazerSelecionadasParaTopo(modeloId, destino, itensSel);
            selecionadasMesa.length = 0;
            desenharMesa();
          }, { icone: 'topo' }),
          destino === 'stories' && itensSel.length >= 2 ? botao('Juntar em sequência', 'pequeno neutro', async () => {
            if (await acaoSequenciaStories('juntar', modeloId, selecionadasMesa, `Sequência criada com ${itensSel.length} mídias.`)) {
              selecionadasMesa.length = 0;
              desenharMesa();
            }
          }) : null,
          destino === 'stories' && itensSel.some((i) => i.sequencia) ? botao('Separar sequência', 'pequeno neutro', async () => {
            if (await acaoSequenciaStories('separar', modeloId, selecionadasMesa, 'Sequência separada.')) {
              selecionadasMesa.length = 0;
              desenharMesa();
            }
          }) : null,
          botao('Excluir marcadas', 'pequeno perigo', async () => {
            if (!confirm(`Excluir ${plural(itensSel.length, 'mídia', 'mídias')}?`)) return;
            const feitas = [];
            try {
              for (const i of itensSel) { await mudarDireto(i, { etapa: 'reprovada' }); feitas.push(i); }
              avisar('Excluídas.');
            } catch (e) {
              avisarErro(e.message);
            } finally {
              // Tira da seleção só o que já foi; o que falhou continua marcado.
              for (const i of feitas) { const k = selecionadasMesa.findIndex((chave) => itemPorChave(chave) === i); if (k >= 0) selecionadasMesa.splice(k, 1); }
              await atualizar(true);
              desenharMesa();
            }
          }, { icone: 'lixo' }),
          botao('Limpar seleção', 'pequeno neutro', () => { selecionadasMesa.length = 0; desenharMesa(); })))) : null;

    const topo = el('div', { className: 'tri-topo' },
      el('div', { className: 'linha-form gap-3 larg-100p' },
        el('span', { className: 'ponto', style: `background:${f?.cor}` }),
        el('h2', { textContent: `Organizar ${f?.nome ?? destino} · ${dona?.nome ?? ''}`, className: 'm-0' }),
        el('span', { className: 'suave pequeno-texto', textContent: 'Arraste entre os dias ou clique em #posição.' }),
        el('span', { className: 'espaco cresce' }),
        botao('Adicionar / ZIP', 'azul pequeno', () => {
          dialogo.close();
          abrirGaleriaImportacao(destino);
        }, { icone: 'mais' }),
        botao('Concluir', 'neutro', fecharMesa, { icone: 'check' })));

    trocarFilhos(dialogo, topo, el('div', { className: 'mesa-corpo' }, ...elColunas), barraSelMesa);
  }

  desenharMesa();
  if (!dialogo.open) dialogo.showModal();
}

// ---------- Repostar (Postadas → nova cópia pronta, mantendo histórico em Postadas) ----------

async function repostarItem(item, destinoRapido = null) {
  const carrossel = item.carrosselId ? carrosselDaFoto(item) : null;
  if (destinoRapido) {
    try {
      const r = await postar('/api/repostar', { taskId: item.c.taskId, nome: item.nome, destino: destinoRapido });
      await atualizar(true);
      avisar(r.reativado
        ? 'Carrossel voltou inteiro para a fila do Feed!'
        : `Pronta para repostar em ${nomeDestino(destinoRapido)}! A original continua em Postadas.`);
    } catch (e) { avisar(e.message); }
    return;
  }

  let dest = carrossel ? 'feed' : (destinoPrincipal(item) || 'stories');
  const opcoesDestino = carrossel ? DESTINOS.filter((d) => d.id === 'feed') : DESTINOS;
  const diasDisponiveis = (estado.semana?.dias ?? []).slice(0, 14);
  const selDia = el('select', { className: 'campo' },
    el('option', { value: '', textContent: 'Automático (entrar na fila do destino)' }),
    ...diasDisponiveis.map((d, idx) => el('option', { value: d.dia, textContent: `${idx === 0 ? 'Hoje · ' : idx === 1 ? 'Amanhã · ' : ''}${d.rotulo}` })));

  const caixaChips = el('div', { className: 'chips' });
  const pintarChips = () => {
    trocarFilhos(caixaChips, ...opcoesDestino.map((d) => {
      const b = el('button', { type: 'button', className: 'chip', style: `--cor:${d.cor}` },
        el('span', { className: 'ponto', style: `background:${d.cor}` }), d.nome);
      b.setAttribute('aria-pressed', dest === d.id);
      b.onclick = () => { dest = d.id; pintarChips(); };
      return b;
    }));
  };
  pintarChips();

  const confirmar = botao('Repostar agora', 'azul', async () => {
    confirmar.disabled = true;
    let r;
    try {
      r = await postar('/api/repostar', { taskId: item.c.taskId, nome: item.nome, destino: dest });
    } catch (e) {
      confirmar.disabled = false;
      avisar(e.message);
      return;
    }
    // A cópia já existe: daqui para a frente o botão não volta (um clique a mais criaria outra).
    let noDia = true;
    if (selDia.value && DESTINOS_APP.DE_ABA.includes(dest)) {
      try {
        await postar('/api/agenda/mover', { taskId: r.taskId, nome: r.nome, dia: selDia.value });
      } catch { noDia = false; }
    }
    $('formulario').close();
    if ($('detalhe').open) $('detalhe').close();
    await atualizar(true);
    if (!noDia) avisar('Repostada, mas não consegui prender no dia escolhido.');
    else avisar(r.reativado
      ? `Carrossel pronto no Feed${selDia.value ? ` para ${diaCurto(selDia.value)}` : ''}!`
      : `Cópia pronta em ${nomeDestino(dest)}${selDia.value ? ` (${diaCurto(selDia.value)})` : ''}! A original continua em Postadas.`);
  }, { icone: 'enviar' });

  folha('Repostar mídia', [
    el('p', { className: 'suave pequeno-texto m-0', textContent: carrossel
      ? `Volta o carrossel (${carrossel.ordem.length} fotos) para o Feed.`
      : 'Cria uma cópia pronta sem mexer no histórico.' }),
    campo('Destino', caixaChips),
    campo('Dia (opcional)', selDia),
  ], [
    botao('Cancelar', 'neutro', () => $('formulario').close()),
    confirmar,
  ]);
}

// ---------- Mini-Galeria da Semana (clicar no "+" de uma vaga vazia de um dia) ----------

function abrirMiniGaleriaDaVaga(modeloId, diaYmd, destinoAlvo, vagasLivres = 1, rotuloDiaTexto = '') {
  const dialogo = $('triagem');
  const dona = modelo(modeloId);
  const fAlvo = formato(destinoAlvo);
  const rotuloDiaFinal = rotuloDiaTexto || diaCurto(diaYmd);

  let abaAtiva = destinoAlvo; // destinoAlvo | outros destinos | 'sem-lugar' | 'postadas'
  let filtroTipo = 'tudo'; // 'tudo' | 'fotos' | 'videos' | 'marcadas'
  let modoOutroDestino = 'copiar'; // 'copiar' | 'mover'
  let juntarSeq = false;
  let salvando = false;
  let fechada = false;
  let ampliadoId = null;
  const marcadasIds = []; // ids de unidades na ordem do clique (1, 2, 3…)

  let gradeEl = null;
  let rodapeEl = null;
  let topoFiltrosEl = null;
  let palcoEl = null;

  // Mapa dos dias atuais do plano para mostrar de onde uma mídia automática viria.
  function mapaDiasDoDestino(dest) {
    const linha = estado.semana?.modelos.find((m) => m.modeloId === modeloId)?.destinos.find((d) => d.destino === dest);
    const mapa = new Map();
    for (const col of linha?.colunas ?? []) for (const k of col.itens) mapa.set(k, col.dia);
    return { mapa, semData: new Set(linha?.semData ?? []) };
  }

  // Constrói todas as unidades disponíveis por aba de origem.
  function construirCatalogo() {
    const daModelo = estado.itens.filter((i) => i.c.modeloId === modeloId && i.status === 'salvo');
    const porAba = new Map();

    // 1. Filas prontas de cada destino (começando pelo destino clicado!)
    const ordemDestinos = [destinoAlvo, ...['feed', 'stories', 'reels', 'reelsteste', 'telegram'].filter((d) => d !== destinoAlvo)];
    for (const dest of ordemDestinos) {
      const { mapa: diasDest, semData } = mapaDiasDoDestino(dest);
      const prontas = daModelo.filter((i) => i.etapa === 'pronta' && !naAbaDoGrupo(i) &&
        (dest === 'telegram' ? i.formatos.includes('telegram') : destinoPrincipal(i) === dest));

      // No próprio destino clicado, esconde o que já está no dia clicado.
      const candidatas = dest === destinoAlvo
        ? prontas.filter((i) => diasDest.get(chaveDe(i)) !== diaYmd && i.agenda?.dia !== diaYmd)
        : prontas;

      const ordenada = dest === 'telegram'
        ? [...candidatas].sort((a, b) => quandoPronta(a) - quandoPronta(b))
        : ordenarFilaAcervo(candidatas, modeloId, dest).lista;

      // No destino clicado, prioriza quem está livre (semData / modo manual) antes das encaixadas em outros dias!
      const unidadesBrutas = dest === 'stories' ? unidadesDoQuadro(ordenada) : ordenada.map((i) => [i]);
      if (dest === destinoAlvo) {
        unidadesBrutas.sort((ua, ub) => {
          const ka = chaveDe(ua[0]);
          const kb = chaveDe(ub[0]);
          const livreA = semData.has(ka) ? 0 : (ua[0].agenda?.fixa && !ua[0].agenda.auto ? 2 : 1);
          const livreB = semData.has(kb) ? 0 : (ub[0].agenda?.fixa && !ub[0].agenda.auto ? 2 : 1);
          return livreA - livreB;
        });
      }

      porAba.set(dest, unidadesBrutas.map((membros) => {
        const lider = membros[0];
        const carrossel = lider.carrosselId ? carrosselDaFoto(lider) : null;
        const diaAtual = dest === destinoAlvo ? diasDest.get(chaveDe(lider)) : null;
        const bloqueadoForaFeed = !!carrossel && destinoAlvo !== 'feed';
        return {
          id: `${dest}::${chaveDe(lider)}`,
          origem: dest === destinoAlvo ? 'mesmo-destino' : 'outro-destino',
          destinoOrigem: dest,
          membros,
          lider,
          carrossel,
          ehVideo: ehVideo(lider.nome),
          bloqueado: bloqueadoForaFeed,
          motivoBloqueio: bloqueadoForaFeed ? 'Carrossel inteiro só entra em vagas de Feed.' : '',
          diaAtual,
          presaOutroDia: !!(lider.agenda?.fixa && !lider.agenda.auto && lider.agenda.dia !== diaYmd),
        };
      }));
    }

    // 2. Sem lugar / Aprovadas sem destino
    const semLugar = daModelo.filter((i) => i.etapa === 'aprovada' && !i.virouVideoCurto &&
      !(i.c.tipoCaptura === 'video' && (i.papel === 'swap' || i.papel === 'editado')) &&
      !i.formatos.some((f) => DESTINOS.some((d) => d.id === f)) && !i.formatos.some((f) => SEM_POST.includes(f)))
      .sort((a, b) => (Date.parse(b.c.criadoEm ?? 0) || 0) - (Date.parse(a.c.criadoEm ?? 0) || 0));
    porAba.set('sem-lugar', semLugar.map((lider) => ({
      id: `sem-lugar::${chaveDe(lider)}`,
      origem: 'sem-lugar',
      destinoOrigem: '',
      membros: [lider],
      lider,
      carrossel: null,
      ehVideo: ehVideo(lider.nome),
      bloqueado: false,
      motivoBloqueio: '',
      diaAtual: null,
      presaOutroDia: false,
    })));

    // 3. Postadas (para Repostar)
    const postadas = daModelo.filter((i) => i.etapa === 'postada' && !i.formatos.every((f) => SEM_POST.includes(f)))
      .sort((a, b) => (Date.parse(b.datas?.postada ?? 0) || 0) - (Date.parse(a.datas?.postada ?? 0) || 0));
    porAba.set('postadas', postadas.map((lider) => {
      const carrossel = lider.carrosselId ? carrosselDaFoto(lider) : null;
      const bloqueadoForaFeed = !!carrossel && destinoAlvo !== 'feed';
      return {
        id: `postadas::${chaveDe(lider)}`,
        origem: 'postadas',
        destinoOrigem: destinoPrincipal(lider) || lider.formatos[0] || '',
        membros: [lider],
        lider,
        carrossel,
        ehVideo: ehVideo(lider.nome),
        bloqueado: bloqueadoForaFeed,
        motivoBloqueio: bloqueadoForaFeed ? 'Carrossel inteiro só entra em vagas de Feed.' : '',
        diaAtual: null,
        presaOutroDia: false,
      };
    }));

    return porAba;
  }

  let catalogo = construirCatalogo();
  // Se o destino clicado estiver vazio mas houver mídias em Sem lugar ou outra aba, mantém na aba clicada com atalhos claros.
  function todasUnidadesMap() {
    const m = new Map();
    for (const lista of catalogo.values()) for (const u of lista) m.set(u.id, u);
    return m;
  }

  function unidadesDaAbaAtual() {
    const base = filtroTipo === 'marcadas'
      ? (() => { const m = todasUnidadesMap(); return marcadasIds.map((id) => m.get(id)).filter(Boolean); })()
      : (catalogo.get(abaAtiva) ?? []);
    return base.filter((u) => {
      if (filtroTipo === 'fotos' && u.ehVideo) return false;
      if (filtroTipo === 'videos' && !u.ehVideo) return false;
      return true;
    });
  }

  function posMarcada(id) {
    const idx = marcadasIds.indexOf(id);
    return idx >= 0 ? idx + 1 : 0;
  }

  function alternarUnidade(u) {
    if (salvando) return;
    if (u.bloqueado) { avisar(u.motivoBloqueio); return; }
    const idx = marcadasIds.indexOf(u.id);
    if (idx >= 0) marcadasIds.splice(idx, 1);
    else marcadasIds.push(u.id);
    atualizarVisualRapido();
  }

  function atualizarVisualRapido() {
    if (gradeEl) {
      for (const card of gradeEl.querySelectorAll('.tri-cartao')) {
        const pos = posMarcada(card.dataset.triId);
        card.classList.toggle('marcado', pos > 0);
        const bolinha = card.querySelector('.tri-ordem');
        if (bolinha) bolinha.textContent = pos > 0 ? String(pos) : '';
      }
    }
    desenharFiltrosTopo();
    desenharRodapeMini();
    if (ampliadoId) desenharPalcoMini();
  }

  async function confirmarEscolha() {
    const mapa = todasUnidadesMap();
    const escolhidas = marcadasIds.map((id) => mapa.get(id)).filter(Boolean);
    if (salvando || !escolhidas.length) return;
    salvando = true;
    desenharRodapeMini();

    const chavesFinais = [];
    const falhas = [];

    for (const u of escolhidas) {
      for (const item of u.membros) {
        try {
          let taskId = item.c.taskId;
          let nome = item.nome;
          const copiando = u.origem === 'outro-destino' && modoOutroDestino === 'copiar';
          if (u.origem === 'postadas' || copiando) {
            const r = await postar('/api/repostar', { taskId, nome, destino: destinoAlvo });
            taskId = r.taskId;
            nome = r.nome;
          } else if (u.origem === 'outro-destino' || u.origem === 'sem-lugar') {
            await postar('/api/item', { taskId, nome, formatos: [destinoAlvo], etapa: 'pronta' });
          }
          await postar('/api/agenda/mover', { taskId, nome, dia: diaYmd });
          chavesFinais.push(`${taskId}/${nome}`);
        } catch (e) {
          falhas.push(`${item.nome}: ${e.message}`);
        }
      }
    }

    await atualizar(true);

    if (juntarSeq && destinoAlvo === 'stories' && chavesFinais.length >= 2) {
      try {
        await postar('/api/stories/sequencia', { acao: 'juntar', modeloId, chaves: chavesFinais });
        for (const k of chavesFinais) {
          const s = k.indexOf('/');
          await postar('/api/agenda/mover', { taskId: k.slice(0, s), nome: k.slice(s + 1), dia: diaYmd });
        }
        await atualizar(true);
      } catch {}
    }

    // As recém-colocadas entram depois das que já estão no dia, na ordem 1, 2, 3… em que foram marcadas.
    if (chavesFinais.length && DESTINOS_APP.DE_ABA.includes(destinoAlvo)) {
      const atuais = ordemDoDestino(modeloId, destinoAlvo).map(chaveDe).filter((k) => !chavesFinais.includes(k));
      const diaDe = mapaDiasDoDestino(destinoAlvo).mapa;
      // Índice logo depois da última que já está no dia (ou no dia anterior); sem nenhuma, vai para o começo.
      let idx = 0;
      atuais.forEach((k, n) => { const d = diaDe.get(k); if (d && d <= diaYmd) idx = n + 1; });
      const ordemNova = [...atuais.slice(0, idx), ...chavesFinais, ...atuais.slice(idx)];
      if (ordemNova.length) {
        try {
          estado.semana = await postar('/api/acervo/ordem', {
            modeloId,
            destino: destinoAlvo,
            chaves: ordemNova,
            preservarPresas: true,
          });
          await atualizar(true);
        } catch {}
      }
    }

    salvando = false;
    fecharMini();
    if (falhas.length) avisar(`Algumas falharam: ${falhas[0]}`);
    else avisar(`✓ ${plural(chavesFinais.length, 'mídia colocada', 'mídias colocadas')} em ${rotuloDiaFinal} (${fAlvo?.nome ?? destinoAlvo}).`);
  }

  function desenharPalcoMini() {
    if (!palcoEl) return;
    const visiveis = unidadesDaAbaAtual();
    const u = todasUnidadesMap().get(ampliadoId);
    if (!u) {
      palcoEl.hidden = true;
      palcoEl.replaceChildren();
      return;
    }
    palcoEl.hidden = false;
    const idx = visiveis.findIndex((x) => x.id === u.id);
    const pos = posMarcada(u.id);
    const item = u.lider;
    const midiaGrande = u.ehVideo
      ? el('video', { src: urlDe(item), controls: true, autoplay: true, loop: true })
      : u.carrossel
        ? el('img', { src: u.carrossel.fotos.find((f) => f.id === u.carrossel.ordem[0])?.url ?? u.carrossel.base?.url ?? urlDe(item), alt: item.nome })
        : el('img', { src: urlDe(item), alt: item.nome });

    // A mídia que está grande agora (muda quando se toca numa da tira): é dela o "Abrir pasta".
    let fotoEmFoco = u.carrossel ? (u.carrossel.ordem[0] ?? 'base') : null;
    let membroEmFoco = item;
    const abrirPasta = () => (u.carrossel
      ? postar('/api/carrosseis/mostrar', { id: u.carrossel.id, foto: String(fotoEmFoco) }).then(() => avisar('Aberto no Explorador do Windows.'), (e) => avisar(e.message))
      : mostrarNoPc({ taskId: membroEmFoco.c.taskId, nome: membroEmFoco.nome }));
    const tiraExtra = u.carrossel
      ? el('div', { className: 'tira rola-x' }, ...u.carrossel.ordem.map((idFoto, k) => {
        const foto = idFoto === 'base' ? { url: u.carrossel.base?.url ?? urlDe(item) } : u.carrossel.fotos.find((f) => f.id === idFoto);
        return foto?.url ? el('button', { type: 'button', onclick: () => { midiaGrande.src = foto.url; fotoEmFoco = idFoto; } },
          el('img', { src: foto.url, alt: `Foto ${k + 1}` }),
          el('span', { className: 'numero', textContent: String(k + 1) })) : null;
      }))
      : u.membros.length > 1
        ? el('div', { className: 'tira rola-x' }, ...u.membros.map((m, k) =>
          el('button', { type: 'button', onclick: () => { if (!ehVideo(m.nome) && midiaGrande.tagName === 'IMG') { midiaGrande.src = urlDe(m); membroEmFoco = m; } } },
            miniatura(m), el('span', { className: 'numero', textContent: String(k + 1) }))))
        : null;

    const irViz = (p) => {
      const alvo = visiveis[idx + p];
      if (alvo) { ampliadoId = alvo.id; desenharPalcoMini(); }
    };

    trocarFilhos(palcoEl,
      el('div', { className: 'tri-palco-topo' },
        el('strong', { textContent: u.carrossel ? `Carrossel · ${u.carrossel.ordem.length} fotos` : u.membros.length > 1 ? `Sequência · ${u.membros.length} mídias` : item.nome }),
        el('span', { className: 'espaco cresce' }),
        !u.bloqueado ? botao(pos ? `Escolhida (#${pos}) — tirar` : `Escolher para ${rotuloDiaFinal}`, pos ? 'azul' : 'neutro', () => alternarUnidade(u), pos ? { icone: 'check' } : {}) : null,
        botao('Abrir pasta', 'neutro pequeno', abrirPasta, { icone: 'pasta', title: 'Abre a pasta no Explorador com esta mídia selecionada' }),
        botao('Voltar (Esc)', 'neutro pequeno', () => { ampliadoId = null; desenharPalcoMini(); }, { icone: 'x' })),
      el('div', { className: 'tri-palco-corpo' },
        el('div', { className: 'tri-palco-midia' }, midiaGrande),
        idx > 0 ? botao('', 'redondo navegar anterior', () => irViz(-1), { icone: 'esquerda', title: 'Anterior (←)' }) : null,
        idx >= 0 && idx < visiveis.length - 1 ? botao('', 'redondo navegar proximo', () => irViz(1), { icone: 'direita', title: 'Próxima (→)' }) : null),
      tiraExtra);
  }

  function desenharFiltrosTopo() {
    if (!topoFiltrosEl) return;
    const base = catalogo.get(abaAtiva) ?? [];
    const nFotos = base.filter((u) => !u.ehVideo).length;
    const nVideos = base.filter((u) => u.ehVideo).length;
    trocarFilhos(topoFiltrosEl,
      segmentado([
        ['tudo', `Tudo · ${base.length}`],
        ['fotos', `Fotos · ${nFotos}`],
        ['videos', `Vídeos · ${nVideos}`],
        ['marcadas', `Escolhidas · ${marcadasIds.length}`],
      ], filtroTipo, (v) => { filtroTipo = v; desenharMini(); }),
      el('span', { className: 'espaco cresce' }),
      vagasLivres > 0 ? el('span', { className: 'suave pequeno-texto', textContent: plural(vagasLivres, 'vaga livre', 'vagas livres') }) : null,
      marcadasIds.length ? botao('Limpar seleção', 'pequeno neutro', () => { marcadasIds.length = 0; atualizarVisualRapido(); }) : null);
  }

  function desenharRodapeMini() {
    if (!rodapeEl) return;
    const mapa = todasUnidadesMap();
    const escolhidas = marcadasIds.map((id) => mapa.get(id)).filter(Boolean);
    const totalMidias = escolhidas.reduce((s, u) => s + u.membros.length, 0);
    const temOutroDestino = escolhidas.some((u) => u.origem === 'outro-destino');
    const podeJuntarSeq = destinoAlvo === 'stories' && totalMidias >= 2 && escolhidas.every((u) => u.membros.length === 1);

    const extras = [];
    if (temOutroDestino) {
      extras.push(segmentado([
        ['copiar', `Criar cópia em ${fAlvo?.nome ?? destinoAlvo}`],
        ['mover', `Mover para ${fAlvo?.nome ?? destinoAlvo}`],
      ], modoOutroDestino, (v) => { modoOutroDestino = v; desenharRodapeMini(); }));
    }
    if (podeJuntarSeq) {
      const chk = el('input', { type: 'checkbox', checked: juntarSeq, disabled: salvando });
      chk.onchange = () => { juntarSeq = chk.checked; };
      extras.push(el('label', { className: 'tri-opcao' }, chk, 'Juntar numa sequência'));
    }

    const temCarrossel = escolhidas.some((u) => u.carrossel);
    const textoConfirmar = salvando ? 'Colocando…'
      : !escolhidas.length ? `Clique nas mídias para ${rotuloDiaFinal}`
        : temCarrossel && escolhidas.length === 1 ? `Colocar carrossel em ${rotuloDiaFinal}`
          : `Colocar ${plural(totalMidias, 'mídia', 'mídias')} em ${rotuloDiaFinal}`;

    trocarFilhos(rodapeEl,
      el('div', { className: 'linha-form gap-3 entre' },
        el('div', { className: 'linha-form gap-2 cresce' },
          ...extras,
          !extras.length ? el('span', { className: 'pequeno-texto suave', textContent: 'Clique na ordem 1, 2, 3… · Duplo-clique coloca na hora.' }) : null),
        el('div', { className: 'linha-form gap-2' },
          botao('Cancelar', 'neutro', fecharMini, { disabled: salvando }),
          botao(textoConfirmar, 'azul grande', confirmarEscolha, { icone: 'check', disabled: salvando || !escolhidas.length }))));
  }

  function desenharMini() {
    if (fechada) return;
    catalogo = construirCatalogo();

    const abasDef = [
      { id: destinoAlvo, nome: `${fAlvo?.nome ?? destinoAlvo} prontos`, cor: fAlvo?.cor },
      ...['feed', 'stories', 'reels', 'reelsteste', 'telegram']
        .filter((d) => d !== destinoAlvo)
        .map((d) => ({ id: d, nome: nomeDestino(d), cor: formato(d)?.cor })),
      { id: 'sem-lugar', nome: 'Sem lugar', cor: 'var(--texto3)' },
      { id: 'postadas', nome: 'Postadas', cor: 'var(--verde)' },
    ];

    const barraAbas = el('div', { className: 'chips larg-100p' }, ...abasDef.map((a) => {
      const qtd = (catalogo.get(a.id) ?? []).length;
      const b = el('button', { type: 'button', className: 'chip', style: `--cor:${a.cor}` },
        el('span', { className: 'ponto', style: `background:${a.cor}` }),
        `${a.nome} · ${qtd}`);
      b.setAttribute('aria-pressed', abaAtiva === a.id && filtroTipo !== 'marcadas');
      b.onclick = () => {
        abaAtiva = a.id;
        if (filtroTipo === 'marcadas') filtroTipo = 'tudo';
        desenharMini();
      };
      return b;
    }));

    topoFiltrosEl = el('div', { className: 'linha-form gap-3 larg-100p' });

    const topo = el('div', { className: 'tri-topo' },
      el('div', { className: 'linha-form gap-3 larg-100p' },
        el('span', { className: 'ponto', style: `background:${fAlvo?.cor}` }),
        el('h2', { textContent: `Escolher ${fAlvo?.nome ?? destinoAlvo} · ${rotuloDiaFinal} (${dona?.nome ?? ''})`, className: 'm-0' }),
        el('span', { className: 'espaco cresce' }),
        botao('Do PC / ZIP', 'azul pequeno', () => {
          fecharMini(false);
          abrirGaleriaImportacao(destinoAlvo, null, { modeloFixa: modeloId, diaFixo: diaYmd });
        }, { icone: 'mais', disabled: salvando, title: 'Abrir um .ZIP, pasta ou arquivos do computador direto para este dia' }),
        botao('', 'redondo neutro', fecharMini, { icone: 'x', title: 'Fechar (Esc)', disabled: salvando })),
      barraAbas,
      topoFiltrosEl);

    const visiveis = unidadesDaAbaAtual();
    gradeEl = el('div', { className: 'tri-grade' }, ...visiveis.map((u) => {
      const pos = posMarcada(u.id);
      const item = u.lider;
      const midiaBox = el('div', { className: 'tri-midia' });
      if (u.ehVideo) {
        // Foto pequena; o <video> só entra ao passar o mouse (não carrega um vídeo por miniatura).
        midiaBox.append(miniaturaVideo(urlMiniatura(item), urlDe(item)));
      } else {
        const imgEl = miniatura(item);
        if (imgEl.tagName === 'IMG') imgEl.loading = 'eager';
        midiaBox.append(imgEl);
      }

      const bolinha = el('span', { className: 'tri-ordem', textContent: pos > 0 ? String(pos) : '' });
      const lupa = el('button', { type: 'button', className: 'tri-lupa', title: 'Ver grande' }, icone(u.ehVideo ? 'play' : 'olho', 14, 2));
      lupa.onclick = (e) => { e.stopPropagation(); ampliadoId = u.id; desenharPalcoMini(); };

      const selos = el('div', { className: 'tri-selos' },
        u.carrossel ? el('span', { className: 'selo-vidro fundo-azul peso-600' }, icone('fotos', 11), `Carrossel · ${u.carrossel.ordem.length}`) : null,
        u.membros.length > 1 ? el('span', { className: 'selo-vidro fundo-azul peso-600' }, `Seq · ${u.membros.length} juntas`) : null,
        u.ehVideo ? el('span', { className: 'selo-vidro' }, icone('play', 10, 2.4), 'Vídeo') : null,
        u.origem === 'outro-destino' ? el('span', { className: 'selo-vidro' }, `De ${nomeDestino(u.destinoOrigem)}`) : null,
        u.origem === 'postadas' ? el('span', { className: 'selo-vidro' }, item.datas?.postada ? `Postada ${new Date(item.datas.postada).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` : 'Postada') : null,
        u.diaAtual ? el('span', { className: 'selo-vidro', title: 'Atualmente encaixada neste dia' }, u.presaOutroDia ? icone('pino', 12) : null, diaCurto(u.diaAtual)) : null,
        u.bloqueado ? el('span', { className: 'selo-vidro fundo-vermelho' }, 'Só Feed') : null);

      const legendaNome = u.carrossel ? `Carrossel (${u.carrossel.ordem.length} fotos)`
        : u.membros.length > 1 ? `Sequência de ${u.membros.length} Stories`
          : (item.titulo || item.nome);

      const card = el('div', { className: `tri-cartao${pos > 0 ? ' marcado' : ''}${u.bloqueado ? ' ja-guardado' : ''}` },
        midiaBox, bolinha, lupa, selos,
        el('div', { className: 'tri-nome', title: legendaNome, textContent: legendaNome }));
      card.dataset.triId = u.id;
      card.onclick = () => alternarUnidade(u);
      card.ondblclick = (e) => {
        e.stopPropagation();
        if (u.bloqueado || salvando) return;
        if (!marcadasIds.includes(u.id)) marcadasIds.push(u.id);
        confirmarEscolha();
      };
      return card;
    }));

    const outrasComItens = abasDef.filter((a) => a.id !== abaAtiva && (catalogo.get(a.id) ?? []).length > 0);
    const vazioAba = el('div', { className: 'vazio' },
      el('strong', { textContent: `Nenhuma mídia aqui em "${abasDef.find((a) => a.id === abaAtiva)?.nome ?? abaAtiva}"` }),
      el('span', { textContent: outrasComItens.length
        ? 'Puxe de outra aba acima ou traga um arquivo ou ZIP do PC.'
        : 'Traga fotos, vídeos ou um ZIP do PC para este dia.' }),
      el('div', { className: 'linha-form centro mt-2' },
        ...outrasComItens.slice(0, 3).map((a) => botao(`Ver ${a.nome} (${catalogo.get(a.id).length})`, 'pequeno neutro', () => { abaAtiva = a.id; desenharMini(); })),
        botao('Do PC / ZIP', 'azul pequeno', () => {
          fecharMini(false);
          abrirGaleriaImportacao(destinoAlvo, null, { modeloFixa: modeloId, diaFixo: diaYmd });
        }, { icone: 'mais' })));

    const corpo = el('div', { className: 'tri-corpo' }, visiveis.length ? gradeEl : vazioAba);
    rodapeEl = el('div', { className: 'tri-rodape' });
    palcoEl = el('div', { className: 'tri-palco', hidden: true });

    trocarFilhos(dialogo, topo, corpo, rodapeEl, palcoEl);
    desenharFiltrosTopo();
    desenharRodapeMini();
    if (ampliadoId) desenharPalcoMini();
  }

  const aoTeclar = (e) => {
    if (!dialogo.open || $('formulario').open) return;
    if (ampliadoId) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ampliadoId = null; desenharPalcoMini(); return; }
      const visiveis = unidadesDaAbaAtual();
      const idx = visiveis.findIndex((x) => x.id === ampliadoId);
      if (e.key === 'ArrowRight' && idx >= 0 && idx < visiveis.length - 1) { e.preventDefault(); ampliadoId = visiveis[idx + 1].id; desenharPalcoMini(); }
      else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); ampliadoId = visiveis[idx - 1].id; desenharPalcoMini(); }
      else if (e.key === ' ' || e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const u = todasUnidadesMap().get(ampliadoId);
        if (u) alternarUnidade(u);
      }
      return;
    }
    if (e.key === 'Enter' && marcadasIds.length && !salvando && !/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target?.tagName ?? '')) {
      e.preventDefault();
      confirmarEscolha();
    } else if (e.key === 'Escape' && salvando) {
      e.preventDefault();
    }
  };
  const aoCancelar = (e) => {
    if (salvando) { e.preventDefault(); return; }
    if (ampliadoId) { e.preventDefault(); ampliadoId = null; desenharPalcoMini(); }
  };

  function limpar(redesenharTela = true) {
    if (fechada) return;
    fechada = true;
    document.removeEventListener('keydown', aoTeclar, true);
    dialogo.removeEventListener('cancel', aoCancelar);
    if (redesenharTela) desenhar();
  }

  function fecharMini(redesenharTela = true) {
    if (salvando) return;
    if (dialogo.open) dialogo.close();
    limpar(redesenharTela);
  }

  document.addEventListener('keydown', aoTeclar, true);
  dialogo.addEventListener('cancel', aoCancelar);
  const aoFecharMini = () => {
    if (dialogo.open) return;
    dialogo.removeEventListener('close', aoFecharMini);
    limpar(true);
  };
  dialogo.addEventListener('close', aoFecharMini);

  desenharMini();
  if (!dialogo.open) dialogo.showModal();
}
