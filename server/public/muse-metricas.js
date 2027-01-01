// Painel do Instagram alimentado exclusivamente por relatórios do Muse.
(() => {
  const coresClaras = { views: '#2563eb', likes: '#7c3aed', comentarios: '#b45309', compartilhamentos: '#0f766e', salvamentos: '#be185d', alcance: '#0369a1' };
  const coresEscuras = { views: '#60a5fa', likes: '#a78bfa', comentarios: '#fbbf24', compartilhamentos: '#2dd4bf', salvamentos: '#f472b6', alcance: '#38bdf8' };
  const cores = () => document.documentElement.dataset.tema === 'escuro' ? coresEscuras : coresClaras;
  const token = (nome) => getComputedStyle(document.documentElement).getPropertyValue(nome).trim();
  const nomes = { views: 'Views', likes: 'Curtidas', comentarios: 'Comentários', compartilhamentos: 'Compartilhamentos', salvamentos: 'Salvamentos', alcance: 'Alcance', seguidores: 'Seguidores', visitasPerfil: 'Visitas ao perfil', cliques: 'Cliques', tempoMedioSegundos: 'Tempo médio', retencaoPercentual: 'Retenção' };
  const formatoPost = { reel: 'Reel', feed: 'Feed', carrossel: 'Carrossel', stories: 'Story' };
  const camposInteracao = ['likes', 'comentarios', 'compartilhamentos', 'salvamentos'];
  const cache = new Map();
  const graficos = new Set();
  let contas = [];
  const nf = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  const compacto = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
  const numero = (n, abreviar = false) => typeof n === 'number' && Number.isFinite(n) ? (abreviar && n >= 1000 ? compacto : nf).format(n) : '—';
  const presente = (v) => typeof v === 'number' && Number.isFinite(v);
  const diaTexto = (dia) => dia ? dia.slice(8, 10) + '/' + dia.slice(5, 7) : '—';
  const dataTexto = (v) => v ? new Date(v).toLocaleDateString('pt-BR') : '—';
  const quandoTexto = (v) => v ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
  const soma = (vs) => { const dados = vs.filter(presente); return dados.length ? dados.reduce((a, b) => a + b, 0) : null; };
  const interacoes = (m = {}) => soma(camposInteracao.map((k) => m[k]));
  const ultimoValor = (pontos, campo) => [...pontos].reverse().find((p) => presente(p.metricas?.[campo]))?.metricas[campo] ?? null;
  const ultimoPost = (p) => p.serie.reduce((m, x) => ({ ...m, ...x.metricas }), {});
  const node = (tag, classe, valor) => el(tag, { className: classe, ...(valor === undefined ? {} : { textContent: valor }) });

  function instrucaoDadosMuse(usuario) {
    return `\n\nDADOS PARA O PAINEL: depois do relatório em português, inclua um único objeto JSON entre os marcadores CDM_METRICAS_BEGIN e CDM_METRICAS_END. Se responder por e-mail, use o assunto [CDM-METRICAS] @${usuario} e inclua o JSON no corpo do e-mail, além do texto. Não envie apenas um anexo. Use este formato (substitua as datas e os campos pelos dados reais):\n` +
      `CDM_METRICAS_BEGIN\n{"versao":1,"conta":"@${usuario}","coletadoEm":"DATA_HORA_ISO_COM_FUSO","dias":[{"dia":"AAAA-MM-DD","metricas":{"views":null,"likes":null,"comentarios":null,"compartilhamentos":null,"salvamentos":null,"alcance":null,"seguidores":null,"visitasPerfil":null,"cliques":null}}],"posts":[{"id":"ID_ESTAVEL","link":"PERMALINK_DO_POST","titulo":"LEGENDA_OU_TITULO","tipo":"reel","publicadoEm":"DATA_HORA_ISO_COM_FUSO","metricas":{"views":null,"likes":null,"comentarios":null,"compartilhamentos":null,"salvamentos":null,"alcance":null,"tempoMedioSegundos":null,"retencaoPercentual":null},"historico":[]}],"resumo":"","alertas":[],"recomendacoes":[]}\nCDM_METRICAS_END\n` +
      'Em dias, envie os números reais de cada dia disponível dos últimos 30 dias, sem misturar métricas acumuladas de períodos diferentes. Seguidores é o total observado no dia. Em posts, informe todos os posts recentes disponíveis, com métricas acumuladas no momento da coleta, um id estável por post, o permalink quando disponível (sem parâmetros), e tipo reel, feed, carrossel ou stories. Se o link ou a data de publicação não estiver disponível, omita o campo. Se houver histórico real de um post, inclua pontos com coletadoEm e metricas; se não houver, use []. Use números JSON, sem separador de milhar e sem símbolo de porcentagem. Use null ou omita qualquer métrica sem dados e não invente zeros, publicações, links ou histórico.';
  }

  function limparGraficosMetricas() {
    for (const chart of graficos) chart.destroy();
    graficos.clear();
  }

  function criarGrafico(container, type, labels, datasets, options = {}) {
    if (!window.Chart) return container.append(node('div', 'mx-empty', 'Biblioteca de gráficos indisponível.'));
    const canvas = el('canvas', { role: 'img', ariaLabel: 'Gráfico interativo de desempenho' });
    container.append(canvas);
    requestAnimationFrame(() => {
      if (!canvas.isConnected) return;
      Chart.defaults.font.family = token('--fonte');
      const texto = token('--texto');
      const suave = token('--texto2');
      const linha = token('--linha');
      const fundo = token('--cartao');
      const chart = new Chart(canvas, {
        type, data: { labels, datasets },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false, spanGaps: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { display: datasets.length > 1, position: 'bottom', labels: { color: suave, usePointStyle: true, boxWidth: 9, font: { size: 11 } } }, tooltip: { backgroundColor: fundo, titleColor: texto, bodyColor: texto, borderColor: linha, borderWidth: 1, cornerRadius: 4, padding: 10, callbacks: { label: c => `${c.dataset.label}: ${numero(c.parsed.y ?? c.parsed.x)}` } } },
          scales: { x: { ticks: { color: suave, maxTicksLimit: 12 }, grid: { display: false } }, y: { beginAtZero: true, ticks: { color: suave, callback: v => numero(v, true) }, grid: { color: linha } } },
          ...options,
        },
      });
      graficos.add(chart);
      document.fonts.ready.then(() => { if (graficos.has(chart) && canvas.isConnected) chart.update('none'); });
    });
  }

  function serie(pontos, campos, tipo = 'line') {
    return campos.filter((k) => pontos.some((p) => presente(p.metricas?.[k]))).map((k) => ({
      label: nomes[k], data: pontos.map((p) => p.metricas?.[k] ?? null), borderColor: cores()[k] ?? cores().views, backgroundColor: (cores()[k] ?? cores().views) + (tipo === 'bar' ? 'c0' : '20'),
      pointRadius: pontos.length < 31 ? 2.5 : 0, pointHoverRadius: 5, borderWidth: 2.2, tension: 0.25, fill: tipo === 'line' && campos.length === 1, borderRadius: 4,
    }));
  }

  function faixaDias(dados, periodo) {
    if (!dados.dias.length) return [];
    const ultimo = dados.dias.at(-1).dia;
    const ini = new Date(`${ultimo}T00:00:00Z`);
    ini.setUTCDate(ini.getUTCDate() - periodo + 1);
    const porDia = new Map(dados.dias.map(d => [d.dia,d]));
    return Array.from({length:periodo}, (_,i)=>{
      const dia = new Date(ini.getTime()+i*86400000).toISOString().slice(0,10);
      return porDia.get(dia) ?? {dia,metricas:{}};
    });
  }

  function cardTitulo(titulo, descricao) {
    return el('div', { className: 'mx-card-head' }, node('h3', '', titulo), descricao ? node('span', 'mx-muted', descricao) : null);
  }

  function vazioGrafico(texto) { return node('div', 'mx-empty', texto); }

  function kpi(titulo, valor, legenda, color) {
    const card = el('div', { className: 'mx-kpi' }, el('div', { className: 'mx-kpi-label' }, el('span', { className:'mx-dot', style:`background:${color}` }), titulo),
      node('strong', 'mx-kpi-value', numero(valor, true)), node('span', 'mx-muted', legenda));
    card.title = numero(valor);
    return card;
  }

  function painelKPIs(dias) {
    const total = (campo) => soma(dias.map(d => d.metricas?.[campo]));
    const seguidores = ultimoValor(dias, 'seguidores');
    const cobertura = (campo) => {const n = dias.filter(d => presente(d.metricas?.[campo])).length; return n ? `${n} dia(s) com dados` : 'Sem dados';};
    const eng = soma(dias.map(d => interacoes(d.metricas)));
    const ini = dias.find(d => presente(d.metricas?.seguidores))?.metricas.seguidores;
    const variacao = presente(seguidores) && presente(ini) && dias.filter(d => presente(d.metricas?.seguidores)).length > 1 ? seguidores - ini : null;
    return el('div', { className: 'mx-kpis' },
      kpi('Views', total('views'), cobertura('views'), cores().views), kpi('Curtidas', total('likes'), cobertura('likes'), cores().likes),
      kpi('Comentários', total('comentarios'), cobertura('comentarios'), cores().comentarios), kpi('Interações registradas', eng, 'Curtidas, comentários, compartilhamentos e salvamentos', cores().compartilhamentos),
      kpi('Seguidores', seguidores, variacao === null ? 'Última medição' : `${variacao > 0 ? '+' : ''}${numero(variacao)} no período`, cores().alcance));
  }

  function painelTendencia(dias) {
    const views = el('div', { className: 'mx-chart mx-chart-main' });
    const interacao = el('div', { className: 'mx-chart mx-chart-interaction' });
    const labels = dias.map(d => diaTexto(d.dia));
    const v = serie(dias, ['views']);
    if (v.length) criarGrafico(views, 'line', labels, v); else views.append(vazioGrafico('Aguardando views por dia.'));
    const s = serie(dias, camposInteracao);
    if (s.length) criarGrafico(interacao, 'line', labels, s); else interacao.append(vazioGrafico('Aguardando métricas de interação.'));
    return el('div', { className: 'mx-trends' }, el('section', { className:'mx-card' }, cardTitulo('Evolução de views', 'Por dia'), views),
      el('section', { className:'mx-card' }, cardTitulo('Interações', 'Por dia'), interacao));
  }

  function painelPicos(dias) {
    const pontos = dias.map(d => ({ ...d, interacoes: interacoes(d.metricas) })).filter(d => presente(d.interacoes));
    const maior = pontos.slice().sort((a,b)=>b.interacoes-a.interacoes)[0];
    const viewsDia = dias.filter(d=>presente(d.metricas?.views)).slice().sort((a,b)=>b.metricas.views-a.metricas.views)[0];
    const grafico = el('div', { className: 'mx-chart mx-chart-peak' });
    if (pontos.length) criarGrafico(grafico, 'bar', pontos.map(d=>diaTexto(d.dia)), [{ label:'Interações registradas', data:pontos.map(d=>d.interacoes), backgroundColor:pontos.map(d=>d.dia===maior.dia?cores().views:cores().views+'66'), borderRadius:5, maxBarThickness:22 }]);
    else grafico.append(vazioGrafico('O pico aparece quando o Muse informar interações por dia.'));
    return el('section', { className:'mx-card mx-peak' }, cardTitulo('Picos de desempenho', 'Maiores dias do período'), el('div', { className:'mx-peak-stats' },
      el('div', {}, node('span','mx-muted','Pico de interações'), node('strong','mx-peak-number', maior ? numero(maior.interacoes) : '—'), node('span','mx-muted', maior ? diaTexto(maior.dia) : 'Sem dados')),
      el('div', {}, node('span','mx-muted','Pico de views'), node('strong','mx-peak-number', viewsDia ? numero(viewsDia.metricas.views) : '—'), node('span','mx-muted', viewsDia ? diaTexto(viewsDia.dia) : 'Sem dados'))), grafico);
  }

  function painelRanking(posts, escolher) {
    const classificados = posts.filter(p=>presente(ultimoPost(p).views)).sort((a,b)=>ultimoPost(b).views-ultimoPost(a).views).slice(0,5);
    const max = classificados[0] ? ultimoPost(classificados[0]).views : 0;
    return el('section', { className:'mx-card mx-ranking' }, cardTitulo('Top publicações', 'Ranking por views acumuladas'), classificados.length ? el('div', { className:'mx-ranking-list' }, ...classificados.map(p=>{
      const v = ultimoPost(p).views;
      const b = el('button', { type:'button', className:'mx-rank-row', onclick:()=>escolher(p.id) },
        el('div', { className:'mx-rank-line' }, node('span','mx-rank-title', p.titulo || formatoPost[p.tipo] || 'Publicação'), node('strong','',numero(v,true))),
        el('div', { className:'mx-bar-track' }, el('div', { className:'mx-bar-fill', style:`width:${max ? v/max*100:0}%` })));
      b.title = numero(v); return b;
    })) : vazioGrafico('O ranking será preenchido com os dados das publicações.'));
  }

  function painelPosts(posts, selecionado, escolher, controles) {
    const p = posts.find(x=>x.id === selecionado) ?? posts[0];
    const tabela = el('div', { className:'mx-post-list' }, ...posts.map(item=>{
      const m = ultimoPost(item);
      const b = el('button', {type:'button',className:'mx-post-row',onclick:()=>escolher(item.id)},
        el('span',{className:`mx-format mx-format-${item.tipo||'feed'}`},formatoPost[item.tipo]||'Post'),
        el('div',{className:'mx-post-name'},node('strong','',item.titulo||'Publicação'),node('span','mx-muted',dataTexto(item.publicadoEm))),
        node('span','mx-post-count',numero(m.views,true)),node('span','mx-post-count',numero(m.likes,true)),node('span','mx-post-count',numero(m.comentarios,true)));
      b.setAttribute('aria-pressed',String(p?.id===item.id));return b;
    }));
    const lista = el('section',{className:'mx-card mx-posts'},cardTitulo('Publicações da conta',`${posts.length} post(s) exibidos`),controles,
      posts.length ? el('div',{className:'mx-post-header'},node('span','','Formato'),node('span','','Publicação'),node('span','','Views'),node('span','','Likes'),node('span','','Comentários')) : vazioGrafico('Importe um relatório com os posts da conta.'),tabela);
    if (!p) return lista;
    const m = ultimoPost(p);
    const historico = el('div',{className:'mx-chart mx-chart-post'});
    const seriePost = serie(p.serie,['views']);
    if (p.serie.length > 1 && seriePost.length) criarGrafico(historico,'line',p.serie.map(x=>quandoTexto(x.coletadoEm)),seriePost);
    else historico.append(vazioGrafico('A evolução aparece após duas coletas de views deste post.'));
    const historicoInteracao = el('div',{className:'mx-chart mx-chart-post'});
    const pontos = serie(p.serie,camposInteracao);
    if (p.serie.length > 1 && pontos.length) criarGrafico(historicoInteracao,'line',p.serie.map(x=>quandoTexto(x.coletadoEm)),pontos);
    else historicoInteracao.append(vazioGrafico('Aguardando histórico de interações.'));
    const comuns = camposInteracao.filter(k=>p.serie.every(x=>presente(x.metricas?.[k])));
    const saltos = comuns.length ? p.serie.slice(1).map((x,i)=>{const delta=comuns.map(k=>x.metricas[k]-p.serie[i].metricas[k]);return { quando:x.coletadoEm, valor:delta.every(n=>n>=0)?soma(delta):null};}).filter(x=>presente(x.valor)) : [];
    const pico = saltos.slice().sort((a,b)=>b.valor-a.valor)[0];
    const mostrarMetrica = (k) => el('div',{className:'mx-post-stat'},node('span','mx-muted',nomes[k]),node('strong','',numero(m[k],true)+(presente(m[k])&&k==='retencaoPercentual'?'%':presente(m[k])&&k==='tempoMedioSegundos'?'s':'')));
    const detalhe = el('section',{className:'mx-card mx-post-detail'},
      el('div',{className:'mx-card-head'},node('h3','','Desempenho do post'),p.link?botao('Copiar link','pequeno neutro',async()=>{await navigator.clipboard.writeText(p.link);avisar('Link copiado.')},{icone:'copiar'}):null),
      node('div','mx-post-title',p.titulo||formatoPost[p.tipo]||'Publicação'),node('span','mx-muted',`${formatoPost[p.tipo]||'Post'} · ${dataTexto(p.publicadoEm)} · ${p.serie.length} coleta(s)`),
      el('div',{className:'mx-post-stats'},...['views','likes','comentarios','compartilhamentos','salvamentos','alcance','tempoMedioSegundos','retencaoPercentual'].map(mostrarMetrica)),
      pico ? el('div',{className:'mx-pico-post'},node('strong','',`+${numero(pico.valor)} interações`),node('span','mx-muted',`Maior variação entre coletas · ${quandoTexto(pico.quando)}`)):null,
      cardTitulo('Evolução de views'),historico,cardTitulo('Evolução das interações'),historicoInteracao);
    return el('div',{className:'mx-post-grid'},lista,detalhe);
  }

  function painelInsights(dados) {
    const rel = dados.relatorio;
    if (!rel || (!rel.resumo && !rel.alertas.length && !rel.recomendacoes.length)) return null;
    return el('section',{className:'mx-card mx-insights'},cardTitulo('Análise do Muse',quandoTexto(rel.coletadoEm)),
      rel.resumo?node('p','mx-summary',rel.resumo):null,rel.alertas.length?el('div',{className:'mx-insight-block'},node('h4','','Alertas'),...rel.alertas.map(x=>node('p','mx-warning',x))):null,
      rel.recomendacoes.length?el('div',{className:'mx-insight-block'},node('h4','','O que fazer a seguir'),...rel.recomendacoes.map(x=>node('p','',x))):null);
  }

  function paginaMetricasInsta() {
    const raiz = el('div',{className:'mx-dashboard'});
    let id = lerLocal('museConta',null), periodo = Number(lerLocal('museMetricasPeriodo',30)) || 30, selecionado = lerLocal('museMetricasPost','');
    let dados = cache.get(id) ?? null, falha = '', importando = false;
    let postTipo=lerLocal('museMetricasTipo','todos'), postOrdem=lerLocal('museMetricasOrdem','views'), buscaPost='';
    const atualizar = async (forcar = false) => {
      const contaId = id;
      if (!contaId) return;
      try {
        const novos = await ler('/api/muse/metricas?contaId='+encodeURIComponent(contaId));
        cache.set(contaId,novos);
        if(id!==contaId || !raiz.isConnected) return;
        const mudou = JSON.stringify(dados)!==JSON.stringify(novos);
        dados=novos; falha='';
        if (mudou||forcar) render();
      } catch(e){ if(id===contaId && raiz.isConnected){falha=e.message;render();} }
    };
    const escolherPost = (postId) => { selecionado=postId; gravarLocal('museMetricasPost',postId);render(); };
    const abrirImportacao = (conta) => {
      const entrada=el('textarea',{className:'campo',rows:11,placeholder:'Cole a resposta do Muse contendo CDM_METRICAS_BEGIN / CDM_METRICAS_END, ou o JSON.'});
      const arquivo=el('input',{type:'file',accept:'.json,.txt,application/json,text/plain'});
      arquivo.onchange=async()=>{const f=arquivo.files[0];if(f)entrada.value=await f.text();};
      const salvar=botao('Importar métricas','azul',(ev)=>comBotao(ev.currentTarget,async()=>{
        if(importando||!entrada.value.trim())return avisar('Cole o relatório do Muse.');
        importando=true;
        try{const r=await postar('/api/muse/metricas/importar',{contaId:conta.id,relatorio:entrada.value});dialogo.close();avisar(r.alterado?`Importado: ${r.dias} dia(s) · ${r.posts} post(s).`:'Este relatório já estava no histórico.');await atualizar(true);}finally{importando=false;}
      }));
      const dialogo=folha(`Importar relatório · @${conta.usuario}`,[el('p',{className:'suave pequeno-texto',textContent:'O Muse precisa devolver o formato de dados solicitado. O painel valida o @ antes de adicionar ao histórico.'}),arquivo,entrada],[botao('Cancelar','neutro',()=>dialogo.close()),salvar]);
    };
    const copiarPedido = async (conta,recorrente) => {
      const pedido=pedidoRelatorioMuse(conta,recorrente);
      if(conta.museEmail&&window.controleMuse){const r=await window.controleMuse.email(conta.id,pedido);if(r.erro)throw new Error(r.erro);avisar('Rascunho preparado. Envie pelo e-mail verificado do Muse.');}
      else {await navigator.clipboard.writeText(pedido);avisar('Pedido copiado. Cole no Muse para receber o relatório e os dados do painel.');}
    };
    const render=()=>{
      limparGraficosMetricas();
      const conta=contas.find(c=>c.id===id);
      const seletor=el('select',{className:'mx-account-select',ariaLabel:'Selecionar conta'},...contas.map(c=>el('option',{value:c.id,textContent:`@${c.usuario} · ${modelo(c.modeloId)?.nome??''}`})));
      if(id)seletor.value=id;
      seletor.onchange=()=>{id=seletor.value;gravarLocal('museConta',id);selecionado='';dados=cache.get(id)??null;buscaPost='';render();atualizar(true);};
      const periodos=segmentado([['7','7 dias'],['30','30 dias'],['90','90 dias']],String(periodo),v=>{periodo=Number(v);gravarLocal('museMetricasPeriodo',periodo);render();});
      periodos.classList.add('mx-period');
      const header=el('header',{className:'mx-header'},el('div',{},node('h1','','Desempenho'),node('p','mx-muted',dados?.ultimaColeta?`Última coleta do Muse: ${quandoTexto(dados.ultimaColeta)}`:'Aguardando o primeiro relatório do Muse.')),
        el('div',{className:'mx-controls'},contas.length?seletor:null,periodos,conta?botao('Importar relatório','azul',(ev)=>abrirImportacao(conta),{icone:'baixar'}):null));
      if(!conta){trocarFilhos(raiz,header,el('section',{className:'mx-card mx-empty-large'},node('h2','','Selecione ou cadastre uma conta'),node('p','mx-muted','Cadastre o @ em Insta › Muse para visualizar o desempenho dela.'),botao('Cadastrar conta','azul',()=>{gravarLocal('instaParte','muse');desenhar();})));return;}
      const sync = el('div',{className:'mx-sync'},node('span','mx-muted',dados?.ultimaSincronia?`Mail: ${quandoTexto(dados.ultimaSincronia)}`:'Muse Mail · aguarda sincronização'),
        botao('Pedido diário 21h','pequeno neutro',(ev)=>comBotao(ev.currentTarget,()=>copiarPedido(conta,true)),{icone:'copiar'}),botao('Pedido de hoje','pequeno neutro',(ev)=>comBotao(ev.currentTarget,()=>copiarPedido(conta,false)),{icone:'copiar'}),
        conta.museEmail&&window.controleMuse?botao('Sincronizar Mail','pequeno neutro',(ev)=>comBotao(ev.currentTarget,async()=>{const r=await window.controleMuse.sincronizarMetricas(conta.id);if(r.erro)throw new Error(r.erro);avisar(`${r.importados} relatório(s) novo(s), ${r.lidos} recebido(s).`);await atualizar(true);})):null,
        conta.museEmail&&window.controleMuse?botao(dados?.autoMail?'Automático: ligado':'Ativar automático','pequeno neutro',(ev)=>comBotao(ev.currentTarget,async()=>{const ligado=!dados?.autoMail;const r=await window.controleMuse.automaticoMetricas(conta.id,ligado);if(r.erro)throw new Error(r.erro);await atualizar(true);avisar(ligado?'Sincronização a cada 5 minutos enquanto o app estiver aberto.':'Sincronização automática desativada.');})):null);
      const avisoMail = !conta.museEmail ? node('p','mx-note','Configure o endereço Muse Mail da conta para receber e sincronizar os relatórios. A importação manual já funciona.') : dados?.erroSincronia ? node('p','mx-note',dados.erroSincronia) : null;
      if(!dados){trocarFilhos(raiz,header,sync,avisoMail,el('div',{className:'mx-card mx-empty-large'},node('h3','',falha||'Carregando relatório...')));return;}
      const dias=faixaDias(dados,periodo);
      const posts=dados.posts.slice().sort((a,b)=>(b.publicadoEm||b.atualizadoEm||'').localeCompare(a.publicadoEm||a.atualizadoEm||''));
      const filtrados=posts.filter(p=>(postTipo==='todos'||p.tipo===postTipo)&&(!buscaPost||`${p.titulo} ${p.link}`.toLowerCase().includes(buscaPost.toLowerCase())));
      if(postOrdem!=='recentes') filtrados.sort((a,b)=>(ultimoPost(b)[postOrdem]??-1)-(ultimoPost(a)[postOrdem]??-1));
      const tipo=el('select',{ariaLabel:'Formato da publicação'},...Object.entries({todos:'Todos os formatos',...formatoPost}).map(([k,v])=>el('option',{value:k,textContent:v})));
      tipo.value=postTipo;tipo.onchange=()=>{postTipo=tipo.value;gravarLocal('museMetricasTipo',postTipo);render();};
      const ordem=el('select',{ariaLabel:'Ordenar publicações'},...Object.entries({views:'Mais views',likes:'Mais curtidas',comentarios:'Mais comentários',recentes:'Mais recentes'}).map(([k,v])=>el('option',{value:k,textContent:v})));
      ordem.value=postOrdem;ordem.onchange=()=>{postOrdem=ordem.value;gravarLocal('museMetricasOrdem',postOrdem);render();};
      const busca=el('input',{type:'search',value:buscaPost,placeholder:'Buscar publicação',ariaLabel:'Buscar publicação'});
      busca.onchange=()=>{buscaPost=busca.value;render();};
      const controles=el('div',{className:'mx-post-controls'},tipo,ordem,busca);
      trocarFilhos(raiz,header,sync,avisoMail,painelKPIs(dias),!dados.ultimaColeta?node('div','mx-note','Sem dados importados. O painel vai preencher os gráficos quando receber o primeiro relatório da conta.'):null,painelTendencia(dias),el('div',{className:'mx-bottom'},painelPicos(dias),painelRanking(posts,(postId)=>{postTipo='todos';buscaPost='';escolherPost(postId);})),painelPosts(filtrados,selecionado,escolherPost,controles),painelInsights(dados));
    };
    render();
    ler('/api/muse/contas').then(d=>{if(!raiz.isConnected)return;contas=d.contas??[];if(!contas.some(c=>c.id===id))id=contas[0]?.id??null;if(id)gravarLocal('museConta',id);dados=cache.get(id)??null;render();if(id)atualizar(true);}).catch(e=>{if(raiz.isConnected){falha=e.message;render();}});
    const temaMudou = () => { if (raiz.isConnected) render(); else document.removeEventListener('tema-controle-alterado', temaMudou); };
    document.addEventListener('tema-controle-alterado', temaMudou);
    const timer=setInterval(()=>{if(!raiz.isConnected){clearInterval(timer);document.removeEventListener('tema-controle-alterado', temaMudou);}else if(!importando)atualizar();},30000);
    return raiz;
  }

  Object.assign(window,{paginaMetricasInsta,limparGraficosMetricas,instrucaoDadosMuse});
})();
