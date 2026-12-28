// Vídeos: cada vídeo guarda juntos o original, o swap (feito com uma foto de Sheets) e as versões editadas.
// Caminho: original → swap → editado no Concat (ou no CapCut, se escolhido em Ajustes) → pronto para postar → Telegram → postado.
// A edição é feita no Concat (ou no CapCut); o app vigia o projeto (ou a pasta de exportação) e traz o editado de volta sozinho.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { infoMp4 } = require('./mp4-info');
const { spawn } = require('node:child_process');
const { mostrarNoExplorador } = require('./explorador');
const ffmpeg = require('./ffmpeg');
const { papelPeloNome, pareceJaPostado } = require('./casar-videos');
const { concatPadrao, criarClienteConcat, projetoAbertoNaJanela, assinaturaProjeto, abrirJanelaConcat } = require('./concat');
const { lerFontesConcat, tirarFE0F } = require('./fontes-concat');

const { EXT_VIDEO } = require('./public/destinos');
const VIGIAR_A_CADA = 5000;

const { erro, lerJson, gravarJson, ymd } = require('./base');

// Pastas padrão (o usuário troca em Ajustes › Vídeos). Tudo que é do CapCut fica na pasta de dados do Windows.
const pastaLocal = () => process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
const pastaExportPadrao = () => path.join(pastaLocal(), 'CapCut', 'Videos');
const pastaProjetosPadrao = () => path.join(pastaLocal(), 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft');
const capcutPadrao = () => path.join(pastaLocal(), 'CapCut', 'Apps', 'CapCut.exe');

// Abre o CapCut (o CapCut não deixa outro programa abrir um projeto: o usuário clica nele na tela inicial). Sem projeto criado, abre também o Explorer com o vídeo selecionado.
function abrirNoWindows({ arquivo, capcut, projeto }) {
  if (process.platform !== 'win32') return;
  if (!projeto) mostrarNoExplorador(arquivo);
  if (capcut && fs.existsSync(capcut)) spawn(capcut, [], { detached: true, stdio: 'ignore' }).on('error', (e) => console.error('capcut', e.message)).unref();
}

// Ids do molde de projeto vazio do CapCut: cada projeto novo precisa de ids próprios.
const ID_LINHA_DO_TEMPO = '172FB376-6E78-45e2-ABF0-CB9E988D02FB';
const ID_PROJETO_MOLDE = '8538D4C8-746D-4d3f-84CC-744ADA7F649C';
const ehTextoDoMolde = (nome) => /\.json$/i.test(nome) || nome === 'draft_settings';

// Copia o molde trocando os ids (no nome das pastas e dentro dos arquivos de texto).
function copiarModelo(origem, destino, trocas) {
  fs.mkdirSync(destino, { recursive: true });
  for (const item of fs.readdirSync(origem, { withFileTypes: true })) {
    if (item.name.endsWith('.locked')) continue;
    let nome = item.name;
    for (const [de, novo] of trocas) nome = nome.split(de).join(novo);
    const daqui = path.join(origem, item.name);
    const para = path.join(destino, nome);
    if (item.isDirectory()) copiarModelo(daqui, para, trocas);
    else if (ehTextoDoMolde(item.name)) {
      let texto = fs.readFileSync(daqui, 'utf8');
      for (const [de, novo] of trocas) texto = texto.split(de).join(novo);
      fs.writeFileSync(para, texto);
    } else fs.copyFileSync(daqui, para);
  }
}

const barraNormal = (p) => p.replace(/\\/g, '/');

// Item da lista de mídias (Importar > Mídia) do CapCut para um vídeo.
function itemDeMidia(i) {
  const agoraUs = Date.now() * 1000;
  const segundos = Math.floor(Date.now() / 1000);
  return {
    ai_group_type: '', create_time: segundos, duration: i.duracaoUs, enter_from: 0,
    extra_info: path.basename(i.caminho), file_Path: barraNormal(i.caminho), height: i.altura, id: crypto.randomUUID(),
    import_time: segundos, import_time_ms: agoraUs, item_source: 1, material_color_tag: '',
    md5: '', metetype: 'video', roughcut_time_range: { duration: i.duracaoUs, start: 0 }, sub_time_range: { duration: -1, start: -1 }, type: 0, width: i.largura,
  };
}

const lerJsonCapcut = (arquivo) => JSON.parse(fs.readFileSync(arquivo, 'utf8').replace(/^\uFEFF/, ''));

// Projeto já existente: tira da Mídia o que sumiu do disco e acrescenta os vídeos que ainda não estão lá.
function completarMidia(pasta, arquivos) {
  try {
    const arqMeta = path.join(pasta, 'draft_meta_info.json');
    const meta = lerJsonCapcut(arqMeta);
    const lista = meta.draft_materials.find((m) => m.type === 0);
    const sumidos = lista.value.filter((x) => !fs.existsSync(String(x.file_Path)));
    lista.value = lista.value.filter((x) => !sumidos.includes(x));
    const jaTem = new Set(lista.value.map((x) => String(x.file_Path).toLowerCase()));
    const novos = arquivos
      .filter((a) => !jaTem.has(barraNormal(a).toLowerCase()))
      .map((a) => ({ caminho: a, ...infoMp4(a) }))
      .filter((i) => i.duracaoUs)
      .map(itemDeMidia);
    // Sem nada mudado, não regrava o arquivo do CapCut.
    if (!sumidos.length && !novos.length) return;
    lista.value.push(...novos);
    meta.tm_draft_modified = Date.now() * 1000;
    // Grava num .tmp e troca de uma vez: uma queda no meio não deixa o projeto pela metade.
    fs.writeFileSync(`${arqMeta}.tmp`, JSON.stringify(meta));
    fs.renameSync(`${arqMeta}.tmp`, arqMeta);
    const arqLoja = path.join(pasta, 'draft_virtual_store.json');
    const loja = fs.existsSync(arqLoja) ? lerJsonCapcut(arqLoja) : { draft_materials: [], draft_virtual_store: [] };
    loja.draft_virtual_store ??= [];
    let filhos = loja.draft_virtual_store.find((x) => x.type === 1);
    if (!filhos) loja.draft_virtual_store.push((filhos = { type: 1, value: [] }));
    const idsSumidos = new Set(sumidos.map((x) => x.id));
    filhos.value = filhos.value.filter((x) => !idsSumidos.has(x.child_id));
    filhos.value.push(...novos.map((i) => ({ child_id: i.id, parent_id: '' })));
    fs.writeFileSync(arqLoja, JSON.stringify(loja));
  } catch (e) {
    console.error('Não consegui acrescentar o vídeo novo ao projeto do CapCut:', e.message);
  }
}

// capturas: o objeto de server/capturas.js (obter, todas, remover, obterOuCriar, salvar, comTrava, pastaDe, resumo).
// antesDeRemover(c, arquivo): tira a mídia de onde ela estiver (o Telegram) antes de apagar o vídeo.
// geracaoAtiva(taskId): o Wan está gerando este vídeo; não apaga, para não perder o que já foi pago.
function criarVideos({ arquivo, capturas, formatosValidos, existeModelo, originais, padroes = {}, abrir = abrirNoWindows, intervalo = VIGIAR_A_CADA, antesDeRemover = async () => {}, geracaoAtiva = () => false }) {
  const { obter, todas, remover: apagarCaptura, obterOuCriar, salvar, comTrava, pastaDe, resumo } = capturas;
  let config = lerJson(arquivo, {});
  config.pastaExport ??= padroes.pastaExport ?? pastaExportPadrao();
  config.capcut ??= padroes.capcut ?? capcutPadrao();
  config.pastaProjetos ??= padroes.pastaProjetos ?? pastaProjetosPadrao();
  config.prontoAoExportar ??= padroes.prontoAoExportar ?? true;
  config.documentoPadrao ??= padroes.documentoPadrao ?? false;
  config.chegados ??= [];
  // Editor de vídeo: o CapCut por padrão (pedido dele em 2026-11-28); o Concat fica no Mais de cada vídeo. Troca em Ajustes › Vídeos.
  config.editor ??= padroes.editor ?? 'capcut';
  config.concat ??= padroes.concat ?? concatPadrao();
  // Os projetos do Concat ficam ao lado da biblioteca (sem cópia dos vídeos, só o caminho de cada um).
  const pastaProjetosConcat = padroes.pastaProjetosConcat ?? path.join(path.dirname(arquivo), 'projetos-concat');
  // Fontes que o app traz para o Concat (letras do CapCut e emojis de iPhone).
  const pastaFontesConcat = padroes.pastaFontesConcat ?? path.join(path.dirname(arquivo), 'fontes-concat');
  // Injeção para os testes; sem ela, usa o Concat e a janela de verdade.
  const concat = padroes.clienteConcat ?? criarClienteConcat({ exe: config.concat });
  const abrirConcat = padroes.abrirConcat ?? abrirJanelaConcat;
  const projetoAberto = padroes.projetoAberto ?? projetoAbertoNaJanela;

  function gravar() {
    gravarJson(arquivo, config);
  }

  const ehVideo = (c) => c.tipoCaptura === 'video';
  const agora = () => new Date().toISOString();
  const marca = (info) => `${info.size}:${Math.round(info.mtimeMs)}`;

  // O que já estava na pasta de exportação quando ela foi escolhida não é importado.
  function marcarExistentes() {
    config.vistos = {};
    try {
      for (const nome of fs.readdirSync(config.pastaExport)) {
        if (!EXT_VIDEO.test(nome)) continue;
        config.vistos[nome] = marca(fs.statSync(path.join(config.pastaExport, nome)));
      }
    } catch {}
    gravar();
  }
  if (!config.vistos) marcarExistentes();

  const publico = () => ({
    pastaExport: config.pastaExport,
    pastaExportExiste: fs.existsSync(config.pastaExport),
    capcut: fs.existsSync(config.capcut ?? ''),
    concat: fs.existsSync(config.concat ?? ''),
    editor: config.editor,
    pastaProjetos: config.pastaProjetos,
    pastaProjetosExiste: fs.existsSync(config.pastaProjetos),
    prontoAoExportar: config.prontoAoExportar,
    chegados: config.chegados,
  });

  function definirPastas({ pastaExport, pastaProjetos, prontoAoExportar, editor }) {
    if (editor !== undefined) {
      if (editor !== 'concat' && editor !== 'capcut') throw erro('Escolha o Concat ou o CapCut');
      config.editor = editor;
    }
    if (pastaProjetos !== undefined) config.pastaProjetos = path.resolve(String(pastaProjetos).trim());
    if (typeof prontoAoExportar === 'boolean') config.prontoAoExportar = prontoAoExportar;
    if (pastaExport !== undefined) {
      const limpa = path.resolve(String(pastaExport).trim());
      if (!fs.existsSync(limpa) || !fs.statSync(limpa).isDirectory()) throw erro('A pasta de exportação não existe');
      if (limpa !== config.pastaExport) {
        config.pastaExport = limpa;
        marcarExistentes();
      }
    }
    gravar();
    return publico();
  }

  function obterVideo(taskId) {
    const c = obter(taskId);
    if (!c || !ehVideo(c)) throw erro('Vídeo não encontrado', 404);
    return c;
  }

  // Caminho do arquivo original do vídeo (o que foi enviado ao criar), ou null se o original sumiu.
  function caminhoOriginal(c) {
    const original = originais.obter(c.origem?.video);
    return original ? originais.caminho(original) : null;
  }

  // Cartão novo de vídeo que aponta para um original já guardado: fica "para editar" até chegar uma versão editada.
  async function cartaoDoOriginal(original, opcoes) {
    return novoCartaoVideo(original.id, opcoes);
  }

  // Cartão de vídeo sem original (o swap de um vídeo que não está na pasta): igual ao do original, com origem.video nula.
  async function cartaoSemOriginal(opcoes) {
    return novoCartaoVideo(null, { nomeBase: 'Vídeo', ...opcoes });
  }

  async function novoCartaoVideo(videoId, { titulo, nomeBase, modeloId, formatos }) {
    const c = obterOuCriar(`video-${crypto.randomUUID()}`);
    Object.assign(c, {
      tipoCaptura: 'video',
      titulo: String(titulo ?? '').trim().slice(0, 200) || nomeBase,
      notas: '',
      modeloId: modeloId || null,
      formatosPlanejados: (formatos ?? []).filter((f) => formatosValidos.includes(f)),
      origem: { referencia: null, rosto: null, video: videoId },
      editando: false,
      editandoDesde: null,
    });
    await salvar(c);
    return resumo(c);
  }

  // Novo vídeo a partir do arquivo enviado.
  async function criar({ nome, dados, titulo, modeloId, formatos }) {
    if (!EXT_VIDEO.test(String(nome ?? ''))) throw erro('Envie um vídeo .mp4, .mov, .webm, .m4v, .mkv ou .avi');
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    const original = originais.adicionar({ nome, tipo: 'video', dados });
    return cartaoDoOriginal(original, { titulo, nomeBase: path.parse(nome).name, modeloId, formatos });
  }

  // Outro cartão com um original que já está guardado (ex.: o mesmo vídeo para outra modelo), sem reenviar o arquivo.
  async function criarDoOriginal({ originalId, titulo, modeloId, formatos }) {
    const original = originais.obter(String(originalId ?? ''));
    if (!original || original.tipo !== 'video') throw erro('Vídeo original não encontrado', 404);
    if (!fs.existsSync(originais.caminho(original))) throw erro('O arquivo do original sumiu da biblioteca', 404);
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    return cartaoDoOriginal(original, { titulo, nomeBase: path.parse(original.nome).name, modeloId, formatos });
  }

  // Cria vários cartões com os originais já guardados; valida tudo antes de gravar o primeiro.
  async function criarVariosDoOriginal({ videos: lista, modeloId, formatos }) {
    if (!Array.isArray(lista) || !lista.length) throw erro('Escolha pelo menos um vídeo');
    if (modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    const unicos = new Map();
    for (const item of lista) {
      const id = String(item?.originalId ?? '');
      if (!id || unicos.has(id)) continue;
      const original = originais.obter(id);
      if (!original || original.tipo !== 'video') throw erro('Vídeo original não encontrado', 404);
      if (!fs.existsSync(originais.caminho(original))) throw erro('O arquivo de um vídeo sumiu da biblioteca', 404);
      unicos.set(id, { original, titulo: item?.titulo });
    }
    if (!unicos.size) throw erro('Escolha pelo menos um vídeo');
    const cartoes = [];
    for (const { original, titulo } of unicos.values()) {
      cartoes.push(await cartaoDoOriginal(original, { titulo, nomeBase: path.parse(original.nome).name, modeloId, formatos }));
    }
    return cartoes;
  }

  async function editarDados({ taskId, titulo, notas, formatos, modeloId, sheet }) {
    const c = obterVideo(taskId);
    if (modeloId !== undefined && modeloId && !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    if (sheet) {
      const dona = obter(String(sheet.taskId ?? ''));
      if (!dona?.arquivos?.some((a) => a.nome === sheet.nome && a.status === 'salvo')) throw erro('Essa sheet não existe mais');
    }
    await comTrava(taskId, async () => {
      if (sheet !== undefined) c.sheet = sheet ? { taskId: String(sheet.taskId), nome: String(sheet.nome) } : null;
      if (typeof titulo === 'string' && titulo.trim()) c.titulo = titulo.trim().slice(0, 200);
      if (typeof notas === 'string') c.notas = notas.slice(0, 5000);
      if (Array.isArray(formatos)) c.formatosPlanejados = formatos.filter((f) => formatosValidos.includes(f));
      if (modeloId !== undefined) c.modeloId = modeloId || null;
      await salvar(c);
    });
    return resumo(c);
  }

  // Cria um projeto do CapCut já com os vídeos na lista de mídias (nada na linha do tempo).
  // Devolve o nome do projeto, ou null se não deu (aí o app volta ao jeito antigo).
  function criarProjetoCapcut(c, base, arquivos) {
    const modelo = padroes.modeloCapcut ?? path.join(__dirname, 'capcut-modelo');
    if (!config.pastaProjetos || !fs.existsSync(path.join(modelo, 'draft_meta_info.json'))) return null;
    if (c.projetoCapcut && fs.existsSync(path.join(config.pastaProjetos, c.projetoCapcut))) {
      completarMidia(path.join(config.pastaProjetos, c.projetoCapcut), arquivos);
      return c.projetoCapcut;
    }
    let destino = null;
    try {
      // Nome curto: o cartão do CapCut corta nomes longos, e o app acha o cartão pelo nome.
      const nomeBase = `${base.slice(0, 12).trim()} - ${c.taskId.slice(-6)}`;
      let nome = nomeBase;
      for (let n = 2; fs.existsSync(path.join(config.pastaProjetos, nome)); n++) nome = `${nomeBase} (${n})`;
      const infos = arquivos.map((a) => ({ caminho: a, ...infoMp4(a) }));
      if (!infos.length || infos.some((i) => !i.duracaoUs)) return null;
      destino = path.join(config.pastaProjetos, nome);
      const novoId = () => crypto.randomUUID().toUpperCase();
      copiarModelo(modelo, destino, [[ID_LINHA_DO_TEMPO, novoId()], [ID_PROJETO_MOLDE, novoId()]]);
      const agoraUs = Date.now() * 1000;
      const itens = infos.map(itemDeMidia);
      const arqMeta = path.join(destino, 'draft_meta_info.json');
      const meta = lerJsonCapcut(arqMeta);
      meta.draft_materials.find((m) => m.type === 0).value = itens;
      meta.draft_name = nome;
      meta.draft_fold_path = barraNormal(destino);
      meta.draft_root_path = config.pastaProjetos;
      meta.draft_id = novoId();
      meta.tm_draft_create = agoraUs;
      meta.tm_draft_modified = agoraUs;
      meta.draft_timeline_materials_size_ = 0;
      fs.writeFileSync(arqMeta, JSON.stringify(meta));
      fs.writeFileSync(path.join(destino, 'draft_virtual_store.json'), JSON.stringify({
        draft_materials: [],
        draft_virtual_store: [
          { type: 0, value: [{ creation_time: 0, display_name: '', filter_type: 0, id: '', import_time: 0, import_time_us: 0, material_color_tag: '', sort_sub_type: 0, sort_type: 0, subdraft_filter_type: 0 }] },
          { type: 1, value: itens.map((i) => ({ child_id: i.id, parent_id: '' })) },
          { type: 2, value: [] },
        ],
      }));
      return nome;
    } catch (e) {
      console.error('Não consegui criar o projeto no CapCut:', e.message);
      if (destino) fs.rmSync(destino, { recursive: true, force: true });
      return null;
    }
  }

  // Em qual editor o cartão foi aberto; cartões antigos (sem o campo) seguem o padrão de Ajustes.
  const editorDoCartao = (c) => (c.editorEdicao === 'capcut' || c.editorEdicao === 'concat' ? c.editorEdicao : config.editor === 'capcut' ? 'capcut' : 'concat');

  const ultimoSwap = (c) => c.arquivos.filter((a) => a.papel === 'swap' && a.status === 'salvo').at(-1) ?? null;

  // Cria (ou reaproveita) o projeto do CapCut com o vídeo feito e o original em Mídia, usando os arquivos do próprio app (sem cópias), e abre o CapCut.
  async function editarNoCapcut(taskId) {
    const c = obterVideo(taskId);
    const swap = ultimoSwap(c);
    const caminhoOrig = caminhoOriginal(c);
    if (!swap && !caminhoOrig) throw erro(c.origem?.video ? 'O original deste vídeo sumiu' : 'Este vídeo ainda não tem swap para editar');
    const principal = swap ? path.join(pastaDe(c), swap.nome) : caminhoOrig;
    const usados = [principal];
    // Com swap, o original também entra no projeto (fica ao lado do feito na lista de mídias do CapCut).
    if (swap && caminhoOrig && fs.existsSync(caminhoOrig)) usados.push(caminhoOrig);
    const base = `${c.titulo}`.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'video';
    // É por estes caminhos que a exportação acha o cartão (o projeto do CapCut guarda o caminho de cada vídeo usado).
    c.arquivosCapcut = [...new Set([...(c.arquivosCapcut ?? []), ...usados])].slice(-20);
    const projetoCapcut = criarProjetoCapcut(c, base, usados);
    if (projetoCapcut) c.projetoCapcut = projetoCapcut;
    // Um vídeo em edição por vez: a próxima exportação do CapCut vai para o último que foi aberto.
    // Só entre os do CapCut: quem está em edição no Concat continua editando.
    for (const outro of todas().filter((x) => ehVideo(x) && x.editando && x !== c && editorDoCartao(x) === 'capcut')) {
      await comTrava(outro.taskId, async () => {
        outro.editando = false;
        await salvar(outro);
      });
    }
    await comTrava(taskId, async () => {
      c.editando = true;
      c.editorEdicao = 'capcut';
      c.editandoDesde = agora();
      await salvar(c);
    });
    abrir({ arquivo: principal, capcut: config.capcut, projeto: projetoCapcut ?? undefined });
    return { ...resumo(c), arquivoParaEditar: principal, projetoCapcut: projetoCapcut ?? null };
  }

  // Registra as fontes no projeto aberto. Uma que falhar não derruba as outras.
  async function registrarFontes(tool, pasta, fontes) {
    for (const f of fontes) {
      await tool('edit_apply', { path: pasta, command: { op: 'addFont', family: f.familia, path: f.caminho } })
        .catch((e) => console.error(`Não consegui registrar a fonte ${f.familia} no Concat:`, e.message));
    }
  }

  // Famílias que o projeto já tem (null se não der para ler o concat.json: aí registra todas). Só lê: não mexe no arquivo.
  function familiasDoProjeto(pasta) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pasta, 'concat.json'), 'utf8').replace(/^﻿/, ''));
      return Array.isArray(j?.fonts) ? new Set(j.fonts.map((f) => f.family)) : new Set();
    } catch {
      return null;
    }
  }

  // Cria a pasta do projeto do Concat (nome curto e único): o vídeo feito na linha do tempo e os dois em Mídia.
  async function criarProjetoConcat(c, base, principal, usados) {
    await fsp.mkdir(pastaProjetosConcat, { recursive: true });
    const nomeBase = `${base.slice(0, 30).trim()} - ${c.taskId.slice(-6)}`;
    let nome = nomeBase;
    for (let n = 2; fs.existsSync(path.join(pastaProjetosConcat, nome)); n++) nome = `${nomeBase} (${n})`;
    const pasta = path.join(pastaProjetosConcat, nome);
    try {
      await concat.sessao(async (tool) => {
        // O tamanho do quadro vem do vídeo feito; sem ele, o formato de celular.
        const quadro = await tool('media_probe', { path: principal }).catch(() => null);
        const largura = Number(quadro?.video?.width) || 1080;
        const altura = Number(quadro?.video?.height) || 1920;
        await tool('project_create', { location: pastaProjetosConcat, name: nome, video: { width: largura, height: altura, rateNum: 30, rateDen: 1 } });
        await registrarFontes(tool, pasta, lerFontesConcat(pastaFontesConcat));
        let idPrincipal = null;
        for (const arquivo of usados) {
          const importado = await tool('media_import', { path: pasta, file: arquivo });
          if (arquivo === principal) idPrincipal = importado?.createdId ?? null;
        }
        await tool('clip_add', { path: pasta, mediaId: idPrincipal, trackId: 'T1', start: 0 });
        await tool('project_close', { path: pasta, save: true });
      });
    } catch (e) {
      // Projeto pela metade não serve: sai, para a próxima tentativa começar limpa.
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    return pasta;
  }

  // Cria (ou reaproveita) o projeto do Concat com o vídeo feito e o original, e abre a janela do Concat nele.
  async function editarNoConcat(taskId) {
    const c = obterVideo(taskId);
    const swap = ultimoSwap(c);
    const caminhoOrig = caminhoOriginal(c);
    if (!swap && !caminhoOrig) throw erro(c.origem?.video ? 'O original deste vídeo sumiu' : 'Este vídeo ainda não tem swap para editar');
    const principal = swap ? path.join(pastaDe(c), swap.nome) : caminhoOrig;
    const usados = [principal];
    // Com swap, o original também entra no projeto (fica ao lado do feito em Mídia).
    if (swap && caminhoOrig && fs.existsSync(caminhoOrig)) usados.push(caminhoOrig);
    const base = `${c.titulo}`.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'video';
    const existe = c.projetoConcat && fs.existsSync(c.projetoConcat) ? c.projetoConcat : null;
    // Projeto já aberto na janela: não abre outra (o Concat recusaria o mesmo projeto duas vezes).
    if (existe && projetoAberto(existe)) return { ...resumo(c), editor: 'concat', projetoConcat: path.basename(existe), jaAberto: true };
    let pasta = existe;
    if (pasta) {
      // A janela está fechada aqui: tira o U+FE0F dos títulos antes de o Concat abrir o projeto.
      await tirarFE0F(pasta);
      const jaTem = familiasDoProjeto(pasta);
      const faltam = lerFontesConcat(pastaFontesConcat).filter((f) => !jaTem?.has(f.familia));
      // Projeto que já existe: só acrescenta o que ainda não está em Mídia (o que já estava lá não se repete).
      await concat.sessao(async (tool) => {
        await tool('project_open', { path: pasta });
        await registrarFontes(tool, pasta, faltam);
        for (const arquivo of usados) await tool('media_import', { path: pasta, file: arquivo });
        await tool('project_close', { path: pasta, save: true });
      });
    } else {
      pasta = await criarProjetoConcat(c, base, principal, usados);
    }
    // Cada projeto do Concat volta sozinho ao fechar: vários podem estar em edição ao mesmo tempo.
    await comTrava(taskId, async () => {
      c.projetoConcat = pasta;
      // A marca é tirada depois do último salvar do Concat: a próxima mudança de verdade é a que vale a exportação.
      c.concatAssinatura = assinaturaProjeto(pasta);
      c.editando = true;
      c.editorEdicao = 'concat';
      c.editandoDesde = agora();
      await salvar(c);
    });
    abrirConcat(config.concat, pasta);
    return { ...resumo(c), editor: 'concat', projetoConcat: path.basename(pasta) };
  }

  // Editar no editor pedido (por vídeo) ou, sem pedido, no padrão de Ajustes (Concat, ou CapCut).
  async function editar(taskId, editor) {
    if (editor !== undefined && editor !== null && editor !== 'concat' && editor !== 'capcut') throw erro('Escolha o Concat ou o CapCut');
    const qual = editor || (config.editor === 'capcut' ? 'capcut' : 'concat');
    return qual === 'capcut' ? editarNoCapcut(taskId) : editarNoConcat(taskId);
  }

  // Apaga o vídeo e as versões editadas; o original continua em Originais.
  async function remover(taskId) {
    const c = obterVideo(taskId);
    if (geracaoAtiva(taskId)) throw erro('Espere a geração no Wan terminar (ou dispense) antes de apagar este vídeo.', 409);
    // Sai do Telegram antes, fora da trava (quem tira do Telegram também usa a trava da captura).
    for (const a of c.arquivos) await antesDeRemover(c, a);
    await comTrava(taskId, async () => {
      // A pasta vai para a lixeira (some em 24 horas), para não perder o vídeo de vez por engano.
      await capturas.enviarPastaParaLixeira(c);
      // O projeto do Concat é do app (só guarda o caminho dos vídeos): também sai.
      if (c.projetoConcat) await fsp.rm(c.projetoConcat, { recursive: true, force: true }).catch((e) => console.error('Não consegui apagar o projeto do Concat:', e.message));
      apagarCaptura(taskId);
    });
    return { ok: true };
  }

  async function pararEdicao(taskId) {
    const c = obterVideo(taskId);
    await comTrava(taskId, async () => {
      c.editando = false;
      await salvar(c);
    });
    return resumo(c);
  }

  // Swaps e exportações ficam guardados até o usuário aprovar a versão para postar.
  async function gravarVersao(c, { origem, dados, nomeOriginal, papel = 'editado', prompt }) {
    const ext = path.extname(nomeOriginal).toLowerCase() || '.mp4';
    const prefixo = papel === 'swap' ? 'swap' : 'editado';
    return comTrava(c.taskId, async () => {
      const n = c.arquivos.filter((a) => a.nome.startsWith(`${prefixo}-`)).length + 1;
      const nome = `${prefixo}-${n}${ext}`;
      await fsp.mkdir(pastaDe(c), { recursive: true });
      if (origem) await fsp.copyFile(origem, path.join(pastaDe(c), nome));
      else await fsp.writeFile(path.join(pastaDe(c), nome), dados);
      // O swap do Wan guarda o prompt que gerou ele (cada geração fica com o seu); o cartão guarda o da mais recente.
      const promptWan = papel === 'swap' && typeof prompt === 'string' && prompt.trim() ? prompt.slice(0, 20000) : null;
      c.arquivos.push({ nome, url: null, tipo: 'video', papel, etapa: 'aprovada', formatos: [], datas: { aprovada: agora() }, status: 'salvo', erro: null, exportadoComo: path.basename(nomeOriginal), ...(promptWan ? { prompt: promptWan } : {}) });
      if (promptWan) c.prompt = promptWan;
      if (papel !== 'swap') c.editando = false;
      await salvar(c);
      return nome;
    });
  }

  async function versaoManual({ taskId, nome, dados, papel }) {
    const c = obterVideo(taskId);
    if (!EXT_VIDEO.test(String(nome ?? ''))) throw erro('Envie um vídeo .mp4, .mov, .webm, .m4v, .mkv ou .avi');
    if (!dados?.length) throw erro('Arquivo vazio');
    await gravarVersao(c, { dados, nomeOriginal: nome, papel: papel === 'swap' ? 'swap' : 'editado' });
    return resumo(c);
  }

  // Versão nova a partir de um arquivo no disco (ex.: o swap do Wan): copia sem carregar o vídeo na memória.
  async function adicionarVersao({ taskId, papel = 'editado', origem, nome = path.basename(origem), prompt }) {
    const c = obterVideo(taskId);
    return gravarVersao(c, { origem, nomeOriginal: nome, papel: papel === 'swap' ? 'swap' : 'editado', prompt });
  }

  // O Wan começou (ou falhou): o cartão guarda o prompt enviado, para o usuário ver o que tentou.
  async function guardarPrompt({ taskId, prompt }) {
    const c = obterVideo(taskId);
    if (typeof prompt !== 'string' || !prompt.trim()) return;
    await comTrava(taskId, async () => {
      c.prompt = prompt.slice(0, 20000);
      await salvar(c);
    });
  }

  async function aprovarVersao({ taskId, nome, formatos, documento }) {
    const c = obterVideo(taskId);
    await comTrava(taskId, async () => {
      const versoes = c.arquivos.filter((a) => a.status === 'salvo' && (a.papel === 'swap' || a.papel === 'editado'));
      const versao = nome === undefined ? ultimoSwap(c) : versoes.find((a) => a.nome === nome);
      if (!versao) throw erro('Envie o swap ou uma versão editada primeiro');
      if (versao.etapa === 'postada' || versao.telegram?.grupo === 'postar') return;
      const destinos = (Array.isArray(formatos) && formatos.length ? formatos : c.formatosPlanejados ?? []).filter((f) => formatosValidos.includes(f));
      if (!destinos.length) throw erro('Escolha o destino do vídeo (Reels, Stories…)');
      const anteriores = versoes.filter((a) => a !== versao && a.etapa === 'pronta');
      if (anteriores.some((a) => a.telegram?.grupo === 'postar' && !a.telegram.postadaEm)) {
        throw erro('Já existe uma versão deste vídeo no Telegram. Conclua a postagem dela primeiro.');
      }
      for (const anterior of anteriores) {
        anterior.etapa = 'aprovada';
        anterior.formatos = [];
        delete anterior.agenda;
      }
      c.formatosPlanejados = destinos;
      versao.formatos = destinos;
      // Como vai ao Telegram: documento (arquivo original, sem compressão) ou mídia.
      if (documento === true) versao.documento = true;
      else if (documento === false) delete versao.documento;
      // Lembra a última escolha para a próxima exportação automática sair igual.
      if (typeof documento === 'boolean' && documento !== config.documentoPadrao) {
        config.documentoPadrao = documento;
        gravar();
      }
      versao.etapa = 'pronta';
      versao.datas = { ...versao.datas, pronta: versao.datas?.pronta ?? agora() };
      c.editando = false;
      await salvar(c);
    });
    return resumo(c);
  }

  // Descobre de qual vídeo do app é a exportação, lendo o projeto do CapCut (que guarda o caminho de cada vídeo usado).
  function nomesDeVideoNoProjeto(valor, nomes = new Set()) {
    if (Array.isArray(valor)) {
      for (const x of valor) nomesDeVideoNoProjeto(x, nomes);
    } else if (valor && typeof valor === 'object') {
      for (const [chave, v] of Object.entries(valor)) {
        // Guarda o nome do arquivo e o caminho completo (o app acha o cartão pelo caminho de cada vídeo usado).
        if (chave === 'path' && typeof v === 'string' && EXT_VIDEO.test(v)) {
          nomes.add(v.split(/[\\/]/).pop().toLowerCase());
          nomes.add(v.replace(/\\/g, '/').toLowerCase());
        } else nomesDeVideoNoProjeto(v, nomes);
      }
    }
    return nomes;
  }

  function donoPeloProjeto(nomeExportado) {
    const base = path.parse(String(nomeExportado)).name;
    const candidatos = [...new Set([base, base.replace(/\s*\(\d+\)$/, '')])].filter(Boolean);
    const videosDoApp = todas().filter((c) => ehVideo(c) && (c.paraEditar?.length || c.arquivosCapcut?.length || c.projetoCapcut));
    // O projeto criado pelo app tem o mesmo nome da exportação: dono certo, sem ler caminhos.
    for (const candidato of candidatos) {
      const dono = videosDoApp.find((c) => c.projetoCapcut && c.projetoCapcut.toLowerCase() === candidato.toLowerCase());
      if (dono) return { projeto: true, video: dono };
    }
    let leu = false;
    let melhor = null;
    for (const candidato of candidatos) {
      try {
        const arquivoProjeto = path.join(config.pastaProjetos, candidato, 'draft_content.json');
        const info = fs.statSync(arquivoProjeto);
        if (!info.isFile() || info.size > 50 * 1024 * 1024) continue;
        const nomes = nomesDeVideoNoProjeto(JSON.parse(fs.readFileSync(arquivoProjeto, 'utf8')));
        leu = true;
        const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
        const dono = videosDoApp.find((c) => c.arquivosCapcut?.some((p) => nomes.has(norm(p))) || c.paraEditar?.some((n) => nomes.has(n.toLowerCase())));
        if (dono && (!melhor || info.mtimeMs > melhor.mtimeMs)) melhor = { video: dono, mtimeMs: info.mtimeMs };
      } catch {}
    }
    return { projeto: leu, video: melhor?.video ?? null };
  }

  // Sem o passo de aprovar: se o vídeo já tem destino, a versão nova entra pronta na fila.
  async function prontoSozinho(c, nomeDaVersao) {
    if (!config.prontoAoExportar || !c.formatosPlanejados?.length) return;
    // Vídeo já postado (ou na aba): a exportação nova espera aprovação, para não postar duas vezes (ex.: reabriu o projeto ou duplicou o projeto para outro vídeo).
    const jaPostado = c.arquivos.some((a) => a.etapa === 'postada');
    const naAba = c.arquivos.some((a) => a.telegram?.grupo === 'postar' && !a.telegram.postadaEm);
    if (jaPostado || naAba) {
      console.error(`A versão ficou aguardando aprovação (${c.titulo}): o vídeo já tem versão ${jaPostado ? 'postada' : 'na aba do Telegram'}.`);
      return;
    }
    try {
      await aprovarVersao({ taskId: c.taskId, nome: nomeDaVersao, documento: config.documentoPadrao });
    } catch (e) {
      console.error(`A versão ficou aguardando aprovação (${c.titulo}):`, e.message);
    }
  }

  // Depois de guardada no app, a exportação sai da pasta do CapCut (fica só no app).
  const tirarDaPastaDeExportacao = async (caminho) => {
    try {
      await fsp.rm(caminho, { force: true });
    } catch (e) {
      console.error('Não consegui tirar a exportação da pasta:', e.message);
    }
  };

  // Grava a exportação como versão do vídeo, tira o arquivo da pasta e marca pronto quando dá.
  async function aplicarExportado(video, caminho, nome) {
    const versao = await gravarVersao(video, { origem: caminho, nomeOriginal: nome });
    await tirarDaPastaDeExportacao(caminho);
    await prontoSozinho(video, versao);
  }

  // Um vídeo exportado que chegou: vai para o vídeo dono do projeto, ou espera o usuário escolher.
  async function receber(nome) {
    const caminho = path.join(config.pastaExport, nome);
    const { projeto, video } = donoPeloProjeto(nome);
    if (video) {
      await aplicarExportado(video, caminho, nome);
      return;
    }
    // Projeto lido, mas sem vídeo do app: é um vídeo de fora, não do que está em edição.
    if (!projeto) {
      const editando = todas().filter((c) => ehVideo(c) && c.editando && editorDoCartao(c) === 'capcut');
      if (editando.length === 1) {
        await aplicarExportado(editando[0], caminho, nome);
        return;
      }
    }
    const info = fs.statSync(caminho);
    config.chegados.push({ id: crypto.randomUUID(), nome, tamanho: info.size, chegouEm: agora() });
    gravar();
  }

  async function resolverChegado({ id, taskId, descartar }) {
    const chegado = config.chegados.find((x) => x.id === id);
    if (!chegado) throw erro('Esse vídeo não está mais na lista', 404);
    if (!descartar) {
      const c = obterVideo(taskId);
      const caminho = path.join(config.pastaExport, chegado.nome);
      if (!fs.existsSync(caminho)) throw erro('O arquivo saiu da pasta de exportação');
      await aplicarExportado(c, caminho, chegado.nome);
    }
    config.chegados = config.chegados.filter((x) => x !== chegado);
    gravar();
    return publico();
  }

  const caminhoChegado = (id) => {
    const chegado = config.chegados.find((x) => x.id === id);
    return chegado ? { base: config.pastaExport, nome: chegado.nome } : null;
  };

  // ---------- Importar uma pasta de vídeos feitos fora do app ----------
  // A última análise fica em memória. O caminho completo só sai daqui: a tela pede os arquivos pelo id.
  let ultimaAnalise = null;

  // Hash de um arquivo, lido em pedaços (um vídeo grande não entra inteiro na memória).
  async function digerir(caminho, algoritmo) {
    const hash = crypto.createHash(algoritmo);
    for await (const pedaco of fs.createReadStream(caminho)) hash.update(pedaco);
    return hash.digest('hex');
  }

  // Os vídeos da pasta: direto nela e nas subpastas de 1 nível.
  async function listarVideosDaPasta(raiz) {
    const achados = [];
    for (const item of await fsp.readdir(raiz, { withFileTypes: true })) {
      if (item.isFile() && EXT_VIDEO.test(item.name)) {
        achados.push({ caminho: path.join(raiz, item.name), nome: item.name });
      } else if (item.isDirectory()) {
        const dentro = await fsp.readdir(path.join(raiz, item.name), { withFileTypes: true }).catch(() => []);
        for (const f of dentro) {
          if (f.isFile() && EXT_VIDEO.test(f.name)) achados.push({ caminho: path.join(raiz, item.name, f.name), nome: `${item.name}/${f.name}` });
        }
      }
    }
    return achados.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }

  // Lê a pasta: o papel de cada vídeo (pelo nome), as medidas, se já está no app e se já foi postado (pelo nome).
  // O original de cada swap é escolhido na tela, pela miniatura (sem comparar som nem imagem).
  async function analisarPasta({ pasta } = {}) {
    const texto = typeof pasta === 'string' ? pasta.trim() : '';
    if (!texto) throw erro('Escolha a pasta dos vídeos');
    const raiz = path.resolve(texto);
    const info = await fsp.stat(raiz).catch(() => null);
    if (!info?.isDirectory()) throw erro('Pasta não encontrada', 404);

    const arquivos = [];
    for (const [i, { caminho, nome }] of (await listarVideosDaPasta(raiz)).entries()) {
      const papel = papelPeloNome(nome);
      const item = { id: String(i), nome, papel, caminho, duracao: null, largura: null, altura: null, tamanho: null, noApp: null, hash: null };
      arquivos.push(item);
      // Arquivo que não se mede ou não se lê fica sem medidas, e a análise segue.
      try {
        item.tamanho = (await fsp.stat(caminho)).size;
        const medidas = await ffmpeg.medirVideo(caminho);
        if (medidas) Object.assign(item, { duracao: medidas.duracao, largura: medidas.largura, altura: medidas.altura });
        if (papel === 'original') {
          // Mesmo cálculo do original guardado (sha256, 24 primeiros dígitos).
          item.hash = (await digerir(caminho, 'sha256')).slice(0, 24);
          item.noApp = originais.listar().some((o) => o.tipo === 'video' && o.hash === item.hash) ? 'original' : null;
        } else {
          item.hash = await digerir(caminho, 'sha1');
          // acharRepetido só lê o tamanho de `dados`: passa só isso, sem carregar o vídeo na memória.
          item.noApp = (await capturas.acharRepetido({ length: item.tamanho }, item.hash)) ? 'swap' : null;
        }
      } catch (e) {
        // Sem o FFmpeg nada da análise funciona: a tela pede para instalar. Outro erro só deixa este arquivo sem medidas.
        if (e.codigo === ffmpeg.SEM_FFMPEG) throw e;
        console.error(`Não consegui analisar ${nome}:`, e.message);
      }
    }

    // Postado pelo nome vale só para swap (o original é o que se guardou, não o que se postou).
    const postadosPeloNome = arquivos.filter((a) => a.papel === 'swap' && pareceJaPostado(a.nome.split('/').pop())).map((a) => a.id);

    ultimaAnalise = { pasta: raiz, arquivos };
    return {
      pasta: raiz,
      arquivos: arquivos.map(({ id, nome, papel, duracao, largura, altura, tamanho, noApp }) => ({ id, nome, papel, duracao, largura, altura, tamanho, noApp })),
      postadosPeloNome,
    };
  }

  // O caminho completo de um arquivo da última análise (null se o id não existe).
  function caminhoDaAnalise(id) {
    return ultimaAnalise?.arquivos.find((a) => a.id === String(id))?.caminho ?? null;
  }

  // Data de um vídeo já postado: meio-dia local do dia escolhido (hoje ou antes). Sem data, agora.
  function dataJaPostada(texto) {
    if (texto === undefined || texto === null || texto === '') return new Date().toISOString();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof texto === 'string' ? texto : '');
    if (!m) throw erro('Data de postagem inválida');
    const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const quando = new Date(ano, mes - 1, dia, 12);
    const existe = quando.getFullYear() === ano && quando.getMonth() === mes - 1 && quando.getDate() === dia;
    if (!existe || m[0] > ymd(new Date())) throw erro('Data de postagem inválida');
    return quando.toISOString();
  }

  // Cartão novo que não chegou a ganhar o swap (erro no meio): sai da biblioteca como um vídeo apagado.
  async function descartarCartao(c) {
    await comTrava(c.taskId, () => capturas.enviarPastaParaLixeira(c));
    apagarCaptura(c.taskId);
  }

  // Importa os itens escolhidos na análise. Cada swap vira um cartão (com o original, se tiver) e a versão do swap.
  // Já postado vai direto para Postadas; o resto fica aprovado para editar no CapCut. Um erro num item não para os outros.
  async function importarPasta({ pasta, modeloId, itens, guardarOriginais } = {}) {
    const analise = ultimaAnalise;
    const pastaPedida = typeof pasta === 'string' ? pasta.trim() : '';
    if (!analise || !pastaPedida || path.resolve(pastaPedida).toLowerCase() !== analise.pasta.toLowerCase()) throw erro('Analise a pasta de novo');
    if (!modeloId || !existeModelo(modeloId)) throw erro('Modelo não encontrada');
    const porId = new Map(analise.arquivos.map((a) => [a.id, a]));
    const resultado = { cartoes: 0, postados: 0, paraEditar: 0, originaisGuardados: 0, repetidos: [], erros: [] };
    const guardados = new Set();

    // Põe o original em Vídeos originais (reaproveita o que já está lá). Sem trava: quem chama não tem cartão em jogo.
    async function guardarOriginal(a) {
      const existente = originais.listar().find((o) => o.tipo === 'video' && o.hash === a.hash);
      const original = existente ?? originais.adicionar({ nome: a.nome, tipo: 'video', dados: await fsp.readFile(a.caminho) });
      guardados.add(original.id);
      return original;
    }

    for (const item of Array.isArray(itens) ? itens : []) {
      const swap = porId.get(String(item?.swap ?? ''));
      const nome = swap?.nome ?? String(item?.swap ?? '');
      let cartao = null;
      let novo = false;
      try {
        if (!swap) throw erro('Este arquivo não está na análise da pasta');
        if (!fs.existsSync(swap.caminho)) throw erro('O arquivo saiu da pasta');
        const destino = item.destino;
        if (typeof destino !== 'string' || destino === 'telegram' || !formatosValidos.includes(destino)) throw erro('Escolha o destino do vídeo (Reels, Stories…)');
        const jaPostado = item.jaPostado === true;
        const quando = jaPostado ? dataJaPostada(item.postadaEm) : null;

        // Swap que já está no app: não entra de novo.
        // Reaproveita o hash da análise (sha1 do swap) se o arquivo não mudou de tamanho desde então.
        const tamanhoAgora = (await fsp.stat(swap.caminho)).size;
        const hashSwap = swap.papel !== 'original' && swap.hash && swap.tamanho === tamanhoAgora ? swap.hash : await digerir(swap.caminho, 'sha1');
        const igual = await capturas.acharRepetido({ length: tamanhoAgora }, hashSwap);
        if (igual) {
          resultado.repetidos.push(nome);
          continue;
        }

        const origem = item.original ? porId.get(String(item.original)) : null;
        if (item.original && !origem) throw erro('O original não está na análise da pasta');
        if (origem) {
          const original = await guardarOriginal(origem);
          // Mesma modelo e mesmo original: usa o cartão que já existe, sem criar outro.
          const existente = todas().find((c) => ehVideo(c) && c.modeloId === modeloId && c.origem?.video === original.id && !c.arquivos.some((a) => a.etapa === 'postada'));
          if (existente) {
            cartao = existente;
          } else {
            const titulo = path.parse(origem.nome).name;
            cartao = obterVideo((await cartaoDoOriginal(original, { titulo, nomeBase: titulo, modeloId, formatos: [destino] })).taskId);
            novo = true;
          }
        } else {
          cartao = obterVideo((await cartaoSemOriginal({ titulo: path.parse(nome).name, modeloId, formatos: [destino] })).taskId);
          novo = true;
        }

        // gravarVersao já usa a trava do cartão: por isso fica fora dela.
        const nomeVersao = await gravarVersao(cartao, { origem: swap.caminho, nomeOriginal: nome, papel: 'swap' });
        await comTrava(cartao.taskId, async () => {
          const versao = cartao.arquivos.find((a) => a.nome === nomeVersao);
          // Cartão que já existia mantém o destino planejado dele.
          if (novo) cartao.formatosPlanejados = [destino];
          if (jaPostado) {
            versao.formatos = [destino];
            versao.datas = { ...versao.datas, pronta: quando };
            capturas.marcarPostada(versao, quando);
          }
          await salvar(cartao);
        });
        if (novo) resultado.cartoes++;
        if (jaPostado) resultado.postados++;
        else resultado.paraEditar++;
      } catch (e) {
        if (novo && cartao) await descartarCartao(cartao).catch(() => {});
        resultado.erros.push({ nome, motivo: e.message });
      }
    }

    for (const id of Array.isArray(guardarOriginais) ? guardarOriginais : []) {
      const a = porId.get(String(id));
      try {
        if (!a) throw erro('Este arquivo não está na análise da pasta');
        await guardarOriginal(a);
      } catch (e) {
        resultado.erros.push({ nome: a?.nome ?? String(id), motivo: e.message });
      }
    }
    resultado.originaisGuardados = guardados.size;
    return resultado;
  }

  // Projetos do Concat que estão sendo exportados agora (a varredura não começa outra exportação do mesmo).
  const exportandoAgora = new Set();
  // Exportação que falhou espera 1 minuto antes de tentar de novo (sem abrir o Concat a cada varredura).
  const falhouEm = new Map();

  // O cache do projeto (prévias que o Concat faz para tocar liso) só ocupa espaço depois de fechar: o Concat refaz ao reabrir.
  const limparCacheConcat = (pasta) => fsp.rm(path.join(pasta, 'cache'), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});

  // Um cartão em edição no Concat: quando a janela do projeto fecha, exporta sozinho (se o projeto mudou) e traz o editado de volta.
  async function vigiarCartaoConcat(c) {
    if (exportandoAgora.has(c.taskId)) return;
    if (Date.now() - (falhouEm.get(c.taskId) ?? 0) < 60000) return;
    const pasta = c.projetoConcat;
    if (projetoAberto(pasta)) return;
    // Logo depois de abrir, a janela ainda está subindo: só julga que fechou depois de 20 s.
    if (Date.now() - Date.parse(c.editandoDesde) < 20000) return;
    if (assinaturaProjeto(pasta) === c.concatAssinatura) {
      // Fechou sem mudar nada: não há o que exportar.
      await comTrava(c.taskId, async () => {
        c.editando = false;
        await salvar(c);
      });
      await limparCacheConcat(pasta);
      return;
    }
    exportandoAgora.add(c.taskId);
    const saida = path.join(pasta, `exportado-${Date.now()}.mp4`);
    try {
      await comTrava(c.taskId, async () => {
        c.exportandoConcat = true;
        await salvar(c);
      });
      // Sem o U+FE0F, o título sai com o emoji de iPhone (o certo) em vez do do Windows.
      await tirarFE0F(pasta);
      let resultado = null;
      await concat.sessao(async (tool) => {
        await tool('project_open', { path: pasta });
        try {
          const { job } = await tool('export_start', { path: pasta, output: saida });
          do {
            resultado = await tool('export_wait', { job, timeoutSeconds: 600 });
          } while (resultado?.state === 'running');
        } finally {
          // Não salva de novo: o projeto fica como o usuário deixou.
          await tool('project_close', { path: pasta, save: false }).catch(() => {});
        }
      });
      if (resultado?.state !== 'done') throw erro(String(resultado?.error ?? `A exportação do Concat terminou sem vídeo (${resultado?.state ?? 'sem resposta'}).`));
      // Fora da trava: gravarVersao já usa a trava do cartão.
      await aplicarExportado(c, saida, `${path.basename(pasta)}.mp4`);
      c.concatAssinatura = assinaturaProjeto(pasta);
      falhouEm.delete(c.taskId);
      await limparCacheConcat(pasta);
    } catch (e) {
      // Fica "editando": tenta de novo daqui a 1 minuto. Exportação pela metade sai da pasta do projeto.
      falhouEm.set(c.taskId, Date.now());
      await fsp.rm(saida, { force: true }).catch(() => {});
      console.error(`Não consegui trazer o vídeo do Concat (${c.titulo}):`, e.message);
    } finally {
      exportandoAgora.delete(c.taskId);
      await comTrava(c.taskId, async () => {
        c.exportandoConcat = false;
        await salvar(c);
      });
    }
  }

  async function vigiarConcat() {
    for (const c of todas().filter((x) => ehVideo(x) && x.editando && x.projetoConcat && editorDoCartao(x) === 'concat')) {
      try {
        await vigiarCartaoConcat(c);
      } catch (e) {
        console.error(`Concat (${c.titulo}):`, e.message);
      }
    }
  }

  // Varredura: só importa quando o tamanho fica igual em duas leituras seguidas (o CapCut terminou de gravar).
  const anteriores = new Map();
  let varrendo = false;
  async function varrer() {
    if (varrendo) return;
    varrendo = true;
    try {
      // Sem a pasta de exportação (ex.: só se usa o Concat) a varredura segue para o Concat.
      let nomes = [];
      try {
        nomes = await fsp.readdir(config.pastaExport);
      } catch {}
      for (const nome of nomes) {
        if (!EXT_VIDEO.test(nome)) continue;
        let info;
        try {
          info = await fsp.stat(path.join(config.pastaExport, nome));
        } catch {
          continue;
        }
        const atual = marca(info);
        if (config.vistos[nome] === atual || !info.size) continue;
        if (anteriores.get(nome) !== atual) {
          anteriores.set(nome, atual);
          continue;
        }
        anteriores.delete(nome);
        config.vistos[nome] = atual;
        gravar();
        try {
          await receber(nome);
        } catch (e) {
          console.error(`Não consegui importar ${nome}:`, e.message);
          // Falhou (ex.: arquivo ainda preso): esquece que já viu, para tentar de novo na próxima varredura.
          delete config.vistos[nome];
          gravar();
        }
      }
      await vigiarConcat();
    } finally {
      varrendo = false;
    }
  }

  const temporizador = intervalo ? setInterval(() => varrer().catch((e) => console.error(e)), intervalo) : null;
  temporizador?.unref?.();

  return { publico, definirPastas, criar, criarDoOriginal, criarVariosDoOriginal, obter: obterVideo, caminhoOriginal, editarDados, editar, editarNoCapcut, pararEdicao, remover, versaoManual, adicionarVersao, guardarPrompt, aprovarVersao, resolverChegado, caminhoChegado, tirarDaPastaDeExportacao, analisarPasta, caminhoDaAnalise, importarPasta, varrer, vigiarConcat, parar: () => clearInterval(temporizador) };
}

module.exports = { criarVideos };
