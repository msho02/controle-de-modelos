// Roda na página da Pollo (pollo.ai/video) e preenche o formulário do Wan a pedido do app.
// Quem chama é o piloto (server/pollo-site-piloto.js), pelo Chrome; esta página não age sozinha.
// Seletores e textos vêm do site real: se a Pollo mudar a página, é aqui que se ajusta.
(() => {
  if (window.__polloControle) return;

  const EDITOR = '.tiptap.ProseMirror:not([aria-label])';
  const BOTAO_ENVIAR = 'button[data-slot="prompt-submit"]';
  const MODO = 'Reference to Video';
  const NOMES_MODELO = { 'wan-v3-0': 'Wan 3.0', 'wan-v3-0-prime': 'Wan 3.0 Prime' };
  const VIDEO = /\.(mp4|mov|webm)$/i;
  // Teto de teclas na duração: a faixa vai de 2 a 30 segundos, um passo por tecla.
  const LIMITE_TECLAS = 40;

  const falha = (etapa, motivo) => ({ ok: false, etapa, motivo });
  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
  // Espera a função devolver algo verdadeiro; sem isso no prazo, devolve null.
  async function esperarAte(fn, prazoMs, passoMs = 150) {
    const fim = Date.now() + prazoMs;
    for (;;) {
      const valor = fn();
      if (valor) return valor;
      if (Date.now() >= fim) return null;
      await esperar(passoMs);
    }
  }
  // Texto como o usuário lê, com espaços normalizados.
  const texto = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  // A página pode ter cópias escondidas do mesmo elemento: vale só o que aparece.
  const visivel = (el) => el.offsetParent !== null || el.getClientRects().length > 0;
  const primeiroVisivel = (seletor) => [...document.querySelectorAll(seletor)].find(visivel) ?? null;

  // Folhas (elementos sem filhos) com o texto exato. Numa lista, vale a que está dentro de um botão e fora do gatilho.
  const folhas = (raiz, t) => [...raiz.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent.trim() === t);
  const folha = (raiz, t, gatilho = null) => {
    const achadas = folhas(raiz, t).filter((el) => !gatilho?.contains(el));
    return achadas.find((el) => el.closest('button')) ?? achadas[0] ?? null;
  };
  // Seção do painel: sobe do rótulo (ex.: "Resolution") até 4 ancestrais, até o bloco que tem a opção pedida.
  // Assim um "1" de outra parte da página não é confundido com a quantidade.
  const secao = (raiz, rotulo, opcao, gatilho) => {
    let no = folha(raiz, rotulo);
    for (let i = 0; i <= 4 && no; i++, no = no.parentElement) {
      if (folha(no, opcao, gatilho)) return no;
    }
    return null;
  };

  // Abre a lista pelo gatilho e clica na opção. A opção tem de estar dentro de um diálogo e de um botão,
  // fora do gatilho: a página tem cartões com o mesmo texto que levam para outra página. Falso se não aparecer em 4 s.
  async function escolherNaLista(gatilho, t) {
    gatilho.click();
    // Desde 25/11 o modo abre um menu (role=menu, itens role=menuitem) em vez de um diálogo: vale um ou outro.
    const opcao = await esperarAte(() => folhas(document, t)
      .filter((el) => !gatilho.contains(el) && ((el.closest('[role=dialog]') && el.closest('button')) || el.closest('[role=menu] [role=menuitem]')))[0] ?? null, 4000);
    if (!opcao) return false;
    (opcao.closest('[role=menuitem]') ?? opcao).click();
    return true;
  }

  const botaoModelo = () => primeiroVisivel('button[aria-haspopup=dialog].group\\/model');
  // O botão de modo é o único botão com popup que não é o do modelo nem o de adicionar referência.
  const botaoModo = () => {
    // O site trocou o popup do modo de "dialog" para "menu" (25/11): procura nos dois, o de menu primeiro.
    const candidatos = [...document.querySelectorAll('button[aria-haspopup=menu]:not([aria-label]), button[aria-haspopup=dialog]:not(.group\\/model):not([aria-label])')]
      .filter(visivel);
    return candidatos.find((b) => texto(b) === MODO)
      ?? candidatos.find((b) => / to Video$/.test(texto(b)))
      ?? [...document.querySelectorAll('button[aria-haspopup=dialog]:not(.group\\/model):not([aria-label])')][0] ?? null;
  };
  const botaoSom = () => [...document.querySelectorAll('[role=button][aria-pressed]')].find((el) => ['On', 'Off'].includes(texto(el)) && visivel(el)) ?? null;
  const somLigado = () => botaoSom()?.getAttribute('aria-pressed') === 'true';
  const botaoAjustes = () => [...document.querySelectorAll('[role=button][aria-haspopup=dialog]')].find((el) => /\/\s*\d+s\s*\//.test(texto(el)) && visivel(el)) ?? null;
  // "adaptive" é o "Auto" do site.
  const formatoTexto = (formato) => (formato === 'adaptive' ? 'Auto' : formato);
  const textoAjustes = ({ formato, duracao, resolucao }) => `${formatoTexto(formato)} / ${duracao}s / ${resolucao} / 1`;

  // Ordem do site: modo, modelo, som, ajustes. Só abre cada lista se o botão mostra outra coisa.
  async function ajustar({ modelo, formato, resolucao, duracao, audioIA }) {
    const nomeModelo = NOMES_MODELO[modelo];
    if (!nomeModelo) return falha('modelo', `Não conheço o modelo "${modelo}" no site da Pollo.`);

    if (!botaoModo()) return falha('modo', 'Não achei o botão de modo no formulário.');
    if (texto(botaoModo()) !== MODO && !(await escolherNaLista(botaoModo(), MODO))) return falha('modo', `Não consegui escolher o modo "${MODO}".`);
    if (texto(botaoModo()) !== MODO) return falha('modo', `O modo ficou "${texto(botaoModo())}".`);

    if (!botaoModelo()) return falha('modelo', 'Não achei o botão do modelo.');
    if (texto(botaoModelo()) !== nomeModelo && !(await escolherNaLista(botaoModelo(), nomeModelo))) return falha('modelo', `Não consegui abrir a lista de modelos e escolher "${nomeModelo}".`);
    if (texto(botaoModelo()) !== nomeModelo) return falha('modelo', `O modelo ficou "${texto(botaoModelo())}", não "${nomeModelo}".`);

    if (typeof audioIA === 'boolean') {
      if (!botaoSom()) return falha('som', 'Não achei o botão de som.');
      if (somLigado() !== audioIA) botaoSom().click();
      if (!(await esperarAte(() => (somLigado() === audioIA) || null, 4000))) return falha('som', `O som não ficou ${audioIA ? 'On' : 'Off'}.`);
    }

    const esperado = textoAjustes({ formato, duracao, resolucao });
    if (!botaoAjustes()) return falha('ajustes', 'Não achei o botão de ajustes (formato, duração, resolução).');
    if (texto(botaoAjustes()) !== esperado) {
      const painel = await ajustarPainel(botaoAjustes(), { formato, duracao, resolucao });
      if (!painel.ok) return painel;
    }
    const ajustes = texto(botaoAjustes());
    if (ajustes !== esperado) return falha('ajustes', `Os ajustes ficaram "${ajustes}", e o pedido quer "${esperado}".`);
    return { ok: true, ajustes };
  }

  // Escolhe a opção dentro da seção do rótulo (ex.: "Resolution"); sem a seção, falha com o motivo. Usado pelo Wan e pelo Seedream.
  function escolherOpcao(painel, gatilho, rotulo, opcao) {
    const no = secao(painel, rotulo, opcao, gatilho);
    if (!no) {
      return falha('ajustes', folha(painel, rotulo)
        ? `Não achei "${opcao}" na seção "${rotulo}" do painel.`
        : `Não achei a seção "${rotulo}" no painel de ajustes.`);
    }
    folha(no, opcao, gatilho).click();
    return null;
  }

  // Abre o painel de ajustes: formato, duração (por teclas, um passo cada), resolução e quantidade 1.
  async function ajustarPainel(botao, { formato, duracao, resolucao }) {
    // Só abre se estiver fechado: o clique num painel aberto fecharia de novo.
    if (botao.getAttribute('aria-expanded') !== 'true') botao.click();
    const faixa = await esperarAte(() => document.querySelector('[role=dialog] input[type=range]'), 4000);
    if (!faixa) return falha('ajustes', 'O painel de ajustes não abriu.');
    const painel = faixa.closest('[role=dialog]');
    const escolher = (rotulo, opcao) => escolherOpcao(painel, botao, rotulo, opcao);
    const formatoErro = escolher('Aspect Ratio', formatoTexto(formato));
    if (formatoErro) return formatoErro;
    for (let i = 0; i < LIMITE_TECLAS; i++) {
      const faixaAtual = document.querySelector('input[type=range]');
      const atual = Number(faixaAtual?.value);
      if (atual === duracao) break;
      faixaAtual.focus();
      faixaAtual.dispatchEvent(new KeyboardEvent('keydown', { key: atual < duracao ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
      // O React atualiza o valor depois do evento: sem esperar, o laço passa do ponto.
      await esperar(120);
    }
    if (Number(document.querySelector('input[type=range]')?.value) !== duracao) return falha('ajustes', `A duração não chegou a ${duracao}s.`);
    const resolucaoErro = escolher('Resolution', resolucao);
    if (resolucaoErro) return resolucaoErro;
    const quantidadeErro = escolher('Output Number', '1');
    if (quantidadeErro) return quantidadeErro;
    // Escape não fecha o painel no site; um pointerdown fora dele fecha (aria-expanded volta a "false").
    // Se não fechar, segue: não é erro.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await esperarAte(() => botaoAjustes()?.getAttribute('aria-expanded') === 'false' || null, 2000);
    return { ok: true };
  }

  // Seedream (site de imagem): modo, modelo e ajustes (formato, resolução e 1 foto). Mesma ordem e regra do Wan:
  // cada lista só abre se o botão mostra outra coisa. Os textos são os do site.
  const MODO_IMAGEM = 'Text/Image to Image';
  const MODELO_IMAGEM = 'Seedream 5.5';
  const botaoModoImagem = () => [...document.querySelectorAll('button[aria-haspopup=menu]')].find((b) => visivel(b) && / to Image$/.test(texto(b))) ?? null;
  const botaoAjustesImagem = () => [...document.querySelectorAll('[aria-haspopup=dialog]')].find((el) => /^\S+ \/ \S+ \/ \d+$/.test(texto(el)) && visivel(el)) ?? null;

  async function ajustarImagem({ formato, resolucao }) {
    if (!botaoModoImagem()) return falha('modo', 'Não achei o botão de modo no formulário.');
    if (texto(botaoModoImagem()) !== MODO_IMAGEM && !(await escolherNaLista(botaoModoImagem(), MODO_IMAGEM))) return falha('modo', `Não consegui escolher o modo "${MODO_IMAGEM}".`);
    if (texto(botaoModoImagem()) !== MODO_IMAGEM) return falha('modo', `O modo ficou "${texto(botaoModoImagem())}".`);

    if (!botaoModelo()) return falha('modelo', 'Não achei o botão do modelo.');
    if (texto(botaoModelo()) !== MODELO_IMAGEM && !(await escolherNaLista(botaoModelo(), MODELO_IMAGEM))) return falha('modelo', `Não consegui abrir a lista de modelos e escolher "${MODELO_IMAGEM}".`);
    if (texto(botaoModelo()) !== MODELO_IMAGEM) return falha('modelo', `O modelo ficou "${texto(botaoModelo())}", não "${MODELO_IMAGEM}".`);

    const esperado = `${formato} / ${resolucao} / 1`;
    if (!botaoAjustesImagem()) return falha('ajustes', 'Não achei o botão de ajustes (formato, resolução, quantidade).');
    if (texto(botaoAjustesImagem()) !== esperado) {
      const botao = botaoAjustesImagem();
      // Só abre se estiver fechado: o clique num painel aberto fecharia de novo.
      if (botao.getAttribute('aria-expanded') !== 'true') botao.click();
      const painel = await esperarAte(() => [...document.querySelectorAll('[role=dialog]')]
        .find((d) => visivel(d) && texto(d).includes('Aspect Ratio') && texto(d).includes('Output Number')) ?? null, 4000);
      if (!painel) return falha('ajustes', 'O painel de ajustes não abriu.');
      for (const [rotulo, opcao] of [['Aspect Ratio', formato], ['Resolution', resolucao], ['Output Number', '1']]) {
        const erroOpcao = escolherOpcao(painel, botao, rotulo, opcao);
        if (erroOpcao) return erroOpcao;
      }
      // Escape não fecha o painel no site; um pointerdown fora dele fecha. Se não fechar, segue: não é erro.
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      await esperarAte(() => botaoAjustesImagem()?.getAttribute('aria-expanded') === 'false' || null, 2000);
    }
    const ajustes = texto(botaoAjustesImagem());
    if (ajustes !== esperado) return falha('ajustes', `Os ajustes ficaram "${ajustes}", e o pedido quer "${esperado}".`);
    return { ok: true, ajustes };
  }

  // Com arquivos, a biblioteca mostra "Upload Media"; vazia, só "Drag and drop media here" (aba Uploads com o campo de arquivo).
  const bibliotecaAberta = () => [...document.querySelectorAll('[role=dialog]')]
    .find((d) => texto(d).includes('Upload Media') || (texto(d).includes('Uploads') && d.querySelector('input[type=file]'))) ?? null;
  // O Wan tem o botão "add reference"; o Seedream (site de imagem) tem o de upload-card-asset-picker.
  const botaoReferencia = () => primeiroVisivel('[aria-label="add reference" i]') ?? primeiroVisivel('[data-testid="upload-card-asset-picker"]');
  const cartoesDe = (d) => [...d.querySelectorAll('[data-testid="asset-picker-card"]')];
  const cartaoDo = (d, nome) => {
    if (!d) return null;
    return cartoesDe(d).find((c) => [...c.querySelectorAll('img[alt]')].some((i) => i.getAttribute('alt') === nome)) ?? null;
  };
  // Vídeo recém-enviado pode vir sem o nome: a Pollo só põe o nome depois da miniatura. Então acha o cartão novo de vídeo.
  // `antes` são os data-asset-url que já existiam antes do envio; null (chamada antiga) fica só pelo nome.
  const cartaoDoArquivo = (d, nome, nomes, antes) => {
    const porNome = cartaoDo(d, nome);
    if (porNome || !d || antes == null || !VIDEO.test(nome)) return porNome;
    if (nomes.filter((n) => VIDEO.test(n)).length !== 1) return null;
    const novos = cartoesDe(d).filter((c) => {
      if (antes.includes(c.getAttribute('data-asset-url'))) return false;
      if (!c.querySelector('video') && !(c.getAttribute('data-asset-url') ?? '').includes('/video/')) return false;
      // Só cartão SEM nome nenhum: um vídeo antigo com outro nome não é o nosso (a lista de antes pode vir incompleta,
      // se a biblioteca ainda carregava ao abrir; 25/11 o vídeo do vôlei parou assim).
      return ![...c.querySelectorAll('img[alt]')].some((i) => (i.getAttribute('alt') ?? '').trim());
    });
    return novos.length === 1 ? novos[0] : null;
  };

  async function abrirBiblioteca() {
    // Logo depois de carregar, o botão pode ainda não estar lá ou não responder ao clique (a página ainda se monta):
    // espera o botão até 10 s e tenta abrir até 3 vezes.
    if (!(await esperarAte(botaoReferencia, 10000))) return falha('biblioteca', 'Não achei o botão de adicionar referência.');
    let d = null;
    for (let tentativa = 0; tentativa < 3 && !d; tentativa++) {
      // Abriu atrasada (depois da espera anterior): não clica de novo, que fecharia.
      d = bibliotecaAberta();
      if (d) break;
      const botao = botaoReferencia();
      if (!botao) break;
      botao.click();
      d = await esperarAte(bibliotecaAberta, 4000);
    }
    if (!d) return falha('biblioteca', 'A biblioteca de referências não abriu.');
    // Marca só o campo desta biblioteca: o piloto usa a marca para achar o campo certo.
    document.querySelectorAll('[data-controle-arquivo]').forEach((el) => el.removeAttribute('data-controle-arquivo'));
    const entrada = d.querySelector('input[type=file]');
    if (!entrada) return falha('biblioteca', 'Não achei o campo de envio de arquivos na biblioteca.');
    entrada.setAttribute('data-controle-arquivo', '1');
    return { ok: true, cartoes: cartoesDe(d).map((c) => c.getAttribute('data-asset-url')).filter(Boolean) };
  }

  const cartoesDaBiblioteca = () => {
    const d = bibliotecaAberta();
    return d ? cartoesDe(d) : [];
  };
  // Quais destes nomes já têm cartão na biblioteca (a foto não precisa subir de novo). Espera a lista parar de mudar
  // (1 s sem cartão novo, no máximo 5 s): um cartão que ainda está chegando ficaria de fora e a foto subiria outra vez.
  async function jaNaBiblioteca(nomes) {
    const fim = Date.now() + 5000;
    let quantidade = cartoesDaBiblioteca().length;
    let estavelDesde = Date.now();
    while (Date.now() - estavelDesde < 1000 && Date.now() < fim) {
      await esperar(250);
      const agora = cartoesDaBiblioteca().length;
      if (agora !== quantidade) {
        quantidade = agora;
        estavelDesde = Date.now();
      }
    }
    const d = bibliotecaAberta();
    return { ok: true, nomes: (Array.isArray(nomes) ? nomes : []).filter((n) => cartaoDo(d, n)) };
  }

  // Espera os arquivos subirem, marca cada um na ordem recebida e confere os contadores antes de confirmar.
  async function marcarEnviados(nomes, prazoMs = 180000, antes = null) {
    const estadoUpload = () => {
      const d = bibliotecaAberta();
      if (!d) return { d: null, enviando: false, encontrados: 0 };
      const encontrados = nomes.filter((n) => cartaoDoArquivo(d, n, nomes, antes)).length;
      return { d, enviando: texto(d).includes('Uploading'), encontrados };
    };
    const pronto = await esperarAte(() => {
      const estado = estadoUpload();
      if (!estado.d || estado.enviando || estado.encontrados !== nomes.length) return null;
      return estado.d;
    }, prazoMs, 300);
    if (!pronto) {
      const estado = estadoUpload();
      if (!estado.d) return falha('referencias', 'A biblioteca da Pollo fechou antes de confirmar as referências.');
      const sinal = estado.enviando ? 'A Pollo ainda mostra “Uploading”.' : 'A Pollo não mostra mais “Uploading”.';
      return falha('referencias', `Tempo esgotado no upload. ${sinal} Cartões reconhecidos: ${estado.encontrados}/${nomes.length}.`);
    }

    // Tira seleções antigas (cartões marcados que não são destes arquivos) antes de marcar os novos.
    const escolhidos = nomes.map((n) => cartaoDoArquivo(bibliotecaAberta(), n, nomes, antes));
    for (const antigo of cartoesDe(bibliotecaAberta())) {
      if (antigo.getAttribute('data-selected') !== 'true') continue;
      const nomesDoCartao = [...antigo.querySelectorAll('img[alt]')].map((i) => i.getAttribute('alt'));
      if (nomes.some((n) => nomesDoCartao.includes(n)) || escolhidos.includes(antigo)) continue;
      antigo.click();
      if (!(await esperarAte(() => antigo.getAttribute('data-selected') !== 'true' || null, 4000))) {
        return falha('referencias', `Não consegui tirar a seleção antiga de "${nomesDoCartao[0] ?? 'um arquivo'}".`);
      }
    }

    for (const nome of nomes) {
      const cartao = cartaoDoArquivo(bibliotecaAberta(), nome, nomes, antes);
      if (!cartao) return falha('referencias', `Não achei "${nome}" na biblioteca.`);
      // Um clique só: o cartão marcado com outro clique sairia da seleção.
      if (cartao.getAttribute('data-selected') !== 'true') cartao.click();
      const marcou = await esperarAte(() => cartaoDoArquivo(bibliotecaAberta(), nome, nomes, antes)?.getAttribute('data-selected') === 'true' || null, 4000);
      if (!marcou) return falha('referencias', `Não consegui marcar "${nome}" na biblioteca.`);
    }

    const videos = nomes.filter((n) => VIDEO.test(n)).length;
    const imagens = nomes.length - videos;
    const contar = (rotulo) => {
      const d = bibliotecaAberta();
      const achado = d ? texto(d).match(new RegExp(`${rotulo} \\((\\d+)/\\d+\\)`)) : null;
      return Number(achado?.[1] ?? 0);
    };
    // O Wan mostra os contadores "Videos (n/..)" e "Images (n/..)"; o Seedream não mostra, só "Select (n/10)".
    const comContadores = () => /(Videos|Images) \(\d+\/\d+\)/.test(texto(bibliotecaAberta()));
    const selecionados = () => {
      const achado = texto(bibliotecaAberta()).match(/Select \((\d+)\/\d+\)/);
      return Number(achado?.[1] ?? 0);
    };
    const confere = () => (comContadores()
      ? contar('Videos') === videos && contar('Images') === imagens
      : selecionados() === nomes.length);
    if (!(await esperarAte(() => confere() || null, 3000))) {
      if (comContadores()) return falha('referencias', `Os contadores da biblioteca não batem com os arquivos marcados (vídeos ${contar('Videos')}/${videos}, imagens ${contar('Images')}/${imagens}).`);
      return falha('referencias', `A biblioteca mostra ${selecionados()} arquivo(s) marcado(s), e o pedido tem ${nomes.length}.`);
    }

    const d = bibliotecaAberta();
    const confirmar = d && [...d.querySelectorAll('button')].find((b) => texto(b).startsWith('Select'));
    if (!confirmar || confirmar.disabled || confirmar.getAttribute('aria-disabled') === 'true') return falha('referencias', 'O botão de confirmar a biblioteca não está habilitado.');
    confirmar.click();
    const etiquetas = await esperarAte(() => {
      const lista = document.querySelectorAll('[data-media-chip]');
      return lista.length === nomes.length ? lista : null;
    }, 8000);
    const tipo = VIDEO.test(nomes[0]) ? 'video' : 'image';
    if (!etiquetas) {
      // Diz o motivo: diálogo ainda aberto = a Pollo não confirmou (costuma ser foto pesada demais)
      if (bibliotecaAberta()) return falha('referencias', 'As referências não entraram no prompt: a Pollo não confirmou os arquivos marcados (a biblioteca ficou aberta). Costuma ser foto pesada demais.');
      return falha('referencias', `As referências não entraram no prompt (apareceram ${document.querySelectorAll('[data-media-chip]').length} de ${nomes.length} etiquetas).`);
    }
    if (etiquetas[0].getAttribute('data-media-type') !== tipo) return falha('referencias', `As referências não entraram no prompt (a primeira etiqueta não é ${tipo === 'video' ? 'o vídeo' : 'a imagem'}).`);
    return { ok: true };
  }

  // Escreve no fim do editor, depois das etiquetas. O espaço antes separa do que já está lá.
  async function escreverPrompt(prompt) {
    const editor = primeiroVisivel(EDITOR);
    if (!editor) return falha('prompt', 'Não achei o campo do prompt.');
    editor.focus();
    const selecao = getSelection();
    selecao.selectAllChildren(editor);
    selecao.collapseToEnd();
    document.execCommand('insertText', false, ` ${prompt}`);
    const inicio = String(prompt).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!texto(editor).includes(inicio)) return falha('prompt', 'O texto do prompt não entrou no campo da Pollo.');
    return { ok: true };
  }

  async function prontoParaEnviar() {
    const botao = primeiroVisivel(BOTAO_ENVIAR);
    if (!botao) return falha('enviar', 'Não achei o botão de enviar.');
    // O custo não fica dentro do botão no site: vem no elemento pai, como texto ao lado do botão.
    const credito = (texto(botao).match(/\d+/) ?? texto(botao.parentElement).match(/\d+/));
    return {
      ok: true,
      habilitado: !botao.disabled && botao.getAttribute('aria-disabled') !== 'true',
      creditos: credito ? Number(credito[0]) : null,
    };
  }

  async function enviar() {
    const botao = primeiroVisivel(BOTAO_ENVIAR);
    if (!botao || botao.disabled || botao.getAttribute('aria-disabled') === 'true') return falha('enviar', 'O botão de enviar não está habilitado.');
    botao.click();
    return { ok: true };
  }

  function avisos() {
    const textos = new Set();
    for (const regiao of document.querySelectorAll('[aria-label="Notifications"]')) {
      for (const el of regiao.querySelectorAll('*')) {
        if (el.children.length === 0 && texto(el)) textos.add(texto(el));
      }
    }
    return { ok: true, textos: [...textos] };
  }

  async function estado() {
    let logado = false;
    try {
      const sessao = await (await fetch('/api/auth/session')).json();
      logado = Boolean(sessao?.user);
    } catch {
      logado = false;
    }
    return {
      ok: true,
      url: location.href,
      logado,
      temFormulario: Boolean(primeiroVisivel(EDITOR) && primeiroVisivel(BOTAO_ENVIAR)),
      temBiblioteca: Boolean(bibliotecaAberta()),
    };
  }

  const nomesDasReferencias = (r) => r?.generateRecord?.recipe?.userInput?.refs?.map((x) => x.name) ?? [];
  // A marca vai no nome de cada referência como "-marca." (ex.: "Video1-abc1p1t1.mp4"), no Wan.
  // A foto do Seedream pelo site não tem marca (a Pollo não guarda o nome das fotos): é achada pelo prompt e pelo id.
  const temMarca = (r, marcas) => marcas.some((m) => nomesDasReferencias(r).some((n) => String(n).includes(`-${m}.`))
    || JSON.stringify(r?.generateRecord?.recipe?.userInput ?? '').includes(`-${m}.`));

  // Texto com os espaços normalizados (o prompt que a Pollo guarda pode vir com espaços diferentes).
  const normalizarTexto = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  // Foto com o mesmo prompt que o app escreveu. A Pollo guarda "[@Image 1] [@Image 2] " na frente: tira antes de comparar.
  // Compara só os 400 primeiros caracteres.
  const mesmoPrompt = (r, prompt) => {
    const pedido = normalizarTexto(prompt);
    if (!pedido || r?.mediaType !== 'image') return false;
    const doPedido = normalizarTexto(r.generateRecord?.prompt).replace(/^(\[@[^\]]*\]\s*)+/, '');
    return doPedido.slice(0, 400) === pedido.slice(0, 400);
  };

  // Lê o histórico (mais novos primeiro). Filtros: marcas (Wan), ids (o pedido já conhecido) e prompt (foto do Seedream).
  // Para quando achou todas as marcas e ids pedidos; só com prompt, lê as páginas pedidas.
  async function historico({ marcas = [], ids = [], prompt = null, paginas = 5 } = {}) {
    const idsPedidos = ids.map(String);
    const vistos = new Map();
    let cursor = null;
    for (let pagina = 0; pagina < paginas; pagina++) {
      const corpo = { json: { pageSize: 20 } };
      if (cursor) corpo.json.cursor = { id: cursor, take: 30, direction: 'backward' };
      const resposta = await fetch(`/api/trpc/video.fetchGenerations?input=${encodeURIComponent(JSON.stringify(corpo))}`);
      if (resposta.status === 401 || resposta.status === 403) return falha('login', 'A sessão da Pollo caiu. Entre de novo no site.');
      if (!resposta.ok) return falha('historico', `O histórico da Pollo respondeu ${resposta.status}.`);
      const dados = (await resposta.json())?.result?.data?.json;
      // A página seguinte repete um registro: a conta é por id.
      for (const r of dados?.records ?? []) vistos.set(String(r.id), r);
      const achouTudo = (marcas.length || idsPedidos.length) > 0
        && marcas.every((m) => [...vistos.values()].some((r) => temMarca(r, [m])))
        && idsPedidos.every((id) => vistos.has(id));
      if (achouTudo) break;
      if (!dados?.hasMore || !dados.cursor) break;
      cursor = dados.cursor;
    }
    const entra = (r) => temMarca(r, marcas) || idsPedidos.includes(String(r.id)) || mesmoPrompt(r, prompt);
    return { ok: true, registros: [...vistos.values()].filter(entra) };
  }

  // Apaga dos Uploads da Pollo o que um vídeo subiu: trecho e quadros com a marca do job, e o quadro da roupa (extras).
  // As fotos do cadastro (Foto-<hash>) ficam: só entra o nome do quadro da roupa, que começa com "r".
  async function apagarEnvios({ marcaJob, extras = [] } = {}) {
    if (typeof marcaJob !== 'string' || !/^[a-z0-9]{4,12}$/i.test(marcaJob)) return falha('limpeza', 'Marca do vídeo inválida.');
    const padrao = new RegExp(`^(Video1|Image\\d+)-${marcaJob}p\\d+t\\d+\\.[a-z0-9]+$`, 'i');
    const extrasOk = (Array.isArray(extras) ? extras : []).filter((n) => typeof n === 'string' && /^Foto-r[a-z0-9]{11}\.[a-z0-9]+$/i.test(n));
    const achados = new Map();
    let cursor = null;
    for (let pagina = 0; pagina < 10; pagina++) {
      const entrada = encodeURIComponent(JSON.stringify({ json: { size: 30, ...(cursor ? { cursor } : {}) } }));
      const resposta = await fetch(`/api/trpc/uploadAsset.list?input=${entrada}`);
      if (resposta.status === 401 || resposta.status === 403) return falha('login', 'A sessão da Pollo caiu. Entre de novo no site.');
      if (!resposta.ok) return falha('limpeza', `A lista de uploads da Pollo respondeu ${resposta.status}.`);
      const dados = (await resposta.json())?.result?.data?.json;
      const itens = dados?.items ?? [];
      for (const it of itens) {
        if (typeof it?.fileName === 'string' && it.uploadAssetId != null && (padrao.test(it.fileName) || extrasOk.includes(it.fileName))) {
          achados.set(String(it.uploadAssetId), it);
        }
      }
      if (!dados?.cursor || !itens.length) break;
      cursor = dados.cursor;
    }
    if (!achados.size) return { ok: true, apagados: 0, nomes: [] };
    const ids = [...achados.values()].map((it) => it.uploadAssetId);
    const nomes = [...achados.values()].map((it) => it.fileName);
    const resposta = await fetch('/api/trpc/uploadAsset.delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ json: { uploadAssetIds: ids } }),
    });
    if (!resposta.ok) return falha('limpeza', `A Pollo não apagou os uploads (${resposta.status}).`);
    return { ok: true, apagados: ids.length, nomes };
  }

  // Link sem marca d'água pela própria Pollo (o link do histórico pode ter a marca).
  async function linkSemMarca(videoId) {
    const resposta = await fetch('/api/trpc/video.getVideoNoWatermarkUrl?batch=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 0: { json: { videoId } } }),
    });
    if (resposta.status === 401 || resposta.status === 403) return falha('login', 'A sessão da Pollo caiu. Entre de novo no site.');
    const url = (await resposta.json().catch(() => null))?.[0]?.result?.data?.json?.videoUrlNoWatermark;
    if (!resposta.ok || !url) return falha('link', 'A Pollo não devolveu o link sem marca d\'água.');
    return { ok: true, url };
  }

  // Conta do site: sessão e saldo (soma de totalCount - useCount do Pollo). Sem sessão, logado é false; saldo null se a chamada falhar.
  async function conta() {
    let sessao = null;
    try {
      sessao = await (await fetch('/api/auth/session')).json();
    } catch {
      sessao = null;
    }
    if (!sessao?.user) return { ok: true, logado: false, nome: null, email: null, creditos: null };
    let creditos = null;
    try {
      const entrada = encodeURIComponent(JSON.stringify({ json: { appName: 'Pollo' } }));
      const resposta = await fetch(`/api/trpc/subUsage.getSubUsage?input=${entrada}`);
      const lista = resposta.ok ? (await resposta.json())?.result?.data?.json?.usageList : null;
      if (Array.isArray(lista)) creditos = lista.reduce((total, u) => total + (Number(u.totalCount) || 0) - (Number(u.useCount) || 0), 0);
    } catch {
      creditos = null;
    }
    return { ok: true, logado: true, nome: sessao.user.name ?? null, email: sessao.user.email ?? null, creditos };
  }

  // Preço no site (recipe.estimateTask): uma chamada por duração distinta, multiplicada pelo número de partes com ela.
  async function estimar({ modelo, resolucao, formato, duracoes = [], audioIA = false } = {}) {
    try {
      const porDuracao = {};
      let creditos = 0;
      for (const duracao of new Set(duracoes)) {
        const partes = duracoes.filter((d) => d === duracao).length;
        const resposta = await fetch('/api/trpc/recipe.estimateTask', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ json: { recipeCode: 'ref2video', modelKey: modelo, numOutputs: 1, userInput: { duration: duracao, resolution: resolucao, aspectRatio: formato, generateAudio: audioIA } } }),
        });
        if (!resposta.ok) throw new Error(`O preço da Pollo respondeu ${resposta.status}.`);
        const dados = (await resposta.json())?.result?.data?.json;
        // O desconto, quando existe, é o preço que a conta paga.
        const custo = dados?.discountCost ?? dados?.cost;
        if (!(custo >= 0)) throw new Error('A Pollo não devolveu o preço.');
        porDuracao[duracao] = custo * partes;
        creditos += custo * partes;
      }
      return { ok: true, creditos, porDuracao };
    } catch (e) {
      return falha('preco', e?.message || 'Não consegui o preço no site da Pollo.');
    }
  }

  // Nenhuma função pública lança: em erro, devolve { ok: false, etapa, motivo }.
  const seguro = (etapa, fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      return falha(etapa, e?.message || 'Erro inesperado na página da Pollo.');
    }
  };

  window.__polloControle = {
    estado: seguro('estado', estado),
    ajustar: seguro('ajustes', ajustar),
    ajustarImagem: seguro('ajustes', ajustarImagem),
    abrirBiblioteca: seguro('biblioteca', abrirBiblioteca),
    jaNaBiblioteca: seguro('biblioteca', jaNaBiblioteca),
    marcarEnviados: seguro('referencias', marcarEnviados),
    escreverPrompt: seguro('prompt', escreverPrompt),
    prontoParaEnviar: seguro('enviar', prontoParaEnviar),
    enviar: seguro('enviar', enviar),
    avisos: seguro('avisos', avisos),
    historico: seguro('historico', historico),
    linkSemMarca: seguro('link', linkSemMarca),
    apagarEnvios: seguro('limpeza', apagarEnvios),
    conta: seguro('conta', conta),
    estimar: seguro('preco', estimar),
  };
})();
