// VIP: grupos pagos do Telegram (Ajustes › Telegram) e envio de Entregáveis para um tópico.
// Usa as funções da tela (el, botao, comBotao, postar, ler, folha...) só na hora de rodar.
// estado.vip = { modelos: { <modeloId>: bot da modelo } } (resposta de /api/vip); estado.vipDestino = { chave, destino } da pasta aberta em Entregáveis.

let vipLido = false;

function vipLer() {
  if (vipLido) return;
  vipLido = true;
  ler('/api/vip').then((v) => { estado.vip = v; }).catch((e) => { console.warn('VIP:', e.message); estado.vip = null; }).finally(() => desenhar());
}

// Guarda a resposta do servidor e pede a tela de Entregáveis de novo (pasta, faixa e botão podem ter mudado).
function vipAtualizado(v) {
  // v = o bot de uma modelo (leva modeloId): troca só ele e guarda o resto.
  estado.vip = { ...estado.vip, modelos: { ...estado.vip?.modelos, [v.modeloId]: v } };
  estado.vipDestino = null;
  estado.entregaveis = semEntregaveis();
}

// Esta pasta é um tópico? Pede uma vez por chave (modelo + pasta). Devolve o destino ou null.
function vipDestinoDaPasta(chave, modeloId, caminho) {
  vipLer();
  if (!estado.vip?.modelos?.[modeloId]?.configurado || caminho.split('/').length !== 2) return null;
  if (estado.vipDestino?.chave !== chave) {
    estado.vipDestino = { chave, destino: null };
    ler('/api/vip/destino?' + new URLSearchParams({ modeloId, pasta: caminho }))
      .then((d) => { if (estado.vipDestino?.chave === chave) estado.vipDestino = { chave, destino: d }; })
      .catch((e) => console.warn('VIP destino:', e.message))
      .finally(() => { if (estado.vipDestino?.chave === chave && estado.pagina === 'ajustes' && estado.abaAjustes === 'entregaveis') desenhar(); });
  }
  return estado.vipDestino.destino;
}

// Onde esta pasta está no Telegram, só com o que a aba VIP já leu (nada de pedir ao servidor).
// 1 nível = o grupo (conteúdo); 2 níveis = um tópico do grupo. Devolve { grupos, topico, destinos: [{ g, t }] } ou null (sem grupo / VIP desligado).
function vipLugarDaPasta(modeloId, caminho) {
  const bot = estado.vip?.modelos?.[modeloId];
  const partes = caminho ? caminho.split('/') : [];
  if (!bot?.configurado || partes.length < 1 || partes.length > 2) return null;
  const grupos = (bot.grupos ?? []).filter((g) => g.pasta && vipMesmaPasta(g.pasta, partes[0]));
  if (!grupos.length) return null;
  if (partes.length === 1) return { grupos, topico: null, destinos: grupos.map((g) => ({ g, t: null })) };
  const destinos = grupos.map((g) => ({ g, t: (g.topicos ?? []).find((x) => x.pasta && vipMesmaPasta(x.pasta, partes[1])) })).filter((d) => d.t);
  return destinos.length ? { grupos: destinos.map((d) => d.g), topico: destinos[0].t, destinos } : null;
}

// Este arquivo (ou a marca dele: { postado, envios }) já está no grupo? Tem envio para o destino da pasta, ou foi marcado como postado.
const vipNoGrupo = (lugar, marca) => !!marca.postado || (marca.envios ?? []).some((e) => lugar.destinos.some((d) =>
  String(e.chat) === String(d.g.id) && (!d.t || String(e.topico ?? '') === String(d.t.id))));

// "Grupo: VIP BR", "Grupo: VIP BR › Fotinhas" ou, com mais de um grupo na mesma pasta, "Grupos: VIP BR, VIP Gringo › Fotinhas".
const vipTextoDoLugar = (lugar) => `${lugar.grupos.length > 1 ? 'Grupos' : 'Grupo'}: ${lugar.grupos.map((g) => g.titulo).join(', ')}${lugar.topico ? ` › ${lugar.topico.nome}` : ''}`;

// Ao guardar arquivos numa pasta de tópico: uma frase com o que NÃO vai poder ser enviado ao grupo (não é foto nem vídeo, ou foto com
// mais de 10 MB: o Telegram não aceita por bot). Vídeo grande não entra aqui: é comprimido no envio. '' = tudo certo ou a pasta não é de tópico.
// itens = [{ nome, tamanho }] (tamanho em bytes).
const VIP_FOTO_MAXIMA = 10 * 1024 * 1024;
function vipAvisoDoGuardado(modeloId, caminho, itens) {
  if (!vipLugarDaPasta(modeloId, caminho)?.topico) return '';
  const frases = [];
  for (const { nome, tamanho } of itens) {
    if (!DESTINOS_APP.ehFoto(nome) && !DESTINOS_APP.ehVideo(nome)) frases.push(`${nome}: não é foto nem vídeo, não vai para o grupo.`);
    else if (DESTINOS_APP.ehFoto(nome) && tamanho > VIP_FOTO_MAXIMA) frases.push(`${nome}: foto com mais de 10 MB, o Telegram não aceita por bot.`);
  }
  if (!frases.length) return '';
  return frases.length <= 2 ? frases.join(' ') : `${frases.slice(0, 2).join(' ')} E mais ${frases.length - 2}.`;
}

// Leva à aba VIP já no grupo (e no tópico, se a pasta for de tópico). O "Voltar ao VIP" some: já se está lá.
function vipAbrirDaPasta(modeloId, lugar) {
  const g = lugar.grupos[0];
  estado.vipVoltar = null;
  Object.assign(vipTela, { modeloId, grupoId: g.id, pasta: g.pasta, topico: null, semPastaId: null, configurando: false, conversa: null });
  irPara('vip');
  if (lugar.topico) vipAbrirTopico(g.pasta, lugar.topico.nome);
}

const vipDataCurta =(iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

// ---------- Folha de envio ----------
// arquivos: fotos/vídeos que aparecem; marcados: nomes já marcados (na ordem).
// destino = { pasta, topico, destinos: [{ grupo, topico }], botoes: { br, gringo } } (a resposta de /api/vip/destino). O mesmo
// texto e botão vão para todos os grupos da pasta; texto por região (BR/Gringo) é na aba VIP.
function folhaEnvioVip({ modeloId, pasta, destino, arquivos, marcados = [], aoEnviado }) {
  const ordem = [...marcados];
  // Já foi: o arquivo foi para todos os grupos da pasta.
  const jaFoi = (f) => destino.destinos.every((d) => (f.envios ?? []).some((e) => String(e.chat) === String(d.grupo.id) && String(e.topico ?? '') === String(d.topico.id)));
  const botaoDestino = destino.botoes?.br?.[0] ?? null;
  const botoes = new Map();
  const enviar = botao('Enviar', 'azul', () => {});
  const redesenhar = () => {
    for (const [nome, b] of botoes) {
      const k = ordem.indexOf(nome);
      b.setAttribute('aria-pressed', k >= 0);
      b.querySelector('.numero')?.remove();
      if (k >= 0) b.append(el('span', { className: 'numero', textContent: String(k + 1) }));
    }
    enviar.lastChild.textContent = `Enviar (${ordem.length})`;
    enviar.disabled = !ordem.length;
  };
  const grade = el('div', { className: `vip-grade${arquivos.length === 1 ? ' unico' : ''}` }, ...arquivos.map((f) => {
    const b = el('button', { type: 'button', className: 'vip-mini', title: f.nome },
      miniaturaEntregavel(modeloId, `${pasta}/${f.nome}`, f),
      jaFoi(f) ? el('span', { className: 'etiqueta feito vip-selo', textContent: 'Enviado' }) : null);
    b.onclick = () => {
      const k = ordem.indexOf(f.nome);
      if (k >= 0) ordem.splice(k, 1); else ordem.push(f.nome);
      redesenhar();
    };
    botoes.set(f.nome, b);
    return b;
  }));
  const todos = arquivos.length > 1 ? el('div', { className: 'linha-form gap-2' },
    botao('Marcar todos', 'pequeno', () => { ordem.length = 0; ordem.push(...arquivos.map((f) => f.nome)); redesenhar(); }),
    botao('Desmarcar', 'pequeno neutro', () => { ordem.length = 0; redesenhar(); })) : null;

  const legenda = el('textarea', { className: 'campo minh-80', placeholder: 'Opcional' });
  legenda.dataset.livre = '1';
  const botaoSalvo = botaoDestino && !botaoDestino.padrao;
  const chave = el('input', { type: 'checkbox', checked: !!botaoSalvo });
  const texto = el('input', { className: 'campo', value: botaoDestino?.texto ?? '', maxLength: 64, placeholder: 'Ex.: Quero 🔥' });
  const link = el('input', { className: 'campo', value: botaoDestino?.link ?? '', placeholder: 'https://…' });
  texto.dataset.livre = '1';
  link.dataset.livre = '1';
  const camposBotao = el('div', { className: 'pilha gap-3' }, campo('Texto do botão', texto), campo('Link', link));
  camposBotao.style.display = chave.checked ? '' : 'none';
  chave.onchange = () => { camposBotao.style.display = chave.checked ? '' : 'none'; };

  enviar.onclick = () => comBotao(enviar, async () => {
    const corpo = (forcar) => ({
      modeloId, pasta, arquivos: [...ordem], legenda: vipHtmlEscapar(legenda.value),
      botao: chave.checked ? { texto: texto.value.trim(), link: link.value.trim() } : null, forcar,
    });
    let resposta;
    try {
      resposta = await postar('/api/vip/enviar', corpo(false));
    } catch (e) {
      const nomes = e.status === 409 ? e.dados?.jaEnviados : null;
      if (!nomes?.length) throw e;
      const linhas = (e.dados?.jaEnviadosGrupos ?? []).map((x) => `${x.nome} → ${x.grupos.join(', ')}`);
      if (!confirm(`Já foi enviado:\n${(linhas.length ? linhas : nomes).join('\n')}\n\nMandar de novo?`)) return;
      resposta = await postar('/api/vip/enviar', corpo(true));
    }
    const falhas = (resposta.porGrupo ?? []).filter((r) => !r.ok);
    if (falhas.length) avisarErro(`Não chegou em: ${falhas.map((r) => `${r.grupo.nome ?? r.grupo.titulo} (${r.erro})`).join('; ')}.`);
    else avisar(`Enviado no tópico ${destino.topico} (${plural(destino.destinos.length, 'grupo', 'grupos')}).`);
    $('formulario').close();
    estado.vipDestino = null;
    aoEnviado?.();
  });

  folha(`Enviar no tópico ${destino.topico}`, [
    el('div', { className: 'suave pequeno-texto', textContent: `${destino.destinos.map((d) => d.grupo.nome ?? d.grupo.titulo).join(', ')} › ${destino.topico}. O texto vai para todos os grupos. Toque nas mídias na ordem de saída.` }),
    todos, grade,
    campo('Legenda', legenda),
    el('label', { className: 'linha-form gap-2' }, chave, el('span', { textContent: 'Botão de compra' })),
    camposBotao,
    el('div', { className: 'suave pequeno-texto', textContent: 'O texto e o botão vão na última mídia.' }),
  ], [el('span', { className: 'espaco' }), botao('Cancelar', 'neutro', () => $('formulario').close()), enviar]);
  redesenhar();
}

// Mover do PC (sai de lá): abre a janela do Windows para escolher arquivos e MOVE para a pasta de Entregáveis (o original sai de onde
// estava; fica só aqui). Devolve os nomes novos (vazio se cancelou). Sem o app de desktop o servidor responde 501 com a explicação.
async function vipTrazerDoPc(modeloId, caminho) {
  const { arquivos } = await postar('/api/escolher-arquivos', {});
  if (!arquivos?.length) return [];
  const r = await postar('/api/entregaveis/mover-do-pc', { modeloId, caminho, arquivos });
  estado.entregaveis = semEntregaveis();
  avisar(`${plural(r.nomes.length, 'arquivo movido', 'arquivos movidos')}. Ficam guardados aqui.`);
  if (r.falhas?.length) avisarErro(r.falhas.map((f) => `${f.arquivo}: ${f.erro}`).join(' · '));
  // Pasta de tópico: avisa o que não vai poder ser enviado ao grupo (os tamanhos vêm da lista da pasta, já com os arquivos novos).
  if (vipLugarDaPasta(modeloId, caminho)?.topico) {
    try {
      const { arquivos: guardados } = await ler(urlPastaEntregavel(modeloId, caminho));
      const aviso = vipAvisoDoGuardado(modeloId, caminho, guardados.filter((a) => r.nomes.includes(a.nome)).map((a) => ({ nome: a.nome, tamanho: a.tamanho })));
      if (aviso) avisarErro(aviso);
    } catch (e) {
      console.warn('VIP aviso do guardado:', e.message);
    }
  }
  return r.nomes;
}

// Passo de colar o token do bot da modelo (aba VIP e Ajustes). Um bot por modelo: nome e foto dela.
function vipPassoToken(modeloId) {
  const m = estado.modelos.find((x) => x.id === modeloId);
  const token = el('input', { className: 'campo base-260', type: 'password', placeholder: 'Cole aqui o token do @BotFather', autocomplete: 'off' });
  token.dataset.livre = '1';
  const ligar = botao('Ligar bot', 'azul', () => comBotao(ligar, async () => {
    vipAtualizado(await postar('/api/vip/token', { modeloId, token: token.value }));
    avisar(`Bot @${estado.vip.modelos[modeloId].bot} ligado.`);
    desenhar();
  }), { icone: 'telegram' });
  return el('div', { className: 'cartao pilha gap-3' },
    el('div', { className: 'linha-form gap-3' }, m ? avatar(m, 30) : null, el('h3', { className: 'm-0', textContent: `Bot da ${m?.nome ?? 'modelo'}` })),
    el('div', { className: 'suave pequeno-texto', textContent: 'Cada modelo tem o próprio bot.' }),
    el('ol', { className: 'previa-avisos pequeno-texto' },
      el('li', { textContent: `No Telegram, abra o @BotFather e mande /newbot.` }),
      el('li', { textContent: `Dê o nome e a foto ${m ? `da ${m.nome}` : 'dela'} ao bot.` }),
      el('li', { textContent: 'Cole aqui o token do @BotFather. Fica só neste PC.' })),
    el('div', { className: 'linha-form gap-2' }, token, ligar));
}

// ---------- Ajustes › Telegram ----------
// Uma linha por modelo: o bot dela, quantos grupos, abrir na aba VIP e desligar.
function ajustesVip() {
  let carregando = false;
  if (!vipLido) { carregando = true; vipLer(); }
  const v = estado.vip;
  const titulo = el('h3', { className: 'm-0 flex alinha-centro gap-2' }, icone('coroa', 18), 'VIP (grupos pagos)');
  if (!v) {
    return el('div', { className: 'cartao pilha gap-3' }, titulo, carregando || estado.vip === undefined
      ? el('div', { className: 'suave', textContent: 'Carregando…' })
      : el('div', { className: 'linha-form gap-2' },
        el('span', { className: 'suave', textContent: 'Não consegui ler os bots do VIP.' }),
        botao('Tentar de novo', 'pequeno neutro', () => { vipLido = false; desenhar(); })));
  }
  const linhas = estado.modelos.map((m) => {
    const b = v.modelos?.[m.id];
    const ligado = !!b?.configurado;
    const abrir = botao('Abrir na aba VIP', 'pequeno', () => {
      vipTela.modeloId = m.id;
      Object.assign(vipTela, { grupoId: null, pasta: null, topico: null, semPastaId: null, configurando: false, conversa: null });
      irPara('vip');
    });
    const desligar = ligado ? botao('Desligar', 'pequeno neutro', (ev) => comBotao(ev.currentTarget, async () => {
      if (!confirm(`Desligar o bot da ${m.nome}? O token sai deste PC.`)) return;
      vipAtualizado(await postar('/api/vip/desligar', { modeloId: m.id }));
      desenhar();
    })) : null;
    return el('div', { className: 'linha-form gap-3' },
      avatar(m, 30),
      el('strong', { textContent: m.nome }),
      el('span', { className: ligado ? 'etiqueta feito' : 'suave pequeno-texto', textContent: ligado ? `@${b.bot}` : 'Sem bot' }),
      el('span', { className: 'suave pequeno-texto', textContent: plural(b?.grupos?.length ?? 0, 'grupo', 'grupos') }),
      el('span', { className: 'cresce' }), abrir, desligar);
  });
  return el('div', { className: 'cartao pilha gap-3' }, titulo,
    el('div', { className: 'suave pequeno-texto', textContent: 'Um bot por modelo. Cole o token na aba VIP.' }),
    ...(linhas.length ? linhas : [el('div', { className: 'suave', textContent: 'Cadastre uma modelo primeiro (Ajustes › Modelos).' })]));
}
