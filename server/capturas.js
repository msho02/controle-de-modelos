// Dono do capture.json: todas as capturas (gerações, vídeos, fotos enviadas à mão) vivem aqui, em memória e em
// biblioteca/<dia>/<taskId>/capture.json. Quem quer mudar uma captura passa por estas funções (e pela trava).
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { erro, chaveDe, ymd } = require('./base');
const { nomeSeguro } = require('./metadados');
const { ehVideo, ehFoto, curto, destinoPrincipal } = require('./public/destinos');

const UM_DIA = 24 * 60 * 60 * 1000;
const NOMES_ETAPA = { nova: 'em revisão', aprovada: 'aprovada', pronta: 'na fila', postada: 'postada' };
const sha1 = (dados) => crypto.createHash('sha1').update(dados).digest('hex');

// Dia preso e posição na fila só valem para o que está na fila (pronta). Postada, aprovada, reprovada etc. não podem
// ficar com dia marcado (o detalhe mostraria "O bot publicará nesta data"). Devolve true se mudou algo.
function limparForaDaFila(c) {
  let mudou = false;
  for (const a of c.arquivos) {
    if (a.etapa === 'pronta' || (a.agenda === undefined && a.ordem === undefined)) continue;
    delete a.agenda;
    delete a.ordem;
    mudou = true;
  }
  return mudou;
}

// biblioteca: a pasta dos dados. relogio: função que devolve a data de agora (os testes podem trocar).
// Quem sabe de fora do assunto vem por função: modeloUnica() (id da única modelo cadastrada, ou null),
// existeModelo(id), existeOriginal(id) e grupoExiste(id).
function criarCapturas({ biblioteca, temporarios, relogio = () => new Date(), formatosValidos, modeloUnica, existeModelo, existeOriginal, grupoExiste }) {
  // Sobe a cada gravação e a cada captura que entra ou sai: quem guarda um resultado pronto (a lista da tela) sabe quando refazer.
  let versao = 0;
  const mapa = new (class extends Map {
    set(k, v) { versao++; return super.set(k, v); }
    delete(k) { versao++; return super.delete(k); }
  })();
  const trava = new Map();
  const iso = () => relogio().toISOString();
  // Quem quer saber de cada gravação (as pastas por modelo). Fica um aviso vazio até alguém se ligar.
  let aoSalvar = () => {};

  // Operações da mesma tarefa rodam em ordem para não sobrescrever o capture.json.
  function comTrava(taskId, fn) {
    const resultado = (trava.get(taskId) ?? Promise.resolve()).then(fn);
    trava.set(taskId, resultado.catch(() => {}));
    return resultado;
  }

  const pastaDe = (c) => path.join(biblioteca, c.dia, c.taskId);

  const obter = (taskId) => mapa.get(taskId);
  const todas = () => [...mapa.values()];
  const remover = (taskId) => mapa.delete(taskId);

  function acharArquivo(taskId, nome) {
    const c = mapa.get(taskId);
    const a = c?.arquivos.find((x) => x.nome === nome);
    return a ? { c, a } : null;
  }

  // A mídia pela chave 'taskId/nome'. Chave sem barra não acha nada.
  function acharPorChave(chave) {
    const texto = String(chave ?? '');
    const i = texto.indexOf('/');
    return i < 0 ? null : acharArquivo(texto.slice(0, i), texto.slice(i + 1));
  }

  // Com uma modelo só cadastrada, tudo é dela (não fica nada "sem modelo"), a não ser que o usuário tenha tirado a modelo
  // de propósito (semModelo). Vale a cada gravação, porque a segunda modelo pode ser apagada depois e uma captura nova
  // (ou um vídeo criado sem modelo) passa a ser da que sobrou.
  function adotarModeloUnica(c) {
    if (c.modeloId || c.semModelo) return;
    const dona = modeloUnica();
    if (dona) c.modeloId = dona;
  }

  async function salvar(c) {
    versao++;
    adotarModeloUnica(c);
    limparForaDaFila(c);
    const pasta = pastaDe(c);
    await fsp.mkdir(pasta, { recursive: true });
    const destino = path.join(pasta, 'capture.json');
    const tmp = path.join(temporarios, `${crypto.randomUUID()}.json`);
    await fsp.writeFile(tmp, JSON.stringify(c, null, 2));
    // No Windows o antivírus ou o indexador às vezes segura o arquivo por instantes: tenta de novo antes de desistir.
    for (let tentativa = 1; ; tentativa++) {
      try {
        await fsp.rename(tmp, destino);
        break;
      } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || tentativa >= 5) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    await indexarTamanhos(c).catch(() => {});
    versao++;
    aoSalvar();
  }

  function novaCaptura(taskId) {
    return { taskId, criadoEm: iso(), dia: ymd(relogio()), prompt: null, arquivos: [] };
  }

  function obterOuCriar(taskId) {
    let c = mapa.get(taskId);
    if (!c) {
      c = novaCaptura(taskId);
      mapa.set(taskId, c);
    }
    return c;
  }

  function definirModelo(c, modeloId) {
    if (modeloId === undefined) return;
    if (modeloId && !existeModelo(modeloId)) return;
    c.modeloId = modeloId || null;
  }

  function registrarOrigem(c, origem) {
    if (!origem) return;
    const valida = (id) => (id && existeOriginal(id) ? id : null);
    c.origem = Object.fromEntries(['referencia', 'rosto', 'video'].map((campo) => [campo, valida(origem[campo]) ?? c.origem?.[campo] ?? null]));
  }

  // Procura um arquivo salvo igual ao que chegou (mesmos bytes), para não guardar duas vezes.
  // Cache caminho -> { tamanho, mtimeMs, hash }: só lê do disco quando o tamanho bate e o arquivo mudou.
  const hashesEmDisco = new Map();
  async function hashDoArquivo(caminho, st) {
    const antigo = hashesEmDisco.get(caminho);
    if (antigo && antigo.tamanho === st.size && antigo.mtimeMs === st.mtimeMs) return antigo.hash;
    const hash = sha1(await fsp.readFile(caminho));
    hashesEmDisco.set(caminho, { tamanho: st.size, mtimeMs: st.mtimeMs, hash });
    return hash;
  }

  function ondeEstaArquivo(a) {
    const destino = destinoPrincipal(a) ?? a.formatos?.find((f) => curto(f));
    return `${destino ? curto(destino) : 'Biblioteca'} · ${NOMES_ETAPA[a.etapa] ?? a.etapa}`;
  }

  // Tamanho de cada arquivo salvo, em memória (chave da mídia -> bytes): a importação só vai ao disco
  // nos que têm o mesmo tamanho do que chegou. Atualiza a cada gravação do cartão (salvar) e na partida.
  const tamanhos = new Map();
  async function indexarTamanhos(c) {
    for (const a of c.arquivos) {
      const chave = chaveDe(c, a);
      const st = a.status === 'salvo' ? await fsp.stat(path.join(pastaDe(c), a.nome)).catch(() => null) : null;
      if (st?.isFile()) tamanhos.set(chave, st.size);
      else tamanhos.delete(chave);
    }
  }
  let indiceInicial = Promise.resolve();

  async function acharRepetido(dados, hashRecebido) {
    await indiceInicial;
    for (const c of mapa.values()) {
      for (const a of c.arquivos) {
        if (a.status !== 'salvo') continue;
        if (a.hashOrigem === hashRecebido) return { taskId: c.taskId, nome: a.nome, onde: ondeEstaArquivo(a) };
        // Tamanho conhecido e diferente: nem olha o disco. Igual (ou ainda desconhecido): confere no disco como antes.
        const conhecido = tamanhos.get(chaveDe(c, a));
        if (conhecido !== undefined && conhecido !== dados.length) continue;
        const caminho = path.join(pastaDe(c), a.nome);
        const st = await fsp.stat(caminho).catch(() => null);
        if (!st?.isFile() || st.size !== dados.length) continue;
        if (await hashDoArquivo(caminho, st).catch(() => null) === hashRecebido) return { taskId: c.taskId, nome: a.nome, onde: ondeEstaArquivo(a) };
      }
    }
    return null;
  }

  function resumo(c) {
    const pasta = path.relative(biblioteca, pastaDe(c)).split(path.sep).join('/');
    const {
      workflowId, workflowNome, tipo: tipoLegado, datasetImportadoEm, datasetLote,
      ...publico
    } = c;
    const arquivos = (c.arquivos ?? []).flatMap((a) => {
      const formatos = (a.formatos ?? []).filter((f) => f !== 'dataset');
      if (a.formatos?.includes('dataset') && !formatos.length) return [];
      const { url, loteDataset, numeroDataset, ordemDataset, gatilhoLegenda, revisarLegenda, ...arquivo } = a;
      return [{
        ...arquivo,
        ...(a.status === 'pendente' ? { status: 'erro', erro: 'Esta geração antiga não pode mais ser baixada.' } : {}),
        formatos,
      }];
    });
    const formatosPlanejados = (c.formatosPlanejados ?? []).filter((f) => f !== 'dataset');
    return {
      ...publico,
      pasta,
      ...(c.formatosPlanejados ? { formatosPlanejados } : {}),
      arquivos,
    };
  }

  // Arquivo enviado à mão (como um Reels editado fora do app): entra salvo e já com destino.
  async function registrarManual({ nome, dados, arquivoLocal, formatos, origemVideo, titulo, modeloId, grupo, extras, hashOrigem }) {
    const nomeArquivo = nomeSeguro(nome);
    if (!ehFoto(nomeArquivo) && !ehVideo(nomeArquivo)) throw erro('Formato não suportado');
    if (ehVideo(nomeArquivo) && formatos.includes('sheets')) throw erro('Sheets aceita só fotos.');
    if (!arquivoLocal && !dados?.length) throw erro('Arquivo vazio');
    const validos = formatos.filter((f) => formatosValidos.includes(f));
    const c = novaCaptura(`manual-${crypto.randomUUID()}`);
    if (ehVideo(nomeArquivo) && typeof titulo === 'string' && titulo.trim()) c.titulo = titulo.trim().slice(0, 200);
    registrarOrigem(c, { video: origemVideo });
    definirModelo(c, modeloId || undefined);
    c.arquivos.push({
      nome: nomeArquivo,
      tipo: ehVideo(nomeArquivo) ? 'video' : 'imagem',
      etapa: validos.length ? 'pronta' : 'aprovada',
      formatos: validos,
      datas: { [validos.length ? 'pronta' : 'aprovada']: iso() },
      status: 'salvo',
      erro: null,
      // Sheet enviada à mão começa com o nome do arquivo; dá para renomear depois.
      ...(validos.includes('sheets') ? { titulo: path.parse(String(nome)).name.slice(0, 120), grupo: grupo && grupoExiste(grupo) ? grupo : null } : {}),
      ...(hashOrigem ? { hashOrigem } : {}),
      ...(extras ?? {}),
    });
    // Uma cópia grande só aparece nas consultas depois de estar inteira e com o cadastro salvo.
    const pasta = pastaDe(c);
    const alvo = path.join(pasta, nomeArquivo);
    try {
      await fsp.mkdir(pasta, { recursive: true });
      if (arquivoLocal) await fsp.copyFile(arquivoLocal, alvo, fs.constants.COPYFILE_EXCL);
      else await fsp.writeFile(alvo, dados);
      await salvar(c);
      mapa.set(c.taskId, c);
    } catch (e) {
      await fsp.rm(alvo, { force: true }).catch(() => {});
      await fsp.rmdir(pasta).catch(() => {});
      throw e;
    }
    return resumo(c);
  }

  // Foto gerada pelo app entra em Revisar com o prompt. Um destino informado já fica marcado para a aprovação.
  async function registrarFotoGerada({ nome, dados, prompt, modeloId, formatos, grupo, taskId = `realsnap-${crypto.randomUUID()}`, referenciaId, edicao }) {
    const nomeArquivo = nomeSeguro(nome);
    const validos = (formatos ?? []).filter((f) => formatosValidos.includes(f));
    if (mapa.has(taskId)) throw erro('Esta geração já foi salva.', 409);
    const c = novaCaptura(taskId);
    c.prompt = String(prompt);
    if (edicao) c.edicao = edicao;
    definirModelo(c, modeloId || undefined);
    if (referenciaId) registrarOrigem(c, { referencia: referenciaId });
    c.arquivos.push({ nome: nomeArquivo, tipo: 'imagem', etapa: 'nova', formatos: validos, datas: {}, status: 'salvo', erro: null,
      ...(validos.includes('sheets') ? { titulo: 'RealSnap', grupo: grupo && grupoExiste(grupo) ? grupo : null } : {}) });
    const pasta = pastaDe(c);
    const foto = path.join(pasta, nomeArquivo);
    const texto = path.join(pasta, 'prompt.txt');
    await fsp.mkdir(pasta, { recursive: true });
    try {
      await fsp.writeFile(foto, dados);
      await fsp.writeFile(texto, c.prompt);
      await salvar(c);
      mapa.set(c.taskId, c);
    } catch (e) {
      await Promise.allSettled([fsp.rm(foto, { force: true }), fsp.rm(texto, { force: true })]);
      await fsp.rmdir(pasta).catch(() => {});
      throw e;
    }
    return resumo(c);
  }

  // Cópia pronta da mídia para outro destino: arquivo próprio (hard link), então apagar o original não a afeta.
  // Não leva telegram, agenda, ordem nem copias. Chamar dentro da trava da captura.
  async function copiarParaDestino(c, a, destino, extra = {}) {
    const { name, ext } = path.parse(a.nome);
    let nome = `${name}-${destino}${ext}`;
    for (let n = 2; c.arquivos.some((x) => x.nome === nome); n++) nome = `${name}-${destino}-${n}${ext}`;
    const origem = path.join(pastaDe(c), a.nome);
    const alvo = path.join(pastaDe(c), nome);
    await fsp.link(origem, alvo).catch(() => fsp.copyFile(origem, alvo));
    c.arquivos.push({ nome, tipo: a.tipo, etapa: 'pronta', formatos: [destino], datas: { pronta: iso() }, status: 'salvo', erro: null, ...(a.legenda ? { legenda: a.legenda } : {}), ...extra });
    return nome;
  }

  // Cópia pronta de mídias de outras gerações numa geração nova, da outra modelo (uma geração para o pedido inteiro).
  // itens: [{ c, a }] das origens (já conferidas). Devolve { taskId, copias: [{ nome, origem }], falhas }.
  // Se nada foi copiado, não sobra geração nova. Chamar fora da trava das origens (só lê o arquivo de cada uma).
  async function copiarParaModelo(itens, { modeloId, destino }) {
    const c = obterOuCriar(`copia-${crypto.randomUUID()}`);
    const pasta = pastaDe(c);
    const copias = [];
    const falhas = [];
    try {
      await fsp.mkdir(pasta, { recursive: true });
      for (const { c: origem, a } of itens) {
        const { name, ext } = path.parse(a.nome);
        let nome = a.nome;
        for (let n = 2; c.arquivos.some((x) => x.nome === nome); n++) nome = `${name}-${n}${ext}`;
        const de = path.join(pastaDe(origem), a.nome);
        const alvo = path.join(pasta, nome);
        try {
          await fsp.link(de, alvo).catch(() => fsp.copyFile(de, alvo));
        } catch {
          falhas.push({ nome: a.nome, motivo: 'Não consegui copiar o arquivo' });
          continue;
        }
        c.arquivos.push({ nome, tipo: a.tipo, etapa: 'pronta', formatos: [destino], datas: { pronta: iso() }, status: 'salvo', erro: null, ...(a.legenda ? { legenda: a.legenda } : {}), ...(a.documento ? { documento: true } : {}) });
        copias.push({ nome, origem: { taskId: origem.taskId, nome: a.nome, modeloId: origem.modeloId ?? null } });
      }
      if (!copias.length) {
        mapa.delete(c.taskId);
        await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
        return { copias, falhas };
      }
      definirModelo(c, modeloId);
      c.prompt = itens.find((x) => x.a.nome === copias[0].origem.nome && x.c.taskId === copias[0].origem.taskId)?.c.prompt ?? null;
      c.origem = { copiaDe: copias.map((x) => x.origem) };
      await salvar(c);
      if (c.prompt) await fsp.writeFile(path.join(pasta, 'prompt.txt'), c.prompt);
      return { taskId: c.taskId, copias, falhas };
    } catch (e) {
      // Erro de verdade: a geração nova não fica pela metade (a pasta é só dela).
      mapa.delete(c.taskId);
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }

  // Marca a mídia como postada (conta nas metas). Devolve false se ela já estava postada. Chamar dentro da trava.
  function marcarPostada(a, quando = iso()) {
    if (a.etapa === 'postada') return false;
    a.etapa = 'postada';
    a.datas = { ...a.datas, postada: quando };
    return true;
  }

  // Volta uma mídia postada para a fila (etapa "pronta"), sem mexer no arquivo. Devolve false se ela não estava postada.
  // Chamar dentro da trava.
  function desmarcarPostada(a) {
    if (a.etapa !== 'postada') return false;
    a.etapa = 'pronta';
    const { postada, ...datas } = a.datas ?? {};
    a.datas = datas;
    return true;
  }

  // ---------- Lixeira (esvaziada depois de 24 horas) ----------

  // Renomeia com nova tentativa: no Windows o antivírus ou o indexador segura o arquivo por instantes (espera cresce a cada volta).
  async function renomearComTentativas(de, para) {
    for (let tentativa = 1; ; tentativa++) {
      try {
        await fsp.rename(de, para);
        return;
      } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || tentativa >= 5) throw e;
        await new Promise((r) => setTimeout(r, 200 * tentativa));
      }
    }
  }

  // Reprovar leva o arquivo para a lixeira, para o "Desfazer" devolver o arquivo de verdade. Chamar dentro da trava.
  async function enviarParaLixeira(c, arquivo) {
    const origem = path.join(pastaDe(c), arquivo.nome);
    const destinoLixeira = path.join(biblioteca, '.lixeira', c.taskId, arquivo.nome);
    await fsp.mkdir(path.dirname(destinoLixeira), { recursive: true });
    try {
      await renomearComTentativas(origem, destinoLixeira);
    } catch (e) {
      if (e.code === 'EXDEV') {
        // Outro disco: copia para a lixeira e só depois apaga a original.
        await fsp.copyFile(origem, destinoLixeira);
        await fsp.rm(origem, { force: true, maxRetries: 3, retryDelay: 200 });
      } else if (e.code !== 'ENOENT') {
        // Qualquer outro erro: não apaga nada, o arquivo continua no lugar.
        throw e;
      }
      // ENOENT: o arquivo já tinha sumido, segue como excluído.
    }
    if (fs.existsSync(destinoLixeira)) {
      const agoraMs = new Date();
      await fsp.utimes(destinoLixeira, agoraMs, agoraMs).catch(() => {});
    }
    arquivo.status = 'excluido';
  }

  // Apagar um vídeo: a pasta inteira (com o original e as versões) vai para a lixeira, com o nome do cartão.
  // A data da pasta é a de agora, para a lixeira esvaziar 24 horas depois. Chamar dentro da trava.
  async function enviarPastaParaLixeira(c) {
    const origem = pastaDe(c);
    if (!fs.existsSync(origem)) return;
    const lixeira = path.join(biblioteca, '.lixeira');
    let destino = path.join(lixeira, c.taskId);
    if (fs.existsSync(destino)) destino = path.join(lixeira, `${c.taskId}-${Date.now()}`);
    await fsp.mkdir(lixeira, { recursive: true });
    try {
      await renomearComTentativas(origem, destino);
    } catch (e) {
      if (e.code !== 'EXDEV') throw erro('Não consegui mover a pasta para a lixeira: feche o vídeo em outros programas (ex.: CapCut) e tente de novo.', 409);
      // Outro disco: copia a pasta inteira e só depois apaga a original.
      await fsp.cp(origem, destino, { recursive: true });
      await fsp.rm(origem, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
    const agoraDate = new Date();
    await fsp.utimes(destino, agoraDate, agoraDate);
  }

  // Desfazer: devolve da lixeira. Devolve false se o arquivo já foi removido de lá.
  async function devolverDaLixeira(c, arquivo) {
    const naLixeira = path.join(biblioteca, '.lixeira', c.taskId, arquivo.nome);
    let devolvido = false;
    let naLixeiraAgora = false;
    try {
      await fsp.access(naLixeira);
      naLixeiraAgora = true;
    } catch {}
    if (naLixeiraAgora) {
      await fsp.mkdir(pastaDe(c), { recursive: true });
      // Está na lixeira mas não sai: não é perda; pede para tentar de novo (sem marcar como perdido).
      await renomearComTentativas(naLixeira, path.join(pastaDe(c), arquivo.nome)).catch(() => {
        throw erro('Não consegui devolver o arquivo da lixeira: feche o vídeo em outros programas e tente de novo.', 409);
      });
      devolvido = true;
    }
    if (!devolvido) {
      arquivo.status = 'erro';
      arquivo.erro = 'O arquivo já saiu da lixeira e não dá para recuperar.';
      return false;
    }
    arquivo.status = devolvido ? 'salvo' : 'pendente';
    arquivo.erro = null;
    return !devolvido;
  }

  // Apaga da lixeira o que foi excluído há mais de 24 horas (e as pastas que ficarem vazias).
  // A idade é a do arquivo no disco, por isso usa o relógio de verdade e não o do `relogio`.
  async function esvaziarLixeira() {
    const lixeira = path.join(biblioteca, '.lixeira');
    const limite = Date.now() - UM_DIA;
    for (const pasta of await fsp.readdir(lixeira).catch(() => [])) {
      const dir = path.join(lixeira, pasta);
      // Vídeo apagado: a pasta inteira some quando a data dela (a de quando foi apagada) passa de 24 horas.
      if (pasta.startsWith('video-')) {
        const info = await fsp.stat(dir).catch(() => null);
        if (info && info.mtimeMs < limite) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
        continue;
      }
      for (const nome of await fsp.readdir(dir).catch(() => [])) {
        const caminho = path.join(dir, nome);
        const info = await fsp.stat(caminho).catch(() => null);
        if (info && info.mtimeMs < limite) await fsp.rm(caminho, { recursive: true, force: true }).catch(() => {});
      }
      if (!(await fsp.readdir(dir).catch(() => [1])).length) await fsp.rmdir(dir).catch(() => {});
    }
  }

  // Limpa somente os bytes locais das mídias já marcadas como postadas. Mantém capture.json,
  // etapa, datas e metadados do Telegram para que o histórico continue aparecendo em Postadas.
  async function limparCachePostadas() {
    const resultado = { limpas: 0, jaSemArquivo: 0, bytes: 0, falhas: [] };
    for (const c of todas()) {
      for (const a of c.arquivos ?? []) {
        if (a.status !== 'salvo' || a.etapa !== 'postada' || a.cacheLocalRemovido) continue;
        try {
          await comTrava(c.taskId, async () => {
            // Reconfere dentro da trava: uma captura pode ter sido alterada enquanto a fila aguardava.
            if (a.status !== 'salvo' || a.etapa !== 'postada' || a.cacheLocalRemovido) return;
            const caminho = path.join(pastaDe(c), a.nome);
            const info = await fsp.stat(caminho).catch((e) => e.code === 'ENOENT' ? null : Promise.reject(e));
            if (info?.isFile()) {
              await fsp.rm(caminho, { force: true, maxRetries: 3, retryDelay: 200 });
              resultado.bytes += info.size;
              resultado.limpas++;
            } else {
              resultado.jaSemArquivo++;
            }
            a.cacheLocalRemovido = true;
            a.cacheLocalRemovidoEm = iso();
            await salvar(c);
          });
        } catch (e) {
          resultado.falhas.push({ taskId: c.taskId, nome: a.nome, motivo: e.message });
        }
      }
    }
    return resultado;
  }

  // Na partida, recarrega as capturas da biblioteca.
  async function carregar() {
    const entradas = await fsp.readdir(biblioteca, { recursive: true });
    // Dados de antes da regra (dia preso fora da fila): arrumados e gravados de volta.
    const arrumadas = [];
    for (const rel of entradas) {
      if (path.basename(rel) !== 'capture.json') continue;
      // Pastas com ponto (.lixeira, .edicoes-previas) não são cartões: vídeo apagado não volta.
      if (rel.split(/[\\/]/)[0].startsWith('.')) continue;
      try {
        const c = JSON.parse(await fsp.readFile(path.join(biblioteca, rel), 'utf8'));
        if (!c || !Array.isArray(c.arquivos)) {
          console.warn(`Ignorando ${rel}: sem lista de arquivos.`);
          continue;
        }
        mapa.set(c.taskId, c);
        if (limparForaDaFila(c)) arrumadas.push(c);
      } catch (e) {
        console.error(`Ignorando ${rel}:`, e.message);
      }
    }
    for (const c of arrumadas) await salvar(c).catch((e) => console.error(`[${c.taskId}]`, e));
    // O índice de tamanhos se monta sem atrasar a partida; quem procura repetido espera ele ficar pronto.
    indiceInicial = (async () => { for (const c of [...mapa.values()]) await indexarTamanhos(c).catch(() => {}); })();
  }

  // De hora em hora, esvazia a lixeira (e já uma vez na partida).
  let relogioLixeira = null;
  function iniciar() {
    relogioLixeira = setInterval(() => esvaziarLixeira().catch(() => {}), 60 * 60 * 1000);
    relogioLixeira.unref?.();
    esvaziarLixeira().catch(() => {});
  }
  const parar = () => clearInterval(relogioLixeira);

  return {
    mapa, versao: () => versao, carregar, iniciar, parar, aoSalvar: (fn) => { aoSalvar = fn; },
    obter, todas, remover, acharArquivo, acharPorChave,
    comTrava, pastaDe, salvar, obterOuCriar,
    registrarManual, registrarFotoGerada,
    acharRepetido, resumo, copiarParaDestino, copiarParaModelo, marcarPostada, desmarcarPostada,
    enviarParaLixeira, enviarPastaParaLixeira, devolverDaLixeira, limparCachePostadas,
  };
}

module.exports = { criarCapturas };
