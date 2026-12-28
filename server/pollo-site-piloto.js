// Piloto do Pollo pelo site: conduz a página da Pollo pelo protocolo do Chrome (CDP), sem a API.
// Quem abre a conexão é quem chama (o Electron no app; o Chrome de ferramentas/cdp-simples.js nos testes).
// O que a página faz fica em extension/pollo-hook.js, injetado aqui e chamado por window.__polloControle.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// Avisos da Pollo que dizem que o pedido foi recusado.
// Sem o termo solto "credit": um "créditos descontados" não pode virar recusa.
const AVISO_RECUSA = /insufficient|fail|error|not allowed|sensitive|violat|limit|try again|couldn't|cannot|unable/i;

// Registro cru do histórico no formato que o app usa. Sem id, não serve.
function lerRegistro(r) {
  if (!r?.id) return null;
  const status = String(r.status ?? '');
  const estado = /fail|error|reject|block|violat|cancel/i.test(status) ? 'falhou' : /succe/i.test(status) ? 'pronta' : 'gerando';
  // O link sem marca d'água é o /ori/. Sem ele (ex.: só o /wm/ com a marca), fica null e o baixar pede o link pelo videoId.
  const url = estado === 'pronta' ? ([r.mediaUrl, r.videoUrlNoWatermark].find((u) => typeof u === 'string' && u.includes('/ori/')) ?? null) : null;
  return {
    id: String(r.id),
    videoId: r.videoId,
    estado,
    url,
    motivo: estado === 'falhou' ? (r.failMsg || r.generateRecord?.failMsg || 'motivo não informado') : null,
    criadoEm: r.createdDate,
    nomes: r.generateRecord?.recipe?.userInput?.refs?.map((x) => x.name),
  };
}

// Copia o arquivo para `destino` por um .tmp, para não deixar arquivo pela metade se cair no meio.
async function baixarPadrao(url, destino) {
  const resposta = await fetch(url);
  if (!resposta.ok) throw new Error(`O download respondeu ${resposta.status}.`);
  await fs.writeFile(`${destino}.tmp`, Buffer.from(await resposta.arrayBuffer()));
  await fs.rename(`${destino}.tmp`, destino);
}

const falhaPreparo = (etapa, motivo) => ({ erro: `Não consegui preparar o pedido no site (${etapa}): ${motivo}` });

// Endereço do formulário do Wan para um modelo: a página já sai com o modo e o modelo escolhidos.
const URL_FORMULARIO = (modelo) => `https://pollo.ai/create?target=reference-to-video&modelName=${modelo || 'wan-v3-0'}`;
// Endereço do formulário do Seedream 5.5 (imagem): já abre no modo de imagem e no modelo certo.
const URL_IMAGEM = 'https://pollo.ai/create?target=text-to-image&modelName=seedream-5-5';

function criarPiloto({ cdp, codigoHook, urlFormulario = URL_FORMULARIO, urlImagem = URL_IMAGEM, baixarArquivo = baixarPadrao, prazoEnvioMs = 120000,
  prazoCarregarMs = 30000, prazoAvaliarMs = 240000, passoMs = 1500, esperar = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  // Texto (testes antigos): acrescenta o modo e o modelo ao endereço dado.
  const urlDo = (modelo) => {
    if (typeof urlFormulario === 'function') return urlFormulario(modelo || 'wan-v3-0');
    const sep = urlFormulario.includes('?') ? '&' : '?';
    return `${urlFormulario}${sep}target=reference-to-video&modelName=${modelo || 'wan-v3-0'}`;
  };
  // Uma operação de cada vez: a página é uma só, e duas operações em cima dela se atrapalham.
  let fila = Promise.resolve();
  const naFila = (fn) => {
    const resultado = fila.then(fn);
    fila = resultado.catch(() => {});
    return resultado;
  };
  // id → videoId dos registros já lidos, para baixar sem refazer o histórico.
  const videoIds = new Map();
  // Só o host importa: a página pode estar em outro caminho ou com outro modelo na URL.
  const mesmoSite = (href) => {
    try {
      return new URL(href).host === new URL(urlDo('wan-v3-0')).host;
    } catch {
      return false;
    }
  };

  async function avaliar(expressao) {
    // Prazo: uma chamada presa travaria a fila do piloto para sempre
    let timer;
    const estouro = new Promise((_, rejeitar) => { timer = setTimeout(() => rejeitar(new Error('A página da Pollo não respondeu a tempo.')), prazoAvaliarMs); });
    let r;
    try {
      r = await Promise.race([cdp.comando('Runtime.evaluate', { expression: expressao, awaitPromise: true, returnByValue: true }), estouro]);
    } finally {
      clearTimeout(timer);
    }
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'Erro na página da Pollo.');
    return r.result?.value;
  }

  // Chama uma função do hook. Injeta o hook se a página não o tem (página nova, depois de navegar).
  async function chamar(nome, ...args) {
    if ((await avaliar('typeof window.__polloControle')) === 'undefined') await avaliar(codigoHook);
    return avaliar(`window.__polloControle[${JSON.stringify(nome)}](...${JSON.stringify(args)})`);
  }

  // Abre o formulário de página limpa e espera o carregamento. A marca no window diz se a página é a nova.
  async function abrirFormulario(modelo = 'wan-v3-0', endereco = urlDo(modelo)) {
    await avaliar('window.__controleSaiu = true');
    const navegou = await cdp.comando('Page.navigate', { url: endereco });
    if (navegou.errorText) throw new Error(`Não consegui abrir ${endereco} (${navegou.errorText}).`);
    const fim = Date.now() + prazoCarregarMs;
    while (Date.now() < fim) {
      await esperar(passoMs);
      // Durante a troca de página, a avaliação pode falhar: conta como ainda não carregou.
      const carregou = await avaliar("typeof window.__controleSaiu === 'undefined' && document.readyState === 'complete'").catch(() => false);
      if (!carregou) continue;
      const e = await chamar('estado').catch(() => null);
      if (e?.ok && (e.temFormulario || !e.logado)) return e;
    }
    return chamar('estado');
  }

  async function situacao() {
    const href = await avaliar('location.href');
    // Em outro site (ex.: o login do Google no meio do caminho), não navega: tiraria ele do login.
    if (!mesmoSite(href) && !/^about:blank$|^$/.test(href)) return { logado: false };
    if (!mesmoSite(href)) await abrirFormulario();
    const e = await chamar('estado');
    return { logado: Boolean(e?.logado) };
  }

  // Sobe os arquivos, ajusta o formulário e escreve o prompt. Até aqui nada foi enviado: falha é "erro".
  // `ajustarCom`, `textoSubindo` e `textoAjustando` mudam por tipo de envio (Wan ou Seedream); o padrão é o do Wan.
  async function prepararPedido({ arquivos, pasta, prompt, opcoes, andar, ajustarCom = 'ajustar',
    textoSubindo = 'Subindo o trecho e as fotos para a Pollo...', textoAjustando = 'Ajustando modelo, formato, duração e resolução...' }) {
    try {
      const caminhos = [];
      for (const a of arquivos) {
        // A Pollo usa o nome do arquivo como nome da referência, por isso a cópia leva o nome pedido.
        const destino = path.join(pasta, a.nome);
        await fs.copyFile(a.caminho, destino);
        caminhos.push(destino);
      }
      const bib = await chamar('abrirBiblioteca');
      if (!bib?.ok) return falhaPreparo(bib?.etapa, bib?.motivo);
      // Foto de nome fixo que já está na biblioteca não sobe de novo. Se a pergunta falhar, sobe tudo (como antes).
      const fixos = arquivos.filter((a) => a.fixo).map((a) => a.nome);
      let jaTem = [];
      if (fixos.length) {
        const r = await chamar('jaNaBiblioteca', fixos).catch(() => null);
        if (r?.ok && Array.isArray(r.nomes)) jaTem = r.nomes;
      }
      const subir = caminhos.filter((_, k) => !(arquivos[k].fixo && jaTem.includes(arquivos[k].nome)));
      andar(`${textoSubindo.replace(/\.+$/, '')}: ${subir.length} ${subir.length === 1 ? 'arquivo sobe' : 'arquivos sobem'}${jaTem.length ? `, ${jaTem.length} já estava${jaTem.length === 1 ? '' : 'm'} na Pollo` : ''}.`);
      const { root } = await cdp.comando('DOM.getDocument', { depth: 0 });
      const { nodeId } = await cdp.comando('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-controle-arquivo]' });
      if (!nodeId) return falhaPreparo('biblioteca', 'não achei o campo de arquivo.');
      if (subir.length) await cdp.comando('DOM.setFileInputFiles', { files: subir, nodeId });
      andar('Marcando as referências...');
      // Os cartões de antes deixam o hook achar o vídeo novo mesmo sem o nome (a Pollo põe o nome depois).
      // Todos os nomes, na ordem dos arquivos: as fotos que já estavam na biblioteca também são marcadas.
      const marcados = await chamar('marcarEnviados', arquivos.map((a) => a.nome), 180000, bib.cartoes ?? []);
      if (!marcados?.ok) return falhaPreparo(marcados?.etapa, marcados?.motivo);
      andar(textoAjustando);
      const ajuste = await chamar(ajustarCom, opcoes);
      if (!ajuste?.ok) return falhaPreparo(ajuste?.etapa, ajuste?.motivo);
      andar('Escrevendo o prompt...');
      const escrito = await chamar('escreverPrompt', prompt);
      if (!escrito?.ok) return falhaPreparo(escrito?.etapa, escrito?.motivo);
      const pronto = await chamar('prontoParaEnviar');
      if (!pronto?.ok) return falhaPreparo(pronto?.etapa, pronto?.motivo);
      if (!pronto.habilitado) return falhaPreparo('enviar', 'o botão de enviar não ficou habilitado.');
      const avisos = (await chamar('avisos'))?.textos ?? [];
      andar(typeof pronto.creditos === 'number' && pronto.creditos > 0 ? `Pronto para enviar (${pronto.creditos} créditos).` : 'Pronto para enviar.');
      return { creditos: pronto.creditos, avisos };
    } catch (e) {
      return falhaPreparo('preparo', e.message);
    }
  }

  // Depois do clique o pedido pode ter ido: daqui em diante a resposta nunca é "erro".
  // `procurar` diz se o pedido já apareceu (o Wan acha pela marca; a foto acha pelo prompt, ver antesDoClique).
  // `antes` (só a foto) são os ids que já existiam antes do clique; vão no resultado 'incerta' para quem chamou.
  async function clicarEAcompanhar({ marca, creditos, avisos, andar, procurar = () => buscarHistorico([marca], 1), antes = null }) {
    const incerta = (motivo) => ({ resultado: 'incerta', motivo, ...(antes ? { antes } : {}) });
    try {
      andar('Enviando o pedido...');
      const clique = await chamar('enviar');
      if (!clique?.ok) return { resultado: 'erro', motivo: `Não consegui clicar em enviar (${clique?.motivo ?? 'sem resposta'}).` };
      andar('Esperando a Pollo mostrar o pedido no histórico...');
      const fim = Date.now() + prazoEnvioMs;
      while (Date.now() < fim) {
        await esperar(passoMs);
        const achados = await procurar();
        if (achados.length) return { resultado: 'enviada', id: String(achados[0].id), creditos };
        const novos = ((await chamar('avisos'))?.textos ?? []).filter((t) => !avisos.includes(t));
        const recusa = novos.find((t) => AVISO_RECUSA.test(t));
        if (recusa) {
          // O aviso pode chegar antes de o pedido aparecer no histórico: confere mais 3 vezes antes de dar como recusada.
          for (let k = 0; k < 3; k++) {
            await esperar(passoMs);
            const depois = await procurar();
            if (depois.length) return { resultado: 'enviada', id: String(depois[0].id), creditos };
          }
          return { resultado: 'recusada', motivo: recusa };
        }
      }
      return incerta('A Pollo não mostrou o pedido no histórico depois do envio.');
    } catch (e) {
      return incerta(e.message);
    }
  }

  // Um envio pelo formulário: o Wan (vídeo) e o Seedream (imagem) têm endereço, hook e textos próprios.
  async function enviarPelo(perfil, { arquivos = [], prompt, opcoes, marca, aoAndamento }) {
    // Cada etapa avisada vai ao motor (o progresso da parte na tela); sem o aviso, nada muda
    const andar = (texto) => aoAndamento?.(texto);
    let pasta = null;
    try {
      andar('Abrindo o formulário da Pollo...');
      const e = await abrirFormulario(opcoes?.modelo, perfil.endereco);
      if (!e?.ok) return { resultado: 'erro', motivo: 'Não consegui abrir o formulário da Pollo.' };
      if (!e.logado) return { resultado: 'login' };
      if (!e.temFormulario) return { resultado: 'erro', motivo: perfil.semFormulario };
      pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'pollo-envio-'));
      const preparo = await prepararPedido({ arquivos, pasta, prompt, opcoes, andar, ajustarCom: perfil.ajustarCom, textoSubindo: perfil.textoSubindo, textoAjustando: perfil.textoAjustando });
      if (preparo.erro) return { resultado: 'erro', motivo: preparo.erro };
      // Foto: confere o saldo do site antes de clicar, para a fila do RealSnap pausar em vez de tentar foto por foto.
      // No site a foto em 1K custa 2 + 1 por foto; o botão da página de foto às vezes não mostra o custo.
      if (perfil.conferirSaldo) {
        const c = await chamar('conta').catch(() => null);
        const custo = typeof preparo.creditos === 'number' && preparo.creditos > 0 ? preparo.creditos : (!opcoes?.resolucao || opcoes.resolucao === '1K' ? 2 + arquivos.length : null);
        if (typeof c?.creditos === 'number' && custo !== null && c.creditos < custo) {
          return { resultado: 'erro', motivo: `Créditos insuficientes no Pollo (saldo do site ${c.creditos}, esta foto custa ${custo}).` };
        }
      }
      // Perfil que acha o pedido por outro caminho (a foto): lê antes do clique. Se falhar, nada foi enviado.
      const procura = perfil.antesDoClique ? await perfil.antesDoClique(prompt) : {};
      if (procura.erro) return { resultado: 'erro', motivo: procura.erro };
      return await clicarEAcompanhar({ marca, creditos: preparo.creditos, avisos: preparo.avisos, andar, ...procura });
    } catch (err) {
      return { resultado: 'erro', motivo: err.message };
    } finally {
      if (pasta) await fs.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  }

  const PERFIL_VIDEO = {
    ajustarCom: 'ajustar',
    textoSubindo: 'Subindo o trecho e as fotos para a Pollo...',
    textoAjustando: 'Ajustando modelo, formato, duração e resolução...',
    semFormulario: 'Não achei o formulário do Wan no site da Pollo.',
  };
  // A foto não leva marca: o pedido é achado pelo prompt, deixando de fora os ids que já estavam no histórico antes do clique.
  const PERFIL_IMAGEM = {
    endereco: urlImagem,
    ajustarCom: 'ajustarImagem',
    conferirSaldo: true,
    textoSubindo: 'Subindo as fotos para a Pollo...',
    textoAjustando: 'Ajustando modelo, formato e resolução...',
    semFormulario: 'Não achei o formulário do Seedream no site da Pollo.',
    async antesDoClique(prompt) {
      let antes;
      try {
        antes = (await buscarHistorico({ prompt, paginas: 2 })).map((r) => String(r.id));
      } catch (e) {
        return falhaPreparo('historico', e.message);
      }
      return {
        antes,
        procurar: async () => (await buscarHistorico({ prompt, paginas: 2 })).filter((r) => !antes.includes(String(r.id))),
      };
    },
  };
  const enviar = (args) => enviarPelo(PERFIL_VIDEO, args);
  const enviarImagem = (args) => enviarPelo(PERFIL_IMAGEM, args);

  // Filtro: uma lista de marcas (como antes) ou o objeto { marcas, ids, prompt, paginas } que vai inteiro ao hook.
  async function buscarHistorico(filtro, paginas = 5) {
    const filtroHook = Array.isArray(filtro) ? { marcas: filtro, paginas } : { paginas: 5, ...filtro };
    const r = await chamar('historico', filtroHook);
    if (!r?.ok) throw Object.assign(new Error(r?.motivo ?? 'Não consegui ler o histórico da Pollo.'), { login: r?.etapa === 'login' });
    for (const reg of r.registros) {
      if (reg?.id != null) videoIds.set(String(reg.id), reg.videoId);
    }
    return r.registros;
  }

  async function historicoLido(marcas) {
    if (!mesmoSite(await avaliar('location.href'))) await abrirFormulario();
    return buscarHistorico(marcas);
  }

  // Só baixa o link sem marca d'água (/ori/). Sem link pronto, pede o link à página pelo videoId.
  async function baixar({ url, id, videoId } = {}, destino) {
    let alvo = typeof url === 'string' && url.includes('/ori/') ? url : null;
    if (!alvo) {
      const vid = videoId || videoIds.get(String(id));
      if (!vid) throw new Error('Não conheço o vídeo deste pedido. Leia o histórico antes de baixar.');
      if (!mesmoSite(await avaliar('location.href'))) await abrirFormulario();
      const r = await chamar('linkSemMarca', vid);
      if (!r?.ok) throw new Error(r?.motivo ?? 'A Pollo não devolveu o link do vídeo.');
      alvo = r.url;
    }
    if (!alvo || !alvo.includes('/ori/')) throw new Error('O link do vídeo não é o sem marca d\'água (/ori/): não baixo.');
    await baixarArquivo(alvo, destino);
    return destino;
  }

  // Confere os ajustes e o prompt no formulário, sem enviar nada.
  async function conferirFormulario(opcoes) {
    const e = await abrirFormulario(opcoes?.modelo);
    if (!e?.logado) return { logado: false, ajustes: null, ok: false, motivo: 'Entre na Pollo antes de conferir.' };
    if (!e.temFormulario) return { logado: true, ajustes: null, ok: false, motivo: 'Não achei o formulário do Wan no site da Pollo.' };
    const aj = await chamar('ajustar', opcoes);
    const pr = aj?.ok ? await chamar('escreverPrompt', 'teste do Controle de Modelos') : null;
    const ok = Boolean(aj?.ok && pr?.ok);
    let motivo = null;
    if (!ok) motivo = aj?.ok ? pr?.motivo : `Não consegui ajustar (${aj?.etapa}): ${aj?.motivo}`;
    return { logado: true, ajustes: aj?.ajustes ?? null, ok, motivo };
  }

  // Conta e preço só precisam de uma página do pollo.ai: em branco, abre o formulário do Wan; em outro site
  // (ex.: o login do Google no meio do caminho), não navega, para não tirar a página de lá.
  async function garantirPagina() {
    const href = await avaliar('location.href');
    if (mesmoSite(href)) return true;
    if (!/^about:blank$|^$/.test(href)) return false;
    await abrirFormulario();
    return true;
  }

  async function conta() {
    if (!(await garantirPagina())) return { ok: true, logado: false, nome: null, email: null, creditos: null };
    const r = await chamar('conta');
    return r?.ok ? r : { ok: true, logado: false, nome: null, email: null, creditos: null };
  }

  async function estimar(opcoes) {
    if (!(await garantirPagina())) throw new Error('Entre na Pollo primeiro.');
    const r = await chamar('estimar', opcoes);
    if (!r?.ok) throw new Error(r?.motivo ?? 'Não consegui o preço no site da Pollo.');
    return r;
  }

  return {
    situacao: () => naFila(situacao),
    conta: () => naFila(conta),
    estimar: (opcoes) => naFila(() => estimar(opcoes)),
    enviar: (args) => naFila(() => enviar(args)),
    enviarImagem: (args) => naFila(() => enviarImagem(args)),
    historico: (marcas) => naFila(async () => (await historicoLido(marcas)).map(lerRegistro).filter(Boolean)),
    baixar: (alvo, destino) => naFila(() => baixar(alvo, destino)),
    apagarEnvios: (args) => naFila(async () => {
      if (!mesmoSite(await avaliar('location.href'))) await abrirFormulario();
      const r = await chamar('apagarEnvios', args);
      if (!r?.ok) throw new Error(r?.motivo ?? 'Não consegui apagar os uploads da Pollo.');
      return r;
    }),
    conferirFormulario: (opcoes) => naFila(() => conferirFormulario(opcoes)),
  };
}

module.exports = { criarPiloto, lerRegistro, URL_IMAGEM };
