// Pastas por modelo para abrir no Explorador: biblioteca/Modelos/<Nome>/Aprovadas, Prontas/<Destino>, Postadas,
// Sheets, Vídeos e um arquivo antigo preservado chamado Dataset. O arquivo de verdade continua na pasta do dia; aqui entra um
// "atalho de verdade" (hard link do NTFS, que não ocupa espaço). Se o link falhar, vai uma cópia.
// O app só apaga o que ele mesmo pôs aqui (lista em .espelho.json); o que você puser à mão fica.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { erro, gravarJson } = require('./base');
const { nomeSeguro } = require('./metadados');
const { gruposDaSheet } = require('./grupos');
const { DESTINOS } = require('./public/destinos');

// Pasta de cada destino que é post (Prontas/<pasta>), tirada da lista única de destinos.
const NOMES_DESTINO = Object.fromEntries(DESTINOS.filter((d) => d.post).map((d) => [d.id, d.pasta]));
const SEM_MODELO = 'Sem modelo';
const ESQUELETO = ['Aprovadas', ...Object.values(NOMES_DESTINO).map((n) => path.join('Prontas', n)), 'Postadas', 'Dataset', 'Sheets', path.join('Vídeos', 'Originais'), path.join('Vídeos', 'Swap'), path.join('Vídeos', 'Editados')];
// Pastas da modelo que o botão "Abrir pasta" pode abrir (lista fechada: o que vem da tela nunca é caminho livre).
const PASTAS_ABRIR = ['Aprovadas', 'Postadas', 'Sheets', 'Vídeos'];

// Nome curto e único para o arquivo: dia, final do id da geração e nome original.
const nomeNoEspelho = (c, nome) => nomeSeguro(`${c.dia}_${String(c.taskId).replace(/^(video|manual)-/, '').slice(-8)}_${nome}`);

// Onde cada arquivo aparece, conforme a etapa e os destinos.
function lugaresDoArquivo(c, a, grupos) {
  if (a.status !== 'salvo' || a.etapa === 'reprovada' || a.cacheLocalRemovido) return [];
  const lugares = [];
  if (a.etapa === 'aprovada') lugares.push('Aprovadas');
  if (a.etapa === 'pronta') for (const f of a.formatos) if (NOMES_DESTINO[f]) lugares.push(path.join('Prontas', NOMES_DESTINO[f]));
  if (a.etapa === 'postada') lugares.push('Postadas');
  if (a.etapa !== 'nova' && a.formatos.includes('dataset')) lugares.push('Dataset');
  // Sheets/<Grupo>/ (ou direto em Sheets, sem grupo).
  if (a.etapa !== 'nova' && a.formatos.includes('sheets')) {
    const pastas = gruposDaSheet(a).map((id) => grupos?.obter(id)).filter(Boolean)
      .map((g) => path.join('Sheets', nomeSeguro(g.nome, 'Grupo')));
    lugares.push(...(pastas.length ? new Set(pastas) : ['Sheets']));
  }
  if (c.tipoCaptura === 'video') lugares.push(path.join('Vídeos', a.papel === 'swap' ? 'Swap' : 'Editados'));
  return lugares;
}

// capturas: o objeto de server/capturas.js (usa todas() e pastaDe(c)).
function criarEspelho({ biblioteca, capturas, modelos, originais, grupos, album = () => null }) {
  const raiz = path.join(biblioteca, 'Modelos');
  const arquivoLista = path.join(raiz, '.espelho.json');
  let feitos = null;
  let rodando = null;
  let deNovo = false;
  let timer = null;
  let parado = false;

  // Uma pasta por modelo; nomes repetidos ganham um número.
  function pastasDasModelos() {
    const usados = new Set([SEM_MODELO.toLowerCase()]);
    const mapa = new Map();
    for (const m of modelos.listar()) {
      let nome = nomeSeguro(m.nome, 'Modelo');
      for (let n = 2; usados.has(nome.toLowerCase()); n++) nome = `${nomeSeguro(m.nome, 'Modelo')} ${n}`;
      usados.add(nome.toLowerCase());
      mapa.set(m.id, nome);
    }
    return mapa;
  }

  function desejados() {
    const pastas = pastasDasModelos();
    const lista = new Map();
    const pastaDaModelo = (id) => pastas.get(id) ?? SEM_MODELO;
    for (const c of capturas.todas()) {
      const dona = pastaDaModelo(c.modeloId);
      for (const a of c.arquivos ?? []) {
        const fotos = album(c, a);
        for (const lugar of lugaresDoArquivo(c, a, grupos)) {
          if (fotos) {
            const pasta = nomeNoEspelho(c, `Carrossel ${path.parse(a.nome).name}`);
            for (const foto of fotos) lista.set(path.join(dona, lugar, pasta, foto.nome), foto.caminho);
            continue;
          }
          // Na pasta Sheets, o arquivo leva o nome que você deu à sheet.
          const nome = lugar.startsWith('Sheets') && a.titulo
            ? nomeSeguro(`${a.titulo} (${String(c.taskId).replace(/^(video|manual)-/, '').slice(-4)})${path.extname(a.nome)}`)
            : nomeNoEspelho(c, a.nome);
          lista.set(path.join(dona, lugar, nome), path.join(capturas.pastaDe(c), a.nome));
        }
      }
      const original = c.tipoCaptura === 'video' && c.origem?.video ? originais.obter(c.origem.video) : null;
      if (original) {
        const nome = nomeSeguro(`${c.dia}_${c.titulo ?? 'video'}${path.extname(original.arquivo)}`);
        lista.set(path.join(dona, 'Vídeos', 'Originais', nome), originais.caminho(original));
      }
    }
    return { lista, modelosPastas: [...pastas.values()] };
  }

  async function mesmoArquivo(destino, origem) {
    try {
      const [d, o] = await Promise.all([fsp.stat(destino, { bigint: true }), fsp.stat(origem, { bigint: true })]);
      // Mesmo inode (e diferente de 0) é o mesmo arquivo; com ino 0 (alguns Windows), compara tamanho e data.
      if (d.ino !== 0n && d.ino === o.ino && d.dev === o.dev) return true;
      return d.size === o.size && d.mtimeMs === o.mtimeMs;
    } catch {
      return false;
    }
  }

  async function ligar(destino, origem) {
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    await fsp.rm(destino, { force: true });
    try {
      await fsp.link(origem, destino);
    } catch {
      await fsp.copyFile(origem, destino);
    }
  }

  async function lerLista() {
    try {
      return new Set(JSON.parse(await fsp.readFile(arquivoLista, 'utf8')));
    } catch {
      return new Set();
    }
  }

  async function apagarVazias(pasta, manter) {
    if (manter.has(pasta)) return;
    let itens;
    try {
      itens = await fsp.readdir(pasta);
    } catch {
      return;
    }
    if (itens.length) return;
    await fsp.rmdir(pasta).catch(() => {});
    const acima = path.dirname(pasta);
    if (acima.startsWith(raiz) && acima !== raiz) await apagarVazias(acima, manter);
  }

  async function sincronizarAgora() {
    feitos ??= await lerLista();
    let mudou = false; // só regrava a lista se algo mudou nesta rodada
    const { lista, modelosPastas } = desejados();
    const manter = new Set();
    for (const m of [...modelosPastas, SEM_MODELO]) {
      for (const sub of ESQUELETO) {
        let p = path.join(raiz, m, sub);
        while (p.startsWith(raiz) && p !== raiz) {
          manter.add(p);
          p = path.dirname(p);
        }
      }
    }
    for (const m of modelosPastas) for (const sub of ESQUELETO) await fsp.mkdir(path.join(raiz, m, sub), { recursive: true });

    for (const [rel, origem] of lista) {
      const destino = path.join(raiz, rel);
      if (!(await fsp.access(origem).then(() => true, () => false))) continue; // sem bloquear o servidor a cada arquivo
      if (feitos.has(rel) && (await mesmoArquivo(destino, origem))) continue;
      try {
        await ligar(destino, origem);
        if (!feitos.has(rel)) mudou = true;
        feitos.add(rel);
      } catch (e) {
        console.error(`Pastas por modelo: ${rel}:`, e.message);
      }
    }
    for (const rel of [...feitos]) {
      if (lista.has(rel)) continue;
      const alvo = path.join(raiz, rel);
      try {
        await fsp.rm(alvo, { force: true });
        feitos.delete(rel);
        mudou = true;
        await apagarVazias(path.dirname(alvo), manter);
      } catch (e) {
        // Aberto em outro programa: tenta na próxima vez.
        console.error(`Pastas por modelo: ${rel}:`, e.message);
      }
    }
    await fsp.mkdir(raiz, { recursive: true });
    if (mudou || !(await fsp.access(arquivoLista).then(() => true, () => false))) gravarJson(arquivoLista, [...feitos].sort());
  }

  // Roda uma vez por vez; pedidos no meio viram uma rodada a mais.
  function sincronizar() {
    clearTimeout(timer);
    timer = null;
    if (parado) return Promise.resolve();
    if (rodando) {
      deNovo = true;
      return rodando;
    }
    rodando = (async () => {
      try {
        do {
          deNovo = false;
          await sincronizarAgora();
        } while (deNovo && !parado);
      } catch (e) {
        console.error('Pastas por modelo:', e);
      } finally {
        rodando = null;
      }
    })();
    return rodando;
  }

  // Muitas mudanças seguidas viram uma só atualização.
  function agendar() {
    clearTimeout(timer);
    if (!parado) timer = setTimeout(sincronizar, 400);
  }

  function pastaDaModelo(modeloId) {
    if (modeloId && !modelos.obter(modeloId)) return null;
    return path.join(raiz, modeloId ? pastasDasModelos().get(modeloId) : SEM_MODELO);
  }

  // Pasta de dentro da pasta da modelo, para abrir no Explorador. Recebe só uma das três opções:
  // pasta (uma de PASTAS_ABRIR), destino (id de destino de post) ou grupoNome (nome do grupo de Sheets; null = sem grupo).
  // Modelo que não existe: null. Opção que não está na lista: pedido inválido (400).
  function subpasta(modeloId, { pasta, destino, grupoNome }) {
    const base = pastaDaModelo(modeloId);
    if (!base) return null;
    if (pasta !== undefined) {
      if (!PASTAS_ABRIR.includes(pasta)) throw erro('Pasta inválida', 400);
      return path.join(base, pasta);
    }
    if (destino !== undefined) {
      if (!Object.hasOwn(NOMES_DESTINO, destino)) throw erro('Pasta inválida', 400);
      return path.join(base, 'Prontas', NOMES_DESTINO[destino]);
    }
    return grupoNome ? path.join(base, 'Sheets', nomeSeguro(grupoNome, 'Grupo')) : path.join(base, 'Sheets');
  }

  function parar() {
    parado = true;
    clearTimeout(timer);
    return rodando ?? Promise.resolve();
  }

  return { raiz, sincronizar, agendar, pastaDaModelo, subpasta, parar };
}

module.exports = { criarEspelho };
