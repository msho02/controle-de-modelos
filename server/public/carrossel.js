// Pedido, andamento e revisão dos carrosséis, no mesmo estilo das outras folhas do app.
const statusCarrossel = { rascunho: 'Aguardando geração', fila: 'Na fila', gerando: 'Gerando', pausado: 'Pausado', revisar: 'Para revisar', aprovado: 'Aprovado' };
const ondeEstaCarrossel = (c) => c.status === 'fila' ? `Na fila (${c.posicaoFila}º)` : c.feed === 'postada' ? 'Postado no Feed' : c.feed ? 'Pronto no Feed'
  : c.status === 'aprovado' ? 'Aprovado · Falta colocar no Feed' : statusCarrossel[c.status];
// Uma linha só com o andamento: o que está acontecendo e quantas fotos já estão prontas.
function resumoCarrossel(c) {
  const fotos = `${c.fotos.length}/${c.quantidade} fotos`;
  if (c.status === 'gerando') return `${c.etapa || 'Gerando'} · ${fotos}`;
  if (c.status === 'fila') return `Na fila (${c.posicaoFila}º) · ${fotos}`;
  return `${ondeEstaCarrossel(c)} · ${fotos}`;
}
// Andamento da geração: relógio "há 1 min 05 s" e aviso de demora depois de 3 min no mesmo passo.
const DEMORA_MS = 3 * 60_000;
function tempoDesde(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  return s >= 60 ? `há ${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `há ${s} s`;
}
const demorando = (iso) => !!iso && Date.now() - Date.parse(iso) > DEMORA_MS;
// Só o relógio e o aviso de demora mudam a cada volta; a folha não é redesenhada.
function atualizarRelogios() {
  const folhaAberta = $('formulario');
  for (const r of folhaAberta.querySelectorAll('[data-relogio]')) r.textContent = tempoDesde(r.dataset.relogio);
  for (const d of folhaAberta.querySelectorAll('[data-demora]')) d.hidden = !demorando(d.dataset.demora);
}
function blocoAndamento(c) {
  const medias = c.fotos.filter((f) => f.segundos != null).map((f) => f.segundos);
  const media = medias.length ? Math.round(medias.reduce((soma, s) => soma + s, 0) / medias.length) : null;
  const relogio = el('span', { className: 'suave pequeno-texto', textContent: tempoDesde(c.etapaDesde) });
  relogio.dataset.relogio = c.etapaDesde;
  const demora = el('p', { className: 'suave pequeno-texto m-0 mt-2', hidden: !demorando(c.etapaDesde),
    textContent: 'Está demorando. Passando de 5 min, o app pausa sozinho.' });
  demora.dataset.demora = c.etapaDesde;
  return el('div', { className: 'bloco-inspetor' },
    el('div', { className: 'barra-trilha' },
      el('div', { className: 'barra-preenchida', style: `width:${Math.round((100 * c.fotos.length) / c.quantidade)}%` })),
    el('div', { className: 'linha-form mt-2 gap-2' },
      el('span', { className: 'pequeno-texto', textContent: [c.etapa, c.detalhe].filter(Boolean).join(' · ') }),
      el('span', { className: 'espaco' }),
      relogio),
    media ? el('p', { className: 'suave pequeno-texto m-0 mt-2', textContent: `Cada foto tem levado uns ${media} s.` }) : null,
    demora);
}
function blocoFila(c, tirar) {
  return el('div', { className: 'bloco-inspetor linha-form' },
    el('span', { className: 'suave', textContent: `Na fila (${c.posicaoFila}º). Começa sozinho.` }),
    el('span', { className: 'espaco' }),
    botao('Parar', 'pequeno', tirar));
}
// Histórico do andamento: o mais novo primeiro, com a hora local.
function historicoCarrossel(c, aberto) {
  if (!c.historico?.length) return null;
  return el('details', { className: 'bloco-inspetor', open: aberto },
    el('summary', { textContent: 'Andamento', className: 'clicavel t-s cor-texto2' }),
    el('div', { className: 'pequeno-texto mt-2' }, ...[...c.historico].reverse().map((h) =>
      el('div', { className: 'suave' },
        el('span', { textContent: new Date(h.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }), className: 'mr-3 numeros-fixos' }),
        h.texto))));
}
const carrosselDaFoto = (i) => (estado.carrosseis ?? []).find((c) => c.base.taskId === i.c.taskId && c.base.nome === i.nome);
// Foto que pode virar carrossel agora (de Feed, ainda sem carrossel nem postagem).
const podeCarrosselLote = (i) => i.status === 'salvo' && DESTINOS_APP.ehFoto(i.nome) && i.etapa !== 'postada' && !i.carrosselId && !carrosselDaFoto(i)
  && !i.enviadoEm && !i.telegram && (i.etapa === 'nova' || i.formatos.includes('feed')) && Boolean(i.c.modeloId);
let folhaCarrossel = 0;
let navegarCarrosselAberto = null;
// Tela cheia do carrossel (a camada aberta por cima da folha), enquanto estiver na tela.
let telaCheiaAberta = null;
const telaCheiaOn = () => Boolean(telaCheiaAberta?.isConnected);

document.addEventListener('keydown', (e) => {
  // Com a tela cheia aberta, quem passa a foto é ela (senão as setas passariam duas vezes).
  if (!navegarCarrosselAberto || !$('formulario')?.open || telaCheiaOn() || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName ?? '')) return;
  if (e.key === 'ArrowLeft' && navegarCarrosselAberto(-1)) e.preventDefault();
  else if (e.key === 'ArrowRight' && navegarCarrosselAberto(1)) e.preventDefault();
});

function figuraCarrossel(url, nome) {
  return el('figure', { className: 'carrossel-mini' },
    el('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }),
    el('figcaption', { textContent: nome, title: nome }));
}

function botaoCarrossel(item, formatos = item.formatos) {
  if (item.status !== 'salvo' || !DESTINOS_APP.ehFoto(item.nome) || item.etapa === 'postada' || !formatos.includes('feed')) return null;
  const existente = carrosselDaFoto(item);
  if (existente) return botao('Ver carrossel', 'azul', () => abrirCarrossel(existente), { icone: 'fotos' });
  if (item.enviadoEm || item.telegram) return null;
  return botao(item.etapa === 'nova' ? 'Aprovar e gerar carrossel' : 'Gerar carrossel', '', () => pedirCarrossel(item, formatos), { icone: 'fotos' });
}

// Jeito do carrossel: 'foto' (Sheet + foto, o padrão) ou 'sheet' (Só Sheet). A cobrança da KIE varia pela qualidade e pelas referências.
const OPCOES_JEITO_CARROSSEL = [['foto', 'Sheet + foto'], ['sheet', 'Só Sheet']];
const ROTULO_JEITO_CARROSSEL = { foto: 'Sheet + foto', sheet: 'Só Sheet' };
const TEXTO_JEITO_CARROSSEL = {
  foto: 'Foto base + Sheet para manter a cena e a identidade.',
  sheet: 'Só o Sheet: o lugar pode mudar.',
};
// Escolha do jeito (lembrada neste computador): o seletor, o texto que muda com ela e o valor atual.
function escolhaDeJeito() {
  let jeito = lerLocal('carrosselJeito', 'foto') === 'sheet' ? 'sheet' : 'foto';
  const texto = el('p', { className: 'suave pequeno-texto m-0' });
  const mostrar = () => { texto.textContent = TEXTO_JEITO_CARROSSEL[jeito]; };
  const seletor = segmentado(OPCOES_JEITO_CARROSSEL, jeito, (novo) => {
    jeito = novo;
    gravarLocal('carrosselJeito', novo);
    mostrar();
  });
  mostrar();
  return { seletor, texto, valor: () => jeito };
}

const ROTULO_MOTOR_CARROSSEL = { seedream: 'Seedream 5.5', 'gpt-image': 'GPT Image' };
function escolhaDeMotor() {
  let motor = lerLocal('carrosselMotor', 'seedream') === 'gpt-image' ? 'gpt-image' : 'seedream';
  const seletor = segmentado(Object.entries(ROTULO_MOTOR_CARROSSEL), motor, (novo) => {
    motor = novo;
    gravarLocal('carrosselMotor', novo);
  });
  return { seletor, valor: () => motor };
}

async function pedirCarrossel(item, formatos, escolhida = modelo(item.c.modeloId)) {
  folhaCarrossel++;
  if (!escolhida?.id) {
    if (!estado.modelos.length) {
      folha('Escolher a modelo', [
        el('p', { className: 'suave', textContent: 'Cadastre uma modelo para fazer o carrossel.' }),
      ], [botao('Nova modelo', 'azul', () => formularioModelo())]);
      return;
    }
    const select = el('select', { className: 'campo' },
      ...estado.modelos.map((m) => el('option', { value: m.id, textContent: m.nome })));
    const confirmar = botao('Usar esta modelo', 'azul', () => comBotao(confirmar, async () => {
      const m = modelo(select.value);
      await postar('/api/captura/modelo', { taskId: item.c.taskId, modeloId: m.id });
      await atualizar(true);
      pedirCarrossel(item, formatos, m);
    }));
    folha('Escolher a modelo', [campo('Modelo desta foto', select)], [confirmar]);
    return;
  }
  // O Seedream recebe a foto base e, se a modelo tiver Sheet, a identidade dela (o servidor busca sozinho). O jeito muda o que vai.
  const jeito = escolhaDeJeito();
  const motor = escolhaDeMotor();
  const quantidade = el('select', { className: 'campo' }, ...[3, 4, 5].map((n) =>
    el('option', { value: String(n), textContent: String(n) })));
  quantidade.value = '3';
  const gerar = botao('Gerar carrossel', 'azul', () => comBotao(gerar, async () => {
    const c = await postar('/api/carrosseis/gerar', {
      taskId: item.c.taskId, nome: item.nome, formatos, quantidade: Number(quantidade.value), jeito: jeito.valor(), motor: motor.valor(),
    });
    if ($('detalhe').open) $('detalhe').close();
    await atualizar(true);
    abrirCarrossel(c);
  }), { icone: 'fotos' });
  folha(`Carrossel de ${escolhida.nome}`, [
    el('div', { className: 'carrossel-referencias' }, figuraCarrossel(urlDe(item), 'Foto base do Feed')),
    el('p', { className: 'suave pequeno-texto m-0', textContent: 'Fotos da mesma sessão, com pose e expressão diferentes.' }),
    campo('Gerador de imagens', motor.seletor),
    jeito.seletor,
    jeito.texto,
    campo('Quantidade de fotos novas', quantidade),
  ], [botao('Cancelar', 'neutro', () => $('formulario').close()), gerar]);
}

// Vários carrosséis de uma vez: cada foto vira um carrossel na fila do Codex (que gera alguns ao mesmo tempo).
function carrosselEmLote(elegiveis) {
  folhaCarrossel++;
  const n = elegiveis.length;
  const quantidade = el('select', { className: 'campo' }, ...[3, 4, 5].map((k) =>
    el('option', { value: String(k), textContent: String(k) })));
  // Quantidade guardada fora de 3 a 5 (ou ausente) volta para 3.
  const guardada = lerLocal('carrosselQuantidade', 3);
  quantidade.value = String(guardada >= 3 && guardada <= 5 ? guardada : 3);
  quantidade.onchange = () => gravarLocal('carrosselQuantidade', Number(quantidade.value));
  const jeito = escolhaDeJeito();
  const motor = escolhaDeMotor();
  const fazer = botao(`Fazer ${plural(n, 'carrossel', 'carrosséis')}`, 'azul', (ev) => comBotao(ev.currentTarget, async () => {
    let feitos = 0;
    const erros = [];
    for (const i of elegiveis) {
      try {
        await postar('/api/carrosseis/gerar', {
          taskId: i.c.taskId, nome: i.nome, formatos: i.etapa === 'nova' ? ['feed'] : i.formatos,
          quantidade: Number(quantidade.value), jeito: jeito.valor(), motor: motor.valor(),
        });
        feitos++;
      } catch (e) { erros.push(e.message); }
    }
    $('formulario').close();
    estado.selecao.clear();
    await atualizar(true);
    avisar(`${plural(feitos, 'carrossel na fila', 'carrosséis na fila')}.` + (erros.length ? ` ${erros.length} não entraram: ${erros[0]}` : ''));
  }), { icone: 'fotos', disabled: !n });
  const miniaturas = elegiveis.slice(0, 12).map((i) => figuraCarrossel(urlDe(i), ''));
  // Modelos sem Sheet: a folha avisa quais vão só com a foto base (ou não geram no Só Sheet). Se a leitura falhar, não mostra nada.
  const avisoSheet = el('p', { className: 'aviso-erro m-0', hidden: true });
  const ids = [...new Set(elegiveis.map((i) => i.c.modeloId).filter(Boolean))];
  Promise.all(ids.map(async (id) => {
    try {
      estado.realsnapSheets[id] ??= await ler('/api/realsnap/sheet?modeloId=' + encodeURIComponent(id));
      return estado.realsnapSheets[id]?.url ? null : (modelo(id)?.nome ?? 'uma modelo');
    } catch { return null; }
  })).then((semSheet) => {
    const nomes = semSheet.filter(Boolean);
    if (!nomes.length) return;
    avisoSheet.textContent = `Sem Sheet: ${nomes.join(', ')}. No Sheet + foto vão só com a foto base; no Só Sheet não geram.`;
    avisoSheet.hidden = false;
  }).catch(() => {});
  folha('Carrosséis em lote', [
    el('p', { className: 'suave m-0', textContent: `${plural(elegiveis.length, 'foto', 'fotos')} ${elegiveis.length === 1 ? 'vira' : 'viram'} ${plural(elegiveis.length, 'carrossel', 'carrosséis')}.` }),
    avisoSheet,
    el('div', { className: 'carrossel-referencias' }, ...miniaturas),
    elegiveis.length > 12 ? el('p', { className: 'suave pequeno-texto m-0', textContent: `e mais ${elegiveis.length - 12}` }) : null,
    campo('Gerador de imagens', motor.seletor),
    jeito.seletor,
    jeito.texto,
    campo('Fotos novas em cada carrossel', quantidade),
    el('p', { className: 'suave pequeno-texto m-0', textContent: 'Todos começam na hora.' }),
  ], [botao('Cancelar', 'neutro', () => $('formulario').close()), fazer]);
}

function listaCarrosseis() {
  folhaCarrossel++;
  const itens = (estado.carrosseis ?? []).filter((c) => !estado.modeloAtivo || estado.modeloAtivo === c.modeloId);
  folha('Carrosséis de Feed', [
    itens.length ? el('div', { className: 'pilha' }, ...itens.map((c) =>
      el('div', { className: 'linha-form carrossel-linha' },
        figuraCarrossel(c.fotos.find((f) => f.id === c.ordem[0])?.url ?? c.base.url, c.ordem.length ? 'Capa' : 'Foto base'),
        el('div', { className: 'espaco' }, el('strong', { textContent: c.modelo }), el('div', { className: 'suave pequeno-texto', textContent: resumoCarrossel(c) })),
        botao('Abrir', '', () => abrirCarrossel(c)),
        botao('Excluir', 'perigo', () => excluirCarrossel(c), { icone: 'lixo', title: 'Excluir o carrossel e a foto original' })))) : vazio('fotos', 'Nenhum carrossel', 'Abra uma foto de Feed e toque em Gerar carrossel.'),
  ], [botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// Mostra no Explorador uma foto do carrossel (foto: 'base' ou o número dela); sem foto, a primeira.
async function mostrarFotoDoCarrossel(id, foto) {
  try {
    await postar('/api/carrosseis/mostrar', foto === undefined ? { id } : { id, foto: String(foto) });
    avisar('Aberto no Explorador do Windows.');
  } catch (e) { avisar(e.message); }
}

async function excluirCarrossel(c) {
  const confirmar = `Excluir o carrossel de ${c.modelo}? As imagens geradas, as cópias preparadas para o Feed e a foto original da Biblioteca serão mandadas para a Lixeira do Windows e removidas do app. ZIPs que você já baixou e cópias já enviadas ao Telegram não são removidos.`;
  if (!confirm(confirmar)) return;
  try {
    await postar('/api/carrosseis/excluir', { id: c.id });
    folhaCarrossel++;
    $('formulario')?.close();
    await atualizar(true);
    avisar('Carrossel e foto original mandados para a Lixeira do Windows.');
  } catch (e) { avisar(e.message); }
}

function abrirCarrossel(inicial) {
  const sessao = ++folhaCarrossel;
  let c = inicial;
  let exibida = c.ordem[0] ?? 'base';
  let ocupado = false;
  const aberta = () => sessao === folhaCarrossel && $('formulario').open &&
    !!$('formulario').querySelector(`[data-carrossel-sessao="${sessao}"]`);

  async function acao(rota, dados, aoTerminar) {
    if (ocupado) return;
    ocupado = true;
    try {
      const novo = await postar(`/api/carrosseis/${rota}`, { id: c.id, ...dados });
      if (rota === 'continuar' && novo.status === 'fila') avisar('Entrou na fila: começa quando o carrossel atual terminar.');
      if (aberta()) {
        c = novo;
        if (aoTerminar) await aoTerminar();
        else desenharCarrossel();
      }
      await atualizar();
    } catch (e) { avisar(e.message); }
    finally { ocupado = false; }
  }

  function ordem(nova, aprovar = false) {
    // Já aprovado (ainda fora do Telegram): só muda a ordem no servidor.
    if (c.status === 'aprovado') return acao('ordem', { ordem: nova });
    return acao('editar', { ordem: nova, aprovar }, aprovar ? irAoFeed : null);
  }
  async function irAoFeed() {
    $('formulario').close();
    if (estado.modeloAtivo && estado.modeloAtivo !== c.modeloId) definirModeloAtivo(c.modeloId, false);
    irParaAcervo();
    await atualizar(true);
    avisar('Carrossel pronto em Postar › Feed.');
  }
  async function enviarAlbum(post) {
    if (ocupado) return;
    ocupado = true;
    try {
      await enviarAoTelegram([post]);
      if (aberta()) desenharCarrossel();
    } finally {
      ocupado = false;
    }
  }
  function mover(id, posicao) {
    const nova = c.ordem.filter((x) => x !== id);
    nova.splice(posicao, 0, id);
    return ordem(nova);
  }

  // Prompt da foto original (recolhido para não esconder as fotos do carrossel).
  function promptDaBase() {
    const texto = estado.todos.find((i) => i.c.taskId === c.base.taskId)?.c.prompt ?? '';
    if (!texto) return null;
    const miniatura = el('button', { type: 'button', className: 'carrossel-foto larg-48 alt-48 raio-m corta p-0', title: 'Ver foto original', onclick: () => {
      exibida = 'base';
      desenharCarrossel();
    } }, el('img', { src: c.base.url, alt: 'Foto original', loading: 'lazy', className: 'larg-100p alt-100p img-cobre' }));
    return el('details', { className: 'bloco-inspetor' },
      el('summary', { textContent: 'Prompt original', className: 'clicavel t-s cor-texto2' }),
      el('div', { className: 'linha-form m-0 mt-2 mb-2 gap-3' },
        miniatura,
        botao('Copiar', 'pequeno', async () => {
          try { await navigator.clipboard.writeText(texto); } catch { return avisarErro('Não consegui copiar.'); }
          avisar('Prompt copiado.');
        }, { icone: 'copiar' })),
      el('pre', { className: 'prompt maxh-160 m-0', textContent: texto }));
  }

  // O que mudou nesta foto (frase curta do Codex): aparece sem abrir nada.
  function mudancaDaFoto(foto) {
    return foto.mudanca ? el('p', { className: 'suave pequeno-texto m-0 mb-2', textContent: foto.mudanca }) : null;
  }

  // Prompt da foto gerada pelo agente (recolhido).
  function promptDaPreview(foto) {
    const texto = foto.id === 'base' ? '' : foto.prompt ?? '';
    if (!texto) return null;
    return el('details', { className: 'bloco-inspetor' },
      el('summary', { textContent: 'Prompt desta foto', className: 'clicavel t-s cor-texto2' }),
      el('div', { className: 'm-0 mt-2 mb-2' }, botao('Copiar', 'pequeno', async () => {
        try { await navigator.clipboard.writeText(texto); } catch { return avisarErro('Não consegui copiar.'); }
        avisar('Prompt copiado.');
      }, { icone: 'copiar' })),
      el('pre', { className: 'prompt pre-quebra maxh-160 rola m-0', textContent: texto }));
  }

  function desenharCarrossel() {
    const gerando = c.status === 'gerando';
    const aprovado = c.status === 'aprovado';
    const post = c.feed ? estado.todos.find((i) => i.carrosselId === c.id) : null;
    const fila = c.status === 'fila';
    const editar = !gerando && !fila && !aprovado;
    // Aprovado mas ainda sem ir ao Telegram: a ordem e as fotos ainda podem mudar.
    const mudarAprovado = aprovado && post?.etapa === 'pronta' && !post.telegram && !post.enviadoEm;
    const mexer = editar || mudarAprovado;
    const fotos = [{ id: 'base', url: c.base.url }, ...c.fotos];
    const selecionadas = c.ordem.map((id) => fotos.find((f) => f.id === id)).filter(Boolean);
    const fora = fotos.filter((f) => !c.ordem.includes(f.id));
    const listaNav = aprovado && !mudarAprovado && selecionadas.length ? selecionadas : [...selecionadas, ...fora];
    const preview = fotos.find((f) => f.id === exibida) ?? listaNav[0] ?? fotos[0];
    const indiceNav = listaNav.findIndex((f) => f.id === preview.id);
    const nome = (f) => f.id === 'base' ? 'Foto base' : `Foto ${f.id}`;

    const irFoto = (delta) => {
      if (listaNav.length < 2) return;
      const baseIdx = indiceNav >= 0 ? indiceNav : (delta > 0 ? -1 : 0);
      exibida = listaNav[(baseIdx + delta + listaNav.length) % listaNav.length].id;
      desenharCarrossel();
    };
    navegarCarrosselAberto = (delta) => {
      if (!aberta() || listaNav.length < 2) return false;
      irFoto(delta);
      return true;
    };

    // Tela cheia: a foto ocupa a tela; ← → e deslizar passam; Esc e o X fecham só esta camada (a folha segue por baixo).
    function abrirTelaCheia(inicio) {
      if (telaCheiaOn() || !listaNav.length) return;
      let k = Math.min(inicio, listaNav.length - 1);
      const foto = el('img', { alt: '', draggable: false });
      const contagem = el('span', { className: 'selo-vidro carrossel-cheia-contagem' });
      const legenda = el('p', { className: 'suave pequeno-texto m-0 texto-centro maxw-90vw' });
      const mostrar = () => {
        const f = listaNav[k];
        foto.src = f.url;
        foto.alt = nome(f);
        contagem.textContent = `${k + 1} de ${listaNav.length}`;
        legenda.textContent = f.mudanca ?? '';
        legenda.hidden = !f.mudanca;
      };
      const passar = (delta) => {
        if (listaNav.length < 2) return;
        k = (k + delta + listaNav.length) % listaNav.length;
        mostrar();
      };
      const teclar = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); fechar(); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); passar(e.key === 'ArrowLeft' ? -1 : 1); }
      };
      let x0 = null;
      function fechar() {
        document.removeEventListener('keydown', teclar);
        camada.remove();
        telaCheiaAberta = null;
        // A folha volta mostrando a foto em que você parou.
        exibida = listaNav[k].id;
        desenharCarrossel();
      }
      const camada = el('div', { className: 'carrossel-cheia', role: 'dialog', 'aria-label': 'Foto em tela cheia',
        ontouchstart: (e) => { x0 = e.touches[0].clientX; },
        ontouchend: (e) => {
          if (x0 === null) return;
          const dx = e.changedTouches[0].clientX - x0;
          x0 = null;
          if (Math.abs(dx) >= 40) passar(dx < 0 ? 1 : -1);
        } },
        foto,
        listaNav.length > 1 ? botao('', 'redondo navegar anterior', () => passar(-1), { icone: 'esquerda', title: 'Foto anterior (←)' }) : null,
        listaNav.length > 1 ? botao('', 'redondo navegar proximo', () => passar(1), { icone: 'direita', title: 'Próxima foto (→)' }) : null,
        contagem,
        legenda,
        // A foto que está na tela (muda a cada ← →): o servidor só aceita foto que é deste carrossel.
        botao('Abrir pasta', 'neutro pequeno', () => mostrarFotoDoCarrossel(c.id, listaNav[k].id), { icone: 'pasta', title: 'Abre a pasta no Explorador com esta foto selecionada' }),
        botao('', 'redondo neutro fechar', fechar, { icone: 'x', title: 'Fechar (Esc)' }));
      mostrar();
      telaCheiaAberta = camada;
      $('formulario').append(camada);
      document.addEventListener('keydown', teclar);
    }

    const palco = el('div', { className: 'carrossel-palco' },
      el('img', { src: preview.url, alt: nome(preview), className: 'carrossel-destaque zoom', onclick: () => abrirTelaCheia(Math.max(indiceNav, 0)) }),
      listaNav.length > 1 ? botao('', 'redondo navegar anterior', () => irFoto(-1), { icone: 'esquerda', title: 'Foto anterior (←)' }) : null,
      listaNav.length > 1 ? botao('', 'redondo navegar proximo', () => irFoto(1), { icone: 'direita', title: 'Próxima foto (→)' }) : null,
      listaNav.length > 1 ? el('span', {
        className: 'selo-vidro posicao',
        textContent: indiceNav >= 0
          ? `${indiceNav + 1} de ${listaNav.length}${c.ordem[0] === preview.id ? ' · Capa' : ''}`
          : nome(preview),
      }) : null,
      botao('Tela cheia', 'pequeno tela-cheia', () => abrirTelaCheia(Math.max(indiceNav, 0))));

    const tira = listaNav.length > 1 ? el('div', { className: 'carrossel-tira' }, ...listaNav.map((f, idx) => {
      const ehCapa = c.ordem[0] === f.id;
      const b = el('button', {
        type: 'button',
        title: ehCapa ? `Capa · ${nome(f)}` : `${idx + 1} · ${nome(f)}`,
        onclick: () => { exibida = f.id; desenharCarrossel(); },
      },
      el('img', { src: f.url, alt: nome(f), loading: 'eager' }),
      ehCapa ? el('span', { className: 'selo-capa', textContent: 'Capa' }) : null);
      b.setAttribute('aria-pressed', String(f.id === preview.id));
      return b;
    })) : null;

    function linha(f, i = -1) {
      const b = botao(i === 0 ? `Capa · ${nome(f)}` : nome(f), f.id === preview.id ? 'azul pequeno' : 'pequeno', () => {
        exibida = f.id;
        desenharCarrossel();
      });
      if (f.id === preview.id) b.setAttribute('aria-pressed', 'true');
      const foto = el('button', { type: 'button', className: 'carrossel-foto', title: nome(f), onclick: b.onclick },
        el('img', { src: f.url, alt: nome(f), loading: 'lazy' }));
      return el('div', { className: 'carrossel-linha linha-form' }, foto, b,
        el('span', { className: 'espaco' }),
        mexer && i > 0 ? botao('', 'pequeno', () => mover(f.id, i - 1), { icone: 'cima', title: 'Mover para cima' }) : null,
        mexer && i >= 0 && i < selecionadas.length - 1 ? botao('', 'pequeno', () => mover(f.id, i + 1), { icone: 'baixo', title: 'Mover para baixo' }) : null,
        mexer && i > 0 ? botao('Capa', 'pequeno', () => mover(f.id, 0), { title: 'Usar como capa' }) : null,
        mexer && i >= 0 ? botao('Retirar', 'pequeno', () => ordem(c.ordem.filter((id) => id !== f.id))) : null,
        mexer && i < 0 ? botao('Incluir', 'pequeno', () => mover(f.id, c.ordem.length), { disabled: c.ordem.length >= 10 }) : null,
        editar && f.id !== 'base' ? botao('Refazer', 'pequeno', () => acao('continuar', { quadro: f.id })) : null);
    }
    const acoes = [
      botao('Ver todos', 'neutro', listaCarrosseis),
      botao('Excluir carrossel', 'perigo', () => excluirCarrossel(c), { icone: 'lixo' }),
      gerando ? botao('Pausar', 'neutro', () => acao('pausar')) : null,
      editar && c.fotos.length < c.quantidade ? botao(c.fotos.length ? 'Continuar' : 'Gerar', c.ordem.length >= 2 ? 'neutro' : 'azul', () => acao('continuar')) : null,
      editar && c.ordem.length >= 2 ? botao('Aprovar para Feed', 'azul', () => ordem(c.ordem, true), { icone: 'check' }) : null,
      aprovado && !c.feed ? botao('Colocar no Feed', 'azul', () => acao('feed', {}, irAoFeed), { icone: 'check' }) : null,
      post?.etapa === 'pronta' && !estaNoPostar(post) ? botao('Enviar', 'azul', () => enviarAlbum(post), { icone: 'telegram', title: 'Envia agora, sem esperar o dia' }) : null,
      post?.etapa === 'pronta' ? botao('Já postei', '', async () => {
        if (ocupado) return; // trava de duplo clique
        ocupado = true;
        try {
          if (await salvarItem(post, { etapa: 'postada' })) {
            c = { ...c, feed: 'postada' };
            desenharCarrossel();
            avisar('Carrossel marcado como postado.');
          }
        } finally { ocupado = false; }
      }, { icone: 'check' }) : null,
      post?.etapa === 'postada' ? botao('Repostar no Feed', 'azul', async () => {
        if (ocupado) return; // trava de duplo clique
        ocupado = true;
        try {
          await postar('/api/repostar', { taskId: post.c.taskId, nome: post.nome, destino: 'feed' });
          c = { ...c, feed: 'pronta' };
          await atualizar(true);
          if (aberta()) desenharCarrossel();
          avisar('Carrossel voltou inteiro para o Feed!');
        } catch (e) { avisar(e.message); } finally { ocupado = false; }
      }, { icone: 'enviar' }) : null,
      aprovado ? el('a', { className: 'btn', href: `/api/carrosseis/zip?id=${c.id}`, download: 'carrossel-feed.zip' }, icone('baixar', 16), 'Baixar ZIP') : null,
      // Abre no Explorador a pasta do carrossel com a foto que está no palco selecionada.
      botao('Abrir pasta', '', () => mostrarFotoDoCarrossel(c.id, preview.id), { icone: 'pasta', title: 'Abre no Explorador a pasta deste carrossel, com a foto do palco selecionada' }),
    ];
    const faixa = el('div', { className: 'linha-form' },
        el('span', { className: 'etiqueta', textContent: `${ondeEstaCarrossel(c)} · ${aprovado ? plural(c.ordem.length, 'foto', 'fotos') : `${c.fotos.length}/${c.quantidade}`}` }),
        el('span', { className: 'etiqueta', textContent: ROTULO_JEITO_CARROSSEL[c.jeito ?? 'foto'] }),
        el('span', { className: 'etiqueta', textContent: ROTULO_MOTOR_CARROSSEL[c.motor] ?? ROTULO_MOTOR_CARROSSEL.seedream }),
        gerando ? el('span', { className: 'suave', textContent: c.etapa }) : null);
    faixa.dataset.carrosselSessao = String(sessao);
    const grupo = post?.telegram?.grupo;
    const situacao = !aprovado ? '' : !c.feed ? 'Falta colocar no Feed.'
      : post?.etapa === 'postada' ? ''
      : grupo === 'estoque' ? 'No Telegram · sobe sozinho no dia.'
      : grupo === 'postar' ? 'Já está na aba Feed do Telegram.'
      : post?.etapa === 'pronta' ? 'Pronto em Postar › Feed.' : '';
    folha(`Carrossel de ${c.modelo}`, [
      faixa,
      gerando ? blocoAndamento(c) : null,
      fila ? blocoFila(c, () => acao('pausar')) : null,
      situacao ? el('p', { className: 'suave pequeno-texto m-0', textContent: situacao }) : null,
      mudarAprovado ? el('p', { className: 'suave pequeno-texto m-0', textContent: 'Ainda não foi ao Telegram: dá para mudar a ordem.' }) : null,
      c.erro ? el('p', { className: 'suave', textContent: c.erro }) : null,
      palco,
      tira,
      gerando || fila ? el('div', { className: 'geracao-resultados' }, previaGerando({
        url: c.base.url, status: c.status, etapa: c.etapa, feitas: c.fotos.length, total: c.quantidade })) : null,
      ...(!aprovado || mudarAprovado ? selecionadas.map(linha) : []),
      ...(!aprovado || mudarAprovado ? fora.map((f) => linha(f)) : []),
      promptDaBase(),
      mudancaDaFoto(preview),
      promptDaPreview(preview),
      historicoCarrossel(c, gerando || fila),
      editar ? botao('Voltar para foto avulsa', 'pequeno neutro', () => {
        if (confirm('Quer voltar à foto avulsa? A foto original volta para o Feed.')) {
          acao('cancelar', {}, async () => { await atualizar(true); if (aberta()) listaCarrosseis(); });
        }
      }) : null,
    ], acoes);
    $('formulario')?.querySelector('.carrossel-tira button[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // Enquanto a folha está aberta e gerando ou na fila, pergunta ao servidor a cada 2 s (devolve true para parar).
  async function acompanhar() {
    if (!aberta()) return true;
    if (ocupado || (c.status !== 'gerando' && c.status !== 'fila')) return false;
    const novo = await ler(`/api/carrosseis?id=${c.id}`);
    // Com a tela cheia aberta, a folha não é redesenhada (ela some junto); a mudança entra depois de fechar.
    if (aberta() && !ocupado && !telaCheiaOn() && JSON.stringify(novo) !== JSON.stringify(c)) {
      if (c.fotos.length === 0 && novo.fotos.length && exibida === 'base') exibida = novo.fotos[0].id;
      c = novo;
      desenharCarrossel();
    }
    if (aberta()) atualizarRelogios();
    return false;
  }
  desenharCarrossel();
  vigiar('carrossel', acompanhar, 2000);
}
