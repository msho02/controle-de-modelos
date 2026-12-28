// Content script do instagram.com: botões e painel. Não faz nenhum pedido ao Instagram:
// usa só o que a própria página já carregou (o interceptor.js repassa por postMessage).
(function () {
  const D = globalThis.IgDados;
  const RESERVADOS = ['p', 'reel', 'reels', 'explore', 'stories', 'direct', 'accounts', 'about', 'legal', 'api', 'static', 'web', 'developer', 'privacy', 'tv', 'challenge', 'emails', 'session', 'oauth', 'nametag', 'lite'];

  let usuarioAtual = null;
  let painel = null;
  let botaoPerfil = null;
  let botaoPost = null;
  let botaoStory = null;
  const estado = { ordem: 'curtidas', filtro: 'tudo', marcados: new Set(), modoCarrossel: 'capa' };

  // Mídias vistas na página: por código e por id (pk). Guarda no máximo 3000.
  const LIMITE_MAPA = 3000;
  const porCodigo = new Map();
  const porId = new Map();
  let mudouMapa = false;

  function guardar(item) {
    // Se a mídia já estava lá, completa o que veio vazio (ex.: curtidas) sem perder o que já se sabia.
    const velho = (item.codigo && porCodigo.get(item.codigo)) || porId.get(item.id);
    if (velho) {
      for (const k of Object.keys(item)) {
        if (item[k] === null || item[k] === undefined) item[k] = velho[k];
      }
      // Quem chega sem link (ex.: aba Reels da grade) não apaga o link que a página já tinha mostrado.
      if (velho.midias) {
        const quantidade = Math.max(item.midias.length, velho.midias.length, item.totalMidias || 0, velho.totalMidias || 0);
        item.midias = Array.from({ length: quantidade }, (_, i) => {
          const nova = item.midias[i] || {};
          const antiga = velho.midias[i] || {};
          return {
            ...antiga,
            ...nova,
            url: nova.url || antiga.url || null,
            miniatura: nova.miniatura || antiga.miniatura || null,
            nomes: [...new Set([...(nova.nomes || []), ...(antiga.nomes || [])])],
          };
        });
        item.totalMidias = quantidade;
        if (quantidade > 1) item.tipo = 'carrossel';
      }
      porId.delete(velho.id);
      if (velho.codigo) porCodigo.delete(velho.codigo);
    }
    porId.set(item.id, item);
    if (item.codigo) porCodigo.set(item.codigo, item);
    while (porId.size > LIMITE_MAPA) {
      const maisAntigo = porId.keys().next().value;
      const it = porId.get(maisAntigo);
      porId.delete(maisAntigo);
      if (it && it.codigo) porCodigo.delete(it.codigo);
    }
    mudouMapa = true;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || !e.data.__cmInsta || !Array.isArray(e.data.midias)) return;
    for (const m of e.data.midias) {
      try { guardar(D.normalizar(m)); } catch { /* mídia estranha: ignora */ }
    }
    agendarVarredura();
  });
  // O interceptor pode ter achado mídias antes deste script começar (feed e story vêm no HTML): pede de novo.
  window.postMessage({ __cmInstaRepetir: true }, location.origin);

  const achar = (codigo) => (codigo && porCodigo.get(codigo)) || null;

  function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }

  function usuarioDaUrl() {
    const partes = location.pathname.split('/').filter(Boolean);
    if (!partes.length) return null;
    if (RESERVADOS.includes(partes[0].toLowerCase())) return null;
    return partes[0];
  }

  function codigoDaUrl() {
    const m = location.pathname.match(/^\/(?:[^/]+\/)?(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  // ---------- envio ----------
  function enviarAoFundo(envios) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ acao: 'mandar', envios }, (resp) => {
        if (chrome.runtime.lastError || !resp) resolve({ novos: 0, jaTinha: 0, erros: [(chrome.runtime.lastError && chrome.runtime.lastError.message) || 'sem resposta'] });
        else resolve(resp);
      });
    });
  }

  function pingApp() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ acao: 'ping' }, (resp) => resolve(!chrome.runtime.lastError && !!resp && !!resp.ok));
    });
  }

  function montarEnvios(itens) {
    const envios = [];
    for (const item of itens) {
      // primeiroNumero: quando se manda só uma mídia do carrossel, o número no nome é a posição dela.
      const base = item.primeiroNumero || 1;
      item.midias.forEach((midia, i) => {
        if (midia.url) envios.push({ url: midia.url, params: D.paramsReceber(item, midia, base + i).toString() });
      });
    }
    return envios;
  }

  async function mandarItens(itens, avisar) {
    if (!(await pingApp())) {
      avisar('Abra o app Controle de Modelos e tente de novo.', true);
      return { novos: 0, jaTinha: 0, erros: [], appFechado: true };
    }
    const envios = montarEnvios(itens);
    // Em pacotes de 2: o Brave encerra o service worker se um pedido só passar de 5 minutos (muitos reels de uma vez).
    const r = { novos: 0, jaTinha: 0, erros: [] };
    for (let i = 0; i < envios.length; i += 2) {
      avisar(`Mandando ${Math.min(i + 2, envios.length)} de ${envios.length}…`);
      const parte = await enviarAoFundo(envios.slice(i, i + 2));
      r.novos += parte.novos || 0;
      r.jaTinha += parte.jaTinha || 0;
      r.erros.push(...(parte.erros || []));
    }
    const total = r.novos + r.jaTinha;
    if (r.erros && r.erros.length) {
      avisar(`Mandei ${total} (${r.jaTinha} já estavam lá). Erro: ${r.erros[0]}`, true);
    } else {
      avisar(`Mandei ${total} para o app (${r.jaTinha} já estavam lá)`);
    }
    return { ...r, appFechado: false };
  }

  // ---------- botão "Baixar" (manda para o app) ----------
  function resultadoCurto(r) {
    if (r.appFechado) return 'App fechado';
    if (r.cancelado) return 'Cancelado';
    if (r.erros && r.erros.length) return String(r.erros[0]).slice(0, 40);
    if (!r.novos && !r.jaTinha) return 'Nada para mandar';
    if (r.mandeiCapa) return 'Mandei a capa';
    return r.novos > 0 ? 'No app ✓' : 'Já estava ✓';
  }

  // Roda a ação com o botão ocupado e mostra o resultado curto por 3 s. A ação devolve o resultado do envio.
  async function baixarNoBotao(b, acao) {
    if (b.disabled) return;
    const original = b.textContent;
    b.disabled = true;
    b.classList.add('cm-processando');
    b.textContent = 'Mandando…';
    try {
      const r = await acao((t) => { b.textContent = t.length > 40 ? t.slice(0, 40) : t; });
      b.textContent = resultadoCurto(r);
    } catch (e) {
      b.textContent = String(e && e.message ? e.message : e).slice(0, 40);
    }
    setTimeout(() => { b.textContent = original; b.disabled = false; b.classList.remove('cm-processando'); }, 3000);
  }

  const ROLE = 'Role um pouco e tente de novo';

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
  const temUrl = (it) => !!it && Array.isArray(it.midias) && it.midias.some((m) => m.url);
  const urlsSuficientes = (it) => {
    if (!temUrl(it)) return false;
    const esperadas = Math.max(it.totalMidias || 0, it.tipo === 'carrossel' ? it.midias.length : 1);
    return it.midias.filter((m) => m && m.url).length >= esperadas;
  };

  // Espera o carrossel completo quando a página informa quantos itens existem.
  // No prazo final devolve o que já chegou, para nunca bloquear um post parcialmente carregado.
  async function esperarComUrl(codigo, ms) {
    const fim = Date.now() + ms;
    for (;;) {
      const it = achar(codigo);
      if (urlsSuficientes(it)) return it;
      if (Date.now() >= fim) return temUrl(it) ? it : null;
      await dormir(300);
    }
  }

  // Carrossel: só uma mídia. O item vira cópia com essa mídia e o número dela no nome.
  function soUma(item, indice) {
    return { ...item, midias: [item.midias[indice]], primeiroNumero: indice + 1 };
  }
  const soCapa = (item) => (item.tipo === 'carrossel' && item.midias.length ? soUma(item, 0) : item);

  // Qual mídia do carrossel está na tela: a foto/vídeo com mais área visível dentro da raiz.
  function areaVisivel(no, raiz) {
    const r = no.getBoundingClientRect();
    let l = r.left, t = r.top, rt = r.right, b = r.bottom;
    const corta = (c) => { l = Math.max(l, c.left); t = Math.max(t, c.top); rt = Math.min(rt, c.right); b = Math.min(b, c.bottom); };
    for (let p = no.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== 'visible') corta(p.getBoundingClientRect());
      if (p === raiz) break;
    }
    corta({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
    return Math.max(0, rt - l) * Math.max(0, b - t);
  }

  function indiceVisivel(item, raiz) {
    if (!raiz) return -1;
    let melhor = null;
    let area = 0;
    for (const no of raiz.querySelectorAll('img, video')) {
      if (no.getBoundingClientRect().width < 200) continue;
      const a = areaVisivel(no, raiz);
      if (a > area) { area = a; melhor = no; }
    }
    if (melhor && (melhor.tagName === 'IMG' || melhor.tagName === 'VIDEO')) {
      const url = melhor.currentSrc || melhor.src || melhor.querySelector('source')?.src;
      const i = D.indicePorNome(item, D.nomeDoArquivo(url));
      if (i >= 0) return i;
    }
    // Plano B: os pontinhos embaixo do carrossel (o ativo tem classe diferente).
    const n = item.midias.length;
    for (const no of raiz.querySelectorAll('*')) {
      if (no.children.length !== n) continue;
      const filhos = [...no.children];
      if (!filhos.every((f) => f.offsetWidth <= 12 && f.offsetHeight <= 12)) continue;
      const i = D.indiceDosPontos(filhos.map((f) => String(f.className)));
      if (i >= 0) return i;
    }
    return -1;
  }

  // Procura o post no que a página já mostrou; sem chamar nada no Instagram.
  // raiz: onde o post aparece (feed, post aberto); com ela o carrossel manda só a foto que está na tela.
  async function escolherMidia(item, raiz, ancora) {
    if (item.tipo !== 'carrossel' || !item.midias.length) return { acao: 'todas' };
    const atualEncontrada = raiz ? indiceVisivel(item, raiz) : -1;
    const atual = atualEncontrada >= 0 && atualEncontrada < item.midias.length ? atualEncontrada : 0;
    return menuBaixar(item, atual, ancora);
  }

  async function baixarPost(codigo, avisar, raiz, ancora) {
    const item = await esperarComUrl(codigo, 12000);
    if (!item) throw new Error(ROLE);
    if (item.tipo !== 'carrossel' || !item.midias.length) return mandarItens([item], avisar);
    const escolha = await escolherMidia(item, raiz, ancora);
    if (!escolha) return { novos: 0, jaTinha: 0, erros: [], cancelado: true };
    if (escolha.acao === 'atual') return mandarItens([soUma(item, escolha.indice)], avisar);
    if (escolha.acao === 'capa') return mandarItens([soUma(item, 0)], avisar);
    return mandarItens([item], avisar);
  }

  // Grade do perfil: só a capa. Sem link de mídia (aba Reels), abre o reel como o usuário faria e espera.
  async function baixarDaGrade(a, codigo, avisar, ancora) {
    let item = achar(codigo);
    if (temUrl(item)) {
      item = await esperarComUrl(codigo, 2500) || item;
      if (item.tipo === 'carrossel') {
        const escolha = await escolherMidia(item, null, ancora);
        if (!escolha) return { novos: 0, jaTinha: 0, erros: [], cancelado: true };
        if (escolha.acao === 'atual') return mandarItens([soUma(item, escolha.indice)], avisar);
        if (escolha.acao === 'capa') return mandarItens([soCapa(item)], avisar);
        return mandarItens([item], avisar);
      }
      return mandarItens([item], avisar);
    }
    avisar('Abrindo o reel…');
    a.click();
    item = await esperarComUrl(codigo, 12000);
    if (!item) throw new Error('Abra o reel e toque em ⬇ Baixar');
    let r;
    if (item.tipo === 'carrossel') {
      const raiz = document.querySelector('article') || document.querySelector('main');
      const escolha = await escolherMidia(item, raiz, ancora);
      if (!escolha) {
        if (new RegExp('/(?:reel|p)/' + codigo).test(location.pathname)) history.back();
        return { novos: 0, jaTinha: 0, erros: [], cancelado: true };
      }
      r = escolha.acao === 'atual' ? await mandarItens([soUma(item, escolha.indice)], avisar)
        : escolha.acao === 'capa' ? await mandarItens([soCapa(item)], avisar)
          : await mandarItens([item], avisar);
    } else r = await mandarItens([item], avisar);
    if (new RegExp('/(?:reel|p)/' + codigo).test(location.pathname)) history.back();
    return r;
  }

  function codigoDoLink(a) {
    const m = (a.getAttribute('href') || '').match(/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function corrigirContadoresReels() {
    const rx = /^(\d[\d.,]*(?:mil|mi|k|m|b)?)(?:views?|visualiza(?:ção|ções)|reproduções?|plays?)?$/i;
    for (const a of document.querySelectorAll('a[href*="/reel/"]')) {
      const base = a.getBoundingClientRect();
      const candidatos = [...a.querySelectorAll('*')].filter((no) => {
        if (no.closest('.cm-baixar')) return false;
        const texto = String(no.textContent || no.getAttribute('aria-label') || no.getAttribute('title') || '').replace(/\s+/g, '').trim();
        if (!rx.test(texto)) return false;
        const r = no.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom >= base.bottom - 80 && r.left <= base.left + base.width * .65;
      });
      candidatos.sort((x, y) => {
        const a = x.getBoundingClientRect(), b = y.getBoundingClientRect();
        return a.width * a.height - b.width * b.height;
      });
      for (const contador of candidatos) {
        const caixa = contador.getBoundingClientRect();
        const estilo = getComputedStyle(contador);
        if (caixa.height <= Math.max(22, caixa.width * 1.35) && estilo.writingMode === 'horizontal-tb') continue;
        contador.classList.add('cm-native-view-fix');
        const pai = contador.parentElement;
        if (pai && pai !== a) {
          const r = pai.getBoundingClientRect();
          if (r.bottom >= base.bottom - 80 && r.left <= base.left + base.width * .65 && r.width < base.width * .7) {
            pai.classList.add('cm-native-view-row-fix');
          }
        }
        break;
      }
    }
  }

  function garantirRelativo(no) {
    if (getComputedStyle(no).position === 'static') no.style.position = 'relative';
  }

  function menuBaixar(item, indiceAtual, ancora) {
    document.querySelector('.cm-menu-baixar')?.remove();
    return new Promise((resolve) => {
      const menu = el('div', 'cm-menu-baixar');
      const botoes = [];
      const adicionar = (texto, escolha, principal = false) => {
        const b = el('button', principal ? 'principal' : '', texto);
        b.type = 'button';
        b.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); limpar(); resolve(escolha); };
        menu.append(b); botoes.push(b);
      };
      const rotuloAtual = indiceAtual === 0
        ? `Só a mídia 1 (capa, 1/${item.midias.length})`
        : `Só a mídia atual (${indiceAtual + 1}/${item.midias.length})`;
      adicionar(rotuloAtual, { acao: 'atual', indice: indiceAtual }, true);
      if (indiceAtual !== 0) adicionar('Só a mídia 1 (capa)', { acao: 'capa' });
      adicionar(`Carrossel todo (${item.midias.length})`, { acao: 'todas' });
      const fechar = el('button', 'fechar', 'Cancelar');
      fechar.type = 'button'; fechar.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); limpar(); resolve(null); };
      menu.append(fechar);
      const limpar = () => {
        menu.remove();
        document.removeEventListener('pointerdown', fora, true);
        document.removeEventListener('keydown', tecla, true);
      };
      const fora = (ev) => { if (!menu.contains(ev.target)) { limpar(); resolve(null); } };
      const tecla = (ev) => { if (ev.key === 'Escape') { limpar(); resolve(null); } };
      document.body.append(menu);
      const alvo = ancora || document.activeElement;
      const rect = alvo?.getBoundingClientRect?.();
      if (rect) {
        menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 258))}px`;
        menu.style.top = `${Math.max(8, Math.min(rect.bottom + 6, innerHeight - 190))}px`;
      }
      document.addEventListener('pointerdown', fora, true);
      document.addEventListener('keydown', tecla, true);
      botoes[0]?.focus();
    });
  }

  function criarBotaoBaixar(no, codigoDe, pequeno, acao) {
    no.dataset.cmBaixar = '1';
    garantirRelativo(no);
    const b = el('button', 'cm-baixar' + (pequeno ? ' cm-pequeno' : ''), pequeno ? '⬇' : '⬇ Baixar');
    b.type = 'button';
    b.title = 'Manda esta foto ou vídeo para o app Controle de Modelos';
    b.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const cod = codigoDe();
      if (!cod) { b.textContent = 'Não achei o post'; setTimeout(() => { b.textContent = '⬇ Baixar'; }, 3000); return; }
      baixarNoBotao(b, (avisar) => acao(cod, avisar, b));
    };
    // Evita que o clique abra o post ou pause o vídeo por baixo.
    b.onmousedown = (ev) => ev.stopPropagation();
    no.append(b);
  }

  function varrerPosts() {
    // Posts do feed e do post aberto em janela.
    for (const art of document.querySelectorAll('article:not([data-cm-baixar])')) {
      const a = art.querySelector('a[href*="/p/"], a[href*="/reel/"]');
      if (!a || !codigoDoLink(a)) continue;
      criarBotaoBaixar(art, () => { const l = art.querySelector('a[href*="/p/"], a[href*="/reel/"]'); return l && codigoDoLink(l); }, false,
        (cod, avisar, botao) => baixarPost(cod, avisar, art, botao));
    }
    // Grade do perfil e de explorar (na aba Reels os quadradinhos não têm <img>: a imagem é fundo CSS).
    for (const a of document.querySelectorAll('a[href*="/p/"]:not([data-cm-baixar]), a[href*="/reel/"]:not([data-cm-baixar])')) {
      if (a.closest('article') || !codigoDoLink(a)) continue;
      const quadrado = a.offsetWidth >= 100 && a.offsetHeight >= 100;
      // Ainda sem tamanho: deixa para a próxima varredura.
      if (!a.querySelector('img') && !quadrado) continue;
      criarBotaoBaixar(a, () => codigoDoLink(a), true, (cod, avisar, botao) => baixarDaGrade(a, cod, avisar, botao));
    }
    corrigirContadoresReels();
  }

  let varreduraAgendada = false;
  function agendarVarredura() {
    if (varreduraAgendada) return;
    varreduraAgendada = true;
    setTimeout(() => {
      varreduraAgendada = false;
      varrerPosts();
    }, 700);
  }
  new MutationObserver(agendarVarredura).observe(document.body, { childList: true, subtree: true });
  agendarVarredura();

  // ---------- formatação ----------
  function curto(n) {
    if (n === null || n === undefined) return '';
    const f = (v, s) => (Math.round(v * 10) / 10).toString().replace('.', ',') + s;
    if (n >= 1e6) return f(n / 1e6, ' mi');
    if (n >= 1e3) return f(n / 1e3, ' mil');
    return String(n);
  }

  // ---------- painel ----------
  function fecharPainel() {
    if (painel) painel.remove();
    painel = null;
  }

  // Itens do perfil aberto que já passaram pela página (sem stories).
  function itensDoPerfil() {
    const u = String(usuarioAtual || '').toLowerCase();
    return [...porId.values()].filter((i) => !i.story && String(i.usuario || '').toLowerCase() === u);
  }

  function listaVisivel() {
    return D.ordenar(D.filtrar(itensDoPerfil(), estado.filtro), estado.ordem);
  }

  function abrirPainel() {
    if (painel) return;
    painel = el('div', 'cm-painel');
    const topo = el('div', 'cm-topo');
    topo.append(el('div', 'cm-titulo', '@' + usuarioAtual));
    const ind = el('span', 'cm-estado', '…');
    topo.append(ind);
    const x = el('button', 'cm-fechar', '×');
    x.onclick = () => fecharPainel();
    topo.append(x);
    const corpo = el('div', 'cm-corpo');
    const rodape = el('div', 'cm-rodape');
    painel.append(topo, corpo, rodape);
    document.body.append(painel);

    pingApp().then((ok) => {
      ind.textContent = ok ? 'App aberto' : 'App fechado';
      ind.className = 'cm-estado ' + (ok ? 'ok' : 'off');
    });

    const info = el('div', 'cm-info');
    const grade = el('div', 'cm-grade');
    const btnMandar = el('button', 'cm-btn azul');
    const aviso = (txt, erro) => { info.textContent = txt; info.classList.toggle('erro', !!erro); };
    const textoInfo = () => `Role a página do perfil para trazer mais posts (${itensDoPerfil().length} carregados)`;
    const atualizarBotao = () => {
      const escolhidos = itensDoPerfil().filter((i) => estado.marcados.has(i.id));
      const quantidade = escolhidos.reduce((total, i) => total + (i.tipo === 'carrossel' && estado.modoCarrossel === 'tudo'
        ? i.midias.filter((m) => m && m.url).length : i.tipo === 'carrossel' ? Number(!!i.midias[0]?.url) : i.midias.filter((m) => m && m.url).length), 0);
      btnMandar.textContent = `Mandar ${quantidade} mídia${quantidade === 1 ? '' : 's'} para o app`;
      btnMandar.disabled = estado.marcados.size === 0;
    };
    const desenharGrade = () => {
      grade.textContent = '';
      for (const item of listaVisivel()) grade.append(cartao(item, atualizarBotao));
      atualizarBotao();
      aviso(textoInfo());
    };
    painel._atualizar = desenharGrade;

    const l2 = el('div', 'cm-linha');
    const ord = el('select');
    for (const [v, t] of [['curtidas', 'Mais curtidas'], ['views', 'Mais views'], ['comentarios', 'Mais comentários'], ['data', 'Mais novos']]) {
      const o = el('option', '', t);
      o.value = v; o.selected = v === estado.ordem;
      ord.append(o);
    }
    ord.onchange = () => { estado.ordem = ord.value; desenharGrade(); };
    const fil = el('select');
    for (const [v, t] of [['tudo', 'Tudo'], ['foto', 'Fotos'], ['carrossel', 'Carrosséis'], ['video', 'Vídeos']]) {
      const o = el('option', '', t);
      o.value = v; o.selected = v === estado.filtro;
      fil.append(o);
    }
    fil.onchange = () => { estado.filtro = fil.value; desenharGrade(); };
    const modo = el('select');
    for (const [v, t] of [['capa', 'Carrosséis: só capa'], ['tudo', 'Carrosséis: todas as mídias']]) {
      const o = el('option', '', t);
      o.value = v; o.selected = v === estado.modoCarrossel;
      modo.append(o);
    }
    modo.onchange = () => { estado.modoCarrossel = modo.value; atualizarBotao(); };
    l2.append(ord, fil, modo);

    const l3 = el('div', 'cm-linha');
    const todos = el('button', 'cm-btn', 'Marcar todos os visíveis');
    todos.onclick = () => { for (const i of listaVisivel()) estado.marcados.add(i.id); desenharGrade(); };
    const limpar = el('button', 'cm-btn', 'Limpar');
    limpar.onclick = () => { estado.marcados.clear(); desenharGrade(); };
    l3.append(todos, limpar);
    corpo.append(l2, l3, info, grade);

    btnMandar.onclick = async () => {
      if (btnMandar.disabled) return;
      btnMandar.disabled = true;
      try {
        const selecionados = itensDoPerfil().filter((i) => estado.marcados.has(i.id));
        if (estado.modoCarrossel === 'tudo' && selecionados.some((i) => i.tipo === 'carrossel' && !urlsSuficientes(i))) {
          aviso('Aguardando as mídias restantes dos carrosséis…');
        }
        const completos = await Promise.all(selecionados.map(async (i) => i.tipo === 'carrossel' && estado.modoCarrossel === 'tudo'
          ? (await esperarComUrl(i.codigo, 12000)) || i : i));
        // Padrão mantém só a capa; o seletor permite incluir todas as mídias do carrossel.
        const itens = completos.map((i) => i.tipo === 'carrossel' && estado.modoCarrossel === 'capa' ? soCapa(i) : i);
        await mandarItens(itens, aviso);
      } finally {
        atualizarBotao();
      }
    };
    rodape.append(btnMandar);
    desenharGrade();
  }

  // A grade se atualiza sozinha quando chegam mídias novas (no máximo a cada 1 s).
  setInterval(() => {
    if (mudouMapa && painel && painel._atualizar) {
      mudouMapa = false;
      painel._atualizar();
    }
  }, 1000);

  function cartao(item, aoMudar) {
    const c = el('div', 'cm-card' + (estado.marcados.has(item.id) ? ' marcado' : ''));
    if (item.miniatura) {
      const img = el('img');
      img.src = item.miniatura;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      c.append(img);
    }
    c.append(el('span', 'cm-tipo', item.tipo === 'video' ? '▶' : item.tipo === 'carrossel' ? '❐' : '▣'));
    c.append(el('span', 'cm-check', estado.marcados.has(item.id) ? '✓' : ''));
    const n = el('div', 'cm-nums');
    if (item.curtidas !== null) n.append(el('span', '', '♥ ' + curto(item.curtidas)));
    if (item.views !== null) n.append(el('span', '', '▶ ' + curto(item.views)));
    if (item.comentarios !== null) n.append(el('span', '', '💬 ' + curto(item.comentarios)));
    c.append(n);
    c.onclick = () => {
      if (estado.marcados.has(item.id)) estado.marcados.delete(item.id); else estado.marcados.add(item.id);
      c.classList.toggle('marcado', estado.marcados.has(item.id));
      c.querySelector('.cm-check').textContent = estado.marcados.has(item.id) ? '✓' : '';
      aoMudar();
    };
    return c;
  }

  // ---------- botões flutuantes ----------
  function botao(texto, aoClicar) {
    const b = el('button', 'cm-botao', texto);
    b.onclick = aoClicar;
    document.body.append(b);
    return b;
  }

  function atualizarPagina() {
    const usuario = usuarioDaUrl();
    const codigo = codigoDaUrl();

    if (usuario !== usuarioAtual) {
      fecharPainel();
      estado.marcados.clear();
      usuarioAtual = usuario;
    }
    if (usuario && !botaoPerfil) {
      botaoPerfil = botao('⬇ Baixar do perfil', () => abrirPainel());
    } else if (!usuario && botaoPerfil) {
      botaoPerfil.remove(); botaoPerfil = null;
    }

    if (codigo && !botaoPost) {
      botaoPost = botao('⬇ Baixar', () => {
        const cod = codigoDaUrl();
        if (!cod) return;
        const raiz = /^\/(?:[^/]+\/)?p\//.test(location.pathname) ? (document.querySelector('article') || document.querySelector('main')) : null;
        baixarNoBotao(botaoPost, (avisar) => baixarPost(cod, avisar, raiz, botaoPost));
      });
      // Acima do botão do perfil (os dois aparecem juntos num post aberto dentro do perfil).
      botaoPost.classList.add('cm-botao-post');
    } else if (!codigo && botaoPost) {
      botaoPost.remove(); botaoPost = null;
    }

    const story = storyDaUrl();
    if (story && !botaoStory) {
      botaoStory = botao('⬇ Baixar este story', () => {
        const s = storyDaUrl();
        if (!s) return;
        baixarNoBotao(botaoStory, (avisar) => baixarStory(s, avisar));
      });
      botaoStory.classList.add('cm-botao-post');
    } else if (!story && botaoStory) {
      botaoStory.remove(); botaoStory = null;
    }
  }

  // /stories/<usuario>/<id>/ ou /stories/<usuario>/ (todos os stories atuais). Destaques (highlights) ficam de fora.
  function storyDaUrl() {
    const m = location.pathname.match(/^\/stories\/([^/]+)(?:\/(\d+))?/);
    if (!m || m[1].toLowerCase() === 'highlights') return null;
    return { usuario: m[1], id: m[2] || null };
  }

  async function baixarStory(s, avisar) {
    // Só o que a página já mostrou: o pk da URL, ou todos os stories vistos desse usuário.
    const um = s.id && porId.get(s.id);
    if (um) return mandarItens([um], avisar);
    const u = s.usuario.toLowerCase();
    const todos = [...porId.values()].filter((i) => i.story === true && String(i.usuario || '').toLowerCase() === u);
    if (!todos.length) throw new Error('Abra o story e tente de novo');
    return mandarItens(todos, avisar);
  }

  let ultimo = '';
  setInterval(() => {
    if (location.pathname !== ultimo || (!botaoPerfil && !botaoPost && !botaoStory)) {
      ultimo = location.pathname;
      atualizarPagina();
    }
  }, 1000);
  atualizarPagina();
})();
