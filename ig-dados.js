// Funções puras para ler as respostas do Instagram (sem DOM; roda no navegador e no Node).
(function () {
  const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  // Código curto do post (shortcode) -> id numérico da mídia, em base 64.
  function idDoCodigo(codigo) {
    let n = 0n;
    for (const c of String(codigo || '')) {
      const i = ALFABETO.indexOf(c);
      if (i < 0) throw new Error('Código inválido: ' + codigo);
      n = n * 64n + BigInt(i);
    }
    return n.toString();
  }

  function maiorLargura(lista) {
    if (!Array.isArray(lista) || !lista.length) return null;
    let melhor = null;
    for (const c of lista) {
      if (!c || !c.url) continue;
      if (!melhor || (c.width || 0) > (melhor.width || 0)) melhor = c;
    }
    return melhor ? melhor.url : null;
  }

  function melhorFoto(m) {
    if (!m) return null;
    const recursos = Array.isArray(m.display_resources)
      ? m.display_resources.map((r) => ({ url: r?.src, width: r?.config_width ?? 0 })) : [];
    return maiorLargura(m.image_versions2 && m.image_versions2.candidates) || maiorLargura(recursos)
      || m.display_url || m.thumbnail_src || m.thumbnail_url || null;
  }

  function melhorVideo(m) {
    if (!m) return null;
    return maiorLargura(m.video_versions) || m.video_url || null;
  }

  function inteiro(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }

  function legendaDe(m) {
    const direta = typeof m.caption === 'string' ? m.caption : m.caption?.text;
    const graphql = m.edge_media_to_caption?.edges?.find((e) => typeof e?.node?.text === 'string')?.node?.text;
    const texto = typeof direta === 'string' ? direta : graphql;
    return typeof texto === 'string' && texto.trim() ? Array.from(texto.trim()).slice(0, 2200).join('') : null;
  }

  function textoBase64Url(texto) {
    const bytes = new TextEncoder().encode(texto);
    let binario = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function ehVideo(m) {
    return m.media_type === 2 || m.is_video === true || !!m.video_url
      || (Array.isArray(m.video_versions) && m.video_versions.length > 0);
  }

  // Último trecho do caminho da URL (sem query); null se não for uma URL com arquivo.
  function nomeDoArquivo(url) {
    if (!url || typeof url !== 'string') return null;
    try {
      const partes = new URL(url).pathname.split('/').filter(Boolean);
      return partes.length ? partes[partes.length - 1] : null;
    } catch {
      return null;
    }
  }

  // Nomes de arquivo de todas as versões da foto: o <img> da página pode usar qualquer uma delas.
  function nomesDe(m) {
    const lista = [
      ...((m.image_versions2 && m.image_versions2.candidates) || []),
      ...(Array.isArray(m.display_resources) ? m.display_resources.map((r) => ({ url: r?.src })) : []),
      ...(Array.isArray(m.video_versions) ? m.video_versions : []),
    ];
    const nomes = [];
    for (const c of lista) {
      const n = c && nomeDoArquivo(c.url);
      if (n && !nomes.includes(n)) nomes.push(n);
    }
    for (const url of [m.display_url, m.thumbnail_src, m.thumbnail_url, m.video_url]) {
      const n = nomeDoArquivo(url);
      if (n && !nomes.includes(n)) nomes.push(n);
    }
    return nomes;
  }

  function midiaDe(m) {
    const nomes = nomesDe(m);
    if (ehVideo(m)) return { tipo: 'video', url: melhorVideo(m), miniatura: melhorFoto(m), nomes };
    return { tipo: 'foto', url: melhorFoto(m), miniatura: melhorFoto(m), nomes };
  }

  // Índice da mídia do item cujo arquivo tem esse nome; -1 se não achar.
  function indicePorNome(item, nome) {
    if (!item || !nome || !Array.isArray(item.midias)) return -1;
    return item.midias.findIndex((m) => Array.isArray(m.nomes) && m.nomes.includes(nome));
  }

  // Classes dos pontinhos do carrossel: o ponto ativo é o único com classe diferente da maioria.
  function indiceDosPontos(classes) {
    if (!Array.isArray(classes) || classes.length < 2) return -1;
    const contagem = new Map();
    for (const c of classes) contagem.set(c, (contagem.get(c) || 0) + 1);
    const unicos = classes.map((c, i) => (contagem.get(c) === 1 ? i : -1)).filter((i) => i >= 0);
    if (contagem.size !== 2 || unicos.length !== 1) return -1;
    return unicos[0];
  }

  function normalizar(m) {
    const codigo = m.code ?? m.shortcode ?? null;
    const filhosGraphql = m.edge_sidecar_to_children?.edges?.map((e) => e?.node).filter(Boolean) ?? [];
    const filhosApi = Array.isArray(m.carousel_media) ? m.carousel_media : [];
    const itens = filhosApi.length ? filhosApi : filhosGraphql;
    const carrossel = itens.length > 0;
    const tipo = carrossel ? 'carrossel' : ehVideo(m) ? 'video' : 'foto';
    const midias = carrossel ? itens.map(midiaDe) : [midiaDe(m)];
    const totalMidias = Math.max(
      midias.length,
      inteiro(m.carousel_media_count) ?? 0,
      inteiro(m.edge_sidecar_to_children?.count) ?? 0,
    );
    const ts = inteiro(m.taken_at);
    let publicadoEm = null;
    if (ts !== null) {
      const d = new Date(ts * 1000);
      if (!Number.isNaN(d.getTime())) publicadoEm = d.toISOString();
    }
    return {
      id: String(m.pk ?? m.id),
      codigo,
      tipo,
      midias,
      totalMidias,
      miniatura: melhorFoto(m) || (carrossel ? melhorFoto(itens[0]) : null),
      curtidas: m.like_and_view_counts_disabled ? null : inteiro(m.like_count ?? m.edge_media_preview_like?.count ?? m.edge_liked_by?.count),
      views: inteiro(m.play_count ?? m.ig_play_count ?? m.view_count ?? m.video_view_count ?? m.video_play_count),
      comentarios: inteiro(m.comment_count ?? m.edge_media_to_parent_comment?.count ?? m.edge_media_to_comment?.count),
      publicadoEm,
      legenda: legendaDe(m),
      link: codigo ? `https://www.instagram.com/${m.product_type === 'clips' ? 'reel' : 'p'}/${codigo}/` : null,
      usuario: (m.user && m.user.username) ?? null,
      story: !!m.expiring_at || m.product_type === 'story',
    };
  }

  // ---------- extrair mídias do que a própria página já carregou ----------
  const CAMPOS_MIDIA = ['pk', 'id', 'code', 'shortcode', 'media_type', 'product_type', 'taken_at', 'expiring_at', 'like_count', 'comment_count',
    'play_count', 'view_count', 'ig_play_count', 'video_view_count', 'video_play_count', 'like_and_view_counts_disabled',
    'image_versions2', 'display_resources', 'display_url', 'thumbnail_src', 'thumbnail_url', 'video_versions', 'video_url', 'is_video',
    'carousel_media_count', 'caption', 'edge_media_to_caption', 'edge_media_preview_like', 'edge_liked_by', 'edge_media_to_parent_comment', 'edge_media_to_comment'];

  function ehMidia(o) {
    return !!o && typeof o === 'object' && !Array.isArray(o) && (o.code || o.shortcode || o.pk || o.id)
      && !!(o.image_versions2 || o.display_resources || o.display_url || o.thumbnail_src || o.video_versions || o.video_url);
  }

  function usernameDe(o) {
    if (!o || typeof o !== 'object') return null;
    return (o.user && o.user.username) || (o.owner && o.owner.username) || null;
  }

  // Versão enxuta da mídia; o dono vai em user.username. Itens de carrossel não levam dono.
  function enxuta(o, dono) {
    const r = {};
    for (const c of CAMPOS_MIDIA) if (o[c] !== undefined) r[c] = o[c];
    const filhos = Array.isArray(o.carousel_media) && o.carousel_media.length
      ? o.carousel_media
      : o.edge_sidecar_to_children?.edges?.map((e) => e?.node).filter(Boolean) ?? [];
    if (filhos.length) r.carousel_media = filhos.filter((i) => i && typeof i === 'object').map((i) => enxuta(i, null));
    if (dono) r.user = { username: dono };
    return r;
  }

  function extrairMidias(json) {
    const achadas = new Map();
    const visto = new Set();
    function andar(o, dono, prof) {
      if (!o || typeof o !== 'object' || prof > 60 || visto.has(o)) return;
      visto.add(o);
      if (Array.isArray(o)) {
        for (const x of o) andar(x, dono, prof + 1);
        return;
      }
      const meu = usernameDe(o) || dono;
      if (ehMidia(o)) {
        const chave = String(o.pk ?? o.code);
        if (!achadas.has(chave)) achadas.set(chave, enxuta(o, meu));
        return; // não desce: os itens do carrossel ficam dentro dela
      }
      for (const k of Object.keys(o)) andar(o[k], meu, prof + 1);
    }
    andar(json, null, 0);
    return [...achadas.values()];
  }

  function extrairDeTexto(texto) {
    const t = String(texto || '').trim();
    if (!t) return [];
    try {
      return extrairMidias(JSON.parse(t));
    } catch { /* tenta linha a linha */ }
    const juntas = new Map();
    for (const linha of t.split('\n')) {
      const l = linha.trim();
      if (!l || (l[0] !== '{' && l[0] !== '[')) continue;
      try {
        for (const m of extrairMidias(JSON.parse(l))) {
          const chave = String(m.pk ?? m.code);
          if (!juntas.has(chave)) juntas.set(chave, m);
        }
      } catch { /* linha que não é JSON */ }
    }
    return [...juntas.values()];
  }

  function lerFeed(json) {
    json = json || {};
    return {
      itens: (json.items ?? []).map(normalizar),
      proximo: json.more_available ? (json.next_max_id ?? null) : null,
    };
  }

  function lerStories(json, userId) {
    json = json || {};
    const itens = json.reels?.[userId]?.items ?? json.reels_media?.[0]?.items ?? [];
    return itens.map(normalizar);
  }

  function ordenar(itens, por) {
    const copia = [...itens];
    if (por === 'data') {
      return copia.sort((a, b) => (Date.parse(b.publicadoEm) || 0) - (Date.parse(a.publicadoEm) || 0));
    }
    if (!['curtidas', 'views', 'comentarios'].includes(por)) return copia;
    return copia.sort((a, b) => {
      const x = a[por];
      const y = b[por];
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return y - x;
    });
  }

  function filtrar(itens, tipo) {
    if (!tipo || tipo === 'tudo') return [...itens];
    return itens.filter((i) => i.tipo === tipo);
  }

  function limpo(s) {
    return String(s ?? '').replace(/[^A-Za-z0-9._-]/g, '');
  }

  function nomeArquivo(usuario, codigo, n, tipo) {
    return `${limpo(usuario)}_${limpo(codigo)}_${limpo(n)}.${tipo === 'video' ? 'mp4' : 'jpg'}`;
  }

  function paramsReceber(item, midia, n) {
    const campos = {
      tipo: midia.tipo,
      nome: nomeArquivo(item.usuario, item.codigo || item.id, n, midia.tipo),
      usuario: item.usuario,
      codigo: item.codigo,
      link: item.link,
      curtidas: item.curtidas,
      views: item.views,
      comentarios: item.comentarios,
      publicadoEm: item.publicadoEm,
      legenda64: item.legenda ? textoBase64Url(item.legenda) : null,
    };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(campos)) {
      if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
    }
    return p;
  }

    const api = { idDoCodigo, melhorFoto, melhorVideo, normalizar, extrairMidias, extrairDeTexto, lerFeed, lerStories, ordenar, filtrar, nomeArquivo, paramsReceber, nomeDoArquivo, indicePorNome, indiceDosPontos };
  globalThis.IgDados = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
