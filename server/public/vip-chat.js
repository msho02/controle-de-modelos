// Aba VIP > botão "Mensagens": popup só de texto com as conversas de quem escreve no privado dos bots (todas as modelos juntas).
// Duas colunas (lista à esquerda, conversa à direita; em janela estreita, uma por vez). Mídia dos leads não é guardada: vira marcador.
// Usa as funções da tela (el, botao, comBotao, postar, ler, icone...) e vipIcone de vip-tela.js só na hora de rodar.
// Com o popup aberto atualiza a cada 5 s; fechado, só o número do botão (a cada 15 s, só com a aba VIP à vista).

const vipChat = {
  aberto: false, lista: null, naoLidas: 0, busca: '', bot: '', sel: null, conversa: null,
  assinaturaLista: null, assinaturaCorpo: null, assinaturaBots: null, rascunho: '', refs: {}, ultimaLeitura: 0,
};

(() => {
  const css = `
  .vip-selo-n { display:inline-block; min-width:18px; padding:1px 6px; border-radius:999px; background:var(--azul); color:var(--branco); font-size:var(--t-xs); line-height:1.3; text-align:center; }
  .vip-selo-n[hidden] { display:none; }
  #vip-mensagens { width:min(980px,96vw); height:min(88vh,720px); max-height:calc(100vh - 24px); background:var(--cartao); backdrop-filter:none; -webkit-backdrop-filter:none; overflow:hidden; }
  #vip-mensagens[open] { display:flex; flex-direction:column; }
  .vip-msg-topo { flex:none; display:flex; align-items:center; gap:10px; padding:14px 18px; border-bottom:1px solid var(--borda-vidro); }
  .vip-msg-topo h2 { flex:1; margin:0; font-size:var(--t-l); font-weight:600; }
  .vip-msg-duas { flex:1 1 auto; min-height:0; display:grid; grid-template-columns:minmax(260px,330px) minmax(0,1fr); }
  .vip-msg-esq { display:flex; flex-direction:column; min-height:0; border-right:1px solid var(--borda-vidro); }
  .vip-msg-filtros { flex:none; display:flex; flex-direction:column; gap:8px; padding:12px; }
  .vip-msg-lista { flex:1 1 auto; min-height:0; overflow-y:auto; padding:0 6px 8px; }
  .vip-msg-dir { display:flex; flex-direction:column; min-height:0; min-width:0; }
  .vip-msg-vazio { margin:auto; padding:20px; text-align:center; color:var(--texto2); }
  .vip-msg-linha { display:flex; align-items:center; gap:10px; width:100%; padding:10px 8px; color:inherit; text-align:left; background:none; border:0; border-radius:12px; cursor:pointer; }
  .vip-msg-linha:hover { background:var(--cartao2); }
  .vip-msg-linha[aria-current="true"] { background:var(--cartao2); box-shadow:inset 3px 0 0 var(--azul); }
  .vip-msg-linha .vip-icone { width:40px; height:40px; font-size:var(--t-m); }
  .vip-msg-linha .vip-texto { flex:1; }
  .vip-msg-linha strong { font-size:var(--t-m); }
  .vip-msg-linha .vip-sub { font-size:var(--t-xs); color:var(--texto3); }
  .vip-msg-previa { color:var(--texto2); font-size:var(--t-s); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .vip-msg-lado { flex:none; display:flex; flex-direction:column; align-items:flex-end; gap:6px; color:var(--texto3); font-size:var(--t-xs); }
  .vip-msg-cabeca { flex:none; display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:1px solid var(--borda-vidro); }
  .vip-msg-cabeca .vip-icone { width:36px; height:36px; font-size:var(--t-m); }
  .vip-msg-corpo { flex:1 1 auto; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding:14px; }
  .vip-chat-msg { display:flex; flex-direction:column; gap:3px; max-width:min(420px,86%); padding:7px 10px 4px; border-radius:18px; }
  .vip-chat-msg.lead { align-self:flex-start; background:var(--cartao2); border-bottom-left-radius:5px; }
  .vip-chat-msg.ela { align-self:flex-end; background:var(--azul-forte); border-bottom-right-radius:5px; }
  .vip-chat-msg .vip-bolha-texto { padding:0; }
  .vip-chat-msg .vip-bolha-hora { padding:0; }
  .vip-msg-envio { flex:none; display:flex; align-items:flex-end; gap:8px; padding:10px 14px; border-top:1px solid var(--borda-vidro); }
  .vip-msg-envio textarea { flex:1; min-height:42px; max-height:140px; resize:none; }
  .vip-msg-voltar { display:none !important; }
  @media (max-width:699px) {
    #vip-mensagens { width:100vw; height:100vh; max-height:100vh; border-radius:0; }
    .vip-msg-duas { grid-template-columns:minmax(0,1fr); }
    .vip-msg-duas[data-nivel="lista"] .vip-msg-dir, .vip-msg-duas[data-nivel="conversa"] .vip-msg-esq { display:none; }
    .vip-msg-esq { border-right:0; }
    .vip-msg-voltar { display:inline-flex !important; }
  }
  `;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
})();

function vipChatHora(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
const vipChatMarcador = { foto: '📷 Foto', video: '🎥 Vídeo', voz: '🎤 Áudio', audio: '🎤 Áudio', figurinha: '🏷️ Figurinha', arquivo: '📎 Arquivo', outro: '📎 Arquivo' };
const vipChatChave = (c) => `${c.modeloId}|${c.userId}`;
// Com mais de uma modelo com VIP, cada conversa diz de qual modelo é (texto pequeno depois do bot).
function vipChatQuem(c) {
  const comVip = Object.values(estado.vip?.modelos ?? {}).filter((b) => b.configurado && b.bot).length;
  const nome = comVip > 1 ? estado.modelos.find((m) => m.id === c.modeloId)?.nome : '';
  return `${c.usuario ? `@${c.usuario} · ` : ''}via ${c.bot ? `@${c.bot}` : 'bot'}${nome ? ` · ${nome}` : ''}`;
}

// ---------- Número no botão ----------
function vipChatPintarSelo() {
  const { selo } = vipChat.refs;
  if (!selo) return;
  selo.textContent = String(vipChat.naoLidas);
  selo.hidden = !vipChat.naoLidas;
}

function vipChatCarregarLista() {
  vipChat.ultimaLeitura = Date.now();
  return ler('/api/vip/chats')
    .then((r) => {
      vipChat.lista = r.chats;
      vipChat.naoLidas = r.naoLidas;
      vipChatPintarSelo();
      vipChatPintarLista();
    })
    .catch((e) => {
      console.warn('VIP mensagens:', e.message);
      // Primeira leitura falhou: sem isso a lista ficaria em "Carregando…" para sempre (a próxima leitura tenta de novo).
      const { lista } = vipChat.refs;
      if (!vipChat.lista && lista?.isConnected) trocarFilhos(lista, el('div', { className: 'suave pequeno-texto p-4-2', textContent: 'Não consegui carregar. Tentando de novo…' }));
    });
}

// Botão do topo da aba VIP (aparece nos três níveis). Cada desenho da aba cria um novo; o número vem da última leitura.
function vipBotaoMensagens() {
  const selo = el('span', { className: 'vip-selo-n' });
  const b = el('button', { type: 'button', className: 'btn pequeno neutro' }, icone('telegram', 16), el('span', { textContent: 'Mensagens' }), selo);
  b.onclick = vipChatAbrirPopup;
  vipChat.refs.selo = selo;
  vipChatPintarSelo();
  if (Date.now() - vipChat.ultimaLeitura > 3000) vipChatCarregarLista();
  return el('div', { className: 'vip-acoes fim m-0' }, b);
}

// ---------- Lista ----------
function vipChatFiltradas() {
  const q = vipChat.busca.trim().toLowerCase().replace(/^@/, '');
  return (vipChat.lista ?? []).filter((c) => (!vipChat.bot || c.modeloId === vipChat.bot)
    && (!q || [c.nome, c.usuario, c.userId].some((t) => String(t ?? '').toLowerCase().includes(q))));
}

function vipChatLinha(c) {
  const quem = c.ultima?.de === 'ela' ? 'Você: ' : '';
  const linha = el('div', { className: 'vip-msg-linha', role: 'button', tabIndex: 0 }, vipIcone(c.nome || '?'),
    el('span', { className: 'vip-texto' },
      el('strong', { textContent: c.nome || 'Sem nome' }),
      el('span', { className: 'vip-sub', textContent: vipChatQuem(c) }),
      el('span', { className: 'vip-msg-previa', textContent: c.ultima ? `${quem}${c.ultima.texto}` : '' })),
    el('span', { className: 'vip-msg-lado' }, el('span', { textContent: vipChatHora(c.quando) }),
      c.naoLidas ? el('span', { className: 'vip-selo-n', textContent: String(c.naoLidas) }) : null));
  linha.setAttribute('aria-current', String(!!vipChat.sel && vipChatChave(vipChat.sel) === vipChatChave(c)));
  const abrir = () => vipChatAbrirConversa(c);
  linha.onclick = abrir;
  linha.onkeydown = (e) => { if (e.key === 'Enter') abrir(); };
  return linha;
}

function vipChatPintarLista(forcar = false) {
  const { lista, selecao } = vipChat.refs;
  if (!vipChat.aberto || !lista?.isConnected || !vipChat.lista) return;
  // O seletor de bots acompanha os bots ligados (de todas as modelos).
  const bots = Object.entries(estado.vip?.modelos ?? {}).filter(([, b]) => b.configurado && b.bot)
    .map(([id, b]) => [id, `@${b.bot}${estado.modelos.length > 1 ? ` · ${estado.modelos.find((m) => m.id === id)?.nome ?? ''}` : ''}`]);
  const assBots = JSON.stringify(bots);
  if (assBots !== vipChat.assinaturaBots) {
    vipChat.assinaturaBots = assBots;
    trocarFilhos(selecao, el('option', { value: '', textContent: 'Todos os bots' }), ...bots.map(([id, nome]) => el('option', { value: id, textContent: nome })));
    if (!bots.some(([id]) => id === vipChat.bot)) vipChat.bot = '';
    selecao.value = vipChat.bot;
  }
  const mostradas = vipChatFiltradas();
  const assinatura = JSON.stringify([vipChat.sel && vipChatChave(vipChat.sel), vipChat.busca, vipChat.bot, mostradas]);
  if (assinatura === vipChat.assinaturaLista && !forcar) return;
  vipChat.assinaturaLista = assinatura;
  const vazio = vipChat.lista.length ? 'Nenhuma conversa com esse filtro.' : 'Ninguém escreveu para os bots ainda.';
  trocarFilhos(lista, ...(mostradas.length ? mostradas.map(vipChatLinha)
    : [el('div', { className: 'suave pequeno-texto p-4-2', textContent: vazio })]));
}

// ---------- Conversa ----------
function vipChatAbrirConversa(c) {
  vipChat.sel = { modeloId: c.modeloId, userId: c.userId, nome: c.nome, usuario: c.usuario, bot: c.bot };
  Object.assign(vipChat, { conversa: null, assinaturaCorpo: null, assinaturaLista: null, rascunho: '' });
  vipChatPintarDireita();
  vipChatCarregarConversa({ rolar: true });
  vipChatPintarLista(true);
}

function vipChatCarregarConversa({ rolar = false } = {}) {
  const sel = vipChat.sel;
  if (!sel) return Promise.resolve();
  const mesma = () => vipChat.sel && vipChatChave(vipChat.sel) === vipChatChave(sel);
  // Abrir marca como lida no servidor; a lista é relida logo depois para sumir o contador.
  return ler('/api/vip/chat?' + new URLSearchParams({ modeloId: sel.modeloId, userId: sel.userId }))
    .then((c) => {
      if (!mesma()) return;
      vipChat.conversa = c;
      vipChatPintarCorpo(rolar);
      return vipChatCarregarLista();
    })
    .catch((e) => {
      console.warn('VIP conversa:', e.message);
      if (mesma() && !vipChat.conversa) { vipChat.conversa = { erro: e.message, mensagens: [] }; vipChatPintarCorpo(); }
    });
}

function vipChatBolha(m) {
  const marcador = vipChatMarcador[m.tipo] ?? '';
  // Mídia vira marcador + legenda (o servidor já põe o marcador no lugar do texto vazio).
  const texto = m.tipo === 'texto' || !marcador ? m.texto : [marcador, m.texto && m.texto !== marcador ? m.texto : ''].filter(Boolean).join('\n');
  return el('div', { className: `vip-chat-msg ${m.de === 'ela' ? 'ela' : 'lead'}` },
    el('div', { className: 'vip-bolha-texto', textContent: texto }),
    el('div', { className: 'vip-bolha-hora', textContent: `${m.editada ? 'editada · ' : ''}${vipChatHora(m.quando)}` }));
}

function vipChatPintarCorpo(rolar = false) {
  const { corpo } = vipChat.refs;
  const c = vipChat.conversa;
  if (!corpo?.isConnected || !c) return;
  if (c.erro) return trocarFilhos(corpo, el('div', { className: 'pequeno-texto p-4-1 cor-laranja', textContent: c.erro }));
  const assinatura = c.mensagens.map((m) => `${m.id}${m.editada ? 'e' : ''}`).join(',');
  if (assinatura === vipChat.assinaturaCorpo && !rolar) return;
  const perto = corpo.scrollHeight - corpo.scrollTop - corpo.clientHeight < 140;
  vipChat.assinaturaCorpo = assinatura;
  trocarFilhos(corpo, ...(c.mensagens.length ? c.mensagens.map(vipChatBolha)
    : [el('div', { className: 'suave texto-centro p-5-3', textContent: 'Sem mensagens ainda.' })]));
  if (perto || rolar) requestAnimationFrame(() => { corpo.scrollTop = corpo.scrollHeight; });
}

function vipChatBarra() {
  const sel = vipChat.sel;
  const campo = el('textarea', { className: 'campo', placeholder: 'Mensagem', rows: 1, value: vipChat.rascunho });
  campo.oninput = () => { vipChat.rascunho = campo.value; };
  const enviar = botao('Enviar', 'azul', () => {}, { icone: 'telegram' });
  // Botão desabilitado = já está enviando: Enter duas vezes não manda a mensagem em dobro.
  const mandar = () => { if (enviar.disabled) return; return comBotao(enviar, async () => {
    const texto = campo.value.trim();
    if (!texto) return;
    await postar('/api/vip/chat/responder', { modeloId: sel.modeloId, userId: sel.userId, texto });
    campo.value = '';
    vipChat.rascunho = '';
    await vipChatCarregarConversa({ rolar: true });
  }); };
  enviar.onclick = mandar;
  // Enter envia; Shift+Enter quebra a linha.
  campo.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); mandar(); } };
  return el('div', { className: 'vip-msg-envio' }, campo, enviar);
}

function vipChatVoltar() {
  Object.assign(vipChat, { sel: null, conversa: null, assinaturaCorpo: null, assinaturaLista: null });
  vipChatPintarDireita();
  vipChatPintarLista(true);
}

// Monta o lado direito (vazio ou conversa). Só roda ao trocar de conversa; a atualização de 5 s mexe só nas bolhas.
function vipChatPintarDireita() {
  const { dir, duas } = vipChat.refs;
  if (!dir) return;
  const sel = vipChat.sel;
  duas.dataset.nivel = sel ? 'conversa' : 'lista';
  if (!sel) return trocarFilhos(dir, el('div', { className: 'vip-msg-vazio', textContent: 'Escolha uma conversa' }));
  const voltar = botao('', 'redondo neutro vip-msg-voltar', vipChatVoltar, { icone: 'esquerda', title: 'Voltar às conversas' });
  const cabeca = el('div', { className: 'vip-msg-cabeca' }, voltar, vipIcone(sel.nome || '?'),
    el('span', { className: 'vip-texto' }, el('strong', { textContent: sel.nome || 'Conversa' }),
      el('span', { className: 'vip-sub', textContent: vipChatQuem(sel) })));
  const corpo = el('div', { className: 'vip-msg-corpo' }, el('div', { className: 'suave p-5-1', textContent: 'Carregando…' }));
  vipChat.refs.corpo = corpo;
  trocarFilhos(dir, cabeca, corpo, vipChatBarra());
}

// ---------- O popup ----------
function vipChatAbrirPopup() {
  let d = document.getElementById('vip-mensagens');
  if (!d) {
    d = el('dialog', { id: 'vip-mensagens' });
    document.body.append(d);
    d.addEventListener('close', () => { vipChat.aberto = false; });
  }
  const busca = el('input', { type: 'search', className: 'campo', placeholder: 'Nome, @ ou ID do Telegram', value: vipChat.busca, autocomplete: 'off' });
  busca.oninput = () => { vipChat.busca = busca.value; vipChatPintarLista(); };
  const selecao = el('select', { className: 'campo' });
  selecao.onchange = () => { vipChat.bot = selecao.value; vipChatPintarLista(); };
  const lista = el('div', { className: 'vip-msg-lista' }, el('div', { className: 'suave pequeno-texto p-4-2', textContent: 'Carregando…' }));
  const dir = el('div', { className: 'vip-msg-dir' });
  const duas = el('div', { className: 'vip-msg-duas' }, el('div', { className: 'vip-msg-esq' }, el('div', { className: 'vip-msg-filtros' }, busca, selecao), lista), dir);
  Object.assign(vipChat.refs, { lista, selecao, dir, duas });
  trocarFilhos(d, el('div', { className: 'vip-msg-topo' }, el('h2', { textContent: 'Mensagens' }), botao('', 'redondo neutro', () => d.close(), { icone: 'x', title: 'Fechar' })), duas);
  Object.assign(vipChat, { aberto: true, assinaturaLista: null, assinaturaBots: null, assinaturaCorpo: null });
  vipChatPintarDireita();
  if (vipChat.sel) vipChatCarregarConversa({ rolar: true });
  vipChatPintarLista(true);
  vipChatCarregarLista();
  if (!d.open) d.showModal();
}

// Aberto: lista e conversa a cada 5 s. Fechado: só o número do botão, a cada 15 s, com a aba VIP à vista.
setInterval(() => {
  if (document.hidden) return;
  // Só com a aba VIP à vista e a janela das mensagens aberta; fora disso não há o que atualizar.
  if (vipChat.aberto) {
    if (estado.pagina !== 'vip' || !document.getElementById('vip-mensagens')?.open) return;
    if (vipChat.sel) vipChatCarregarConversa();
    else vipChatCarregarLista();
  } else if (estado.pagina === 'vip' && Date.now() - vipChat.ultimaLeitura >= 15000) {
    vipChatCarregarLista();
  }
}, 5000);
