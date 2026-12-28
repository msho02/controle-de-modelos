/// Aba VIP: o jeito mais simples de criar tópicos e mandar as mídias das pastas para os grupos pagos do Telegram.
// Duas colunas, como o Telegram Desktop: à esquerda os grupos (ou, dentro de um grupo, os tópicos); à direita o conteúdo (mídias + barra de envio,
// a oferta, ou "clonar grupo" num grupo novo). Abaixo de 900 px vira uma coluna por vez, com seta de voltar.
// Usa as funções da tela (el, botao, comBotao, postar, ler, folha, pedirNome...) e as de vip.js só na hora de rodar.
// Regra: a pasta do app é o "conteúdo" (VIP, PREMIUM). Vários grupos da mesma modelo (BR e Gringo) usam o mesmo conteúdo e são os destinos.
// Dentro dele, cada pasta de tópico é um tópico em todos os grupos. Regra: o bot só exclui um tópico quando o usuário pede e confirma
// (só naquele grupo); nunca apaga mensagem solta; só renomeia grupo ou tópico quando o usuário pede.
// Nomes de grupo e de tópico aparecem como estão no Telegram (letras especiais); só o nome do conteúdo é em letra normal.
// O botão Mensagens (vip-chat.js) abre o popup com as conversas de quem escreve no privado dos bots.

const vipTextosVazios = () => ({ br: { legenda: '', botoes: [] }, gringo: { legenda: '', botoes: [] } });

const vipTela = {
  // grupoId = o grupo aberto (nível 2); pasta = o conteúdo dele (VIP, VIP PREMIUM); topico = a pasta do tópico aberto (nível 3).
  modeloId: null, grupoId: null, pasta: null, topico: null, semPastaId: null, configurando: false,
  procurou: {}, procurando: false, erro: '',
  // resumo['<modelo>|<pasta>'] = a visão do conteúdo (tópicos por grupo, o que falta em cada grupo). icones[modeloId] = lista de ícones.
  resumo: {}, icones: {}, conversa: null, destino: null,
  // textos[regiao].legenda = o texto do post em HTML do Telegram; textos[regiao].botoes = os botões ({ texto, link, cor }, de 1 a 3).
  marcados: [], regiao: 'br', textos: vipTextosVazios(), botaoPadrao: { br: null, gringo: null }, gruposMarcados: null, botaoPronto: false,
  rolar: false, vistoEm: 0, ui: null, previaAberta: false, zerarCorpo: false, texto: '', album: false, tambemOutros: false, caixaUi: null, guardadasUi: null,
  // Oferta: "Link diferente por grupo" ligado e o link de cada grupo ({ link, linkId? } por id do grupo).
  linkDiferente: false, linksGrupo: {},
};

(() => {
  const css = `
  .vip-tela { display:flex; flex-direction:column; gap:12px; width:100%; max-width:720px; margin:0 auto; padding-bottom:140px; }
  .vip-tela > * { min-width:0; }
  .vip-cabeca { display:flex; align-items:center; flex-wrap:wrap; gap:8px 10px; padding:2px 2px 10px; }
  .vip-cabeca .vip-texto { flex:1 1 140px; }
  .vip-titulo { margin:0; font-size:var(--t-xl); font-weight:700; line-height:1.2; overflow-wrap:anywhere; }
  .vip-titulo.grande { font-size:var(--t-xxl); }
  .vip-acoes { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-left:auto; }
  .vip-linha { display:flex; align-items:center; gap:12px; width:100%; padding:12px 6px; color:inherit; text-align:left; background:none; border:0; border-bottom:1px solid var(--linha); border-radius:12px; cursor:pointer; }
  .vip-linha:last-child { border-bottom:0; }
  .vip-linha:hover { background:var(--cartao2); }
  .vip-linha.sem-pasta { cursor:default; opacity:.85; }
  .vip-icone { flex:none; display:grid; place-items:center; width:46px; height:46px; border-radius:50%; color:var(--branco); font:700 var(--t-xl)/1 var(--fonte-titulo, inherit); }
  .vip-icone.emoji { background:var(--cartao2); font-size:var(--t-xl); }
  .vip-texto { min-width:0; display:flex; flex-direction:column; gap:2px; }
  .vip-texto strong { font-size:var(--t-l); overflow-wrap:anywhere; }
  .vip-sub { color:var(--texto2); font-size:var(--t-m); overflow-wrap:anywhere; }
  .vip-linha > .vip-texto { flex:1; }
  .vip-secao { padding:14px 6px 4px; color:var(--texto2); font-size:var(--t-xs); font-weight:600; text-transform:uppercase; letter-spacing:.04em; }
  .vip-falta { flex:none; display:flex; flex-direction:column; align-items:flex-end; gap:4px; }
  .vip-texto strong.vip-duas-linhas { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; line-height:1.25; }
  .vip-estado { flex:none; font-size:var(--t-s); color:var(--texto2); white-space:nowrap; }
  .vip-estado.falta { color:var(--azul); font-weight:600; }
  .vip-secao.normal { text-transform:none; letter-spacing:0; font-size:var(--t-s); }
  .vip-icones { display:grid; grid-template-columns:repeat(auto-fill,minmax(40px,1fr)); gap:4px; max-height:176px; overflow-y:auto; padding:2px; }
  .vip-ic { height:40px; padding:0; font-size:var(--t-xl); line-height:1; color:inherit; background:var(--cartao2); border:1px solid var(--linha); border-radius:10px; cursor:pointer; }
  .vip-ic.sem { grid-column:1 / -1; height:34px; font-size:var(--t-m); }
  .vip-ic[aria-pressed="true"] { outline:2px solid var(--azul); }
  .vip-bot { color:var(--texto3); font-size:var(--t-s); padding:0 2px 6px; }
  .vip-cfg { display:flex; flex-direction:column; gap:8px; padding:10px 0; border-bottom:1px solid var(--linha); }
  .vip-cfg:last-child { border-bottom:0; }
  .vip-cfg-campos { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .vip-cfg-campos .campo { flex:1 1 140px; min-width:0; }
  .vip-destinos { display:flex; flex-direction:column; gap:4px; }
  .vip-destino { display:flex; align-items:center; gap:8px; padding:4px 2px; cursor:pointer; }
  .vip-destino span { overflow-wrap:anywhere; }
  .vip-aviso { padding:8px 12px; border-radius:12px; background:var(--cartao2); color:var(--texto2); font-size:var(--t-s); }
  .vip-pasta-grade { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; }
  @media (min-width:600px) { .vip-pasta-grade { grid-template-columns:repeat(4,minmax(0,1fr)); } }
  .vip-cel { position:relative; min-width:0; }
  .vip-cel .vip-mini { width:100%; }
  .vip-cel .vip-ver { position:absolute; top:6px; right:6px; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:50%; background:var(--veu); color:var(--branco); cursor:pointer; }
  .vip-cel .vip-play { position:absolute; bottom:6px; left:6px; padding:1px 7px; border-radius:999px; background:var(--veu); color:var(--branco); font-size:var(--t-xxs); pointer-events:none; }
  .vip-vazio { padding:36px 12px; text-align:center; color:var(--texto2); }
  .vip-grade-caixa { border-radius:16px; }
  .vip-bolha { padding:5px; border-radius:18px 18px 4px 18px; background:var(--azul-medio); }
  .vip-bolha-grade { display:grid; gap:3px; overflow:hidden; border-radius:14px; }
  .vip-bolha-grade.cols-1 { grid-template-columns:1fr; }
  .vip-bolha-grade.cols-2 { grid-template-columns:repeat(2,1fr); }
  .vip-bolha-grade.cols-3 { grid-template-columns:repeat(3,1fr); }
  .vip-bolha-grade button { position:relative; padding:0; aspect-ratio:1; border:0; background:var(--cartao2); cursor:pointer; display:grid; place-items:center; overflow:hidden; }
  .vip-bolha-grade.um button { aspect-ratio:4/5; }
  .vip-bolha-grade img { width:100%; height:100%; object-fit:cover; display:block; }
  .vip-bolha-texto { padding:6px 8px 0; white-space:pre-wrap; overflow-wrap:anywhere; }
  .vip-bolha-hora { padding:2px 8px 2px; text-align:right; font-size:var(--t-xxs); color:var(--texto2); }
  .vip-envio { display:flex; flex-direction:column; gap:10px; }
  .vip-dica { padding:10px 4px; text-align:center; color:var(--texto2); font-size:var(--t-m); }
  .vip-cartao-envio { display:flex; flex-direction:column; gap:12px; padding:12px; background:var(--cartao); border:1px solid var(--borda-vidro); border-radius:20px; }
  .vip-barra { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .vip-barra .espaco { flex:1; }
  .vip-envio [hidden] { display:none !important; }
  .vip-previa-caixa { display:flex; flex-direction:column; gap:6px; }
  /* Duas colunas, como o Telegram Desktop */
  #conteudo:has(.vip-duas) { padding:4px 16px 0; }
  .cabecalho:has(+ #conteudo .vip-duas) { padding-top:12px; padding-bottom:0; }
  .cabecalho:has(+ #conteudo .vip-duas) h1 { font-size:var(--t-xl); }
  .cabecalho:has(+ #conteudo .vip-duas) p { display:none; }
  .vip-duas { display:grid; grid-template-columns:clamp(300px,30vw,400px) minmax(0,1fr); height:var(--vip-h, calc(100vh - 230px)); overflow:hidden; background:var(--cartao); border:1px solid var(--linha); border-radius:16px; }
  .vip-duas.uma { grid-template-columns:minmax(0,1fr); }
  .vip-esq, .vip-dir { display:flex; flex-direction:column; min-width:0; min-height:0; }
  .vip-esq { border-right:1px solid var(--linha); }
  .vip-duas.uma .vip-esq { border-right:0; }
  .vip-rola { flex:1 1 auto; min-height:0; overflow-y:auto; overscroll-behavior:contain; }
  .vip-topo-esq { flex:none; display:flex; flex-direction:column; gap:8px; padding:10px 12px; border-bottom:1px solid var(--linha); }
  .vip-topo-esq.linha { flex-direction:row; flex-wrap:wrap; align-items:center; gap:8px 10px; }
  .vip-topo-esq.linha > .vip-texto, .vip-dir-cab > .vip-texto { flex:1 1 140px; }
  .vip-topo-esq .chips { margin:0 !important; }
  .vip-item { display:flex; align-items:center; gap:12px; width:100%; padding:9px 12px; color:inherit; text-align:left; background:none; border:0; cursor:pointer; }
  .vip-item:hover { background:var(--cartao2); }
  .vip-item.ativo { background:var(--azul-suave); }
  .vip-item.sem-pasta { cursor:default; opacity:.9; }
  .vip-item.sem-admin { cursor:default; opacity:.55; }
  .vip-item.sem-admin .vip-aviso-admin { color:var(--laranja); font-size:var(--t-s); }
  .vip-item .vip-icone { width:46px; height:46px; font-size:var(--t-xl); }
  .vip-item-meio { flex:1; min-width:0; display:flex; flex-direction:column; gap:3px; }
  .vip-item-linha { display:flex; align-items:center; gap:6px; min-width:0; }
  .vip-item-linha strong { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:var(--t-m); font-weight:600; }
  .vip-data { flex:none; font-size:var(--t-xs); color:var(--texto2); }
  .vip-previa-txt { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:var(--t-s); color:var(--texto2); }
  .vip-contador-azul { flex:none; min-width:20px; padding:0 6px; line-height:20px; text-align:center; border-radius:999px; background:var(--azul); color:var(--branco); font-size:var(--t-xs); font-weight:700; }
  .vip-ok { flex:none; font-size:var(--t-m); color:var(--texto3); }
  .vip-titulo-lista { flex:1; min-width:0; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; white-space:normal !important; font-size:var(--t-m); font-weight:600; line-height:1.25; }
  .vip-categoria { flex:none; width:100%; max-width:200px; padding:1px 8px; font-family:inherit; font-size:var(--t-xxs); font-weight:600; line-height:18px; letter-spacing:.04em; text-transform:uppercase; color:var(--texto2); background:var(--cartao2); border:1px solid transparent; border-radius:6px; outline:none; }
  .vip-categoria::placeholder { text-transform:none; letter-spacing:0; font-weight:400; color:var(--texto3); }
  .vip-categoria:hover { border-color:var(--linha-forte); }
  .vip-categoria:focus { border-color:var(--azul); color:var(--texto); }
  .vip-categoria-txt { flex:none; font-size:var(--t-xxs); font-weight:600; letter-spacing:.04em; color:var(--texto2); }
  .vip-dir-cab { flex:none; display:flex; align-items:center; flex-wrap:wrap; gap:8px 10px; padding:10px 14px; border-bottom:1px solid var(--linha); }
  .vip-dir-cab .vip-acoes { margin-left:auto; }
  .vip-item-linha.vip-quebra { flex-wrap:wrap; gap:4px 8px; }
  .vip-sub-txt { flex:1 1 150px; min-width:0; font-size:var(--t-s); color:var(--texto2); overflow-wrap:anywhere; }
  .vip-regiao { flex:none; padding:0 7px; line-height:18px; font:inherit; font-size:var(--t-xxs); font-weight:700; letter-spacing:.04em; text-transform:uppercase; color:var(--azul); background:var(--azul-suave); border:1px solid transparent; border-radius:6px; cursor:pointer; }
  .vip-regiao:hover { border-color:var(--azul); }
  .vip-item-meio .btn { align-self:flex-start; }
  .vip-perigo strong { color:var(--vermelho); }
  .vip-dir-cab .vip-icone { width:38px; height:38px; font-size:var(--t-m); }
  .vip-faixa { flex:none; display:flex; align-items:center; gap:10px; padding:6px 14px; font-size:var(--t-s); background:var(--cartao2); border-bottom:1px solid var(--linha); }
  .vip-faixa.erro { color:var(--laranja); }
  .vip-faixa .txt { flex:1; min-width:0; overflow-wrap:anywhere; }
  .vip-passo { font-size:var(--t-m); font-weight:700; }
  .vip-hist { display:flex; flex-direction:column; gap:10px; align-items:flex-start; }
  .vip-hist .vip-bolha { max-width:min(440px,100%); }
  .vip-hist .vip-bolha-grade { width:min(200px,100%); }
  .vip-bolha-btns { display:flex; flex-direction:column; gap:3px; padding:6px 3px 0; }
  .vip-enquete { max-width:min(380px,100%); display:flex; flex-direction:column; gap:6px; padding:10px 12px; background:var(--cartao2); border:1px solid var(--linha); border-radius:16px; }
  .vip-enquete-op { padding:6px 10px; font-size:var(--t-m); border:1px solid var(--linha-forte); border-radius:10px; }
  .vip-guardadas { display:flex; flex-direction:column; gap:6px; padding:8px 14px; border-bottom:1px solid var(--linha); }
  .vip-guardadas-fila { display:flex; gap:6px; overflow-x:auto; padding:2px 0 4px; }
  .vip-guardadas-fila .vip-cel { flex:none; width:46px; }
  .vip-caixa { display:flex; flex-direction:column; gap:6px; padding:10px 14px; }
  .vip-caixa-linha { display:flex; align-items:flex-end; gap:8px; }
  .vip-campo-texto { flex:1; min-width:0; min-height:38px; max-height:140px; padding:8px 14px; resize:none; font:inherit; color:var(--texto); background:var(--cartao2); border:1px solid transparent; border-radius:19px; outline:none; }
  .vip-campo-texto:focus { border-color:var(--azul); }
  .vip-anexos { display:flex; flex-wrap:wrap; gap:8px; }
  .vip-anexo { position:relative; width:46px; }
  .vip-caixa [hidden], .vip-guardadas [hidden] { display:none !important; }
  .vip-caixa .vip-destino { padding:0; font-size:var(--t-xs); color:var(--texto2); }
  .vip-guardadas, .vip-caixa { padding-top:6px; padding-bottom:6px; }
  .vip-anexo .vip-mini { width:100%; cursor:default; }
  .vip-anexo .x { position:absolute; top:-6px; right:-6px; width:22px; height:22px; padding:0; }
  .vip-escolher { grid-template-columns:repeat(auto-fill,minmax(70px,1fr)) !important; max-height:200px; overflow-y:auto; }
  .vip-passos > div { padding:3px 0; }
  .vip-corpo { display:flex; flex-direction:column; gap:16px; padding:14px; }
  .vip-duas:not(.uma) .vip-pasta-grade { grid-template-columns:repeat(auto-fill,minmax(130px,1fr)); }
  .vip-cel.apagada .vip-mini { opacity:.5; }
  .vip-fixa { flex:none; max-height:calc(var(--vip-h, 70vh) * .55); overflow-y:auto; border-top:1px solid var(--linha); background:var(--cartao); }
  .vip-fixa .vip-cartao-envio { border:0; border-radius:0; background:transparent; padding:10px 14px; gap:8px; }
  .vip-fixa .vip-destinos { flex-direction:row; flex-wrap:wrap; gap:0 16px; }
  .vip-fixa .vip-editor { min-height:48px; max-height:110px; }
  .vip-fixa .vip-dica { padding:12px 14px; }
  .vip-copiar { display:flex; flex-direction:column; gap:10px; padding:14px; }
  .vip-copiar-titulo { font-size:var(--t-m); }
  .vip-origens { display:flex; flex-direction:column; gap:6px; }
  .vip-origem { border:1px solid var(--linha); border-radius:14px; background:var(--cartao2); }
  .vip-origem:hover { background:var(--cartao3); }
  .vip-origem.escolhida { border-color:var(--azul); }
  .vip-duas .vip-vazio { flex:1; display:grid; place-items:center; align-content:center; }
  .vip-corpo .vip-vazio { flex:none; }
  `;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
})();

// Sair da aba zera o que foi buscado: ao voltar, procura e lê tudo de novo ("uma vez por abertura").
setInterval(() => {
  if (estado.pagina === 'vip') return;
  if (vipTela.vistoEm) {
    vipTela.vistoEm = 0;
    vipTela.procurou = {};
    vipTela.resumo = {};
    vipTela.conversa = null;
  }
}, 1500);

const vipCores = ['var(--azul)', 'var(--roxo)', 'var(--rosa)', 'var(--laranja)', 'var(--verde)', 'var(--ciano)', 'var(--texto3)', 'var(--azul-forte)'];
const vipCorDe = (texto) => vipCores[[...String(texto)].reduce((s, c) => s + c.codePointAt(0), 0) % vipCores.length];
const vipEmoji = (nome) => String(nome ?? '').match(/\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*/u)?.[0] ?? '';
const vipInicial = (nome) => ([...String(nome ?? '').replace(/[\p{Extended_Pictographic}️‍]/gu, '').trim()][0] ?? '?').toUpperCase();
const vipDataHora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const vipNaTela = () => estado.pagina === 'vip';
const vipMesmaPasta = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const vipChaveResumo = (modeloId, pasta) => `${modeloId}|${String(pasta).toLowerCase()}`;
// Como o grupo aparece nas caixinhas de envio: a categoria dele (ex.: SEMANAL) ou, sem categoria, só o título.
const vipRotulo = (g) => g.plano || g.titulo;

function vipIcone(nome) {
  const e = vipEmoji(nome);
  return e ? el('span', { className: 'vip-icone emoji', textContent: e })
    : el('span', { className: 'vip-icone', style: `background:${vipCorDe(nome)}`, textContent: vipInicial(nome) });
}

// Volta para a lista de grupos da modelo (sem mexer em mais nada).
function vipVoltarAosGrupos() {
  Object.assign(vipTela, { grupoId: null, pasta: null, topico: null, semPastaId: null, configurando: false, conversa: null });
  desenhar();
}

// Abre um grupo: a tela dele lista os tópicos que ele tem. `pasta` fica com o nome do conteúdo (as mídias são do conteúdo).
function vipAbrirGrupo(g) {
  Object.assign(vipTela, { grupoId: g.id, pasta: g.pasta, topico: null, semPastaId: null, configurando: false, conversa: null });
  desenhar();
  window.scrollTo(0, 0);
}
function vipAbrirGrupoPorId(id) {
  const g = (estado.vip?.modelos?.[vipTela.modeloId]?.grupos ?? []).find((x) => String(x.id) === String(id));
  if (g?.pasta) vipAbrirGrupo(g);
  else vipVoltarAosGrupos();
}

// ---------- Busca de grupos ----------
async function vipProcurarGrupos(avisa, modeloId = vipTela.modeloId) {
  if (vipTela.procurando) return;
  vipTela.procurando = true;
  vipTela.erro = '';
  // Chamada de dentro do desenho da aba (avisa = false): não redesenha aqui, a tela já mostra "Procurando…".
  if (avisa && vipNaTela()) desenhar();
  try {
    const antes = new Set((estado.vip?.modelos?.[modeloId]?.grupos ?? []).map((g) => String(g.id)));
    vipAtualizado(await postar('/api/vip/procurar', { modeloId }));
    const grupos = estado.vip.modelos[modeloId].grupos;
    if (avisa) {
      const novos = grupos.filter((g) => !antes.has(String(g.id))).length;
      const semAdmin = grupos.filter((g) => g.admin === false).length;
      if (!grupos.length) avisar('Nenhum grupo ainda. Adicione o bot como administrador, mande qualquer mensagem no grupo e toque em Atualizar grupos.');
      else {
        const base = `${plural(grupos.length, 'grupo', 'grupos')}. ${novos ? `${plural(novos, 'novo', 'novos')}.` : 'Nenhum grupo novo.'}`;
        const texto = semAdmin ? `${base} ${semAdmin} sem o bot como administrador.` : base;
        if (semAdmin) avisarErro(texto);
        else avisar(texto);
      }
    }
  } catch (e) {
    if (avisa && /^Webhook ativo:/i.test(e.message) && window.confirm(
      'Este bot tem um webhook ativo. Desligá-lo interrompe o serviço que recebe as atualizações desse bot (inclusive a Nuvem ou outra integração). As atualizações pendentes ficam no Telegram. Quer desligar o webhook e procurar os grupos usando o app?'
    )) {
      try {
        const atualizado = await postar('/api/vip/webhook/desativar', { modeloId });
        vipAtualizado(atualizado);
        const total = atualizado.grupos?.length ?? 0;
        if (!total) avisar('Webhook desligado. Ainda não achei grupos; adicione o bot como administrador, mande uma mensagem no grupo e atualize de novo.');
        else avisar(`${plural(total, 'grupo', 'grupos')} reconhecidos com o webhook desligado.`);
        return;
      } catch (falha) {
        vipTela.erro = falha.message;
        avisarErro(`Não consegui trocar a escuta do bot: ${falha.message}`);
        return;
      }
    }
    vipTela.erro = e.message;
    if (avisa) avisarErro(`Não consegui atualizar os grupos: ${e.message}`);
  } finally {
    vipTela.procurando = false;
    if (vipNaTela()) desenhar();
  }
}

// Folha "Novo grupo": um toque abre o Telegram já com o bot como administrador; enquanto ela fica aberta,
// procura a cada 5 s e, quando chega um grupo novo, fecha e abre a pasta dele.
const VIP_ADMIN = 'startgroup=vip&admin=manage_topics+pin_messages';
function vipFolhaNovoGrupo() {
  // Fica com a modelo e o bot de quando a folha abriu, mesmo que a aba troque de modelo depois.
  const modeloId = vipTela.modeloId;
  const bot = estado.vip?.modelos?.[modeloId]?.bot;
  const conhecidos = new Set((estado.vip?.modelos?.[modeloId]?.grupos ?? []).map((g) => String(g.id)));
  const dialogo = $('formulario');
  const corpo = el('div', { className: 'pilha gap-3' },
    botao('Criar grupo no Telegram', 'azul grande', () => window.open(`tg://resolve?domain=${bot}&${VIP_ADMIN}`), { icone: 'telegram' }),
    el('div', { className: 'pequeno-texto texto-centro' },
      el('a', { href: `https://t.me/${bot}?${VIP_ADMIN}`, target: '_blank', rel: 'noopener', textContent: 'Não abriu? Abrir pelo navegador' })),
    el('ol', { className: 'previa-avisos pequeno-texto' },
      el('li', { textContent: 'No Telegram, toque em Criar grupo, dê o nome e confirme.' }),
      el('li', { textContent: 'No grupo: nome › Editar › ligue Tópicos.' }),
      el('li', { textContent: 'Volte aqui: o grupo aparece sozinho. Crie os tópicos em + Novo tópico.' })));
  folha('Novo grupo', [corpo], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => dialogo.close())]);
  // Um tique de cada vez (sem voltas sobrepostas); para ao fechar a folha ou se outra folha tomar o lugar.
  let ocupado = false;
  const parar = () => { clearInterval(relogio); dialogo.removeEventListener('close', parar); };
  const relogio = setInterval(async () => {
    if (!dialogo.open || !corpo.isConnected) return parar();
    if (ocupado || vipTela.procurando || !vipNaTela()) return;
    ocupado = true;
    try {
      await vipProcurarGrupos(false, modeloId);
      const novo = (estado.vip?.modelos?.[modeloId]?.grupos ?? []).find((g) => !conhecidos.has(String(g.id)) && g.admin !== false);
      if (novo && dialogo.open && corpo.isConnected) {
        parar();
        dialogo.close();
        avisar(`Grupo ${novo.titulo} chegou.`);
        if (vipTela.modeloId === modeloId) {
          if (novo.pasta) vipAbrirGrupo(novo);
          else { Object.assign(vipTela, { semPastaId: novo.id, grupoId: null, pasta: null, topico: null }); desenhar(); }
        }
      }
    } finally {
      ocupado = false;
    }
  }, 5000);
  dialogo.addEventListener('close', parar);
}

// ---------- Nível 1: pastas ----------
// Agrupa os grupos da modelo por pasta (VIP, PREMIUM…): { nome, grupos, membros, br, gringo }.
function vipPastasDe(bot) {
  const mapa = new Map();
  for (const g of bot.grupos ?? []) {
    if (!g.pasta) continue;
    const chave = g.pasta.toLowerCase();
    if (!mapa.has(chave)) mapa.set(chave, { nome: g.pasta, grupos: [], membros: 0, br: 0, gringo: 0 });
    const p = mapa.get(chave);
    p.grupos.push(g);
    p.membros += g.membros ?? 0;
    p[g.regiao === 'gringo' ? 'gringo' : 'br'] += 1;
  }
  return [...mapa.values()];
}

// Folha da estrutura da modelo: usar as pastas e os tópicos como padrão para modelos novas.
function vipFolhaPadrao(modeloId) {
  const m = estado.modelos.find((x) => x.id === modeloId);
  const padrao = estado.vip?.modelos?.[modeloId]?.padrao ?? {};
  const nomes = Object.keys(padrao);
  const usar = botao('Usar como estrutura padrão', 'azul', () => comBotao(usar, async () => {
    if (!confirm(`Usar a estrutura da ${m?.nome ?? 'modelo'} como padrão? O padrão que existia é trocado. Nada é apagado no Telegram.`)) return;
    vipAtualizado(await postar('/api/vip/padrao', { modeloId }));
    avisar('Estrutura padrão guardada.');
    $('formulario').close();
    desenhar();
  }));
  folha(`Estrutura padrão · ${m?.nome ?? ''}`, [
    el('div', { className: 'suave pequeno-texto', textContent: 'Guarda as pastas e tópicos de hoje para grupos novos.' }),
    nomes.length
      ? el('div', { className: 'pilha gap-1' }, el('strong', { textContent: 'Padrão de hoje' }),
        ...nomes.map((n) => el('div', { className: 'pequeno-texto', textContent: `${n}: ${padrao[n].join(', ') || '(sem tópicos)'}` })))
      : el('div', { className: 'suave pequeno-texto', textContent: 'Ainda não há padrão guardado.' }),
  ], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close()), usar]);
}

// ---------- Coluna da esquerda, estado A: os grupos da modelo (como a lista de conversas do Telegram) ----------
// Hoje mostra a hora; antes, dia/mês.
function vipDataLista(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
// Roda uma ação do menu mostrando o erro em vez de deixá-lo solto.
async function vipTentar(fn) {
  try { await fn(); } catch (e) { avisarErro(e.message); }
}

// A categoria do grupo (o campo "plano": SEMANAL, VITALÍCIO…) como um campo pequeno, editável na própria linha. Guardada como digitada
// e mostrada em maiúsculas. Enter ou sair do campo salva; Esc cancela. Clicar nele não abre o grupo.
function vipCampoCategoria(g) {
  let guardada = g.plano ?? '';
  const campo = el('input', { className: 'vip-categoria', maxLength: 30, placeholder: 'categoria…', value: guardada, title: 'Categoria do grupo (ex.: SEMANAL). Enter salva, Esc cancela.' });
  campo.dataset.livre = '1';
  campo.spellcheck = false;
  const salvar = async () => {
    const nova = campo.value.trim();
    if (nova === guardada.trim()) { campo.value = guardada; return; }
    guardada = nova;
    try {
      vipAtualizado(await postar('/api/vip/grupo/plano', { grupoId: g.id, plano: nova }));
      vipTela.resumo = {};
      desenhar();
    } catch (e) {
      avisarErro(e.message);
    }
  };
  campo.onclick = (ev) => ev.stopPropagation();
  campo.onkeydown = (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') campo.blur();
    else if (ev.key === 'Escape') { campo.value = guardada; campo.blur(); }
  };
  campo.onblur = salvar;
  return campo;
}
// A categoria só como texto (cabeçalho do grupo e botões de copiar).
const vipTextoCategoria = (g) => (g.plano ?? '').trim().toUpperCase();

// Folha "Região": BR ou Gringo (qual texto e qual botão o grupo recebe). Não fala com o Telegram.
function vipFolhaRegiao(g) {
  folha(`Região · ${g.titulo}`, [
    el('div', { className: 'suave pequeno-texto', textContent: 'A região define o texto e o botão do grupo.' }),
    segmentado([['br', 'BR'], ['gringo', 'Gringo']], g.regiao === 'gringo' ? 'gringo' : 'br', (regiao) => vipTentar(async () => {
      vipAtualizado(await postar('/api/vip/grupo', { grupoId: g.id, regiao }));
      vipTela.resumo = {};
      $('formulario').close();
      desenhar();
    })),
  ], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// Uma linha de grupo na lista da esquerda: círculo com a inicial, o título (até 2 linhas), a categoria (campo pequeno), BR/Gringo e
// membros e, à direita, "✓" (em dia) ou o número de mídias que faltam. Sem conteúdo ligado, a linha abre a escolha de conteúdo.
function vipLinhaGrupo(g, r) {
  const dele = r?.grupos?.find((x) => String(x.id) === String(g.id));
  const falta = dele?.semEnvio?.midias ?? 0;
  const andando = dele?.trabalho?.situacao === 'enviando';
  const partes = [g.membros != null ? plural(g.membros, 'membro', 'membros') : null, g.pasta ? null : 'grupo novo'].filter(Boolean);
  // Tocar em BR/Gringo abre a escolha de região (sem abrir o grupo).
  const regiao = el('button', { type: 'button', className: 'vip-regiao', textContent: g.regiao === 'gringo' ? 'Gringo' : 'BR', title: 'Mudar a região' });
  regiao.onclick = (ev) => { ev.stopPropagation(); vipFolhaRegiao(g); };
  regiao.onkeydown = (ev) => ev.stopPropagation();
  // Sem o resumo ainda (ou se ele não veio), não diz nada: melhor vazio do que "em dia" sem saber.
  const direita = !g.pasta || !dele ? null
    : falta || andando ? el('span', { className: 'vip-contador-azul', title: andando ? 'Enviando agora' : `Faltam ${plural(falta, 'mídia', 'mídias')} neste grupo`, textContent: falta ? String(falta) : '…' })
      : el('span', { className: 'vip-ok', title: 'Em dia' }, icone('check', 16, 2));
  const linha = el('div', { className: 'vip-item', role: 'button', tabIndex: 0 }, vipIcone(g.titulo),
    el('span', { className: 'vip-item-meio' },
      el('span', { className: 'vip-item-linha' }, el('strong', { className: 'vip-titulo-lista', title: g.titulo, textContent: g.titulo }), direita),
      vipCampoCategoria(g),
      el('span', { className: 'vip-item-linha' }, regiao, el('span', { className: 'vip-previa-txt', textContent: partes.join(' · ') }))));
  const abrir = () => {
    if (g.pasta) vipAbrirGrupo(g);
    else { Object.assign(vipTela, { semPastaId: g.id, grupoId: null, pasta: null, topico: null }); desenhar(); }
  };
  linha.onclick = abrir;
  linha.onkeydown = (ev) => { if (ev.key === 'Enter') abrir(); };
  return linha;
}

// Grupo em que o bot ainda não é administrador: aparece apagado, no fim, e não abre (tocar só repete o aviso).
function vipLinhaSemAdmin(g) {
  const frase = 'O bot ainda não é administrador deste grupo. Ponha como administrador (com Gerenciar tópicos) e toque em Atualizar grupos.';
  const linha = el('div', { className: 'vip-item sem-admin', role: 'button', tabIndex: 0, title: frase }, vipIcone(g.titulo),
    el('span', { className: 'vip-item-meio' },
      el('span', { className: 'vip-item-linha' }, el('strong', { className: 'vip-titulo-lista', title: g.titulo, textContent: g.titulo })),
      el('span', { className: 'vip-aviso-admin', textContent: frase })));
  linha.onclick = () => avisarErro(frase);
  linha.onkeydown = (ev) => { if (ev.key === 'Enter') avisarErro(frase); };
  return linha;
}

// Estado A: no topo as modelos e os botões pequenos; embaixo, um grupo por linha.
function vipEsqGrupos(v, fileira) {
  const modeloId = vipTela.modeloId;
  const mensagens = vipBotaoMensagens();
  mensagens.classList.add('m-0');
  const topo = el('div', { className: 'vip-topo-esq' }, fileira,
    el('div', { className: 'vip-barra gap-2' },
      mensagens,
      botao('Atualizar grupos', 'pequeno neutro', () => vipProcurarGrupos(true), { icone: 'busca', title: 'Atualiza a lista de grupos' }),
      botao('Novo grupo', 'pequeno azul', vipFolhaNovoGrupo, { icone: 'mais' }),
      botao('Links', 'pequeno neutro', () => vipFolhaLinks(vipTela.modeloId), { title: 'Links guardados desta modelo para usar nos botões' }),
      botao('Entregáveis', 'pequeno neutro', () => vipAbrirPasta(''), { icone: 'pasta', title: 'Abre as pastas desta modelo' })),
    vipTela.procurando ? el('div', { className: 'suave pequeno-texto', textContent: 'Atualizando grupos…' }) : null,
    vipTela.erro ? el('div', { className: 'pequeno-texto cor-laranja', textContent: `Não consegui atualizar os grupos agora: ${vipTela.erro}` }) : null);
  // Uma lista só, na ordem do bot, com todos os grupos em que o bot é administrador (com ou sem conteúdo ligado).
  const linhas = [];
  for (const p of vipPastasDe(v)) {
    if (vipTela.resumo[vipChaveResumo(modeloId, p.nome)] === undefined) vipCarregarResumo(modeloId, p.nome);
  }
  for (const g of (v.grupos ?? []).filter((x) => x.admin !== false)) {
    linhas.push(vipLinhaGrupo(g, g.pasta ? vipTela.resumo[vipChaveResumo(modeloId, g.pasta)] : null));
  }
  // No fim, apagados: os grupos em que o bot ainda não é administrador (não abrem, só explicam o que fazer).
  for (const g of (v.grupos ?? []).filter((x) => x.admin === false)) linhas.push(vipLinhaSemAdmin(g));
  const padrao = el('button', { type: 'button', className: 'btn pequeno neutro', textContent: 'Estrutura padrão', title: 'Guardar pastas e tópicos como padrão' });
  padrao.onclick = () => vipFolhaPadrao(vipTela.modeloId);
  const vazioLista = !linhas.length && !vipTela.procurando
    ? vazio('vip', 'Nenhum grupo ainda', 'Toque em Novo grupo para criar um com o bot.', botao('Novo grupo', 'azul', vipFolhaNovoGrupo)) : null;
  const dica = el('div', { className: 'suave pequeno-texto p-3', textContent: 'Não achou um grupo? Mande qualquer mensagem nele e toque em Atualizar grupos.' });
  return el('div', { className: 'vip-esq' }, topo,
    el('div', { className: 'vip-rola' }, ...linhas, vazioLista, dica, el('div', { className: 'p-3' }, padrao)));
}

// ---------- Nível 2: tópicos da pasta ----------
function vipCarregarResumo(modeloId, pasta) {
  const chave = vipChaveResumo(modeloId, pasta);
  vipTela.resumo[chave] = vipTela.resumo[chave] ?? null;
  ler('/api/vip/resumo?' + new URLSearchParams({ modeloId, pasta }))
    .then((r) => { vipTela.resumo[chave] = r; })
    .catch((e) => { console.warn('VIP resumo:', e.message); vipTela.resumo[chave] = vipTela.resumo[chave] ?? { topicos: [], semPasta: [], grupos: [] }; })
    .finally(() => { if (vipNaTela()) desenhar(); });
}

// Um grupo na folha Grupos: categoria e região (BR/Gringo). Com `comPasta` (grupo ainda sem pasta) também escolhe a pasta.
// Região e categoria vão juntas e trocar só elas não fala com o Telegram.
function vipLinhaConfigGrupo(g, { comPasta = false, aoSalvar }) {
  const modeloId = g.modeloId;
  const lista = el('datalist', { id: `vip-tela-pastas-${g.id}` });
  const pasta = el('input', { className: 'campo', value: g.pasta ?? '', placeholder: 'Pasta de mídias. Ex.: VIP' });
  pasta.setAttribute('list', lista.id);
  pasta.dataset.livre = '1';
  const regiao = el('select', { className: 'campo', title: 'Região do grupo (qual texto e botão ele recebe)' },
    el('option', { value: 'br', textContent: 'BR', selected: g.regiao !== 'gringo' }), el('option', { value: 'gringo', textContent: 'Gringo', selected: g.regiao === 'gringo' }));
  // Pastas do nível de cima da modelo, para sugerir.
  if (comPasta && modeloId) {
    const pronto = (nomes) => lista.replaceChildren(...nomes.map((n) => el('option', { value: n })));
    if (vipPastasLidas[modeloId]) pronto(vipPastasLidas[modeloId]);
    else {
      ler('/api/entregaveis?' + new URLSearchParams({ modeloId, caminho: '' }))
        .then((d) => { vipPastasLidas[modeloId] = (d.pastas ?? []).map((p) => p.nome); pronto(vipPastasLidas[modeloId]); })
        .catch((e) => console.warn('VIP pastas:', e.message));
    }
  }
  // Categoria (texto livre dele, ex.: VITALÍCIO BR): é o nome do grupo nas caixinhas de envio.
  const listaPlano = el('datalist', { id: `vip-tela-planos-${g.id}` }, ...VIP_PLANOS.map((n) => el('option', { value: n })));
  const plano = el('input', { className: 'campo', value: g.plano ?? '', maxLength: 30, placeholder: 'Categoria. Ex.: SEMANAL', title: 'Categoria do grupo' });
  plano.setAttribute('list', listaPlano.id);
  plano.dataset.livre = '1';
  const abrirTelegram = g.link ? el('a', { className: 'btn pequeno neutro sem-sublinhado', href: g.link, target: '_blank', rel: 'noopener', textContent: 'Abrir no Telegram', title: 'Abre o grupo no Telegram para você ver qual é' }) : null;
  const salvar = botao(comPasta ? 'Pronto' : 'Salvar', 'azul pequeno', () => comBotao(salvar, async () => {
    const nova = comPasta ? pasta.value.trim() : '';
    if (comPasta && !nova) throw new Error('Escreva o nome da pasta.');
    const mudouPasta = comPasta && !vipMesmaPasta(nova, g.pasta);
    const r = await postar('/api/vip/grupo', { grupoId: g.id, regiao: regiao.value, plano: plano.value, ...(mudouPasta ? { pasta: nova } : {}) });
    vipAtualizado(r);
    if (modeloId) delete vipPastasLidas[modeloId];
    vipTela.resumo = {};
    avisar(r.avisos?.length ? `Grupo salvo. ${r.avisos.join(' · ')}` : 'Grupo salvo.');
    aoSalvar(nova, mudouPasta);
  }));
  return el('div', { className: 'vip-cfg' },
    el('div', { className: 'vip-texto' }, el('strong', { textContent: g.titulo }),
      g.membros != null ? el('span', { className: 'vip-sub', textContent: plural(g.membros, 'membro', 'membros') }) : null),
    el('div', { className: 'vip-cfg-campos' }, plano, listaPlano, regiao, comPasta ? pasta : null, lista, abrirTelegram, salvar));
}
const VIP_PLANOS = ['Semanal', 'Mensal', 'Vitalício', 'Premium'];
const vipPastasLidas = {};

// Folha "Ajustes do grupo": categoria, BR/Gringo e Abrir no Telegram, só deste grupo. O conteúdo ao qual ele está ligado não muda aqui
// (trocar de conteúdo cria tópicos no Telegram; isso fica para quando o grupo ainda não tem conteúdo).
function vipFolhaAjustesGrupo(g) {
  folha('Ajustes do grupo', [
    el('div', { className: 'suave pequeno-texto', textContent: 'A categoria é o nome curto das caixinhas de envio. BR ou Gringo escolhe o texto.' }),
    vipLinhaConfigGrupo(g, { aoSalvar: () => { $('formulario').close(); desenhar(); } }),
  ], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// O ícone do tópico: o emoji dele ou, sem ícone conhecido, o círculo com a inicial do nome.
function vipIconeTopico(e) {
  return e.icone?.emoji ? el('span', { className: 'vip-icone emoji', textContent: e.icone.emoji }) : vipIcone(e.nome);
}

// Uma linha de tópico NESTE grupo (lista da esquerda). `t` = o tópico do conteúdo e `e` = como ele está neste grupo (resumo do conteúdo,
// porGrupo). Como no Telegram: ícone, nome, data do último envio e, embaixo, a prévia (Foto, Vídeo, N mídias ou Oferta) e o que falta.
function vipLinhaTopico(g, pasta, t, e) {
  const nomeTg = e.nome || t.nome;
  if (!e.existe) {
    const criar = botao('Criar no Telegram', 'pequeno azul', (ev) => {
      ev.stopPropagation();
      if (!confirm(`Criar o tópico ${nomeTg} no grupo ${g.titulo}?`)) return;
      comBotao(ev.currentTarget, async () => {
        vipAtualizado(await postar('/api/vip/grupo/topico', { grupoId: g.id, topico: t.nome }));
        vipTela.resumo = {};
        avisar('Tópico criado.');
        desenhar();
      });
    });
    // O botão fica ao lado do texto e, quando não cabe, desce para baixo dele (nada é cortado).
    return el('div', { className: 'vip-item sem-pasta' }, vipIconeTopico(e),
      el('span', { className: 'vip-item-meio' }, el('span', { className: 'vip-item-linha' }, el('strong', { className: 'vip-titulo-lista', textContent: nomeTg })),
        el('span', { className: 'vip-item-linha vip-quebra' }, el('span', { className: 'vip-sub-txt', textContent: 'Ainda não existe neste grupo' }), criar)));
  }
  // A prévia é a última mídia que saiu neste grupo (Foto ou Vídeo); sem nenhuma, quantas mídias estão guardadas.
  const quando = e.ultimo?.quando ?? null;
  const previa = e.ultimo ? (e.ultimo.tipo === 'video' ? 'Vídeo' : 'Foto') : e.naPasta ? plural(e.naPasta, 'mídia guardada', 'mídias guardadas') : 'Nada ainda';
  const faltam = e.faltam > 0
    ? el('span', { className: 'vip-contador-azul', title: `${e.faltam === 1 ? 'Falta' : 'Faltam'} ${plural(e.faltam, 'mídia', 'mídias')} neste grupo`, textContent: String(e.faltam) }) : null;
  const ativo = vipTela.topico !== null && vipMesmaPasta(t.nome, vipTela.topico);
  const linha = el('div', { className: `vip-item${ativo ? ' ativo' : ''}`, role: 'button', tabIndex: 0 }, vipIconeTopico(e),
    el('span', { className: 'vip-item-meio' },
      el('span', { className: 'vip-item-linha' }, el('strong', { className: 'vip-titulo-lista', textContent: nomeTg }), el('span', { className: 'vip-data', textContent: vipDataLista(quando) })),
      el('span', { className: 'vip-item-linha' }, el('span', { className: 'vip-previa-txt', textContent: previa }), faltam)));
  linha.onclick = () => vipAbrirTopico(pasta, t.nome);
  linha.onkeydown = (ev) => { if (ev.key === 'Enter') vipAbrirTopico(pasta, t.nome); };
  return linha;
}

// Grade rolável dos ícones que o Telegram permite para tópico (o primeiro item é "Sem ícone"). A lista vem do servidor (guardada 1 hora).
// `atual` = id do ícone de hoje ('' = nenhum); `aoEscolher(id, emoji)` roda ao tocar.
function vipGradeIcones(modeloId, atual, aoEscolher) {
  const caixa = el('div', { className: 'vip-icones' });
  let escolhido = atual ?? '';
  const desenharGrade = (lista) => {
    const botoes = [{ id: '', emoji: '', texto: 'Sem ícone' }, ...lista.map((i) => ({ ...i, texto: i.emoji }))].map((i) => {
      const b = el('button', { type: 'button', className: `vip-ic${i.id ? '' : ' sem'}`, textContent: i.texto, title: i.id ? 'Usar este ícone' : 'Tópico sem ícone' });
      b.setAttribute('aria-pressed', i.id === escolhido);
      b.onclick = () => {
        escolhido = i.id;
        for (const x of caixa.querySelectorAll('.vip-ic')) x.setAttribute('aria-pressed', x === b);
        aoEscolher(i.id, i.emoji);
      };
      return b;
    });
    caixa.replaceChildren(...botoes);
  };
  if (vipTela.icones[modeloId]) {
    desenharGrade(vipTela.icones[modeloId]);
  } else {
    caixa.append(el('div', { className: 'suave pequeno-texto', textContent: 'Carregando ícones…' }));
    ler('/api/vip/icones?' + new URLSearchParams({ modeloId }))
      .then((r) => { vipTela.icones[modeloId] = r.icones ?? []; desenharGrade(vipTela.icones[modeloId]); })
      .catch((e) => caixa.replaceChildren(el('div', { className: 'pequeno-texto cor-laranja', textContent: `Não consegui ler os ícones agora: ${e.message}` })));
  }
  return caixa;
}

// Folha "Novo tópico": o nome, as letras e o ícone. Cria o tópico em todos os grupos que usam a pasta.
function vipFolhaNovoTopico(modeloId, pasta) {
  let iconeEscolhido = '';
  const grupos = (estado.vip?.modelos?.[modeloId]?.grupos ?? []).filter((g) => vipMesmaPasta(g.pasta, pasta));
  const nome = el('input', { className: 'campo', maxLength: 100, placeholder: 'Ex.: FOTOS' });
  nome.dataset.livre = '1';
  const aviso = el('div', { className: 'aviso-erro' });
  // Letras do nome no Telegram: o estilo que os tópicos da pasta já usam (senão a última escolha). A pasta fica com letras normais.
  const nomesDaPasta = (estado.vip?.modelos?.[modeloId]?.grupos ?? []).filter((g) => vipMesmaPasta(g.pasta, pasta)).flatMap((g) => g.topicos.map((x) => x.nome));
  const lembrado = lerLocal('vipEstiloTopico', 'normal');
  let estilo = LETRAS_VIP.estiloDaLista(nomesDaPasta) ?? (LETRAS_VIP.ESTILOS.includes(lembrado) ? lembrado : 'normal');
  const previaNome = el('div', { className: 'suave pequeno-texto' });
  const mostrarPrevia = () => {
    const texto = nome.value.trim();
    previaNome.textContent = texto ? `No Telegram: ${LETRAS_VIP.estilizar(texto, estilo)}` : 'No Telegram: (escreva o nome)';
  };
  const letras = el('div', { className: 'pilha gap-1 alinha-topo' },
    segmentado([['normal', 'Normal'], ['negritoItalico', '𝑨𝒃𝒄'], ['negrito', '𝐀𝐛𝐜']], estilo, (v) => { estilo = v; gravarLocal('vipEstiloTopico', v); mostrarPrevia(); }), previaNome);
  mostrarPrevia();
  const criar = botao('Criar', 'azul', async () => {
    criar.disabled = true;
    aviso.textContent = '';
    try {
      const r2 = await postar('/api/vip/topico', { modeloId, pasta, nome: LETRAS_VIP.estilizar(nome.value.trim(), estilo), ...(iconeEscolhido ? { icone: iconeEscolhido } : {}) });
      vipAtualizado(r2);
      vipTela.resumo = {};
      if (r2.avisos?.length) avisarErro(`Criado, mas: ${r2.avisos.join(' · ')}`);
      else avisar('Tópico criado.');
      $('formulario').close();
      desenhar();
    } catch (e) {
      aviso.textContent = e.message;
      criar.disabled = false;
    }
  });
  nome.oninput = () => { aviso.textContent = ''; mostrarPrevia(); };
  nome.onkeydown = (e) => { if (e.key === 'Enter') criar.click(); };
  folha('Novo tópico', [
    el('div', { className: 'suave pequeno-texto', textContent: `Cria o tópico nos grupos da pasta ${pasta}: ${grupos.map(vipRotulo).join(', ') || 'nenhum grupo'}.` }),
    campo('Nome', nome),
    letras,
    el('div', { className: 'pilha gap-1' }, el('span', { className: 'rotulo', textContent: 'Ícone' }), vipGradeIcones(modeloId, '', (id) => { iconeEscolhido = id; })),
    aviso,
  ], [el('span', { className: 'espaco' }), botao('Cancelar', 'neutro', () => $('formulario').close()), criar]);
  nome.focus();
}

// Abre o navegador de Entregáveis (Ajustes › Arquivos) já dentro de uma pasta da modelo. Guarda de onde veio:
// o navegador mostra "Voltar ao VIP" e a volta cai no mesmo grupo e tópico.
function vipAbrirPasta(caminho) {
  const modeloId = vipTela.modeloId;
  estado.vipVoltar = { modeloId, grupoId: vipTela.grupoId, pasta: vipTela.pasta, topico: vipTela.topico };
  estado.caminhoEntregaveis[modeloId] = caminho;
  definirModeloAtivo(modeloId, false);
  estado.entregaveis = semEntregaveis();
  irParaAjustes('entregaveis');
}

// Volta do navegador de Entregáveis para a aba VIP, no mesmo grupo e tópico de onde saiu.
function vipVoltarDoNavegador() {
  const v = estado.vipVoltar;
  estado.vipVoltar = null;
  if (!v) return irPara('vip');
  Object.assign(vipTela, { modeloId: v.modeloId, grupoId: v.grupoId, pasta: v.pasta, topico: null, semPastaId: null, configurando: false, conversa: null });
  irPara('vip');
  if (v.topico !== null) vipAbrirTopico(v.pasta, v.topico);
}

// Menu ⋮ do tópico: abrir a pasta dele, mudar nome e ícone e, por último, excluir o tópico NESTE grupo.
function vipFolhaMenuTopico(ctx, iconeAtual, nomeAtual) {
  folha(nomeAtual || ctx.topico, [el('div', { className: 'pilha gap-2' },
    vipItemMenu('Ver nos Entregáveis', 'Ver e mexer nos arquivos deste tópico', () => vipAbrirPasta(vipCaminho(ctx))),
    vipItemMenu('Nome e ícone', 'Muda no Telegram, só neste grupo', () => vipFolhaTipoTopico(ctx, iconeAtual, nomeAtual)),
    vipItemMenu('Excluir tópico…', 'Só neste grupo; as mídias continuam guardadas', () => vipFolhaExcluirTopico(ctx, nomeAtual), null, true))],
  [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// Folha de confirmação do "Excluir tópico": apaga o tópico (e as mensagens dele) NESTE grupo, no Telegram. É o único jeito de o bot apagar
// algo, e só depois deste toque. As mídias e a pasta em Entregáveis ficam. Ao terminar, volta para a lista de tópicos do grupo.
function vipFolhaExcluirTopico(ctx, nomeAtual) {
  const g = (estado.vip?.modelos?.[ctx.modeloId]?.grupos ?? []).find((x) => String(x.id) === String(vipTela.grupoId));
  if (!g) return;
  const nome = nomeAtual || ctx.topico;
  const aviso = el('div', { className: 'aviso-erro' });
  const excluir = botao('Excluir tópico', 'perigo', async () => {
    excluir.disabled = true;
    aviso.textContent = '';
    try {
      const r = await postar('/api/vip/topico/excluir', { grupoId: g.id, topico: ctx.topico });
      vipAtualizado(r);
      vipTela.resumo = {};
      Object.assign(vipTela, { topico: null, conversa: null, destino: null });
      $('formulario').close();
      avisar(`Tópico ${nome} excluído do grupo ${g.titulo}. Para criar de novo, use Novo tópico.`);
      desenhar();
    } catch (e) {
      aviso.textContent = e.message;
      excluir.disabled = false;
    }
  });
  folha('Excluir tópico', [
    el('div', { textContent: `Excluir o tópico ${nome} do grupo ${g.titulo}? Todas as mensagens dele somem para todo mundo e não dá para desfazer. As mídias continuam guardadas no app.` }),
    aviso,
  ], [el('span', { className: 'espaco' }), botao('Cancelar', 'neutro', () => $('formulario').close()), excluir]);
}

// Folha "Nome e ícone do tópico": renomear e trocar o ícone (muda no Telegram, só neste grupo; os outros grupos não mudam).
function vipFolhaTipoTopico(ctx, iconeAtual = '', nomeAtual = '') {
  const trocarIcone = async (id) => {
    try {
      const r = await postar('/api/vip/topico/icone', { grupoId: vipTela.grupoId, topico: ctx.topico, icone: id });
      vipAtualizado(r);
      vipTela.resumo = {};
      avisar(id ? 'Ícone trocado neste grupo.' : 'Ícone tirado neste grupo.');
      $('formulario').close();
      desenhar();
    } catch (e) { avisarErro(e.message); }
  };
  // Renomear: o mesmo campo e as mesmas letras do "Novo tópico"; vale só para este grupo (a pasta não muda).
  const nomesDaPasta = (estado.vip?.modelos?.[ctx.modeloId]?.grupos ?? []).filter((g) => vipMesmaPasta(g.pasta, ctx.pasta)).flatMap((g) => g.topicos.map((x) => x.nome));
  let estilo = LETRAS_VIP.estiloDe(nomeAtual) !== 'normal' ? LETRAS_VIP.estiloDe(nomeAtual) : (LETRAS_VIP.estiloDaLista(nomesDaPasta) ?? 'normal');
  const novoNome = el('input', { className: 'campo', maxLength: 100, value: LETRAS_VIP.simples(nomeAtual || ctx.topico) });
  novoNome.dataset.livre = '1';
  const previaNome = el('div', { className: 'suave pequeno-texto' });
  const mostrarPrevia = () => { previaNome.textContent = `Novo tópico: ${LETRAS_VIP.estilizar(novoNome.value.trim(), estilo) || '(escreva o nome)'}`; };
  novoNome.oninput = mostrarPrevia;
  mostrarPrevia();
  const renomear = botao('Renomear', 'azul pequeno', () => comBotao(renomear, async () => {
    const nome = LETRAS_VIP.estilizar(novoNome.value.trim(), estilo);
    if (!nome) throw new Error('Escreva o nome do tópico.');
    const r = await postar('/api/vip/topico/renomear', { grupoId: vipTela.grupoId, topico: ctx.topico, nome });
    vipAtualizado(r);
    vipTela.resumo = {};
    avisar('Nome trocado neste grupo.');
    $('formulario').close();
    desenhar();
  }));
  folha('Nome e ícone do tópico', [
    el('div', { className: 'pilha gap-2 alinha-topo' },
      el('span', { className: 'rotulo', textContent: 'Nome (muda no Telegram, só neste grupo)' }), novoNome,
      segmentado([['normal', 'Normal'], ['negritoItalico', '𝑨𝒃𝒄'], ['negrito', '𝐀𝐛𝐜']], estilo, (v) => { estilo = v; mostrarPrevia(); }), previaNome, renomear),
    el('div', { className: 'pilha gap-1' },
      el('span', { className: 'rotulo', textContent: 'Ícone (muda no Telegram, só neste grupo)' }),
      vipGradeIcones(ctx.modeloId, iconeAtual, (id) => { if (id !== iconeAtual) trocarIcone(id); })),
  ], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// Folha "Links": os links guardados da modelo (o Bot de vendas vem do cadastro e não se muda aqui).
function vipFolhaLinks(modeloId) {
  const m = estado.modelos.find((x) => x.id === modeloId);
  const novoNome = el('input', { className: 'campo', maxLength: 40, placeholder: 'Nome. Ex.: Upsell Premium' });
  const novoLink = el('input', { className: 'campo', placeholder: 'https://…' });
  novoNome.dataset.livre = '1';
  novoLink.dataset.livre = '1';
  const linhas = el('div', { className: 'pilha gap-0' });
  const mostrar = () => {
    const links = vipLinksDaModelo(modeloId);
    trocarFilhos(linhas, ...links.map((l) => {
      if (l.fixo) {
        return el('div', { className: 'vip-cfg' }, el('div', { className: 'vip-texto' }, el('strong', { textContent: l.nome }),
          el('span', { className: 'vip-sub', textContent: `${l.link} · vem do cadastro da modelo` })));
      }
      const nome = el('input', { className: 'campo', value: l.nome, maxLength: 40 });
      const link = el('input', { className: 'campo', value: l.link });
      nome.dataset.livre = '1';
      link.dataset.livre = '1';
      const salvar = botao('Salvar', 'azul pequeno', () => comBotao(salvar, async () => {
        vipAtualizado(await postar('/api/vip/links', { modeloId, id: l.id, nome: nome.value, link: link.value }));
        avisar('Link salvo. Vale nos próximos envios e atualizações.');
        mostrar();
      }));
      const apagar = botao('', 'redondo perigo', () => comBotao(apagar, async () => {
        if (!confirm(`Apagar o link "${l.nome}"?`)) return;
        vipAtualizado(await postar('/api/vip/links/apagar', { modeloId, id: l.id }));
        mostrar();
      }), { icone: 'lixo', title: 'Apagar este link' });
      return el('div', { className: 'vip-cfg' }, el('div', { className: 'vip-cfg-campos' }, nome, link, salvar, apagar));
    }));
  };
  mostrar();
  const adicionar = botao('Guardar link', 'azul pequeno', () => comBotao(adicionar, async () => {
    vipAtualizado(await postar('/api/vip/links', { modeloId, nome: novoNome.value, link: novoLink.value }));
    novoNome.value = '';
    novoLink.value = '';
    avisar('Link guardado.');
    mostrar();
  }));
  folha(`Links · ${m?.nome ?? ''}`, [
    el('div', { className: 'suave pequeno-texto', textContent: 'Links dos botões (bot de vendas, upsell). Pode escrever @meubot ou t.me/meubot.' }),
    linhas,
    el('div', { className: 'vip-cfg' }, el('strong', { textContent: 'Novo link' }), el('div', { className: 'vip-cfg-campos' }, novoNome, novoLink, adicionar)),
  ], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// ---------- "Enviar o que falta" (encher um grupo, ex.: um grupo novo) ----------
// Um relógio só consulta o andamento a cada 2 s enquanto algum grupo está enviando e a tela dos tópicos está aberta.
let vipRelogioFalta = null;
function vipPararRelogioFalta() {
  clearInterval(vipRelogioFalta);
  vipRelogioFalta = null;
}
function vipVigiarFalta() {
  if (vipRelogioFalta) return;
  let ocupado = false;
  vipRelogioFalta = setInterval(async () => {
    if (!vipNaTela() || vipTela.grupoId === null) return vipPararRelogioFalta();
    if (ocupado) return;
    ocupado = true;
    const { modeloId, pasta } = vipTela;
    try {
      const { trabalhos } = await ler('/api/vip/falta/estado?' + new URLSearchParams({ modeloId, pasta }));
      const r = vipTela.resumo[vipChaveResumo(modeloId, pasta)];
      if (!r?.grupos || vipTela.modeloId !== modeloId || vipTela.pasta !== pasta) return;
      let mudou = false;
      let terminou = false;
      for (const g of r.grupos) {
        const novo = trabalhos.find((x) => String(x.grupoId) === String(g.id)) ?? null;
        if (JSON.stringify(novo) !== JSON.stringify(g.trabalho)) mudou = true;
        if (g.trabalho?.situacao === 'enviando' && novo?.situacao !== 'enviando') {
          terminou = true;
          if (novo?.situacao === 'pronto') {
            const ofertas = novo.ofertas ? ` e ${plural(novo.ofertas, 'mensagem com botão publicada', 'mensagens com botão publicadas')}` : '';
            if (novo.avisos?.length) avisarErro(`${vipRotulo(g)}: pronto, ${plural(novo.feitas, 'mídia enviada', 'mídias enviadas')}${ofertas}. ${novo.avisos.join(' · ')}`);
            else avisar(`${vipRotulo(g)}: pronto, ${plural(novo.feitas, 'mídia enviada', 'mídias enviadas')}${ofertas}.`);
          }
          else if (novo?.situacao === 'erro') avisarErro(`${vipRotulo(g)}: parou em ${novo.erro?.arquivo ?? 'uma mídia'}. ${novo.erro?.mensagem ?? ''}`);
          else avisar(`${vipRotulo(g)}: parado. O que saiu já está marcado.`);
        }
        g.trabalho = novo;
      }
      // Acabou (ou parou): as contagens são lidas de novo.
      if (terminou) vipTela.resumo = {};
      // Só o andamento mudou: repinta a faixa e deixa o resto (o texto que ele está escrevendo) em paz. Acabou: refaz a tela.
      if (terminou) desenhar();
      else if (mudou) vipRepintarFaixa();
      if (!r.grupos.some((g) => g.trabalho?.situacao === 'enviando')) vipPararRelogioFalta();
    } catch (e) {
      console.warn('VIP falta:', e.message);
    } finally {
      ocupado = false;
    }
  }, 2000);
}

// ---------- "Enviar tudo o que falta" (encher um grupo, ex.: um grupo novo): só mídias ----------
// Quatro ações do grupo, usadas pela faixa de cima da coluna da direita e pelo menu ⋮ do grupo.
async function vipComecarFalta(modeloId, pasta, g, dele, confirma) {
  const falta = dele.semEnvio?.midias ?? 0;
  if (confirma && !confirm(`Enviar as ${plural(falta, 'mídia', 'mídias')} que faltam em ${g.titulo}? Uma por mensagem, sem texto.`)) return;
  dele.trabalho = (await postar('/api/vip/falta/iniciar', { modeloId, pasta, grupoId: g.id })).trabalho;
  desenhar();
  vipVigiarFalta();
}

// "Já está tudo no grupo": ele já postou tudo à mão. Marca as mídias que faltam neste grupo como postadas, sem mandar nada.
async function vipJaTudo(g, falta) {
  if (!confirm(`Marcar as ${falta} mídias como já no grupo ${g.titulo}? Nada é mandado.`)) return;
  const r = await postar('/api/vip/grupo/ja-tudo', { grupoId: g.id });
  vipTela.resumo = {};
  estado.entregaveis = semEntregaveis();
  if (r.semTopico?.length) avisarErro(`Marquei ${plural(r.marcadas, 'mídia', 'mídias')}. Falta o tópico neste grupo: ${r.semTopico.join(', ')}.`);
  else avisar(`${plural(r.marcadas, 'mídia marcada', 'mídias marcadas')} como já no grupo. Nada foi mandado.`);
  desenhar();
}

// A faixa discreta no alto da coluna da direita: o que falta neste grupo e o botão. Andando: o andamento e Parar. Erro: Continuar.
// Sem nada faltando e sem envio andando, não aparece.
function vipFaixaFalta(modeloId, pasta, dele) {
  const w = dele.trabalho;
  const falta = dele.semEnvio?.midias ?? 0;
  const andando = w?.situacao === 'enviando';
  if (!falta && !andando) return null;
  if (andando) vipVigiarFalta();
  const comecar = (confirma) => (ev) => comBotao(ev.currentTarget, () => vipComecarFalta(modeloId, pasta, { id: dele.id, titulo: dele.titulo }, dele, confirma));
  let texto;
  let acao;
  let erro = false;
  if (andando) {
    texto = `Enviando: ${w.ofertasTotal ? `${w.ofertas} de ${plural(w.ofertasTotal, 'mensagem com botão', 'mensagens com botão')} · ` : ''}${w.feitas} de ${w.total}${w.topico ? ` · ${w.topico}` : ''}`;
    acao = botao(w.parando ? 'Parando…' : 'Parar', 'pequeno neutro', (ev) => comBotao(ev.currentTarget, async () => {
      dele.trabalho = (await postar('/api/vip/falta/parar', { grupoId: dele.id })).trabalho;
      desenhar();
    }), { disabled: !!w.parando });
  } else if (w?.situacao === 'erro') {
    erro = true;
    texto = `Parou em ${w.erro?.arquivo ?? 'uma mídia'}: ${w.erro?.mensagem ?? 'erro'}`;
    acao = botao('Continuar', 'pequeno azul', comecar(false));
  } else if (w?.situacao === 'parado') {
    texto = `Parado · ${falta === 1 ? 'falta' : 'faltam'} ${plural(falta, 'mídia', 'mídias')}`;
    acao = botao('Continuar', 'pequeno azul', comecar(false));
  } else {
    texto = `${falta === 1 ? 'Falta' : 'Faltam'} ${plural(falta, 'mídia', 'mídias')} neste grupo`;
    acao = botao('Enviar', 'pequeno azul', comecar(true), { title: 'Cria os tópicos e envia as mídias que faltam' });
  }
  return el('div', { className: `vip-faixa${erro ? ' erro' : ''}` }, el('span', { className: 'txt', textContent: texto }), acao);
}

// O lugar da faixa (a coluna da direita do grupo aberto). Guardado à parte para o andamento se repintar sem refazer a tela.
function vipSlotFaixa() {
  const r = vipTela.resumo[vipChaveResumo(vipTela.modeloId, vipTela.pasta)];
  const dele = r?.grupos?.find((x) => String(x.id) === String(vipTela.grupoId));
  return el('div', { className: 'vip-faixa-slot' }, dele ? vipFaixaFalta(vipTela.modeloId, vipTela.pasta, dele) : null);
}
function vipRepintarFaixa() {
  const slot = document.querySelector('.vip-faixa-slot');
  if (!slot || vipTela.grupoId === null) return;
  const r = vipTela.resumo[vipChaveResumo(vipTela.modeloId, vipTela.pasta)];
  const dele = r?.grupos?.find((x) => String(x.id) === String(vipTela.grupoId));
  trocarFilhos(slot, dele ? vipFaixaFalta(vipTela.modeloId, vipTela.pasta, dele) : null);
}

// ---------- Clonar grupo ----------
// Grupo novo: sem conteúdo nenhum ainda (o conteúdo só é dele e não tem tópico).
function vipGrupoNovo(g) {
  const r = vipTela.resumo[vipChaveResumo(vipTela.modeloId, g.pasta)];
  return !!r && r.grupos.length === 1 && !r.topicos.length && !r.semPasta.length;
}
// Os números de um grupo de origem: tópicos do conteúdo dele e mídias dos tópicos de mídias. Nulo enquanto o resumo não chegou.
function vipEstatisticas(o) {
  const r = vipTela.resumo[vipChaveResumo(vipTela.modeloId, o.pasta)];
  if (!r) return null;
  return { topicos: r.topicos.length, midias: r.topicos.reduce((n, x) => n + (x.naPasta ?? 0), 0) };
}

// Grupos de onde dá para clonar: os outros grupos da modelo que já têm conteúdo (`soMesmo`: só os do mesmo conteúdo).
function vipOrigens(bot, g, soMesmo) {
  return (bot.grupos ?? []).filter((o) => o.pasta && String(o.id) !== String(g.id) && (!soMesmo || vipMesmaPasta(o.pasta, g.pasta)));
}
// Grupos das outras modelos que têm bot do VIP ligado e algum tópico: só tópicos e mensagens com botão vão (sem fotos nem vídeos).
function vipOrigensOutrasModelos() {
  const saida = [];
  for (const m of estado.modelos) {
    if (m.id === vipTela.modeloId) continue;
    const b = estado.vip?.modelos?.[m.id];
    if (!b?.configurado) continue;
    for (const o of b.grupos ?? []) if (o.pasta && o.topicos?.length) saida.push({ o, modelo: m.nome });
  }
  return saida;
}

// Um botão por grupo de origem: título curto, categoria e "N tópicos · N mídias" (de outra modelo: o nome dela e só os tópicos).
function vipListaOrigens(origens, aoEscolher, { outra = false } = {}) {
  return el('div', { className: 'vip-origens' }, ...origens.map(({ o, modelo }) => {
    if (!outra && vipTela.resumo[vipChaveResumo(vipTela.modeloId, o.pasta)] === undefined) vipCarregarResumo(vipTela.modeloId, o.pasta);
    const s = outra ? { topicos: o.topicos.length, midias: 0 } : vipEstatisticas(o);
    const b = el('button', { type: 'button', className: 'vip-item vip-origem' }, vipIcone(o.titulo),
      el('span', { className: 'vip-item-meio' },
        el('span', { className: 'vip-item-linha' }, el('strong', { title: o.titulo, textContent: o.titulo }), vipTextoCategoria(o) ? el('span', { className: 'vip-categoria-txt', textContent: vipTextoCategoria(o) }) : null),
        el('span', { className: 'vip-item-linha' }, el('span', { className: 'vip-previa-txt', textContent: s ? [outra ? modelo : null, plural(s.topicos, 'tópico', 'tópicos'), outra ? null : plural(s.midias, 'mídia', 'mídias')].filter(Boolean).join(' · ') : 'Lendo…' }))));
    b.onclick = () => { if (s) aoEscolher(o, outra); };
    return b;
  }));
}

// A frase do aviso depois de clonar: o que foi criado e o que ficou para fazer à mão.
function vipFraseClonado(c) {
  const partes = [`Clonado: ${plural(c.topicos, 'tópico', 'tópicos')}, ${plural(c.ofertas, 'mensagem com botão', 'mensagens com botão')}.`];
  if (c.midias) partes.push(`Enviando ${plural(c.midias, 'mídia', 'mídias')}.`);
  if (c.naoCopiadas) partes.push(`${plural(c.naoCopiadas, 'mensagem com botão antiga', 'mensagens com botão antigas')} não deu para copiar: refaça ${c.naoCopiadas === 1 ? 'nela' : 'nelas'}.`);
  return partes.join(' ');
}

// Clona o grupo: liga ao conteúdo do outro (mesma modelo), cria os tópicos, copia região, categoria e mensagens com botão e manda as mídias.
async function vipClonarDe(g, o, outra) {
  const nomeOrigem = `"${o.titulo}"`;
  const texto = outra
    ? `Clonar ${nomeOrigem} em ${g.titulo}? Tópicos e mensagens com botão (sem fotos nem vídeos). Nada é apagado.`
    : `Clonar ${nomeOrigem} em ${g.titulo}? Tópicos, mídias e mensagens com botão. Nada é apagado.`;
  if (!confirm(texto)) return;
  await vipTentar(async () => {
    const r = await postar('/api/vip/grupo/copiar', { grupoId: g.id, deGrupoId: o.id });
    vipAtualizado(r);
    vipTela.resumo = {};
    if (r.avisos?.length) avisarErro(`${vipFraseClonado(r.clonado)} Mas: ${r.avisos.join(' · ')}`);
    else avisar(vipFraseClonado(r.clonado));
    if ($('formulario').open) $('formulario').close();
    vipAbrirGrupoPorId(g.id);
    if (r.trabalho) vipVigiarFalta();
  });
}

// A lista "Clonar de:" (mesmo conteúdo ou grupos da modelo primeiro; as outras modelos embaixo) e o botão azul que clona o escolhido.
// `soMesmo`: grupo que já tem conteúdo só completa com um grupo do mesmo conteúdo, e não mostra outras modelos.
function vipClonar(bot, g, soMesmo) {
  const minhas = vipOrigens(bot, g, soMesmo).map((o) => ({ o }));
  const outras = soMesmo ? [] : vipOrigensOutrasModelos();
  if (!minhas.length && !outras.length) return el('div', { className: 'suave pequeno-texto', textContent: 'Não há outro grupo para clonar.' });
  let escolhido = null;
  const clonar = botao('Clonar grupo', 'azul', (ev) => comBotao(ev.currentTarget, () => vipClonarDe(g, escolhido.o, escolhido.outra)), { disabled: true });
  const linhas = [];
  const marcar = (lista, outra) => lista.map((x) => {
    const lin = vipListaOrigens([x], () => {}, { outra }).firstChild;
    lin.onclick = () => {
      escolhido = { o: x.o, outra };
      for (const l of linhas) l.classList.toggle('escolhida', l === lin);
      clonar.disabled = false;
    };
    linhas.push(lin);
    return lin;
  });
  return el('div', { className: 'pilha gap-2' },
    el('div', { className: 'vip-origens' }, ...marcar(minhas, false)),
    outras.length ? el('strong', { className: 'suave pequeno-texto', textContent: 'De outra modelo (só tópicos e mensagens)' }) : null,
    outras.length ? el('div', { className: 'vip-origens' }, ...marcar(outras, true)) : null,
    el('div', {}, clonar));
}

// O estado vazio da coluna da direita num grupo novo.
function vipPainelCopiar(bot, g) {
  return el('div', { className: 'vip-copiar' },
    el('strong', { className: 'vip-copiar-titulo', textContent: 'Grupo novo. Clonar de:' }),
    vipClonar(bot, g, false));
}

// Folha do menu ⋮: "Clonar grupo…". Grupo que já tem conteúdo só completa com um grupo do mesmo conteúdo.
function vipFolhaCopiar(bot, g) {
  const novo = vipGrupoNovo(g);
  const corpo = [];
  if (!novo) corpo.push(el('div', { className: 'suave pequeno-texto', textContent: `Só dá para clonar um grupo da mesma pasta.` }));
  else corpo.push(el('div', { className: 'suave pequeno-texto', textContent: 'Clonar de:' }));
  corpo.push(vipClonar(bot, g, !novo));
  folha('Clonar grupo', corpo, [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// ---------- Coluna da esquerda, estado B: dentro de um grupo (como o Telegram: voltar, título, ⋮ e os tópicos) ----------
// Uma linha do menu ⋮ (ou um link, com `href`).
function vipItemMenu(texto, sub, aoClicar, href = null, perigo = false) {
  const miolo = el('span', { className: `vip-texto cresce${perigo ? ' vip-perigo' : ''}` }, el('strong', { className: 't-m', textContent: texto }), sub ? el('span', { className: 'vip-sub', textContent: sub }) : null);
  if (href) return el('a', { className: 'vip-modelo sem-sublinhado', href, target: '_blank', rel: 'noopener', onclick: () => $('formulario').close() }, miolo);
  const b = el('button', { type: 'button', className: 'vip-modelo' }, miolo);
  b.onclick = () => { $('formulario').close(); aoClicar(); };
  return b;
}

// Menu ⋮ do grupo: região, copiar, enviar o que falta, já está tudo, ajustes e abrir no Telegram.
// O que não se aplica fica escondido.
function vipFolhaMenuGrupo(bot, g, r, dele) {
  const modeloId = vipTela.modeloId;
  const falta = dele?.semEnvio?.midias ?? 0;
  const andando = dele?.trabalho?.situacao === 'enviando';
  const itens = [
    g.pasta ? vipItemMenu('Ver nos Entregáveis', 'Ver e mexer nos arquivos deste grupo', () => vipAbrirPasta(g.pasta)) : null,
    vipItemMenu('Região', g.regiao === 'gringo' ? 'Gringo' : 'BR', () => vipFolhaRegiao(g)),
    vipItemMenu('Clonar grupo…', 'Tópicos, mensagens com botão e mídias', () => vipFolhaCopiar(bot, g)),
    dele && falta && !andando ? vipItemMenu(`Enviar as ${falta} que faltam`, 'Uma por mensagem, sem texto', () => vipTentar(() => vipComecarFalta(modeloId, g.pasta, g, dele, true))) : null,
    dele && falta && !andando ? vipItemMenu('Já está tudo no grupo', 'Marca as que faltam como já no grupo, sem mandar nada', () => vipTentar(() => vipJaTudo(g, falta))) : null,
    vipItemMenu('Ajustes do grupo', 'Categoria e região', () => vipFolhaAjustesGrupo(g)),
    g.link ? vipItemMenu('Abrir no Telegram', null, null, g.link) : null,
  ].filter(Boolean);
  folha(g.titulo, [el('div', { className: 'pilha gap-2' }, ...itens)], [el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// Faixa "Faltam N tópicos no grupo": os tópicos do conteúdo que ainda não existem neste grupo. Só um toque dele cria (um por um,
// pelo mesmo caminho do "Criar no Telegram" de cada linha).
function vipFaixaTopicos(g, r) {
  const faltam = (r?.topicos ?? []).filter((tp) => tp.porGrupo?.some((x) => String(x.grupoId) === String(g.id) && !x.existe));
  if (!faltam.length) return null;
  const criar = botao('Criar os tópicos no grupo', 'pequeno azul', (ev) => {
    if (!confirm(`Criar ${plural(faltam.length, 'tópico', 'tópicos')} no grupo ${g.titulo}?`)) return;
    comBotao(ev.currentTarget, async () => {
      let feitos = 0;
      try {
        for (const tp of faltam) {
          vipAtualizado(await postar('/api/vip/grupo/topico', { grupoId: g.id, topico: tp.nome }));
          feitos++;
        }
      } catch (e) {
        vipTela.resumo = {};
        desenhar();
        throw new Error(`${feitos ? `Criei ${plural(feitos, 'tópico', 'tópicos')}, mas ` : ''}${e.message}`);
      }
      vipTela.resumo = {};
      avisar(`${plural(feitos, 'tópico criado', 'tópicos criados')} no grupo.`);
      desenhar();
    });
  });
  return el('div', { className: 'vip-faixa' }, el('span', { className: 'txt', textContent: `${faltam.length === 1 ? 'Falta' : 'Faltam'} ${plural(faltam.length, 'tópico', 'tópicos')} no grupo` }), criar);
}

// `extra` = o que entra no alto da lista quando a tela é de uma coluna só (faixa e "copiar" ficam aqui, já que não há coluna da direita).
function vipEsqGrupo(v, g, extra) {
  const modeloId = vipTela.modeloId;
  const pasta = g.pasta;
  const chave = vipChaveResumo(modeloId, pasta);
  if (vipTela.resumo[chave] === undefined) vipCarregarResumo(modeloId, pasta);
  const r = vipTela.resumo[chave];
  const dele = r?.grupos?.find((x) => String(x.id) === String(g.id));
  const voltar = botao('', 'redondo neutro', vipVoltarAosGrupos, { icone: 'esquerda', title: 'Voltar aos grupos' });
  const menu = botao('⋮', 'redondo neutro', () => vipFolhaMenuGrupo(v, g, r, dele), { title: 'Nome do grupo, região, clonar grupo e mais' });
  const topo = el('div', { className: 'vip-topo-esq linha' }, voltar,
    el('span', { className: 'vip-texto cresce minw-0' },
      el('strong', { className: 'vip-duas-linhas', textContent: g.titulo }),
      el('span', { className: 'vip-previa-txt', textContent: [vipTextoCategoria(g), g.membros != null ? plural(g.membros, 'membro', 'membros') : null].filter(Boolean).join(' · ') })),
    menu);
  const avisos = [];
  if (!g.admin) avisos.push('O bot não é administrador deste grupo.');
  else if (!g.podeTopicos) avisos.push('Falta "Gerenciar tópicos" para o bot criar tópicos.');
  else if (!g.forum) avisos.push('Ligue os Tópicos no grupo (nome do grupo › Editar › Tópicos).');
  // Uma lista só, na ordem em que os tópicos foram criados neste grupo (o id do tópico); o que ainda não existe aqui vai para o fim.
  const ordenados = (r?.topicos ?? []).map((tp) => ({ tp, e: tp.porGrupo?.find((x) => String(x.grupoId) === String(g.id)) })).filter((x) => x.e)
    .map((x) => ({ ...x, ordem: x.e.existe && x.e.topicoId != null ? Number(x.e.topicoId) : Infinity }))
    .sort((a, b) => (a.ordem === b.ordem ? 0 : a.ordem < b.ordem ? -1 : 1));
  const semNome = r ? r.semPasta.filter((tp) => String(tp.grupoId) === String(g.id)).map((tp) => el('div', { className: 'vip-item sem-pasta' }, vipIcone(tp.nome),
    el('span', { className: 'vip-item-meio' }, el('span', { className: 'vip-item-linha' }, el('strong', { textContent: tp.nome || 'Tópico sem nome' })),
      el('span', { className: 'vip-item-linha' }, el('span', { className: 'vip-previa-txt', textContent: 'Dê um nome para guardar as mídias dele' }))),
    botao('Dar nome', 'pequeno', () => pedirNome('Nome do tópico', tp.nome === 'Tópico sem nome' ? '' : tp.nome, async (nome) => {
      vipAtualizado(await postar('/api/vip/topico/nome', { grupoId: tp.grupoId, topicoId: tp.topicoId, nome }));
      vipTela.resumo = {};
      desenhar();
    })))) : [];
  const linhas = !r ? [el('div', { className: 'suave p-3', textContent: 'Carregando…' })] : [
    ...ordenados.map(({ tp, e }) => vipLinhaTopico(g, pasta, tp, e)), ...semNome,
    !ordenados.length && !semNome.length
      ? el('div', { className: 'suave pequeno-texto p-2-4', textContent: 'Nenhum tópico ainda. Toque em + Novo tópico. Para um que já existia, mande um "." nele no Telegram e toque em Atualizar grupos.' }) : null,
  ];
  const novoTopico = el('div', { className: 'vip-item novo', role: 'button', tabIndex: 0 },
    el('span', { className: 'vip-icone emoji', textContent: '+' }),
    el('span', { className: 'vip-item-meio' }, el('strong', { textContent: 'Novo tópico' })));
  novoTopico.onclick = () => vipFolhaNovoTopico(modeloId, pasta);
  novoTopico.onkeydown = (ev) => { if (ev.key === 'Enter') vipFolhaNovoTopico(modeloId, pasta); };
  return el('div', { className: 'vip-esq' }, topo,
    el('div', { className: 'vip-rola' },
      ...avisos.map((a) => el('div', { className: 'vip-aviso m-0 mt-2 mr-3 mb-2 ml-3 cor-laranja', textContent: a })),
      vipFaixaTopicos(g, r), extra ?? null, ...linhas, novoTopico));
}

// Coluna da direita com um grupo aberto e nenhum tópico escolhido: a faixa do que falta e, num grupo novo, "copiar de…".
// `estreita` = tela de uma coluna: devolve só o que entra no alto da lista (sem o "Escolha um tópico").
function vipDirGrupo(bot, g, estreita) {
  const faixa = vipSlotFaixa();
  const painel = vipGrupoNovo(g) ? vipPainelCopiar(bot, g) : null;
  if (estreita) return el('div', { className: 'pilha gap-0' }, faixa, painel);
  return el('div', { className: 'vip-dir' }, faixa,
    el('div', { className: 'vip-rola' }, painel ?? el('div', { className: 'vip-vazio', textContent: 'Abra um tópico à esquerda. Aí é só escrever, anexar ou usar o 📎.' })));
}

// Grupo que ainda não tem conteúdo: copiar de outro grupo ou escolher o nome do conteúdo (e a região) para ligar.
function vipDirSemPasta(bot, g, estreita) {
  const voltar = estreita ? botao('', 'redondo neutro', vipVoltarAosGrupos, { icone: 'esquerda', title: 'Voltar aos grupos' }) : null;
  return el('div', { className: 'vip-dir' },
    el('div', { className: 'vip-dir-cab' }, voltar, el('span', { className: 'vip-texto cresce minw-0' }, el('strong', { className: 'vip-duas-linhas', textContent: g.titulo }),
      el('span', { className: 'vip-sub', textContent: 'Grupo novo' }))),
    el('div', { className: 'vip-rola' }, el('div', { className: 'vip-corpo' },
      vipPainelCopiar(bot, g),
      el('div', { className: 'cartao pilha gap-2' },
        el('div', { className: 'suave pequeno-texto', textContent: 'Ou diga de qual pasta este grupo é (VIP, PREMIUM…). Grupos da mesma pasta usam as mesmas mídias.' }),
        vipLinhaConfigGrupo(g, { comPasta: true, aoSalvar: () => vipAbrirGrupoPorId(g.id) })))));
}

// ---------- Nível 3: mídias do tópico ----------
// ctx = { modeloId, pasta, topico }: o tópico é o mesmo (a pasta de tópico) em todos os grupos da pasta.
const vipCaminho = (ctx) => `${ctx.pasta}/${ctx.topico}`;

function vipAbrirTopico(pasta, topico) {
  vipTela.zerarCorpo = true;
  Object.assign(vipTela, {
    pasta, topico, conversa: null, destino: null, marcados: [], texto: '', album: false, tambemOutros: false, regiao: 'br', textos: vipTextosVazios(), botaoPadrao: { br: null, gringo: null },
    gruposMarcados: null, botaoPronto: false, rolar: false, previaAberta: false, linkDiferente: false, linksGrupo: {},
  });
  desenhar();
  window.scrollTo(0, 0);
}

// Lê as mídias da pasta (e o que já foi enviado) e os botões lembrados do tópico. `marcar`: nomes novos para já ficarem marcados.
function vipCarregarConversa(ctx, { marcar = [] } = {}) {
  const caminho = vipCaminho(ctx);
  // O histórico é do grupo aberto: pede a conversa dele pelo id do tópico neste grupo.
  const noGrupo = (estado.vip?.modelos?.[ctx.modeloId]?.grupos ?? []).find((g) => String(g.id) === String(vipTela.grupoId));
  const topicoId = noGrupo?.topicos.find((x) => x.pasta && vipMesmaPasta(x.pasta, ctx.topico))?.id ?? null;
  return Promise.all([
    ler('/api/vip/conversa?' + (topicoId != null ? new URLSearchParams({ grupoId: vipTela.grupoId, topicoId }) : new URLSearchParams({ modeloId: ctx.modeloId, pasta: caminho }))),
    ler('/api/vip/destino?' + new URLSearchParams({ modeloId: ctx.modeloId, pasta: caminho })).catch(() => null),
  ]).then(([c, d]) => {
    if (vipTela.pasta !== ctx.pasta || vipTela.topico !== ctx.topico) return;
    vipTela.conversa = c;
    vipTela.destino = d;
    // Primeira leitura do tópico: os botões que ele lembra entram no post (o padrão só vale ao tocar em + Botão).
    if (!vipTela.botaoPronto) {
      vipTela.botaoPronto = true;
      for (const r of ['br', 'gringo']) {
        const lista = d?.botoes?.[r] ?? [];
        const padrao = lista.length === 1 && lista[0].padrao;
        vipTela.botaoPadrao[r] = padrao ? lista[0] : null;
        const lembrados = padrao ? [] : lista;
        vipTela.textos[r].botoes.splice(0, vipTela.textos[r].botoes.length, ...lembrados.map(vipBotaoDaTela));
      }
    }
    // Grupos marcados: só os que ainda existem na pasta (na primeira vez, todos).
    const presentes = new Set((c.grupos ?? []).map((g) => String(g.id)));
    vipTela.gruposMarcados = vipTela.gruposMarcados ? new Set([...vipTela.gruposMarcados].filter((id) => presentes.has(id))) : presentes;
    const nomes = new Set(c.midias.map((m) => m.nome));
    vipTela.marcados = [...vipTela.marcados, ...marcar].filter((n, i, a) => nomes.has(n) && a.indexOf(n) === i);
  }).catch((e) => {
    console.warn('VIP conversa:', e.message);
    if (vipTela.pasta !== ctx.pasta || vipTela.topico !== ctx.topico) return; // erro de um tópico antigo não cai no novo
    vipTela.conversa = { erro: e.message, mensagens: [], midias: [], grupos: [] };
  }).finally(() => { if (vipNaTela()) desenhar(); });
}

// Guarda arquivos do computador na pasta do tópico e já marca para enviar.
async function vipGuardarDoPc(ctx, arquivos) {
  const c = vipTela.conversa;
  if (!c?.pasta) return;
  const nomes = [];
  for (const f of arquivos) {
    if (!DESTINOS_APP.ehFoto(f.name) && !DESTINOS_APP.ehVideo(f.name)) { avisarErro(`${f.name}: só foto ou vídeo.`); continue; }
    try {
      const r = await enviarArquivo('/api/entregaveis/arquivo?' + new URLSearchParams({ modeloId: ctx.modeloId, caminho: c.pasta, nome: f.name }), f);
      nomes.push(r.nome);
    } catch (e) { avisarErro(e.message); }
  }
  if (!nomes.length) return;
  estado.entregaveis = semEntregaveis();
  avisar(`${plural(nomes.length, 'arquivo guardado', 'arquivos guardados')} no tópico.`);
  await vipCarregarConversa(ctx, { marcar: nomes });
}

function vipMini(ctx, f) {
  return miniaturaEntregavel(ctx.modeloId, f.caminho, f);
}

// Mídia grande, com a data e os grupos para onde já foi (tirados do que o app mandou).
function vipVerMidia(m, envios, ctx = null) {
  const grande = m.tipo === 'video'
    ? el('video', { src: m.url, controls: true, playsInline: true, className: 'larg-100p maxh-60vh raio-m fundo-preto' })
    : el('img', { src: m.url, alt: m.nome, className: 'larg-100p maxh-60vh img-contem raio-m' });
  const info = envios.length
    ? envios.map((e) => el('div', { className: 'pequeno-texto', textContent: `Enviado em ${vipDataHora(e.quando)}${e.grupos.length ? ` · ${e.grupos.join(', ')}` : ''}` }))
    : [el('div', { className: 'suave pequeno-texto', textContent: 'Ainda não foi enviado.' })];
  // Abre o Explorador do Windows com este arquivo selecionado (a mídia é de Entregáveis).
  const abrirPasta = ctx && m.caminho ? botao('Abrir pasta', 'neutro', () => mostrarEntregavelNoPc(ctx.modeloId, m.caminho), { icone: 'pasta', title: 'Abre a pasta no Explorador com este arquivo selecionado' }) : null;
  folha(m.nome, [grande, ...info], [abrirPasta, el('span', { className: 'espaco' }), botao('Fechar', 'neutro', () => $('formulario').close())]);
}

// A barra de envio (texto formatado, botões, modelos, grupos destino, prévia e Enviar) fica em vip-post.js.

// Como o tópico está no grupo aberto (nome e ícone do Telegram), lido do resumo do conteúdo; sem ele (ainda carregando), nulo.
function vipTopicoNoGrupo(ctx) {
  const chave = vipChaveResumo(ctx.modeloId, ctx.pasta);
  if (vipTela.resumo[chave] === undefined) vipCarregarResumo(ctx.modeloId, ctx.pasta);
  return vipTela.resumo[chave]?.topicos?.find((x) => vipMesmaPasta(x.nome, ctx.topico))?.porGrupo?.find((x) => String(x.grupoId) === String(vipTela.grupoId)) ?? null;
}

// A coluna da direita com um tópico aberto, igual para todo tópico: o que já foi postado (do mais antigo ao mais novo, rolando até o fim),
// as guardadas que ainda não foram para este grupo e a caixa de envio embaixo, como a do Telegram.
function vipTopicoTela(ctx, estreita) {
  const voltar = estreita ? botao('', 'redondo neutro', () => { Object.assign(vipTela, { topico: null, conversa: null }); desenhar(); }, { icone: 'esquerda', title: 'Voltar aos tópicos do grupo' }) : null;
  const c = vipTela.conversa;
  // O título é o nome do tópico neste grupo, como está no Telegram; a linha de baixo é o grupo por onde ele entrou.
  const aqui = vipTopicoNoGrupo(ctx);
  const grupo = (estado.vip?.modelos?.[ctx.modeloId]?.grupos ?? []).find((x) => String(x.id) === String(vipTela.grupoId));
  const acoes = el('div', { className: 'vip-acoes' },
    botao('⋮', 'redondo neutro', () => vipFolhaMenuTopico(ctx, aqui?.icone?.id ?? '', aqui?.nome || ctx.topico), { title: 'Ver nos Entregáveis, nome e ícone, excluir' }));
  const cabeca = el('div', { className: 'vip-dir-cab' }, voltar, aqui ? vipIconeTopico(aqui) : null,
    el('span', { className: 'vip-texto cresce minw-0' }, el('strong', { className: 'vip-duas-linhas', textContent: aqui?.nome || ctx.topico }),
      el('span', { className: 'vip-sub', textContent: grupo?.titulo ?? ctx.pasta })), acoes);
  const raiz = el('div', { className: 'vip-dir' }, cabeca, vipSlotFaixa());
  if (!c) {
    raiz.append(el('div', { className: 'vip-vazio', textContent: 'Carregando…' }));
    vipCarregarConversa(ctx);
    return raiz;
  }
  if (c.erro) {
    raiz.append(el('div', { className: 'pequeno-texto p-4 cor-laranja', textContent: c.erro }));
    return raiz;
  }
  raiz.append(el('div', { className: 'vip-rola' }, el('div', { className: 'vip-corpo' }, vipHistorico(ctx, c))),
    el('div', { className: 'vip-fixa' }, vipFaixaGuardadas(ctx, c), vipCaixaEnvio(ctx, c)));
  // Soltar arquivos do computador na coluna: guarda na pasta e anexa.
  raiz.ondragover = (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); raiz.style.outline = '2px dashed var(--azul)'; } };
  raiz.ondragleave = (e) => { if (!raiz.contains(e.relatedTarget)) raiz.style.outline = ''; };
  raiz.ondrop = (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    raiz.style.outline = '';
    vipGuardarDoPc(ctx, [...e.dataTransfer.files]);
  };
  return raiz;
}

// ---------- A aba ----------
// Fileira de modelos (só quando há mais de uma): cada uma tem o próprio bot (e os próprios grupos).
function vipFileiraModelos() {
  if (estado.modelos.length < 2) return null;
  return el('div', { className: 'chips mb-1' }, ...estado.modelos.map((m) => {
    const b = el('button', { type: 'button', className: 'chip' }, avatar(m, 22), m.nome);
    b.setAttribute('aria-pressed', m.id === vipTela.modeloId);
    b.onclick = () => {
      if (vipTela.modeloId === m.id) return;
        vipTela.modeloId = m.id;
      Object.assign(vipTela, { grupoId: null, pasta: null, topico: null, semPastaId: null, configurando: false, conversa: null, resumo: {}, erro: '' });
      desenhar();
    };
    return b;
  }));
}

// Tela de uma coluna só (abaixo de 900 px): lista -> conteúdo, com a seta de voltar. Refaz a tela quando a janela passa dessa largura.
const vipMedidaEstreita = matchMedia('(max-width:899px)');
vipMedidaEstreita.addEventListener('change', () => { if (vipNaTela()) desenhar(); });

// A caixa de duas colunas tem a altura da janela (do ponto onde começa até as abas de baixo); cada coluna rola sozinha.
function vipAjustarAltura() {
  const caixa = document.querySelector('.vip-duas');
  if (!caixa) return;
  const abas = $('abas')?.getBoundingClientRect().top ?? window.innerHeight;
  caixa.style.setProperty('--vip-h', `${Math.max(320, Math.floor(abas - caixa.getBoundingClientRect().top - 10))}px`);
}
window.addEventListener('resize', () => { if (vipNaTela()) vipAjustarAltura(); });

function paginaVip() {
  vipTela.vistoEm = Date.now();
  vipLer();
  const v = estado.vip;
  if (v === undefined) return el('div', { className: 'cartao suave', textContent: 'Carregando…' });
  if (!v) {
    return el('div', { className: 'cartao pilha gap-3' }, el('h3', { className: 'm-0 flex alinha-centro gap-2' }, icone('coroa', 18), 'VIP (grupos pagos)'),
      el('span', { className: 'suave', textContent: 'Não consegui ler os bots do VIP.' }),
      el('div', {}, botao('Tentar de novo', 'pequeno neutro', () => { vipLido = false; desenhar(); })));
  }
  if (!estado.modelos.length) {
    return el('div', { className: 'cartao' }, vazio('vip', 'Cadastre uma modelo primeiro', 'Cada modelo tem o próprio bot do VIP.', botao('Ir para Modelos', 'azul', () => irPara('modelos'))));
  }
  // Ao abrir (ou quando o topo muda para uma modelo), começa na modelo do topo, se ela tem VIP. Não volta para o topo.
  if (estado.modeloAtivo !== vipTela.topoVisto) {
    if (estado.modeloAtivo && v.modelos?.[estado.modeloAtivo] && vipTela.modeloId !== estado.modeloAtivo) {
      Object.assign(vipTela, { modeloId: estado.modeloAtivo, grupoId: null, pasta: null, topico: null, semPastaId: null, configurando: false, conversa: null, resumo: {}, erro: '' });
    }
    vipTela.topoVisto = estado.modeloAtivo;
  }
  // Começa na modelo ativa (ou na primeira); se a escolhida sumiu, volta para uma que existe.
  if (!estado.modelos.some((m) => m.id === vipTela.modeloId)) {
    vipTela.modeloId = estado.modelos.some((m) => m.id === estado.modeloAtivo) ? estado.modeloAtivo : estado.modelos[0].id;
  }
  const modeloId = vipTela.modeloId;
  const fileira = vipFileiraModelos();
  const bot = v.modelos?.[modeloId];
  if (!bot?.configurado) return el('div', { className: 'vip-tela' }, vipBotaoMensagens(), fileira, vipPassoToken(modeloId));
  // Uma vez por abertura da aba (por modelo): procura grupos novos sozinho.
  if (!vipTela.procurou[modeloId]) {
    vipTela.procurou[modeloId] = true;
    vipProcurarGrupos(false, modeloId);
  }
  // O grupo aberto some se não está mais ligado a um conteúdo (ex.: saiu do grupo); se mudou de conteúdo, acompanha.
  const aberto = vipTela.grupoId !== null ? (bot.grupos ?? []).find((g) => String(g.id) === String(vipTela.grupoId) && g.pasta) : null;
  if (vipTela.grupoId !== null && !aberto) Object.assign(vipTela, { grupoId: null, pasta: null, topico: null });
  else if (aberto) vipTela.pasta = aberto.pasta;
  const semPasta = vipTela.semPastaId !== null ? (bot.grupos ?? []).find((g) => String(g.id) === String(vipTela.semPastaId) && !g.pasta) : null;
  if (vipTela.semPastaId !== null && !semPasta) vipTela.semPastaId = null;
  const ctx = aberto && vipTela.topico !== null ? { modeloId, pasta: vipTela.pasta, topico: vipTela.topico } : null;
  const estreita = vipMedidaEstreita.matches;
  // Os conteúdos de todos os grupos são lidos uma vez (a lista mostra o que falta e "copiar" mostra os números de cada um).
  for (const p of vipPastasDe(bot)) {
    if (vipTela.resumo[vipChaveResumo(modeloId, p.nome)] === undefined) vipCarregarResumo(modeloId, p.nome);
  }
  let filhos;
  if (aberto) {
    if (estreita) filhos = [ctx ? vipTopicoTela(ctx, true) : vipEsqGrupo(bot, aberto, vipDirGrupo(bot, aberto, true))];
    else filhos = [vipEsqGrupo(bot, aberto, null), ctx ? vipTopicoTela(ctx, false) : vipDirGrupo(bot, aberto, false)];
  } else if (semPasta) {
    filhos = estreita ? [vipDirSemPasta(bot, semPasta, true)] : [vipEsqGrupos(bot, fileira), vipDirSemPasta(bot, semPasta, false)];
  } else {
    filhos = estreita ? [vipEsqGrupos(bot, fileira)] : [vipEsqGrupos(bot, fileira), el('div', { className: 'vip-dir' }, el('div', { className: 'vip-vazio vip-passos' }, el('div', {}, '1. Escolha um grupo.'), el('div', {}, '2. Abra um tópico.'), el('div', {}, '3. Escreva, anexe ou use o 📎.')))];
  }
  const tela = el('div', { className: `vip-duas${estreita ? ' uma' : ''}` }, ...filhos);
  tela.dataset.nivel = ctx ? 'topico' : aberto ? 'grupo' : 'grupos';
  requestAnimationFrame(() => {
    vipAjustarAltura();
    // Abriu um tópico (ou mandou algo): o histórico rola até o fim, como o Telegram, assim que a conversa chegou.
    if (vipTela.zerarCorpo && vipTela.conversa) {
      vipTela.zerarCorpo = false;
      for (const x of document.querySelectorAll('.vip-dir .vip-rola')) x.scrollTop = x.scrollHeight;
    }
  });
  return tela;
}
