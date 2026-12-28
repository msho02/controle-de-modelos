// Aba VIP: o post estilo PostBot na barra de envio da conversa do tópico (texto formatado, botões coloridos, prévia
// e modelos de post). Usa as funções da tela (el, botao, comBotao, postar, ler, folha, pedirNome...) e as de
// vip-tela.js só na hora de rodar. O texto guardado em vipTela.textos[região].legenda é o HTML do Telegram (b, i, u, s, a href, quebras
// de linha como \n); o servidor limpa de novo (limparHtmlTelegram) antes de enviar.

const VIP_LIMITE_LEGENDA = 1024;
const VIP_LIMITE_TEXTO = 4096; // oferta sem mídia é mensagem de texto
const VIP_MAX_BOTOES = 3;
const VIP_CORES = [['verde', 'Verde'], ['azul', 'Azul'], ['vermelho', 'Vermelho'], ['', 'Normal']];
const VIP_LINK = /^(https?|tg):\/\/\S+$/i;
// No editor o link fica como foi digitado (@bot, t.me/bot, site.com); o servidor completa para https://. Aqui só vale: sem espaço e sem outro esquema (javascript:, data:...).
const vipLinkAceito = (l) => VIP_LINK.test(l) || (/^\S+$/.test(l) && !/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(l));
const VIP_TAGS = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', a: 'a' };
const VIP_ENTIDADES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
const vipDesescapar = (t) => String(t ?? '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => VIP_ENTIDADES[m]);
const vipHtmlEscapar = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Quantas letras a pessoa lê (sem as tags): é o que o Telegram conta no limite da legenda.
const vipTextoVisivel = (html) => vipDesescapar(String(html ?? '').replace(/<[^>]*>/g, ''));

(() => {
  const css = `
  .vip-editor-barra { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .vip-editor-barra button { min-width:34px; height:32px; padding:0 9px; border:0; border-radius:10px; background:var(--cartao2); color:var(--texto); font:600 var(--t-m)/1 inherit; cursor:pointer; }
  .vip-editor-barra button:hover { background:var(--cartao3); }
  .vip-editor-barra .negrito { font-weight:800; }
  .vip-editor-barra .italico { font-style:italic; }
  .vip-editor-barra .sublinhado { text-decoration:underline; }
  .vip-editor-barra .riscado { text-decoration:line-through; }
  .vip-editor { min-height:72px; max-height:190px; overflow:auto; padding:10px 14px; background:var(--cartao2); border:1px solid transparent; border-radius:14px; outline:none; white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.45; }
  .vip-editor:focus { border-color:var(--azul); }
  .vip-editor:empty::before { content:attr(data-vazio); color:var(--texto3); }
  .vip-editor a, .vip-link { color:var(--azul-hover); text-decoration:underline; }
  .vip-link-linha { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
  .vip-link-linha[hidden] { display:none; }
  .vip-link-linha input { flex:1 1 220px; }
  .vip-link-sel { display:flex; flex-direction:column; gap:6px; align-items:flex-start; min-width:0; }
  .vip-link-sel .campo { width:100%; }
  .vip-link-grupo { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.6fr); gap:8px; align-items:start; }
  .vip-link-grupo > span { padding-top:10px; overflow-wrap:anywhere; }
  .vip-contador { font-size:var(--t-xs); color:var(--texto2); }
  .vip-contador.passou { color:var(--vermelho); font-weight:600; }
  .vip-botoes { display:flex; flex-direction:column; gap:6px; }
  .vip-botao-linha { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.3fr) 104px 34px; gap:6px; align-items:center; }
  @media (max-width:700px) { .vip-botao-linha { grid-template-columns:minmax(0,1fr) 104px 34px; } .vip-botao-linha .vip-botao-link { grid-column:1 / -1; grid-row:2; } }
  .vip-previa { align-self:flex-start; display:flex; flex-direction:column; gap:3px; width:min(380px,100%); }
  .vip-previa[hidden] { display:none; }
  .vip-previa-rotulo { font-size:var(--t-xxs); color:var(--texto2); }
  .vip-tbtn { padding:9px 12px; text-align:center; border-radius:10px; font-weight:600; color:var(--branco); background:var(--preench2); overflow-wrap:anywhere; }
  .vip-tbtn.verde { background:var(--verde); }
  .vip-tbtn.azul { background:var(--azul); }
  .vip-tbtn.vermelho { background:var(--vermelho); }
  .vip-modelo { display:flex; align-items:center; gap:10px; width:100%; padding:10px 12px; text-align:left; color:inherit; background:var(--cartao2); border:0; border-radius:12px; cursor:pointer; }
  .vip-modelo:hover { background:var(--cartao3); }
  `;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
})();

// ---------- HTML do Telegram <-> tela ----------

// HTML do Telegram (já limpo) vira elementos da tela, sem innerHTML. comBr: quebra de linha vira <br> (editor).
function vipNosDoHtml(html, comBr = false) {
  const raiz = document.createDocumentFragment();
  const pilha = [{ tag: null, no: raiz }];
  const topo = () => pilha[pilha.length - 1].no;
  const texto = (t) => {
    if (!t) return;
    if (!comBr) return topo().append(document.createTextNode(t));
    t.split('\n').forEach((parte, k) => {
      if (k) topo().append(document.createElement('br'));
      if (parte) topo().append(document.createTextNode(parte));
    });
  };
  const entrada = String(html ?? '');
  const marca = /<\s*(\/?)\s*([a-zA-Z][\w-]*)([^>]*)>/g;
  let fim = 0;
  for (let m; (m = marca.exec(entrada));) {
    texto(vipDesescapar(entrada.slice(fim, m.index)));
    fim = marca.lastIndex;
    const nome = m[2].toLowerCase();
    const tag = VIP_TAGS[nome];
    if (nome === 'br') {
      if (!m[1]) topo().append(document.createElement('br'));
    } else if (!tag) {
      texto(m[0]);
    } else if (m[1]) {
      const k = pilha.map((p) => p.tag).lastIndexOf(tag);
      if (k > 0) pilha.length = k;
    } else {
      let no;
      if (tag === 'a') {
        const h = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[3]);
        const link = vipDesescapar(h?.[1] ?? h?.[2] ?? h?.[3] ?? '').trim();
        if (!vipLinkAceito(link)) continue;
        no = el('a', { className: 'vip-link', title: link });
        no.setAttribute('href', link);
        // Fora do editor o link abre no navegador (o app trata target=_blank); sem isso a janela do app navegaria.
        if (!comBr) { no.setAttribute('target', '_blank'); no.setAttribute('rel', 'noopener'); }
      } else {
        no = document.createElement(tag);
      }
      topo().append(no);
      pilha.push({ tag, no });
    }
  }
  texto(vipDesescapar(entrada.slice(fim)));
  return raiz;
}

// O que está no editor vira HTML do Telegram. Anda pelos nós (o Enter do navegador cria <div>, o riscado vira <strike>).
function vipHtmlDoEditor(raiz) {
  let saida = '';
  const MARCAS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's' };
  const andar = (no) => {
    for (const f of no.childNodes) {
      if (f.nodeType === 3) {
        saida += vipHtmlEscapar(f.nodeValue.replace(/\u00a0/g, ' '));
      } else if (f.nodeType === 1) {
        const nome = f.tagName;
        if (nome === 'BR') {
          saida += '\n';
        } else if (MARCAS[nome]) {
          saida += `<${MARCAS[nome]}>`;
          andar(f);
          saida += `</${MARCAS[nome]}>`;
        } else if (nome === 'A') {
          const link = (f.getAttribute('href') ?? '').trim();
          if (vipLinkAceito(link)) {
            saida += `<a href="${vipHtmlEscapar(link).replace(/"/g, '&quot;')}">`;
            andar(f);
            saida += '</a>';
          } else {
            andar(f);
          }
        } else if (nome === 'DIV' || nome === 'P') {
          if (saida && !saida.endsWith('\n')) saida += '\n';
          andar(f);
        } else {
          andar(f);
        }
      }
    }
  };
  andar(raiz);
  return saida.replace(/^\s+|\s+$/g, '');
}

// Os botões de uma região que valem (com texto ou link), no formato que o servidor recebe.
// linkId = o link veio da lista guardada da modelo: o servidor usa o link de hoje dela.
const vipBotoesValidos = (regiao) => vipTela.textos[regiao].botoes
  .filter((b) => b.texto.trim() || (b.link ?? '').trim() || b.linkId)
  .map((b) => ({ texto: b.texto.trim(), link: (b.link ?? '').trim(), ...(b.linkId ? { linkId: b.linkId } : {}), cor: b.cor || '' }));

// Os botões como a tela guarda (sempre com link em texto; linkId só quando vem da lista).
const vipBotaoDaTela = (b) => ({ texto: b.texto ?? '', link: b.link ?? '', ...(b.linkId ? { linkId: b.linkId } : {}), cor: b.cor ?? '' });

const vipBotaoVisual = (b) => el('div', { className: `vip-tbtn ${b.cor ?? ''}`, title: b.link, textContent: b.texto });

// ---------- Editor de texto ----------
// Negrito, itálico, sublinhado, riscado e link, com document.execCommand. Colar entra só como texto.
function vipEditorTexto({ html, aoMudar }) {
  const ed = el('div', { className: 'vip-editor', contentEditable: 'true', role: 'textbox', spellcheck: true });
  ed.dataset.vazio = 'Texto do post (opcional)';
  ed.dataset.livre = '1';
  ed.append(vipNosDoHtml(html, true));
  const mudou = () => {
    // O navegador deixa um <br> sobrando num campo vazio e o aviso "vazio" não aparece.
    if (!ed.textContent) ed.replaceChildren();
    aoMudar(vipHtmlDoEditor(ed));
  };
  ed.oninput = mudou;
  ed.onpaste = (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '');
  };
  // Texto arrastado de fora entraria com a formatação dele; arquivos continuam indo para a conversa.
  ed.ondrop = (e) => { if (!e.dataTransfer?.files?.length) e.preventDefault(); };
  ed.onclick = (e) => { if (e.target.closest?.('a')) e.preventDefault(); };

  const comando = (rotulo, comandoNome, title, classe = '') => {
    const b = el('button', { type: 'button', title, textContent: rotulo, className: classe });
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      ed.focus();
      document.execCommand(comandoNome, false, null);
      mudou();
    };
    return b;
  };

  // Link: guarda a seleção, pergunta o endereço na própria barra e aplica na seleção guardada.
  let selecao = null;
  const url = el('input', { className: 'campo', placeholder: 'Cole o link ou @ do bot', autocomplete: 'off' });
  url.dataset.livre = '1';
  const linhaLink = el('div', { className: 'vip-link-linha' }, url);
  linhaLink.hidden = true;
  const aplicar = () => {
    const link = url.value.trim();
    ed.focus();
    const s = getSelection();
    if (selecao) {
      s.removeAllRanges();
      s.addRange(selecao);
    }
    if (!link) {
      document.execCommand('unlink');
    } else {
      if (!vipLinkAceito(link)) return avisarErro('Esse link não parece certo. Ex.: @meubot ou t.me/meubot');
      if (s.isCollapsed) document.execCommand('insertHTML', false, `<a href="${vipHtmlEscapar(link).replace(/"/g, '&quot;')}">${vipHtmlEscapar(link)}</a>`);
      else document.execCommand('createLink', false, link);
    }
    linhaLink.hidden = true;
    url.value = '';
    mudou();
  };
  linhaLink.append(botao('Aplicar', 'pequeno azul', aplicar), botao('Cancelar', 'pequeno neutro', () => { linhaLink.hidden = true; ed.focus(); }));
  url.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); aplicar(); } };
  const botaoLink = el('button', { type: 'button', title: 'Link (deixe vazio para tirar o link)', 'aria-label': 'Link' }, icone('link', 16));
  botaoLink.onmousedown = (e) => e.preventDefault();
  botaoLink.onclick = () => {
    const s = getSelection();
    selecao = s.rangeCount && ed.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null;
    // Já está num link: mostra o endereço dele.
    const no = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
    url.value = no?.closest?.('a')?.getAttribute('href') ?? '';
    linhaLink.hidden = false;
    url.focus();
  };

  const barra = el('div', { className: 'vip-editor-barra' },
    comando('B', 'bold', 'Negrito', 'negrito'), comando('I', 'italic', 'Itálico', 'italico'),
    comando('U', 'underline', 'Sublinhado', 'sublinhado'), comando('S', 'strikeThrough', 'Riscado', 'riscado'),
    botaoLink);
  return { raiz: el('div', { className: 'pilha gap-2' }, barra, linhaLink, ed), definir: (h) => { ed.replaceChildren(vipNosDoHtml(h, true)); } };
}

// ---------- Link guardado ou digitado ----------
const vipLinksDaModelo = (modeloId) => estado.vip?.modelos?.[modeloId]?.links ?? [];

// Lista para escolher entre os links guardados da modelo, com "Outro link…" (campo de texto + "Guardar este link").
// `ref` é o objeto do botão (ou do grupo): { link, linkId? }. Escolher da lista guarda linkId; digitar apaga o linkId.
function vipSeletorLink(modeloId, ref, aoMudar) {
  const raiz = el('div', { className: 'vip-link-sel vip-botao-link' });
  const guardado = () => !!ref.linkId && vipLinksDaModelo(modeloId).some((l) => l.id === ref.linkId);
  // Link digitado (ou linkId que não existe mais): aparece o campo de texto.
  let outro = !guardado() && !!(ref.link ?? '').trim();
  function refazer() {
    const links = vipLinksDaModelo(modeloId);
    const lista = el('select', { className: 'campo', title: 'Para onde o botão leva' },
      el('option', { value: '', textContent: 'Leva para: escolha…', selected: !outro && !guardado() }),
      ...links.map((l) => el('option', { value: l.id, textContent: l.nome, selected: !outro && ref.linkId === l.id })),
      el('option', { value: '__outro', textContent: 'Outro link…', selected: outro }));
    lista.onchange = () => {
      if (lista.value === '__outro') {
        outro = true;
        delete ref.linkId;
      } else if (lista.value === '') {
        outro = false;
        delete ref.linkId;
        ref.link = '';
      } else {
        outro = false;
        ref.linkId = lista.value;
        ref.link = links.find((l) => l.id === lista.value)?.link ?? '';
      }
      aoMudar();
      refazer();
    };
    const filhos = [lista];
    if (outro) {
      const campoLink = el('input', { className: 'campo', value: ref.link ?? '', placeholder: 'Cole o link ou @ do bot' });
      campoLink.dataset.livre = '1';
      const guardar = botao('Guardar este link', 'pequeno neutro', () => pedirNome('Guardar este link', '', async (nome) => {
        const r = await postar('/api/vip/links', { modeloId, nome, link: ref.link.trim() });
        vipAtualizado(r);
        ref.linkId = r.link.id;
        ref.link = r.link.link;
        outro = false;
        aoMudar();
        refazer();
        avisar(`Link "${r.link.nome}" guardado.`);
      }, 'Guardar', 'Ex.: Upsell Premium', vipTela.voltarBotao));
      const conferir = () => { guardar.disabled = !/^\S+$/.test((ref.link ?? '').trim()); };
      campoLink.oninput = () => { ref.link = campoLink.value; delete ref.linkId; conferir(); aoMudar(); };
      conferir();
      filhos.push(campoLink, el('div', {}, guardar));
    }
    trocarFilhos(raiz, ...filhos);
  }
  refazer();
  return raiz;
}

// O link padrão de um botão novo: o "Bot de vendas" da modelo, se ela tem.
const vipLinkPadrao = (modeloId, padrao) => (vipLinksDaModelo(modeloId).some((l) => l.id === 'bot-vendas')
  ? { linkId: 'bot-vendas', link: vipLinksDaModelo(modeloId).find((l) => l.id === 'bot-vendas').link }
  : { link: padrao?.link ?? '' });

// ---------- Botões (1 a 3, um por linha) ----------
function vipEditorBotoes({ modeloId, lista, aoMudar, padrao }) {
  const linhas = el('div', { className: 'vip-botoes' });
  const mais = botao('+ Botão', 'pequeno neutro', () => {
    if (lista.length >= VIP_MAX_BOTOES) return;
    lista.push({ texto: padrao?.texto ?? 'Quero 🔥', ...vipLinkPadrao(modeloId, padrao), cor: 'verde' });
    refazer();
    aoMudar();
  });
  function refazer() {
    trocarFilhos(linhas, ...lista.map((b, k) => {
      const texto = el('input', { className: 'campo', value: b.texto, maxLength: 64, placeholder: 'Texto. Ex.: DESTRAVAR 🔓' });
      const link = vipSeletorLink(modeloId, b, aoMudar);
      const cor = el('select', { className: 'campo', title: 'Cor do botão' }, ...VIP_CORES.map(([valor, nome]) => el('option', { value: valor, textContent: nome, selected: (b.cor ?? '') === valor })));
      const tirar = el('button', { type: 'button', className: 'btn redondo neutro', title: 'Tirar este botão' }, icone('x', 14, 2.2));
      texto.dataset.livre = '1';
      texto.oninput = () => { b.texto = texto.value; aoMudar(); };
      cor.onchange = () => { b.cor = cor.value; aoMudar(); };
      tirar.onclick = () => { lista.splice(k, 1); refazer(); aoMudar(); };
      return el('div', { className: 'vip-botao-linha' }, texto, link, cor, tirar);
    }));
    mais.style.display = lista.length >= VIP_MAX_BOTOES ? 'none' : '';
  }
  refazer();
  return { raiz: el('div', { className: 'pilha gap-2' }, linhas, el('div', {}, mais)), refazer };
}

// ---------- Prévia (bolha como no Telegram) ----------
function vipPrevia(ctx, c, regiao) {
  const rotulo = el('div', { className: 'vip-previa-rotulo', textContent: `Prévia (${vipNomeRegiao(regiao)})` });
  const slotMidia = el('div');
  const texto = el('div', { className: 'vip-bolha-texto' });
  const bolha = el('div', { className: 'vip-bolha' }, slotMidia, texto, el('div', { className: 'vip-bolha-hora', textContent: 'agora' }));
  const botoes = el('div', { className: 'vip-previa larg-100p gap-1' });
  const raiz = el('div', { className: 'vip-previa' }, rotulo, bolha, botoes);
  let marcas = null;
  const atualizar = () => {
    const midias = vipTela.marcados.map((nome) => c.midias.find((x) => x.nome === nome)).filter(Boolean);
    const assinatura = midias.map((m) => m.nome).join('|');
    // As miniaturas só são refeitas quando as mídias marcadas mudam (digitar não as recarrega).
    if (assinatura !== marcas) {
      marcas = assinatura;
      const n = midias.length;
      trocarFilhos(slotMidia, n ? el('div', { className: `vip-bolha-grade cols-${n === 1 ? 1 : n === 2 ? 2 : 3}${n === 1 ? ' um' : ''}` },
        ...midias.map((m) => el('button', { type: 'button', title: m.nome, tabIndex: -1 }, vipMini(ctx, m)))) : null);
    }
    rotulo.textContent = `Prévia (${vipNomeRegiao(regiao)})${midias.length > 1 ? (vipSeparadas() ? ' · mídias separadas, texto na última' : ' · álbum') : ''}`;
    const html = vipTela.textos[regiao].legenda;
    trocarFilhos(texto, vipNosDoHtml(html));
    texto.hidden = !vipTextoVisivel(html).trim();
    const visuais = vipBotoesValidos(regiao).filter((b) => b.texto);
    trocarFilhos(botoes, ...visuais.map(vipBotaoVisual));
    // Só botões, sem mídia nem texto: a bolha vazia some e ficam os botões.
    bolha.hidden = !midias.length && texto.hidden;
    raiz.hidden = !midias.length && texto.hidden && !visuais.length;
  };
  return { raiz, atualizar };
}

// ---------- Modelos de post ----------
// aoVoltar: dentro da "Mensagem com botão", a folha troca o conteúdo da mesma janela; ao escolher, guardar ou fechar volta para ela.
function vipFolhaModelos(modeloId, preencher, aoVoltar = null) {
  const sair = () => (aoVoltar ? aoVoltar() : $('formulario').close());
  const lista = el('div', { className: 'pilha gap-2' }, el('div', { className: 'suave', textContent: 'Carregando…' }));
  const mostrar = (posts) => trocarFilhos(lista, ...(posts.length ? posts.map((p) => {
    const apagar = el('button', { type: 'button', className: 'btn redondo neutro', title: 'Apagar este texto' }, icone('x', 14, 2.2));
    const linha = el('div', { className: 'vip-modelo', role: 'button', tabIndex: 0 },
      el('span', { className: 'vip-texto cresce' }, el('strong', { textContent: p.nome }),
        el('span', { className: 'vip-sub', textContent: [['BR', p.br], ['Gringo', p.gringo]].map(([nome, x]) => {
          const texto = vipTextoVisivel(x.html).replace(/\s+/g, ' ').trim();
          return texto || x.botoes.length ? `${nome}: ${texto || plural(x.botoes.length, 'botão', 'botões')}` : '';
        }).filter(Boolean).join(' · ') || 'Vazio' })),
      apagar);
    const usar = () => { preencher(p); sair(); };
    linha.onclick = usar;
    linha.onkeydown = (e) => { if (e.key === 'Enter') usar(); };
    apagar.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Apagar o texto "${p.nome}"?`)) return;
      try { mostrar((await postar('/api/vip/posts/apagar', { modeloId, id: p.id })).posts); } catch (erroApagar) { avisarErro(erroApagar.message); }
    };
    return linha;
  }) : [el('div', { className: 'suave', textContent: 'Nada guardado ainda. Escreva o texto e toque em Guardar este texto.' })]));
  const salvar = botao('Guardar este texto', 'azul', () => pedirNome('Guardar este texto', '', async (nome) => {
    const regiao = (r) => ({ html: vipTela.textos[r].legenda, botoes: vipBotoesValidos(r) });
    await postar('/api/vip/posts', { modeloId, nome, br: regiao('br'), gringo: regiao('gringo') });
    avisar('Texto guardado.');
  }, 'Salvar', 'Ex.: Destrave', aoVoltar));
  folha('Textos guardados', [
    el('div', { className: 'suave pequeno-texto', textContent: 'Toque num texto para preencher BR e Gringo.' }),
    lista,
  ], [salvar, el('span', { className: 'espaco' }), botao('Fechar', 'neutro', sair)]);
  ler('/api/vip/posts?' + new URLSearchParams({ modeloId })).then((r) => mostrar(r.posts)).catch((e) => trocarFilhos(lista, el('div', { className: 'suave', textContent: e.message })));
}

/// ---------- Cartão de envio ----------
// Aparece com pelo menos uma mídia marcada: texto (abas BR | Gringo só se a pasta tem as duas regiões), botões de compra,
// grupos destino, prévia recolhida e o botão Enviar. Sem mídia marcada fica só uma linha suave.
const vipNomeRegiao = (regiao) => (regiao === 'gringo' ? 'Gringo' : 'BR');
const VIP_REGIOES = ['br', 'gringo'];

// Separadas (uma mensagem por mídia, texto e botão na última) é o padrão; Álbum agrupa. A última escolha fica no navegador.
const vipSeparadas = () => lerLocal('vipSeparadas', true) !== false;

function vipBarraEnvio(ctx, c, { editar = false, aoFim = null } = {}) {
  const enviar = botao('Enviar', 'azul grande', () => {}, { icone: 'telegram' });
  const grupos = c.grupos ?? [];
  // Mensagem com botão: no máximo 1 mídia (opcional); este construtor serve a qualquer tópico, com ou sem mídia.
  // A prévia do post (como aparece no grupo) fica sempre aberta, em cima do editor.
  const limiteTexto = () => (!vipTela.marcados.length ? VIP_LIMITE_TEXTO : VIP_LIMITE_LEGENDA);
  // Abas BR | Gringo só quando a pasta tem grupos das duas regiões; senão o texto é o da região que existe.
  const temGringo = grupos.some((g) => g.regiao === 'gringo');
  const temBr = grupos.some((g) => g.regiao !== 'gringo');
  const duasRegioes = temGringo && temBr;
  if (!duasRegioes && grupos.length) vipTela.regiao = temGringo ? 'gringo' : 'br';
  // Grupos destino: todos marcados no começo; a escolha fica enquanto o tópico está aberto.
  vipTela.gruposMarcados ??= new Set(grupos.map((g) => String(g.id)));
  const regioes = {};
  const cartao = el('div', { className: 'vip-cartao-envio' });

  // "Link diferente por grupo": uma lista de links por grupo marcado.
  const linhasLinks = el('div', { className: 'pilha gap-2' });
  const refazerLinksGrupo = () => {
    linhasLinks.hidden = !vipTela.linkDiferente;
    if (!vipTela.linkDiferente) return trocarFilhos(linhasLinks);
    const marcados = grupos.filter((g) => vipTela.gruposMarcados.has(String(g.id)));
    trocarFilhos(linhasLinks, ...marcados.map((g) => {
      // Começa igual ao primeiro botão da região do grupo.
      const base = vipTela.textos[g.regiao === 'gringo' ? 'gringo' : 'br'].botoes[0];
      const ref = (vipTela.linksGrupo[String(g.id)] ??= { link: base?.link ?? '', ...(base?.linkId ? { linkId: base.linkId } : {}) });
      return el('div', { className: 'vip-link-grupo' }, el('span', { textContent: vipRotulo(g) }), vipSeletorLink(ctx.modeloId, ref, () => {}));
    }));
  };
  const chaveLinkDiferente = el('input', { type: 'checkbox', checked: !!vipTela.linkDiferente });
  chaveLinkDiferente.onchange = () => { vipTela.linkDiferente = chaveLinkDiferente.checked; refazerLinksGrupo(); };
  const blocoLinkPorGrupo = el('div', { className: 'pilha gap-2' },
    el('label', { className: 'vip-destino' }, chaveLinkDiferente, el('span', { textContent: 'Um link diferente em cada grupo' })), linhasLinks);

  const atualizar = () => {
    let passou = false;
    const limite = limiteTexto();
    for (const r of VIP_REGIOES) {
      const letras = vipTextoVisivel(vipTela.textos[r].legenda).length;
      const estourou = letras > limite;
      passou ||= estourou;
      regioes[r].contador.textContent = estourou ? `${letras}/${limite} · encurte o texto para enviar` : `${letras}/${limite}`;
      regioes[r].contador.classList.toggle('passou', estourou);
      regioes[r].previa.atualizar();
    }
    enviar.lastChild.textContent = editar ? 'Salvar no grupo' : vipTela.gruposMarcados.size > 1 ? 'Enviar nos grupos' : 'Enviar';
    enviar.disabled = passou || !vipTela.gruposMarcados.size;
  };

  // Uma pilha por região: editor, botões e prévia. As duas ficam montadas (a aba só esconde), para não perder o que foi digitado.
  for (const r of VIP_REGIOES) {
    const contador = el('span', { className: 'vip-contador' });
    const previa = vipPrevia(ctx, c, r);
    const editor = vipEditorTexto({ html: vipTela.textos[r].legenda, aoMudar: (html) => { vipTela.textos[r].legenda = html; atualizar(); } });
    const botoes = vipEditorBotoes({ modeloId: ctx.modeloId, lista: vipTela.textos[r].botoes, aoMudar: atualizar, padrao: vipTela.botaoPadrao[r] });
    const textoR = el('div', { className: 'pilha gap-2' }, editor.raiz, el('div', { className: 'linha-form fim' }, contador));
    regioes[r] = {
      contador, previa, editor, botoes,
      raiz: textoR,
      botaoRaiz: botoes.raiz,
      caixaPrevia: el('div', { className: 'vip-previa-caixa' }, previa.raiz),
    };
    regioes[r].raiz.hidden = r !== vipTela.regiao;
    regioes[r].botaoRaiz.hidden = r !== vipTela.regiao;
    regioes[r].caixaPrevia.hidden = r !== vipTela.regiao;
  }
  // Usado pela grade (marcar) e por Modelos (preencher as duas abas).
  vipTela.ui = {
    atualizar,
    preencher: (p) => {
      for (const r of VIP_REGIOES) {
        const x = p[r] ?? { html: '', botoes: [] };
        vipTela.textos[r].legenda = x.html;
        vipTela.textos[r].botoes.splice(0, vipTela.textos[r].botoes.length, ...x.botoes.map(vipBotaoDaTela));
        regioes[r].editor.definir(x.html);
        regioes[r].botoes.refazer();
      }
      atualizar();
    },
  };

  // Abas BR | Gringo.
  const abas = {};
  const mostrarRegiao = (r) => {
    vipTela.regiao = r;
    for (const k of VIP_REGIOES) {
      regioes[k].raiz.hidden = k !== r;
      regioes[k].botaoRaiz.hidden = k !== r;
      regioes[k].caixaPrevia.hidden = k !== r;
      abas[k].setAttribute('aria-pressed', String(k === r));
    }
  };
  for (const r of VIP_REGIOES) {
    abas[r] = el('button', { type: 'button', textContent: vipNomeRegiao(r) });
    abas[r].onclick = () => mostrarRegiao(r);
    abas[r].setAttribute('aria-pressed', String(r === vipTela.regiao));
  }

  // Grupos destino, com caixinhas (todos marcados): a etiqueta do grupo ou, sem ela, o título.
  const caixas = el('div', { className: 'vip-destinos' }, ...grupos.map((g) => {
    const caixa = el('input', { type: 'checkbox', checked: vipTela.gruposMarcados.has(String(g.id)) });
    caixa.onchange = () => {
      if (caixa.checked) vipTela.gruposMarcados.add(String(g.id)); else vipTela.gruposMarcados.delete(String(g.id));
      atualizar();
      refazerLinksGrupo();
    };
    return el('label', { className: 'vip-destino' }, caixa, el('span', { textContent: vipRotulo(g) }));
  }));

  // Publica a mensagem (ou, em "Editar", atualiza a que já está no grupo).
  function publicar() {
    return comBotao(enviar, async () => {
      const regiao = (r) => ({ html: vipTela.textos[r].legenda, botoes: vipBotoesValidos(r) });
      const marcados = grupos.filter((g) => vipTela.gruposMarcados.has(String(g.id)));
      const linksPorGrupo = vipTela.linkDiferente
        ? Object.fromEntries(marcados.map((g) => {
          const ref = vipTela.linksGrupo[String(g.id)];
          return [String(g.id), ref?.linkId ? { linkId: ref.linkId } : (ref?.link ?? '').trim() ? { link: ref.link.trim() } : null];
        }).filter(([, v]) => v))
        : null;
      const resposta = await postar('/api/vip/oferta', {
        modeloId: ctx.modeloId, pasta: c.pasta, arquivo: vipTela.marcados[0] ?? null, textos: { br: regiao('br'), gringo: regiao('gringo') },
        grupos: marcados.map((g) => g.id), linksPorGrupo, novo: !editar,
      });
      const falhas = (resposta.porGrupo ?? []).filter((r) => !r.ok);
      if (falhas.length) avisarErro(`Não chegou em: ${falhas.map((r) => `${r.grupo.nome ?? r.grupo.titulo} (${r.erro})`).join('; ')}.`);
      else if (resposta.avisos?.length) avisarErro(resposta.avisos.join(' · '));
      else avisar(editar ? 'Mensagem atualizada no Telegram.' : `Mensagem enviada em ${plural((resposta.porGrupo ?? []).length || 1, 'grupo', 'grupos')}.`);
      // O texto e a mídia ficam (são a oferta de agora); a tela lê de novo onde ela está publicada.
      estado.entregaveis = semEntregaveis();
      vipTela.resumo = {};
      aoFim?.();
      await vipCarregarConversa(ctx);
    });
  }

  enviar.onclick = () => publicar();

  const modelosBtn = botao('Textos guardados ▾', 'pequeno neutro', () => vipFolhaModelos(ctx.modeloId, (p) => vipTela.ui.preencher(p), vipTela.voltarBotao), { title: 'Textos guardados (preenchem o BR e o Gringo)' });
  const blocoPrevia = el('div', { className: 'pilha gap-2 alinha-topo' }, regioes.br.caixaPrevia, regioes.gringo.caixaPrevia);
  const passo = (texto) => el('div', { className: 'vip-passo', textContent: texto });
  cartao.append(...[
    el('div', { className: 'vip-barra' }, passo('Texto'), el('span', { className: 'espaco' }), duasRegioes ? el('div', { className: 'seg' }, abas.br, abas.gringo) : null, modelosBtn),
    regioes.br.raiz, regioes.gringo.raiz,
    passo('Botões'),
    regioes.br.botaoRaiz, regioes.gringo.botaoRaiz,
    passo('Como vai aparecer'),
    blocoPrevia,
    grupos.length > 1 ? el('div', { className: 'pilha gap-1' }, el('div', { className: 'suave pequeno-texto', textContent: 'Enviar para:' }), caixas) : null,
    grupos.length > 1 ? blocoLinkPorGrupo : null,
    enviar].filter(Boolean));
  atualizar();
  refazerLinksGrupo();
  return el('div', { className: 'vip-envio' }, cartao);
}

// ---------- Histórico do tópico (como o chat do Telegram) ----------
// Tudo o que já foi postado neste grupo, do mais antigo ao mais novo: mídias (um envio junto), texto, enquete e mensagem com botão.
function vipHistorico(ctx, c) {
  const itens = c.historico ?? [];
  if (!itens.length) return el('div', { className: 'vip-vazio', textContent: 'Nada postado aqui ainda.' });
  const porNome = new Map(c.midias.map((m) => [m.nome, m]));
  const miniaturas = (nomes, quando) => {
    const lista = nomes.map((n) => porNome.get(n)).filter(Boolean);
    if (!lista.length) return null;
    const n = lista.length;
    return el('div', { className: `vip-bolha-grade cols-${n === 1 ? 1 : n === 2 ? 2 : 3}${n === 1 ? ' um' : ''}` },
      ...lista.map((m) => {
        const b = el('button', { type: 'button', title: m.nome }, vipMini(ctx, m));
        b.onclick = () => vipVerMidia(m, [{ quando, grupos: [] }], ctx);
        return b;
      }));
  };
  return el('div', { className: 'vip-hist' }, ...itens.map((h) => {
    const hora = el('div', { className: 'vip-bolha-hora', textContent: vipDataHora(h.quando) });
    if (h.tipo === 'enquete') {
      return el('div', { className: 'vip-enquete' }, el('strong', { textContent: `📊 ${h.pergunta}` }),
        ...h.opcoes.map((o) => el('div', { className: 'vip-enquete-op', textContent: o })),
        el('div', { className: 'vip-bolha-hora texto-esq', textContent: `${h.multipla ? 'Várias respostas' : 'Uma resposta'} · ${h.anonima ? 'anônima' : 'não anônima'} · ${vipDataHora(h.quando)}` }));
    }
    const texto = h.html && vipTextoVisivel(h.html).trim() ? el('div', { className: 'vip-bolha-texto' }, vipNosDoHtml(h.html)) : null;
    const botoes = (h.botoes ?? []).filter((b) => b.texto);
    const nomes = h.tipo === 'midia' ? h.arquivos : h.midia ? [h.midia] : [];
    const editar = h.editavel ? botao('Editar', 'pequeno neutro', () => vipFolhaBotao(ctx, c, h), { title: 'Edita esta mensagem' }) : null;
    return el('div', { className: 'vip-bolha' }, miniaturas(nomes, h.quando),
      h.manual ? el('div', { className: 'vip-bolha-texto suave pequeno-texto', textContent: 'Você marcou: já está no grupo' }) : null,
      texto, botoes.length ? el('div', { className: 'vip-bolha-btns' }, ...botoes.map(vipBotaoVisual)) : null,
      editar ? el('div', { className: 'p-2-1-0' }, editar) : null, hora);
  }));
}

// ---------- Guardadas que ainda não foram para este grupo ----------
function vipFaixaGuardadas(ctx, c) {
  const gid = String(vipTela.grupoId);
  const grupo = (c.grupos ?? []).find((g) => String(g.id) === gid);
  const pend = c.midias.filter((m) => !(m.emGrupos ?? []).some((id) => String(id) === gid) && !m.usadaEmBotao);
  vipTela.guardadasUi = null;
  if (!pend.length) return null;
  const nomes = pend.map((m) => m.nome);
  const recarregar = async () => {
    vipTela.resumo = {};
    estado.entregaveis = semEntregaveis();
    vipTela.zerarCorpo = true;
    await vipCarregarConversa(ctx);
  };
  const enviarTodas = botao('Enviar todas', 'pequeno azul', (ev) => comBotao(ev.currentTarget, async () => {
    if (!confirm(`Enviar as ${plural(nomes.length, 'mídia guardada', 'mídias guardadas')} para ${grupo?.titulo ?? 'o grupo'}? Uma por mensagem, sem texto.`)) return;
    const r = await postar('/api/vip/enviar', { modeloId: ctx.modeloId, pasta: c.pasta, arquivos: nomes, legenda: '', grupos: [vipTela.grupoId], separadas: true });
    const falhas = (r.porGrupo ?? []).filter((x) => !x.ok);
    if (falhas.length) avisarErro(`Não chegou: ${falhas.map((x) => x.erro).join('; ')}`);
    else avisar(`${plural(nomes.length, 'mídia enviada', 'mídias enviadas')}.`);
    await recarregar();
  }), { title: 'Manda todas as guardadas, uma por mensagem, sem texto' });
  const jaPostei = botao('Já está no grupo', 'pequeno neutro', (ev) => comBotao(ev.currentTarget, async () => {
    if (!confirm(`Marcar as ${plural(nomes.length, 'mídia', 'mídias')} como já no grupo? Nada é mandado.`)) return;
    await postar('/api/vip/ja-no-grupo', { modeloId: ctx.modeloId, pasta: c.pasta, arquivos: nomes, grupos: [vipTela.grupoId] });
    avisar('Marcado: já está no grupo. Nada foi mandado.');
    await recarregar();
  }), { title: 'Só marca, sem mandar nada' });
  const botoes = new Map();
  const pintar = () => { for (const [n, b] of botoes) b.setAttribute('aria-pressed', vipTela.marcados.includes(n)); };
  const fila = el('div', { className: 'vip-guardadas-fila' }, ...pend.map((m) => {
    const b = el('button', { type: 'button', className: 'vip-mini', title: `${m.nome} (toque para anexar)` }, vipMini(ctx, m));
    b.onclick = () => {
      const k = vipTela.marcados.indexOf(m.nome);
      if (k >= 0) vipTela.marcados.splice(k, 1); else vipTela.marcados.push(m.nome);
      vipTela.caixaUi?.atualizar();
    };
    botoes.set(m.nome, b);
    return el('div', { className: 'vip-cel' }, b);
  }));
  vipTela.guardadasUi = pintar;
  pintar();
  return el('div', { className: 'vip-guardadas' },
    el('div', { className: 'vip-barra' }, el('strong', { className: 't-s', textContent: `Guardadas que ainda não foram para este grupo (${nomes.length})` }), el('span', { className: 'espaco' }), enviarTodas, jaPostei),
    fila);
}

// ---------- Caixa de envio (como a do Telegram) ----------
// Campo de texto que cresce, 📎 (foto ou vídeo do PC, enquete, mensagem com botão) e Enviar. Só texto = mensagem de texto; com anexos
// vão separados (texto na última) ou em álbum. Manda só para o grupo aberto; "também nos outros" é opcional.
function vipCaixaEnvio(ctx, c) {
  const gid = String(vipTela.grupoId);
  const outros = (c.grupos ?? []).filter((g) => String(g.id) !== gid);
  const campo = el('textarea', { className: 'vip-campo-texto', rows: 1, placeholder: 'Escreva uma mensagem…' });
  campo.value = vipTela.texto ?? '';
  campo.dataset.livre = '1';
  const crescer = () => { campo.style.height = 'auto'; campo.style.height = `${Math.min(campo.scrollHeight, 140)}px`; };
  const anexos = el('div', { className: 'vip-anexos' });
  const album = el('input', { type: 'checkbox', checked: !!vipTela.album });
  album.onchange = () => { vipTela.album = album.checked; };
  const linhaAlbum = el('label', { className: 'vip-destino' }, album, el('span', { textContent: 'Álbum' }));
  const tambem = el('input', { type: 'checkbox', checked: !!vipTela.tambemOutros });
  tambem.onchange = () => { vipTela.tambemOutros = tambem.checked; };
  const linhaOutros = outros.length ? el('label', { className: 'vip-destino' }, tambem, el('span', { textContent: `Também nos outros grupos com as mesmas mídias (${outros.map(vipRotulo).join(', ')})` })) : null;
  const entrada = el('input', { type: 'file', multiple: true, accept: 'image/*,video/*', hidden: true });
  entrada.onchange = () => { const arquivos = [...entrada.files]; entrada.value = ''; vipGuardarDoPc(ctx, arquivos); };
  const clipe = botao('', 'redondo neutro', () => folha('Anexar', [el('div', { className: 'pilha gap-2' },
    vipItemMenu('Foto ou vídeo do PC', 'Fica guardado na pasta deste tópico', () => entrada.click()),
    vipItemMenu('Enquete', 'Uma pergunta com opções', () => vipFolhaEnquete(ctx, c)),
    vipItemMenu('Mensagem com botão', 'Texto, mídia e botões com link', () => vipFolhaBotao(ctx, c)))],
  [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]), { icone: 'clipe', title: 'Anexar: foto ou vídeo, enquete, mensagem com botão' });
  const enviar = botao('', 'redondo azul', () => enviarTudo(), { icone: 'telegram', title: 'Enviar (Enter)' });
  const atualizar = () => {
    trocarFilhos(anexos, ...vipTela.marcados.map((nome) => {
      const m = c.midias.find((x) => x.nome === nome);
      if (!m) return null;
      const x = botao('', 'redondo neutro x', () => { vipTela.marcados = vipTela.marcados.filter((n) => n !== nome); atualizar(); }, { icone: 'x', title: 'Tirar' });
      return el('div', { className: 'vip-anexo' }, el('div', { className: 'vip-mini' }, vipMini(ctx, m)), x);
    }).filter(Boolean));
    anexos.hidden = !vipTela.marcados.length;
    linhaAlbum.hidden = vipTela.marcados.length < 2;
    vipTela.guardadasUi?.();
  };
  async function enviarTudo() {
    const texto = campo.value.trim();
    const nomes = [...vipTela.marcados];
    if (!texto && !nomes.length) return;
    const limite = nomes.length ? VIP_LIMITE_LEGENDA : VIP_LIMITE_TEXTO;
    if (texto.length > limite) return avisarErro(`O texto passa de ${limite} letras (tem ${texto.length}). Encurte para enviar.`);
    const html = vipHtmlEscapar(texto);
    const ids = [vipTela.grupoId, ...(vipTela.tambemOutros ? outros.map((g) => g.id) : [])];
    await comBotao(enviar, async () => {
      let resposta;
      if (!nomes.length) {
        resposta = await postar('/api/vip/texto', { modeloId: ctx.modeloId, pasta: c.pasta, html, grupos: ids });
      } else {
        const corpo = (forcar) => ({
          modeloId: ctx.modeloId, pasta: c.pasta, arquivos: nomes, textos: { br: { html, botoes: [] }, gringo: { html, botoes: [] } },
          grupos: ids, forcar, separadas: !vipTela.album,
        });
        try {
          resposta = await postar('/api/vip/enviar', corpo(false));
        } catch (e) {
          const ja = e.status === 409 ? e.dados?.jaEnviados : null;
          if (!ja?.length) throw e;
          const linhas = (e.dados?.jaEnviadosGrupos ?? []).map((x) => `${x.nome} → ${x.grupos.join(', ')}`);
          if (!confirm(`Já foi enviado:\n${(linhas.length ? linhas : ja).join('\n')}\n\nMandar de novo?`)) return;
          resposta = await postar('/api/vip/enviar', corpo(true));
        }
      }
      const falhas = (resposta.porGrupo ?? []).filter((r) => !r.ok);
      if (falhas.length) avisarErro(`Não chegou em: ${falhas.map((r) => `${r.grupo.nome ?? r.grupo.titulo} (${r.erro})`).join('; ')}.`);
      else avisar(`Enviado em ${plural((resposta.porGrupo ?? []).length || 1, 'grupo', 'grupos')}.`);
      vipTela.marcados = [];
      vipTela.texto = '';
      vipTela.resumo = {};
      vipTela.zerarCorpo = true;
      estado.entregaveis = semEntregaveis();
      await vipCarregarConversa(ctx);
    });
  }
  campo.oninput = () => { vipTela.texto = campo.value; crescer(); };
  // Botão desabilitado = já está enviando: Enter duas vezes não manda em dobro.
  campo.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!enviar.disabled) enviarTudo(); } };
  vipTela.caixaUi = { atualizar };
  atualizar();
  requestAnimationFrame(crescer);
  return el('div', { className: 'vip-caixa' }, entrada, anexos, el('div', { className: 'vip-barra gap-1-4' }, linhaAlbum, linhaOutros), el('div', { className: 'vip-caixa-linha' }, clipe, campo, enviar));
}

// ---------- Enquete ----------
function vipFolhaEnquete(ctx, c) {
  const pergunta = el('input', { className: 'campo', maxLength: 300, placeholder: 'Pergunta' });
  pergunta.dataset.livre = '1';
  const opcao = (n) => { const i = el('input', { className: 'campo', maxLength: 100, placeholder: `Opção ${n}` }); i.dataset.livre = '1'; return i; };
  const ops = [opcao(1), opcao(2)];
  const lista = el('div', { className: 'pilha gap-2' }, ...ops);
  const mais = botao('+ opção', 'pequeno neutro', () => {
    if (ops.length >= 10) return;
    ops.push(opcao(ops.length + 1));
    lista.append(ops.at(-1));
    mais.hidden = ops.length >= 10;
  });
  const multipla = el('input', { type: 'checkbox' });
  const anonima = el('input', { type: 'checkbox', checked: true });
  const enviar = botao('Enviar', 'azul', () => comBotao(enviar, async () => {
    await postar('/api/vip/enquete', {
      modeloId: ctx.modeloId, pasta: c.pasta, pergunta: pergunta.value, opcoes: ops.map((o) => o.value), multipla: multipla.checked, anonima: anonima.checked, grupos: [vipTela.grupoId],
    });
    $('formulario').close();
    avisar('Enquete enviada.');
    vipTela.zerarCorpo = true;
    await vipCarregarConversa(ctx);
  }), { icone: 'telegram' });
  folha('Enquete', [
    campo('Pergunta', pergunta),
    el('div', { className: 'pilha gap-1' }, el('span', { className: 'rotulo', textContent: 'Opções (de 2 a 10)' }), lista, el('div', {}, mais)),
    el('label', { className: 'vip-destino' }, multipla, el('span', { textContent: 'Pode marcar mais de uma' })),
    el('label', { className: 'vip-destino' }, anonima, el('span', { textContent: 'Anônima' })),
  ], [el('span', { className: 'espaco' }), botao('Cancelar', 'neutro', () => $('formulario').close()), enviar]);
  pergunta.focus();
}

// ---------- Mensagem com botão ----------
// Escolher UMA mídia entre as guardadas do tópico (opcional). `vipTela.marcados[0]` é a escolhida.
function vipEscolherMidia(ctx, c, aoMudar) {
  const caixa = el('div', { className: 'pilha gap-2' });
  const entrada = el('input', { type: 'file', accept: 'image/*,video/*', hidden: true });
  const refazer = () => {
    const botoes = new Map();
    const pintar = () => { for (const [n, b] of botoes) b.setAttribute('aria-pressed', vipTela.marcados[0] === n); };
    const celulas = c.midias.map((m) => {
      const b = el('button', { type: 'button', className: 'vip-mini', title: m.nome }, vipMini(ctx, m));
      b.onclick = () => { vipTela.marcados = vipTela.marcados[0] === m.nome ? [] : [m.nome]; pintar(); aoMudar(); };
      botoes.set(m.nome, b);
      return el('div', { className: 'vip-cel' }, b);
    });
    pintar();
    trocarFilhos(caixa, el('div', { className: 'vip-passo', textContent: 'Mídia (opcional)' }),
      celulas.length ? el('div', { className: 'vip-pasta-grade vip-escolher' }, ...celulas) : el('div', { className: 'suave pequeno-texto', textContent: 'Nenhuma mídia guardada neste tópico.' }),
      el('div', {}, botao('Foto ou vídeo do PC', 'pequeno neutro', () => entrada.click())), entrada);
  };
  entrada.onchange = async () => {
    const f = entrada.files[0];
    entrada.value = '';
    if (!f) return;
    if (!DESTINOS_APP.ehFoto(f.name) && !DESTINOS_APP.ehVideo(f.name)) return avisarErro(`${f.name}: só foto ou vídeo.`);
    try {
      const r = await enviarArquivo('/api/entregaveis/arquivo?' + new URLSearchParams({ modeloId: ctx.modeloId, caminho: c.pasta, nome: f.name }), f);
      const nova = await ler('/api/vip/conversa?' + new URLSearchParams({ grupoId: vipTela.grupoId, topicoId: c.topico.id }));
      c.midias.splice(0, c.midias.length, ...nova.midias);
      vipTela.marcados = [r.nome];
      estado.entregaveis = semEntregaveis();
      refazer();
      aoMudar();
    } catch (e) { avisarErro(e.message); }
  };
  refazer();
  return caixa;
}

// Folha "Mensagem com botão" (com `item`: "Editar", muda a mensagem que já está no grupo). O construtor é o vipBarraEnvio:
// texto, botões (texto + "Leva para:"), prévia e Enviar. Com 2 ou mais grupos irmãos, as caixinhas dos grupos e "Um link diferente em cada grupo".
function vipFolhaBotao(ctx, c, item = null) {
  const editar = !!item;
  const gid = vipTela.grupoId;
  const aberto = (c.grupos ?? []).filter((g) => String(g.id) === String(gid));
  const c2 = { ...c, grupos: editar ? aberto : c.grupos };
  const salvos = [...vipTela.marcados];
  const regiaoAberta = aberto[0]?.regiao === 'gringo' ? 'gringo' : 'br';
  vipTela.textos = vipTextosVazios();
  vipTela.linkDiferente = false;
  vipTela.linksGrupo = {};
  vipTela.gruposMarcados = new Set([String(gid)]);
  for (const r of ['br', 'gringo']) {
    const padrao = vipTela.botaoPadrao[r];
    if (editar && r === regiaoAberta) {
      vipTela.textos[r].legenda = item.html ?? '';
      vipTela.textos[r].botoes.push(...(item.botoes ?? []).map(vipBotaoDaTela));
    } else {
      vipTela.textos[r].botoes.push({ texto: padrao?.texto ?? 'Quero 🔥', ...vipLinkPadrao(ctx.modeloId, padrao), cor: 'verde' });
    }
  }
  vipTela.marcados = editar && item.midia ? [item.midia] : [];
  const dialogo = $('formulario');
  // Monta a folha com o que está em vipTela (texto, botões, links, grupos, mídia). "Textos guardados" e "Guardar este
  // link/texto" trocam o conteúdo desta mesma janela; ao terminar chamam vipTela.voltarBotao, que remonta a folha sem apagar nada.
  const montar = () => {
    const envio = vipBarraEnvio(ctx, c2, { editar, aoFim: () => { dialogo.close(); vipTela.zerarCorpo = true; } });
    const escolher = vipEscolherMidia(ctx, c2, () => vipTela.ui?.atualizar());
    folha(editar ? 'Editar mensagem com botão' : 'Mensagem com botão', [escolher, envio], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => dialogo.close())]);
  };
  vipTela.voltarBotao = montar;
  montar();
  // A caixa de envio volta com os anexos que ele tinha, só quando esta folha fecha de verdade. Um 'close' atrasado de uma
  // janela anterior (o menu 📎 fecha a dele antes de abrir esta) chega com a janela já aberta: ignora e espera o próximo.
  const aoFechar = () => {
    if (dialogo.open) { dialogo.addEventListener('close', aoFechar, { once: true }); return; }
    if (vipTela.voltarBotao === montar) vipTela.voltarBotao = null;
    vipTela.marcados = salvos;
    vipTela.caixaUi?.atualizar();
  };
  dialogo.addEventListener('close', aoFechar, { once: true });
}
