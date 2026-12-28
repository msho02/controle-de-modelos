// Roda na página do RunningHub: mostra o botão Salvar e executa a fila de prompts.
(() => {
  if (window.top !== window || window.__controleModelosAtivo) return;
  window.__controleModelosAtivo = true;

  // Os valores comuns com o app vêm de server/public/destinos.js e workflow-comum.js (o app de desktop injeta os dois antes deste).
  const { DESTINOS, ehVideo } = window.DESTINOS_APP;
  const { MAQUINAS: LISTA_MAQUINAS, TITULOS_PADRAO: TITULOS, CAMPO_DO_PAPEL, PAPEIS_DO_TIPO, LEITURA, GATILHO_PADRAO, textosDaLeitura, nosAtivosDaLeitura } = window.WORKFLOW_CONTROLE;
  const FORMATOS = DESTINOS.filter((d) => d.post).map((d) => [d.id, d.nome]);
  const DATASET = ['dataset', 'Dataset (LoRA)'];
  const SHEETS = ['sheets', 'Sheets (swap de vídeo)'];
  // No app de desktop, só as janelas da fila (abertas pelo app) rodam sozinhas; a janela manual não.
  const automatico = Boolean(window.controleApp?.automatico);
  const MAQUINAS = new Map(LISTA_MAQUINAS);
  const ESPERA_TAREFA = 30 * 1000;
  const ESPERA_FIM = 30 * 60 * 1000;
  const ESPERA_APOS_SAIDA = 60 * 1000;
  const CHAVE_PREFERENCIAS = 'controleModelos';

  const estado = {
    rodando: false,
    parar: false,
    // Gerações da fila em andamento nesta página, por taskId; podem ser várias ao mesmo tempo.
    ativas: new Map(),
    // A geração que acabou de ser enviada e ainda espera o taskId do RunningHub.
    pendente: null,
    tipoWorkflow: null,
    controle: null,
    tarefas: new Map(),
    manuais: [],
    daFila: new Set(),
    naFila: 0,
    mensagem: '',
    avisoSalvo: '',
    servidorErro: '',
    destino: [],
    modelos: [],
    modeloId: null,
    aberto: false,
  };
  try {
    const { destino, modeloId } = JSON.parse(localStorage.getItem(CHAVE_PREFERENCIAS) ?? '{}');
    if (Array.isArray(destino)) estado.destino = destino;
    if (typeof modeloId === 'string') estado.modeloId = modeloId;
  } catch (e) {
    console.warn('[Controle de Modelos] Não consegui ler as preferências guardadas', e);
  }
  const guardarPreferencias = () => {
    try {
      const { destino, modeloId } = estado;
      localStorage.setItem(CHAVE_PREFERENCIAS, JSON.stringify({ destino, modeloId }));
    } catch (e) {
      console.warn('[Controle de Modelos] Não consegui guardar as preferências', e);
    }
  };

  const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
  const enviar = (msg) => window.postMessage({ __controleModelos: true, msg }, location.origin);

  let proximoPedido = 1;
  const pedidos = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data?.__controleResposta) return;
    pedidos.get(e.data.id)?.(e.data.resposta);
    pedidos.delete(e.data.id);
  });
  function chamarApi(caminho, corpo, limite = 15000) {
    return new Promise((resolve) => {
      const id = proximoPedido++;
      pedidos.set(id, resolve);
      setTimeout(() => {
        if (pedidos.delete(id)) resolve({ erro: 'O app não respondeu' });
      }, limite);
      window.postMessage({ __controleModelos: true, id, msg: { tipo: 'api', caminho, corpo } }, location.origin);
    });
  }

  const workflowAtual = () => location.pathname.match(/workflow\/(\d+)/)?.[1] ?? null;
  const doWorkflowAtual = (i) => !i.workflowId || i.workflowId === workflowAtual();

  const comfy = () => {
    const quadro = [...document.querySelectorAll('iframe')].find((f) => /comfyui/i.test(f.src));
    try {
      // Só vale com o workflow já carregado (nós no grafo); antes disso a fila espera.
      return quadro?.contentWindow?.app?.graph?._nodes?.length ? quadro.contentWindow : null;
    } catch {
      return null;
    }
  };

  // O RunningHub avisa o fim da tarefa atualizando o histórico; nem sempre dispara os eventos do ComfyUI.
  function lerStatusDasTarefas(texto) {
    if (!estado.ativas.size) return;
    try {
      const { data } = JSON.parse(texto);
      const registros = Array.isArray(data) ? data : data?.records ?? [];
      for (const registro of registros) {
        const ativa = estado.ativas.get(String(registro.taskId));
        const status = String(registro?.taskStatus ?? '');
        if (!ativa || !status || /RUN|QUEUE|WAIT|PEND|CREAT/i.test(status)) continue;
        ativa.terminou = true;
        if (/FAIL|ERROR/i.test(status)) ativa.mensagemErro = 'O RunningHub marcou a tarefa como falha';
      }
    } catch (e) {
      console.warn('[Controle de Modelos] Não consegui ler o status das tarefas', e);
    }
  }

  // O envio da tarefa traz o prompt real; a resposta traz o taskId.
  const proto = XMLHttpRequest.prototype;
  const abrirOriginal = proto.open;
  const enviarOriginal = proto.send;
  proto.open = function (metodo, url) {
    this.__controleUrl = String(url ?? '');
    return abrirOriginal.apply(this, arguments);
  };
  proto.send = function (corpo) {
    let corpoReal = corpo;
    if (/\/output\/v2\/history|\/task\/list/.test(this.__controleUrl)) {
      this.addEventListener('load', () => lerStatusDasTarefas(this.responseText));
    }
    if (/\/task\/create(\?|$)/.test(this.__controleUrl) && typeof corpo === 'string') {
      const pendente = estado.pendente;
      if (pendente?.entrada && !pendente.promptLeitura) {
        try {
          const pedido = JSON.parse(corpo);
          const conteudo = JSON.parse(pedido.promptContent);
          const prompt = trocarEntrada(conteudo.prompt ?? conteudo, pendente.entrada);
          pedido.promptContent = JSON.stringify(conteudo.prompt ? { ...conteudo, prompt } : prompt);
          corpoReal = JSON.stringify(pedido);
        } catch (e) {
          pendente.recusada = e?.message || 'Não consegui ligar a foto ou o ZIP no pedido';
          return;
        }
      }
      if (pendente?.promptLeitura) {
        try {
          const pedido = JSON.parse(corpo);
          const conteudo = JSON.parse(pedido.promptContent);
          pedido.promptContent = JSON.stringify(conteudo.prompt ? { ...conteudo, prompt: pendente.promptLeitura } : pendente.promptLeitura);
          corpoReal = JSON.stringify(pedido);
        } catch {
          pendente.recusada = 'Não consegui preparar o pedido de leitura do ZIP';
          return;
        }
      }
      this.addEventListener('load', () => {
        try {
          const pedido = JSON.parse(corpoReal);
          const resposta = JSON.parse(this.responseText);
          const taskId = resposta?.data?.taskId;
          if (resposta?.code !== 0 || !taskId || !pedido.promptContent) {
            if (pendente) pendente.recusada = resposta?.msg ?? 'O RunningHub recusou a tarefa';
            return;
          }
          const tarefa = {
            tipo: 'tarefa',
            taskId: String(taskId),
            workflowId: pedido.workflowId ?? null,
            workflowNome: document.title || null,
            promptContent: pedido.promptContent,
          };
          if (!pendente?.promptLeitura) estado.tarefas.set(tarefa.taskId, tarefa);
          if (pendente && estado.pendente === pendente && !pendente.taskId) {
            pendente.taskId = tarefa.taskId;
            estado.ativas.set(tarefa.taskId, pendente);
            if (!pendente.promptLeitura) enviar({ ...tarefa, origem: pendente.origem, porFoto: pendente.porFoto || undefined, modeloId: pendente.modeloId ?? undefined, loteId: pendente.loteId ?? undefined });
          }
        } catch (e) {
          console.warn('[Controle de Modelos] Não consegui ler a tarefa', e);
        }
      });
    }
    return corpoReal === corpo ? enviarOriginal.apply(this, arguments) : enviarOriginal.call(this, corpoReal);
  };

  const ehMaster = (no) => /master/i.test(no?.title ?? '') || (estado.nos?.MASTER ?? []).includes(String(no?.id));

  // O nó MASTER é o resultado final; sem ele, vale toda saída, menos o "Save Image" sem nome.
  function deveGuardar(nos, no) {
    if (nos.some(ehMaster)) return ehMaster(no);
    const nomeados = nos.some((n) => /save/i.test(n.type ?? '') && n.title !== 'Save Image');
    return !(nomeados && no?.title === 'Save Image');
  }

  const paraArquivo = (f) => ({ nome: f.filename, url: f.cos_url ?? null, largura: f.width ?? null, altura: f.height ?? null });
  // O MASTER pode ser um Preview Image, que gera arquivo temporário; nos outros nós, só vale a saída final.
  const ehSaidaFinal = (f, no) => f?.filename && (f.type === 'output' || ehMaster(no));

  // O nó cujo título casa com o papel (o "negativo" não vale) e que tem o campo que o papel mexe.
  function acharPorTitulo(nos, papel, campo = CAMPO_DO_PAPEL[papel]) {
    return nos.find((n) => TITULOS[papel].test(n.title ?? '') && !/negativ/i.test(n.title ?? '') && n.widgets?.some((w) => w.name === campo)) ?? null;
  }

  // Cada papel é achado pelo número guardado no cadastro ou, se não houver, pelo título padrão do nó (TITULOS, do workflow-comum.js).
  function acharNo(janela, papel, campo) {
    const ativos = janela.app.graph._nodes.filter((n) => n.mode === 0);
    // O número guardado vale primeiro: o título padrão "CLIP Text Encode (Prompt)" também aparece no negativo.
    const id = estado.nos?.[papel];
    const porNumero = id ? ativos.find((n) => String(n.id) === String(id) && n.widgets?.some((w) => w.name === campo)) : null;
    return porNumero ?? acharPorTitulo(ativos, papel, campo);
  }

  // Mapeia sozinho os números dos nós de um workflow cadastrado, na primeira vez que ele abre.
  // Vale o título padrão; sem ele, o PROMPT é o texto ligado ao "positive" do sampler, o FORMATO é o nó
  // com aspect_ratio e as imagens seguem a ordem dos LoadImage (REFERENCIA, depois ROSTO).
  let mapeado = null;

  function detectarNos(janela) {
    const grafo = janela.app.graph;
    const nos = grafo._nodes.filter((n) => n.mode === 0);
    const temCampo = (n, campo) => n.widgets?.some((w) => w.name === campo);
    const link = (id) => {
      const l = typeof grafo.links?.get === 'function' ? grafo.links.get(id) : grafo.links?.[id];
      return Array.isArray(l) ? { origin_id: l[1] } : l;
    };
    const porId = (id) => grafo._nodes.find((n) => String(n.id) === String(id));
    const achados = {};
    for (const papel of Object.keys(TITULOS)) {
      if (papel === 'PROMPT') continue;
      const n = acharPorTitulo(nos, papel);
      if (n) achados[papel] = String(n.id);
    }
    if (!achados.PROMPT) {
      // Sobe a partir da entrada "positive" do sampler até achar um nó com campo de texto.
      for (const sampler of nos.filter((n) => (n.inputs ?? []).some((i) => i.name === 'positive' && i.link != null))) {
        let fila = [link(sampler.inputs.find((i) => i.name === 'positive').link)?.origin_id];
        for (let passo = 0; passo < 8 && fila.length && !achados.PROMPT; passo++) {
          const proximos = [];
          for (const id of fila) {
            const n = porId(id);
            if (!n) continue;
            if (temCampo(n, 'text') && n.mode === 0) { achados.PROMPT = String(n.id); break; }
            for (const i of n.inputs ?? []) if (i.link != null) proximos.push(link(i.link)?.origin_id);
          }
          fila = proximos;
        }
        if (achados.PROMPT) break;
      }
    }
    if (!achados.PROMPT) {
      const n = acharPorTitulo(nos, 'PROMPT');
      if (n) achados.PROMPT = String(n.id);
    }
    if (!achados.FORMATO) {
      const formatos = nos.filter((n) => temCampo(n, 'aspect_ratio'));
      if (formatos.length === 1) achados.FORMATO = String(formatos[0].id);
    }
    const imagens = nos.filter((n) => /LoadImage/i.test(n.type ?? '') && temCampo(n, 'image')).map((n) => String(n.id)).filter((id) => id !== achados.REFERENCIA && id !== achados.ROSTO);
    if (!achados.REFERENCIA && imagens.length) achados.REFERENCIA = imagens.shift();
    if (!achados.ROSTO && imagens.length) achados.ROSTO = imagens.shift();
    const master = nos.filter((n) => /master/i.test(n.title ?? '')).map((n) => String(n.id));
    if (master.length) achados.MASTER = master;
    return achados;
  }

  async function mapearWorkflow(janela) {
    const id = workflowAtual();
    if (!id || mapeado === id || !estado.tipoWorkflow || !janela.app?.graph?._nodes?.length) return;
    if (estado.tipoWorkflow.startsWith('leitor')) return;
    const faltam = (PAPEIS_DO_TIPO[estado.tipoWorkflow] ?? []).filter((p) => !estado.nos?.[p]);
    if (!faltam.length && estado.nos?.MASTER?.length) {
      mapeado = id;
      return;
    }
    mapeado = id;
    const achados = detectarNos(janela);
    const novos = Object.fromEntries(Object.entries(achados).filter(([papel]) => !estado.nos?.[papel] || (papel === 'MASTER' && !estado.nos.MASTER?.length)));
    if (!Object.keys(novos).length) return;
    const lista = await chamarApi('/api/workflows');
    const cadastro = Array.isArray(lista) ? lista.find((w) => w.id === id) : null;
    if (!cadastro) return;
    const nos = { ...cadastro.nos, ...novos };
    const r = await chamarApi('/api/workflows', { id, nome: cadastro.nome, tipo: cadastro.tipo, nos });
    if (!r?.erro) {
      estado.nos = nos;
      console.info('[Controle de Modelos] Nós mapeados:', nos);
    }
  }

  // Controles que o app mostra em Ajustes › Workflows: LoRA e forças (grupo "lora") e passos, CFG etc. (grupo "ajuste").
  // Os nós dos papéis e a semente ficam de fora: o app já cuida deles ou a semente deve variar sozinha.
  const NOS_LORA = /lora/i;
  const NOS_AJUSTE = /KSampler|SamplerCustom|BasicScheduler|FluxGuidance|ModelSampling|Detailer|ReActor|FaceSwap|InstantID|PuLID|IPAdapter|Upscale/i;
  const CAMPO_IGNORADO = /seed|control_after_generate/i;
  const primitivo = (v) => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string' || typeof v === 'boolean';

  function lerControles(janela) {
    const grafo = janela.app.graph;
    const dosPapeis = new Set(Object.entries(detectarNos(janela)).filter(([p]) => p !== 'MASTER').map(([, id]) => String(id)));
    for (const papel of Object.keys(TITULOS)) {
      const n = acharNo(janela, papel, CAMPO_DO_PAPEL[papel]);
      if (n) dosPapeis.add(String(n.id));
    }
    const controles = [];
    let ajustes = 0;
    for (const no of grafo._nodes) {
      if (no.mode !== 0 || dosPapeis.has(String(no.id))) continue;
      const tipoNo = no.type ?? '';
      const grupo = NOS_LORA.test(tipoNo) ? 'lora' : NOS_AJUSTE.test(tipoNo) ? 'ajuste' : null;
      if (!grupo) continue;
      const base = { no: String(no.id), titulo: no.title || tipoNo, grupo };
      for (const w of no.widgets ?? []) {
        if (!w?.name || CAMPO_IGNORADO.test(w.name) || w.type === 'button') continue;
        const chave = `${no.id}:${w.name}`;
        // rgthree Power Lora Loader: o valor é um objeto { on, lora, strength }.
        if (grupo === 'lora' && w.value && typeof w.value === 'object' && 'lora' in w.value) {
          if (typeof w.value.on === 'boolean') controles.push({ ...base, chave: `${chave}.on`, campo: `${w.name}.on`, tipo: 'simnao', valor: w.value.on });
          if (typeof w.value.lora === 'string') controles.push({ ...base, chave: `${chave}.lora`, campo: `${w.name}.lora`, tipo: 'texto', valor: w.value.lora });
          if (typeof w.value.strength === 'number') controles.push({ ...base, chave: `${chave}.strength`, campo: `${w.name}.strength`, tipo: 'numero', valor: w.value.strength });
          continue;
        }
        if (!primitivo(w.value)) continue;
        const opcoes = Array.isArray(w.options?.values) ? w.options.values : null;
        let controle;
        if (typeof w.value === 'string' && opcoes) controle = { tipo: 'lista', opcoes: opcoes.map(String) };
        else if (typeof w.value === 'number') {
          const o = w.options ?? {};
          const passo = o.step2 ?? (o.step ? o.step / 10 : undefined);
          controle = { tipo: 'numero' };
          for (const [campo, v] of [['min', o.min], ['max', o.max], ['passo', passo]]) if (typeof v === 'number' && Number.isFinite(v)) controle[campo] = v;
        } else if (grupo === 'ajuste') continue;
        else controle = { tipo: typeof w.value === 'boolean' ? 'simnao' : 'texto' };
        if (grupo === 'ajuste') {
          if (ajustes >= 40) continue;
          ajustes++;
        }
        controles.push({ ...base, chave, campo: w.name, valor: w.value, ...controle });
      }
    }
    return controles;
  }

  function montarConferencia(janela) {
    const achados = detectarNos(janela);
    const nos = janela.app.graph._nodes;
    const papeis = {};
    for (const papel of Object.keys(TITULOS)) {
      // O número guardado vale primeiro (acharNo confirma que o nó ainda existe e está ligado).
      const no = acharNo(janela, papel, CAMPO_DO_PAPEL[papel]);
      const id = no ? String(no.id) : achados[papel];
      if (id) papeis[papel] = id;
    }
    const guardados = (estado.nos?.MASTER ?? []).map(String).filter((id) => nos.some((n) => String(n.id) === id && n.mode === 0));
    const master = [...new Set([...guardados, ...(achados.MASTER ?? [])])];
    if (master.length) papeis.MASTER = master;
    // FORMATO não conta como falta: sem ele o app ajusta largura e altura do latente.
    const faltam = (PAPEIS_DO_TIPO[estado.tipoWorkflow] ?? []).filter((p) => p !== 'FORMATO' && !papeis[p]);
    if (!master.length) faltam.push('MASTER');
    const formato = acharNo(janela, 'FORMATO', 'aspect_ratio');
    const valores = formato?.widgets.find((w) => w.name === 'aspect_ratio')?.options?.values;
    const proporcoes = [...new Set((Array.isArray(valores) ? valores : []).map((v) => String(v).split(' ')[0]))];
    return {
      papeis,
      faltam,
      proporcoes,
      zip: Boolean(noZip(janela)),
      executar: [...MAQUINAS.values()].filter((nome) => botaoExecutar(nome)),
      controles: lerControles(janela),
    };
  }

  let conferido = null;
  async function conferirWorkflow(janela, id) {
    // Os botões Executar demoram a aparecer; sem eles a lista "executar" sairia vazia.
    await esperar(() => document.querySelector('.execute-btn-wrap button.run-btn'), 10000);
    if (workflowAtual() !== id) return;
    const r = await chamarApi('/api/workflows/conferencia', { id, conferencia: montarConferencia(janela) });
    if (r?.erro) console.warn('[Controle de Modelos] Não consegui guardar a conferência:', r.erro);
  }

  // Aplica no workflow aberto o que o usuário escolheu no app (LoRA, forças, passos...).
  const ERRO_AJUSTE_NO = (no) => `O ajuste do nó ${no} não entrou: esse nó não está mais ativo no workflow. Abra Ajustes › Workflows, toque em Abrir e conferir e ajuste de novo.`;
  async function aplicarAjustes(janela) {
    // Lê de novo: vale o que o usuário acabou de mudar no app.
    const lista = await chamarApi('/api/workflows');
    const cadastro = Array.isArray(lista) ? lista.find((w) => w.id === workflowAtual()) : null;
    const ajustes = cadastro ? cadastro.ajustes ?? {} : estado.ajustes ?? {};
    if (cadastro) estado.ajustes = ajustes;
    const entradas = Object.entries(ajustes);
    if (!entradas.length) return;
    const nos = janela.app.graph._nodes;
    const itens = [];
    for (const [chave, valor] of entradas) {
      // O campo nunca tem ":" (o número do nó pode ter), então o último ":" separa os dois.
      const corte = chave.lastIndexOf(':');
      const idNo = chave.slice(0, corte);
      const [, campo, parte] = chave.slice(corte + 1).match(/^(.*?)(?:\.(on|lora|strength))?$/);
      const no = nos.find((n) => String(n.id) === idNo);
      if (!no || no.mode !== 0) throw new Error(ERRO_AJUSTE_NO(idNo));
      const widget = no.widgets?.find((w) => w.name === campo);
      if (!widget) throw new Error(ERRO_AJUSTE_NO(idNo));
      const titulo = no.title || no.type;
      const opcoes = widget.options?.values;
      if (!parte && Array.isArray(opcoes) && !opcoes.includes(valor)) {
        throw new Error(`"${valor}" não está na lista do nó ${titulo}. Abra Ajustes › Workflows e escolha outra.`);
      }
      itens.push({ no, campo, parte, valor, titulo });
    }
    // Confere antes de gastar créditos, como o prompt.
    const igual = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);
    await colocarEConferir(janela, itens, { igual, erro: ({ campo, titulo }) => `O ajuste "${campo}" do nó ${titulo} não entrou no workflow` });
  }

  function adicionarManual(item) {
    if (estado.manuais.some((m) => m.arquivo.nome === item.arquivo.nome)) return false;
    if (estado.daFila.has(item.arquivo.nome)) return false;
    estado.manuais.unshift({ ...item, salvo: null, marcado: true });
    estado.manuais = estado.manuais.slice(0, 24);
    return true;
  }

  // Na leitura do ZIP só interessa o texto do nó de resultado; não é imagem para guardar.
  function guardarTextoLeitura(ativa, d) {
    // Status do Qwen (3ª saída do nó 105): o nó 08 do workflow, ou a sonda do modo "só ler" quando o workflow não tem esse nó.
    // Os dois são um "easy showAnything" ligado a essa saída; o pedido diz qual é (todas as strings do evento juntas).
    if (ehNoStatusLeitura(ativa, d.node)) {
      const textos = Object.values(d.output ?? {}).flat(Infinity).filter((t) => typeof t === 'string' && t.trim());
      if (textos.length) ativa.statusQwen = textos.join('\n');
      return;
    }
    if (String(d.node) !== NO_RESULTADO_LEITURA) return;
    ativa.textoLeitura = lerTextoDoNo(d.output);
    if (ativa.textoLeitura) {
      ativa.saidas = 1;
      ativa.ultimaSaida = Date.now();
    }
  }

  function aoExecutar(janela, evento) {
    const d = evento.detail;
    if (!d?.prompt_id || !d.output) return;
    const taskId = String(d.prompt_id);
    const ativa = estado.ativas.get(taskId);
    if (ativa?.promptLeitura) return guardarTextoLeitura(ativa, d);
    const nos = janela.app?.graph?._nodes ?? [];
    const no = nos.find((n) => String(n.id) === String(d.node));
    const titulo = no?.title ?? null;
    if (!deveGuardar(nos, no)) return;
    const arquivos = Object.values(d.output).flat().filter((f) => ehSaidaFinal(f, no)).map(paraArquivo);
    if (!arquivos.length) return;
    const saida = { tipo: 'saida', taskId, noId: String(d.node), noTitulo: titulo };

    if (ativa) {
      arquivos.forEach((a) => estado.daFila.add(a.nome));
      ativa.saidas += arquivos.length;
      ativa.ultimaSaida = Date.now();
      enviar({ ...saida, arquivos, etapa: 'nova', formatos: ativa.formatos, origem: ativa.origem, porFoto: ativa.porFoto || undefined, modeloId: ativa.modeloId ?? undefined, loteId: ativa.loteId ?? undefined, workflowId: workflowAtual() });
      return;
    }
    arquivos.forEach((arquivo) => adicionarManual({ ...saida, arquivo }));
    desenhar();
  }

  // Também lê o que já está nos nós, caso a geração tenha terminado sem o aviso chegar.
  function lerImagensDosNos(janela) {
    if (estado.rodando || estado.ativas.size || automatico) return false;
    const nos = janela.app?.graph?._nodes ?? [];
    let mudou = false;
    for (const no of nos) {
      if (!no.images?.length || !deveGuardar(nos, no)) continue;
      for (const f of no.images.filter((img) => ehSaidaFinal(img, no))) {
        const taskId = `manual-${f.filename}`.replace(/[^\w-]/g, '_').slice(0, 64);
        mudou = adicionarManual({ tipo: 'saida', taskId, noId: String(no.id), noTitulo: no.title ?? null, arquivo: paraArquivo(f), semTarefa: true }) || mudou;
      }
    }
    return mudou;
  }

  function aoTerminar(evento, comErro) {
    const d = evento.detail;
    const ativa = estado.ativas.get(String(d?.prompt_id));
    if (!ativa) return;
    ativa.terminou = true;
    if (comErro) {
      ativa.mensagemErro = d.exception_message ?? 'A tarefa terminou com erro';
      // O evento do ComfyUI traz o nó e o tipo do erro; só guarda o que veio.
      ativa.noErro = d.node_id ?? undefined;
      ativa.tipoNoErro = d.node_type ?? undefined;
      ativa.tipoErro = d.exception_type ?? undefined;
    }
  }

  const conectados = new WeakSet();
  function conectar() {
    const janela = comfy();
    painel.style.display = janela ? 'block' : 'none';
    if (!janela) return;
    if (lerImagensDosNos(janela)) desenhar();
    if (estado.nos) {
      const avisoMapa = (e) => console.warn('[Controle de Modelos] Não consegui mapear os nós', e);
      const id = workflowAtual();
      if (id && conferido !== id && estado.tipoWorkflow && !estado.tipoWorkflow.startsWith('leitor')) {
        // Uma vez por workflow e por carregamento: confere depois do mapeamento. Falha só gera aviso.
        conferido = id;
        mapearWorkflow(janela).catch(avisoMapa)
          .then(() => conferirWorkflow(janela, id))
          .catch((e) => console.warn('[Controle de Modelos] Não consegui conferir o workflow', e));
      } else {
        mapearWorkflow(janela).catch(avisoMapa);
      }
    }
    const api = janela.api ?? janela.app?.api;
    if (!api?.addEventListener || conectados.has(api)) return;
    conectados.add(api);
    api.addEventListener('executed', (e) => aoExecutar(janela, e));
    api.addEventListener('execution_success', (e) => aoTerminar(e, false));
    api.addEventListener('execution_error', (e) => aoTerminar(e, true));
    api.addEventListener('execution_interrupted', (e) => aoTerminar(e, true));
  }

  // Muda o valor do widget de cada item e confere no graphToPrompt, antes de gastar créditos, que ele entrou no pedido.
  // item: { no, campo, valor, parte, avisar }. parte: campo dentro de um valor em forma de objeto (Power Lora Loader).
  // avisar: false não chama o callback do widget (o prompt e a largura/altura do latente nunca chamaram).
  // igual: como comparar o que entrou com o que foi pedido (cada uso tem a sua tolerância). erro: texto do erro de um item que não entrou.
  async function colocarEConferir(janela, itens, { igual = (a, b) => a === b, erro }) {
    for (const { no, campo, valor, parte, avisar = true } of itens) {
      const widget = no.widgets.find((w) => w.name === campo);
      const novo = parte ? { ...widget.value, [parte]: valor } : valor;
      widget.value = novo;
      if (widget.inputEl && typeof novo === 'string') widget.inputEl.value = novo;
      if (avisar) widget.callback?.(novo);
    }
    janela.app.graph.setDirtyCanvas?.(true, true);
    const { output } = await janela.app.graphToPrompt();
    for (const item of itens) {
      const entrou = output[item.no.id]?.inputs?.[item.campo];
      if (!igual(item.parte ? entrou?.[item.parte] : entrou, item.valor)) throw new Error(erro(item));
    }
  }

  async function definirPrompt(janela, texto) {
    const no = acharNo(janela, 'PROMPT', 'text');
    if (!no) throw new Error('Não achei o nó PROMPT no workflow');
    await colocarEConferir(janela, [{ no, campo: 'text', valor: texto, avisar: false }], { erro: () => 'O prompt não entrou no workflow' });
  }

  // Envia a foto original ao RunningHub uma vez por página e coloca o nome no nó de imagem.
  const enviadas = new Map();
  async function enviarFotoOriginal(janela, id) {
    if (enviadas.has(id)) return enviadas.get(id);
    const arquivo = await chamarApi(`/api/originais/arquivo?id=${encodeURIComponent(id)}`, undefined, 120000);
    if (arquivo?.erro || !arquivo?.base64) throw new Error(arquivo?.erro ?? 'Não consegui ler a foto original');
    const binario = atob(arquivo.base64);
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    const corpo = new janela.FormData();
    corpo.append('image', new janela.File([bytes], arquivo.nome, { type: arquivo.mime }));
    corpo.append('type', 'input');
    const resposta = await janela.api.fetchApi('/upload/image', { method: 'POST', body: corpo });
    if (!resposta.ok) throw new Error(`O RunningHub recusou a foto (${resposta.status})`);
    const { name, subfolder } = await resposta.json();
    const nome = subfolder ? `${subfolder}/${name}` : name;
    enviadas.set(id, nome);
    return nome;
  }

  async function definirImagem(janela, papel, id) {
    const no = acharNo(janela, papel, 'image');
    if (!no) throw new Error(`Não achei o nó ${papel} no workflow`);
    const nome = await enviarFotoOriginal(janela, id);
    const valores = no.widgets.find((w) => w.name === 'image').options?.values;
    if (Array.isArray(valores) && !valores.includes(nome)) valores.push(nome);
    await colocarEConferir(janela, [{ no, campo: 'image', valor: nome }], { erro: () => `A foto não entrou no nó ${papel}` });
  }

  // Proporção da imagem (9:16, 3:4...) no nó FORMATO. Sem esse nó, ajusta largura e altura
  // do latente mantendo a quantidade de pixels.
  async function definirProporcao(janela, proporcao) {
    const no = acharNo(janela, 'FORMATO', 'aspect_ratio');
    const itens = [];
    if (no) {
      const widget = no.widgets.find((w) => w.name === 'aspect_ratio');
      const valor = (widget.options?.values ?? []).find((v) => v === proporcao || String(v).startsWith(`${proporcao} `));
      if (!valor) throw new Error(`O workflow não tem a proporção ${proporcao}`);
      itens.push({ no, campo: 'aspect_ratio', valor });
      // Megapixels e múltiplo que o workflow pede para esta proporção (ex.: 9:16 → 2.3 e 64).
      for (const [campo, numero] of Object.entries(estado.ajustesFormato?.[proporcao] ?? {})) {
        if (no.widgets.some((x) => x.name === campo)) itens.push({ no, campo, valor: numero });
      }
    } else {
      const ligado = (n, campo) => (n.inputs ?? []).some((i) => i.name === campo && i.link != null);
      const latentes = janela.app.graph._nodes.filter((n) => n.mode === 0 && /Latent/i.test(n.type ?? '')
        && ['width', 'height'].every((c) => n.widgets?.some((w) => w.name === c) && !ligado(n, c)));
      if (latentes.length !== 1) throw new Error('Não achei o nó FORMATO no workflow');
      const [latente] = latentes;
      const campo = (nome) => latente.widgets.find((w) => w.name === nome);
      const area = campo('width').value * campo('height').value;
      const [a, b] = proporcao.split(':').map(Number);
      const largura = Math.round(Math.sqrt((area * a) / b) / 64) * 64;
      const altura = Math.round(Math.sqrt((area * b) / a) / 64) * 64;
      itens.push({ no: latente, campo: 'width', valor: largura, avisar: false }, { no: latente, campo: 'height', valor: altura, avisar: false });
    }
    // Números podem voltar como texto ("2.3"): vale a diferença mínima.
    const igual = (entrou, valor) => entrou === valor || (typeof valor === 'number' && Math.abs(Number(entrou) - valor) < 1e-6);
    await colocarEConferir(janela, itens, { igual, erro: () => 'A proporção não entrou no workflow' });
  }

  function botaoExecutar(nome) {
    const botoes = [...document.querySelectorAll('.execute-btn-wrap button.run-btn')].filter((botao) => {
      if (!botao.getClientRects().length || getComputedStyle(botao).visibility !== 'visible') return false;
      // O Standard traz o rótulo dentro do botão. Os outros têm o rótulo ao lado.
      const rotulo = botao.querySelector('.plus-tags') ??
        (botao.parentElement.matches('.execute-btn-wrap') ? null : botao.parentElement.querySelector(':scope > .plus-tags'));
      return rotulo?.textContent.trim() === nome;
    });
    const [botao] = botoes;
    return botoes.length === 1 && !botao.disabled && botao.getAttribute('aria-disabled') !== 'true' ? botao : null;
  }

  async function esperar(condicao, limite) {
    const inicio = Date.now();
    while (Date.now() - inicio < limite) {
      if (condicao()) return true;
      await dormir(500);
    }
    return false;
  }

  async function atualizarContagem() {
    const [lista, workflows, controle, modelos] = await Promise.all([chamarApi('/api/fila'), chamarApi('/api/workflows'), chamarApi('/api/controle'), chamarApi('/api/modelos')]);
    if (Array.isArray(modelos)) {
      estado.modelos = modelos;
      if (estado.modeloId && !modelos.some((m) => m.id === estado.modeloId)) estado.modeloId = null;
    }
    if (Array.isArray(lista)) {
      const deste = lista.filter(doWorkflowAtual);
      estado.naFila = deste.filter((i) => i.status === 'aguardando').length;
      estado.presos = estado.rodando || estado.ativas.size ? 0 : deste.filter((i) => i.status === 'rodando').length;
      estado.servidorErro = '';
    } else {
      estado.servidorErro = lista?.erro ?? 'Servidor local indisponível';
    }
    if (Array.isArray(workflows)) {
      const cadastro = workflows.find((w) => w.id === workflowAtual());
      estado.tipoWorkflow = cadastro?.tipo ?? null;
      estado.nos = cadastro?.nos ?? {};
      estado.ajustes = cadastro?.ajustes ?? {};
      estado.ajustesFormato = cadastro?.formatos ?? {};
    }
    if (controle && !controle.erro) estado.controle = controle;
    desenhar();
  }

  // Preencher o workflow e clicar em Executar acontece uma geração por vez;
  // depois do clique, o RunningHub já copiou o pedido e a próxima pode ser preparada.
  let preparo = Promise.resolve();
  function emSequencia(fn) {
    const resultado = preparo.then(fn);
    preparo = resultado.catch(() => {});
    return resultado;
  }

  const NO_RESULTADO_LEITURA = LEITURA.NO_RESULTADO;
  const SEPARADOR_LEITURA = LEITURA.SEPARADOR;
  // Nó de status que não existe no workflow: só vai no pedido do modo "só ler", e só quando o workflow não tem o seu
  // (o "08 · STATUS DO QWEN"), para o RunningHub devolver a 3ª saída (status) do Qwen.
  const NO_SONDA_LEITURA = '9105';
  // O nó de status está no pedido da leitura (ativa.promptLeitura): showAnything com a entrada vinda da saída de status do Qwen.
  const ehNoStatusLeitura = (ativa, id) => {
    const no = ativa.promptLeitura?.[String(id)];
    const origem = no?.class_type === 'easy showAnything' ? no.inputs?.anything : null;
    return Array.isArray(origem) && Number(origem[1]) === LEITURA.SAIDA_STATUS
      && LEITURA.CLASSES[origem[0]] === 'VRGDG_QwenGGUF';
  };
  const lerTextoDoNo = (saida) => (Array.isArray(saida?.text) ? saida.text.flat().find((t) => typeof t === 'string' && t.trim()) : saida?.text) ?? '';

  // As ligações de entrada de um nó do grafo aberto: de que nó e de que saída vem cada uma (o que nosAtivosDaLeitura usa).
  function entradasDoNo(janela, no) {
    const ligacoes = janela.app.graph.links;
    return (no.inputs ?? []).map((entrada) => {
      if (entrada?.link == null) return null;
      const lig = typeof ligacoes?.get === 'function' ? ligacoes.get(entrada.link) : ligacoes?.[entrada.link];
      return lig ? { de: lig.origin_id, saida: lig.origin_slot } : null;
    }).filter(Boolean);
  }

  // Monta somente a parte ZIP dos dois RealSnap. O grafo que fica aberto no site
  // é restaurado antes do clique, e o pedido recebe a saída de texto no lugar do ZIP.
  async function prepararPromptLeitura(janela, item) {
    // Workflow RealSnap ZIP: ZIP (104) → uma foto por vez (120) → Qwen com a regra (105, 122, 123) → textos na ordem (110) →
    // 07 · TEXTO FINAL (125). O pedido liga o 125 direto no 110 (lista crua, separada por marcador); quem casa cada texto
    // com a foto e escolhe o parágrafo é o servidor. Os nós 111, 126 e 112 (Python e prompts.txt) ficam de fora do pedido:
    // podem estar quebrados, com outro tipo ou ter sido apagados do workflow. Ficam ligados, achados pelas ligações do grafo
    // (workflow-comum.js): a cadeia do erro proposital do fim (tudo que recebe a saída do 125, com o que ela precisa), que o
    // usuário pediu para manter, e o nó de status do Qwen. O texto continua vindo só do nó 125; um erro de outro nó é só guardado
    // (noErro, mensagemErro) e, com texto presente, não é falha.
    const classes = LEITURA.CLASSES;
    const nos = janela.app.graph._nodes;
    const porId = new Map(nos.map((no) => [String(no.id), no]));
    const diferentes = Object.entries(classes).filter(([id, tipo]) => porId.get(id)?.type !== tipo)
      .map(([id, tipo]) => `nó ${id}: esperava ${tipo}, achei ${porId.get(id)?.type ?? 'nada'}`);
    if (diferentes.length) {
      throw new Error(`O workflow de leitura mudou (${diferentes.join('; ')}). Confira o cadastro antes de executar.`);
    }
    const { ids, noStatus } = nosAtivosDaLeitura(nos.map((no) => ({ id: no.id, type: no.type, entradas: entradasDoNo(janela, no) })));
    const modos = nos.map((no) => no.mode);
    let output;
    try {
      nos.forEach((no) => { no.mode = ids.has(String(no.id)) ? 0 : 2; });
      ({ output } = await janela.app.graphToPrompt());
    } finally {
      nos.forEach((no, i) => { no.mode = modos[i]; });
    }
    for (const id of ['104', '105', '110', '120', '125']) {
      if (output?.[id]?.class_type !== classes[id]) throw new Error('Não consegui preparar o modo ZIP do workflow');
    }
    if (!Object.values(output['110'].inputs ?? {}).includes(SEPARADOR_LEITURA)) {
      throw new Error('O separador dos textos (nó 110) mudou no workflow de leitura');
    }
    const preparado = await chamarApi('/api/legendas/preparar', { id: item.id, tentativa: item.tentativaLeitura }, 120000);
    if (!preparado?.upload || !preparado.nomes) throw new Error(preparado?.erro ?? 'O ZIP não entrou no RunningHub');
    const prompt = Object.fromEntries(Object.entries(output).filter(([id]) => ids.has(id)));
    Object.assign(prompt['104'].inputs, { upload: preparado.upload, upload_status: 'success' });
    // O texto final (125) é a saída do 110 sem passar pelo 111; o servidor casa cada texto com o nome da foto.
    prompt['125'].inputs = { ...prompt['125'].inputs, anything: ['110', 0] };
    // Nenhum nó do pedido pode apontar para um nó que ficou de fora (o 111, por exemplo).
    for (const no of Object.values(prompt)) {
      for (const [campo, valor] of Object.entries(no.inputs ?? {})) {
        if (Array.isArray(valor) && valor.length === 2 && typeof valor[0] === 'string' && !prompt[valor[0]]) delete no.inputs[campo];
      }
    }
    // Marca única por leitura: sem ela, o RunningHub reaproveita o resultado (cache) e não manda o texto de volta.
    // O Qwen continua podendo reaproveitar o que já leu; só o nó que junta os textos roda de novo.
    // A marca fica num parágrafo à parte; o servidor a tira antes de ler as legendas.
    prompt['110'].inputs.prefix = `${LEITURA.MARCA(item.tentativaLeitura)}\n\n`;
    // Seedream: o pedido leva a regra e a instrução do app nos nós 122 e 123 (o workflow salvo não muda).
    const seedream = textosDaLeitura(item.leitura, preparado.gatilho);
    if (seedream) {
      if (prompt['122']?.inputs) prompt['122'].inputs.value = seedream.regra;
      if (seedream.instrucao && prompt['123']?.inputs) prompt['123'].inputs.value = seedream.instrucao;
    }
    const gatilho = seedream ? seedream.gatilho : preparado.gatilho;
    for (const id of seedream ? ['105'] : ['105', '122', '123']) {
      for (const [campo, valor] of Object.entries(prompt[id]?.inputs ?? {})) {
        if (typeof valor === 'string' && gatilho) prompt[id].inputs[campo] = valor.replaceAll(GATILHO_PADRAO, gatilho);
      }
    }
    // Nova leitura de fotos que falharam: um espaço a mais na instrução faz o Qwen ler de novo em vez de repetir o cache.
    const refeita = item.leitura?.refeita ?? 0;
    if (refeita && typeof prompt['123']?.inputs?.value === 'string') prompt['123'].inputs.value += ' '.repeat(refeita);
    if (item.leitura?.soLer && !noStatus) prompt[NO_SONDA_LEITURA] = { class_type: 'easy showAnything', inputs: { anything: ['105', 2] } };
    return prompt;
  }

  // Workflow com as duas entradas (nó ZIP do RunningHub e REFERENCIA): o pedido liga a que o item usa.
  // ZIP vai inteiro pelo nó ZIP; foto vai pelo REFERENCIA. O grafo aberto no site não muda.
  async function prepararEntrada(janela, item) {
    const zip = noZip(janela);
    const ref = noReferencia(janela);
    if (item.zipFotos?.length) {
      if (!zip) throw new Error('Este workflow não tem o nó ZIP DE FOTOS');
      const r = await chamarApi('/api/fila/zip-fotos', { id: item.id }, 180000);
      if (!r?.upload) throw new Error(r?.erro ?? 'O ZIP não entrou no RunningHub');
      return { usar: String(zip.id), soltar: ref ? String(ref.id) : null, zipId: String(zip.id), upload: r.upload };
    }
    if (!zip || !ref || !item.referencia) return null;
    return { usar: String(ref.id), soltar: String(zip.id) };
  }

  // Os dois nós de entrada, ligados ou em bypass no site.
  function noZip(janela) {
    return janela.app.graph._nodes.find((n) => /^RHUploadZip/.test(n.type ?? '')) ?? null;
  }

  function noReferencia(janela) {
    const nos = janela.app.graph._nodes;
    const temImagem = (n) => n.widgets?.some((w) => w.name === 'image');
    const id = estado.nos?.REFERENCIA;
    return (id ? nos.find((n) => String(n.id) === String(id) && temImagem(n)) : null) ?? acharPorTitulo(nos, 'REFERENCIA');
  }

  // Se o site ficou com o ZIP ou a REFERENCIA em bypass, liga os dois para o pedido ter as ligações;
  // depois o trocarEntrada deixa só o que o item usa. Devolve o que mudou para restaurar.
  function ligarEntradas(janela) {
    const zip = noZip(janela);
    const ref = noReferencia(janela);
    if (!zip || !ref) return [];
    const mudados = [zip, ref].filter((n) => n.mode !== 0).map((n) => [n, n.mode]);
    for (const [n] of mudados) n.mode = 0;
    if (mudados.length) janela.app.graph.setDirtyCanvas?.(true, true);
    return mudados;
  }

  function restaurarModos(janela, mudados) {
    for (const [n, modo] of mudados) n.mode = modo;
    if (mudados.length) janela.app.graph.setDirtyCanvas?.(true, true);
  }

  function trocarEntrada(prompt, entrada) {
    const novo = JSON.parse(JSON.stringify(prompt));
    if (!novo[entrada.usar]) throw new Error('O nó da foto ou do ZIP não está no pedido');
    if (entrada.soltar) {
      for (const no of Object.values(novo)) {
        for (const [campo, valor] of Object.entries(no?.inputs ?? {})) {
          if (Array.isArray(valor) && String(valor[0]) === entrada.soltar) no.inputs[campo] = [entrada.usar, valor[1]];
        }
      }
      delete novo[entrada.soltar];
    }
    // Nada mais lê a entrada escolhida: o site ficou sem ligação dela até a imagem base.
    if (!Object.values(novo).some((no) => Object.values(no?.inputs ?? {}).some((v) => Array.isArray(v) && String(v[0]) === entrada.usar))) {
      throw new Error('A foto ou o ZIP não está ligado a nada no workflow');
    }
    if (entrada.upload) Object.assign(novo[entrada.zipId].inputs, { upload: entrada.upload, upload_status: 'success' });
    return novo;
  }

  async function janelaPronta() {
    const janela = comfy();
    if (!janela) throw new Error('O workflow não está aberto');
    if (!estado.nos) await atualizarContagem();
    return janela;
  }

  // Confere a máquina escolhida no app, acha o botão Executar dela e clica. "preparar" devolve o que o pedido leva
  // no lugar do grafo aberto no site: { promptLeitura } (leitura do ZIP) ou { entrada } (foto ou ZIP trocados).
  async function clicarExecutar(janela, item, preparar) {
    // Leia a escolha mais recente antes de procurar o botão desta geração.
    const controle = await chamarApi('/api/controle');
    if (!controle || controle.erro) throw new Error('Não consegui consultar o modo do RunningHub');
    estado.controle = controle;
    const nome = MAQUINAS.get(controle.maquina);
    if (!nome) throw new Error('Escolha o modo do RunningHub antes de rodar a fila');
    await esperar(() => botaoExecutar(nome), ESPERA_TAREFA);
    const botao = botaoExecutar(nome);
    if (!botao) throw new Error(`O botão Executar de ${nome} não está disponível`);

    const { promptLeitura = null, entrada = null } = await preparar();
    const referencia = item.referenciaOrigem || item.referencia;
    const nova = {
      promptLeitura,
      entrada,
      porFoto: !!item.zipFotos?.length,
      origem: referencia || item.rosto ? { referencia, rosto: item.rosto } : null,
      taskId: null,
      saidas: 0,
      terminou: false,
      mensagemErro: null,
      recusada: null,
      formatos: item.formatos.length ? item.formatos : estado.destino,
      modeloId: item.modeloId ?? null,
      loteId: item.loteId ?? null,
    };
    estado.pendente = nova;
    const serializar = janela.app.graphToPrompt;
    if (promptLeitura) janela.app.graphToPrompt = async function () {
      const original = await serializar.apply(this, arguments);
      return { ...original, output: promptLeitura };
    };
    else if (entrada) janela.app.graphToPrompt = async function () {
      const original = await serializar.apply(this, arguments);
      return { ...original, output: trocarEntrada(original.output, entrada) };
    };
    try {
      botao.click();
      await esperar(() => nova.taskId || nova.recusada, ESPERA_TAREFA);
    } finally {
      if (promptLeitura || entrada) janela.app.graphToPrompt = serializar;
      estado.pendente = null;
    }
    if (!nova.taskId) throw new Error(nova.recusada ?? 'A tarefa não foi criada. Confira no RunningHub antes de continuar');
    return nova;
  }

  // Item de geração (prompt e/ou fotos): preenche o workflow, confere e clica em Executar.
  async function iniciarGeracao(item) {
    const janela = await janelaPronta();
    // Faceswap com ZIP e REFERENCIA: liga (tira do bypass) os dois nós só durante o pedido.
    const religados = ligarEntradas(janela);
    try {
      if (item.texto) await definirPrompt(janela, item.texto);
      if (item.proporcao) await definirProporcao(janela, item.proporcao);
      if (item.referencia) await definirImagem(janela, 'REFERENCIA', item.referencia);
      if (item.rosto) await definirImagem(janela, 'ROSTO', item.rosto);
      await aplicarAjustes(janela);
      return await clicarExecutar(janela, item, async () => ({ entrada: await prepararEntrada(janela, item) }));
    } finally {
      restaurarModos(janela, religados);
    }
  }

  // Item de leitura do ZIP de fotos (legendas): o grafo aberto não muda; o pedido leva só a parte de leitura.
  async function iniciarLeitura(item) {
    const janela = await janelaPronta();
    return clicarExecutar(janela, item, async () => ({ promptLeitura: await prepararPromptLeitura(janela, item) }));
  }

  // Se o resultado saiu e o fim não foi avisado, segue depois de um tempo em vez de travar o lote.
  async function esperarFim(ativa) {
    const acabou = () => ativa.terminou || (ativa.saidas && Date.now() - ativa.ultimaSaida > ESPERA_APOS_SAIDA);
    if (!(await esperar(acabou, ESPERA_FIM))) {
      throw Object.assign(new Error('A geração passou de 30 minutos'), { taskId: ativa.taskId });
    }
    await dormir(1000);
  }

  async function concluirLeitura(item, ativa) {
    // O fim pode ser avisado antes do texto do nó 125 chegar; espera um pouco por ele.
    if (!ativa.textoLeitura) await esperar(() => ativa.textoLeitura, 5000);
    if (!ativa.textoLeitura) {
      try {
        const api = comfy()?.api;
        const historico = await Promise.race([api?.getHistory?.(ativa.taskId), dormir(5000)]);
        ativa.textoLeitura = lerTextoDoNo(historico?.[ativa.taskId]?.outputs?.[NO_RESULTADO_LEITURA] ?? historico?.outputs?.[NO_RESULTADO_LEITURA]);
      } catch (e) {
        console.warn('[Controle de Modelos] Não consegui ler o histórico da leitura', e);
      }
    }
    const resultado = await chamarApi('/api/legendas/resultado', { id: item.id, tentativa: item.tentativaLeitura, taskId: ativa.taskId, texto: ativa.textoLeitura ?? '',
      regra: ativa.promptLeitura['122']?.inputs?.value ?? '', erroExecucao: ativa.mensagemErro ?? null, noErro: ativa.noErro, tipoNoErro: ativa.tipoNoErro,
      tipoErro: ativa.tipoErro, statusQwen: ativa.statusQwen }, 120000);
    if (!resultado?.ok) throw Object.assign(new Error(resultado?.erro ?? 'Não consegui guardar as legendas'), { taskId: ativa.taskId });
    return ativa.taskId;
  }

  function concluirGeracao(ativa) {
    // Erro depois do resultado final é normal nesses workflows; sem resultado, é falha de verdade.
    if (!ativa.saidas) {
      throw Object.assign(new Error(ativa.mensagemErro ?? 'A geração terminou sem imagens'), { taskId: ativa.taskId });
    }
    return ativa.taskId;
  }

  async function executarItem(item) {
    const ativa = await emSequencia(() => (item.leitura ? iniciarLeitura(item) : iniciarGeracao(item)));
    try {
      await esperarFim(ativa);
      return item.leitura ? await concluirLeitura(item, ativa) : concluirGeracao(ativa);
    } finally {
      estado.ativas.delete(ativa.taskId);
    }
  }

  // Pede o próximo item deste workflow. O modo manual (botão Rodar fila da janela) ignora o liga/desliga da fila do app.
  const proximoItem = (manual) => chamarApi('/api/fila/proximo', { workflowId: workflowAtual(), ...(manual ? { manual: true } : {}) });

  // Gera um item e conta o resultado ao app; devolve se deu certo. Em falha, o modo decide o que parar:
  // o manual para só o lote desta janela; o automático desliga a fila inteira, para não gastar créditos à toa.
  async function processarItem(item, { manual }) {
    try {
      const taskId = await executarItem(item);
      if (!item.leitura) await chamarApi('/api/fila/item', { id: item.id, acao: 'feito', taskId });
      return true;
    } catch (e) {
      if (manual) {
        estado.mensagem = `Parei por segurança: ${e.message}`;
        estado.parar = true;
      } else {
        estado.falhou = true;
      }
      await chamarApi('/api/fila/item', { id: item.id, acao: 'erro', taskId: e.taskId, erro: e.message });
      if (!manual) await chamarApi('/api/controle', { ligado: false, motivo: `${document.title}: ${e.message}` });
      return false;
    }
  }

  // Modo automático: enquanto a fila estiver ligada no app, pega itens deste workflow
  // e dispara até o limite do plano, somando as gerações de todas as janelas.
  let buscando = false;
  async function cicloAutomatico() {
    if (buscando || !comfy()) return;
    buscando = true;
    try {
      while (true) {
        const controle = await chamarApi('/api/controle');
        if (controle?.erro) return;
        estado.controle = controle;
        // Depois de uma falha, só volta a pegar itens quando a fila for desligada e ligada de novo.
        if (!controle.ligado) estado.falhou = false;
        // O RunningHub roda uma geração por janela; o app abre mais janelas para rodar várias ao mesmo tempo.
        if (!controle.ligado || estado.falhou || estado.ativas.size || estado.pendente) break;
        const { item } = await proximoItem(false);
        if (!item) break;
        processarItem(item, { manual: false }).then(desenhar);
        // Espera o clique desta antes de pedir a próxima, para contar a vaga certa.
        await preparo;
      }
    } finally {
      buscando = false;
      desenhar();
    }
  }

  // Só leitura, para o app de desktop: esta janela está no meio de uma geração (ou prestes a começar uma)?
  // Fechar nesse momento perderia a geração.
  window.__controleOcupado = () => Boolean(estado.ativas.size || estado.pendente || buscando || estado.rodando);
  // Só leitura, para o app de desktop: o workflow já carregou nesta janela? (Sem isso por minutos, o app mostra a janela escondida.)
  window.__controlePronto = () => Boolean(comfy());

  async function rodarFila(quantidade) {
    estado.rodando = true;
    estado.parar = false;
    let feitos = 0;
    estado.mensagem = 'Iniciando…';
    desenhar();
    while (!estado.parar && feitos < quantidade) {
      const { item, erro } = await proximoItem(true);
      if (erro) {
        estado.mensagem = `Servidor local: ${erro}`;
        break;
      }
      if (!item) {
        estado.mensagem = 'A fila acabou.';
        break;
      }
      estado.mensagem = `Gerando ${feitos + 1} de ${quantidade}…`;
      desenhar();
      if (await processarItem(item, { manual: true })) feitos++;
      await atualizarContagem();
      if (!estado.parar) await dormir(3000);
    }
    if (estado.parar && !/^Parei/.test(estado.mensagem)) estado.mensagem = `Parado. ${feitos} gerado(s).`;
    else if (!estado.parar && feitos >= quantidade) estado.mensagem = `Lote concluído: ${feitos} gerado(s).`;
    estado.rodando = false;
    await atualizarContagem();
  }

  async function tarefaDe(item) {
    const conhecida = estado.tarefas.get(item.taskId);
    if (conhecida) return conhecida;
    // Sem o envio original, usa o prompt que está no workflow agora.
    const janela = comfy();
    if (!janela) return null;
    const { output } = await janela.app.graphToPrompt();
    const tarefa = {
      tipo: 'tarefa',
      taskId: item.taskId,
      workflowId: workflowAtual(),
      workflowNome: document.title || null,
      promptContent: JSON.stringify({ prompt: output }),
    };
    estado.tarefas.set(item.taskId, tarefa);
    return tarefa;
  }

  async function salvarSelecionadas(destino, nomeDestino) {
    const itens = estado.manuais.filter((m) => m.marcado && !m.salvo);
    if (!itens.length) return;
    for (const item of itens) {
      const tarefa = await tarefaDe(item);
      if (tarefa && !tarefa.enviada) {
        tarefa.enviada = true;
        const { enviada, ...corpo } = tarefa;
        enviar({ ...corpo, modeloId: estado.modeloId ?? undefined });
      }
      const { arquivo, salvo, marcado, semTarefa, ...saida } = item;
      enviar({ ...saida, arquivos: [arquivo], etapa: destino ? 'pronta' : 'aprovada', formatos: destino ? [destino] : [], modeloId: estado.modeloId ?? undefined });
      item.salvo = nomeDestino;
    }
    estado.avisoSalvo = itens.length === 1 ? `Salva em ${nomeDestino}.` : `${itens.length} salvas em ${nomeDestino}.`;
    desenhar();
  }

  function miniatura(arquivo) {
    if (!arquivo.url) return '';
    return ehVideo(arquivo.nome)
      ? `${arquivo.url}?ci-process=snapshot&time=0&format=jpg`
      : `${arquivo.url}?imageMogr2/thumbnail/240x/format/jpeg/ignore-error/1`;
  }

  const painel = document.createElement('div');
  painel.id = 'controle-modelos-painel';
  painel.style.cssText = 'position:fixed;left:50px;top:50%;transform:translateY(-50%);z-index:2147483000;display:none';
  const sombra = painel.attachShadow({ mode: 'open' });
  const ESTILO = `
    * { box-sizing:border-box; font:13px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif; -webkit-font-smoothing:antialiased; }
    .conjunto { display:flex; align-items:center; gap:10px; }
    .lateral { position:relative; padding:14px 8px; writing-mode:vertical-rl; transform:rotate(180deg); color:#fff; background:#0a84ff; border:0; border-radius:12px; box-shadow:0 6px 20px rgba(10,132,255,.35); font-weight:600; letter-spacing:.02em; cursor:pointer; }
    .lateral:hover { background:#0077ed; }
    .contador { position:absolute; left:-7px; bottom:-7px; min-width:20px; padding:1px 5px; writing-mode:horizontal-tb; transform:rotate(180deg); color:#fff; background:#ff3b30; border:2px solid #fff; border-radius:999px; font-size:11px; font-weight:600; text-align:center; }
    .caixa { width:300px; max-height:80vh; overflow:auto; color:#1d1d1f; background:rgba(255,255,255,.86); backdrop-filter:saturate(180%) blur(24px); border:1px solid rgba(0,0,0,.08); border-radius:18px; box-shadow:0 20px 50px rgba(0,0,0,.28); }
    .topo { position:sticky; top:0; z-index:1; display:flex; justify-content:space-between; align-items:center; gap:8px; padding:12px 14px; background:rgba(255,255,255,.7); backdrop-filter:blur(20px); border-bottom:1px solid rgba(0,0,0,.06); font-weight:600; font-size:14px; }
    .secao { display:flex; flex-direction:column; gap:9px; padding:12px 14px; border-bottom:1px solid rgba(0,0,0,.06); }
    .secao:last-child { border-bottom:0; }
    .titulo { font-weight:600; }
    .suave { color:#6e6e73; overflow-wrap:anywhere; }
    .alerta { color:#ff3b30; overflow-wrap:anywhere; }
    .ok { color:#248a3d; font-weight:500; }
    .linha { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
    button, select, input { color:inherit; background:rgba(118,118,128,.12); border:0; border-radius:9px; padding:6px 10px; }
    button { cursor:pointer; font-weight:500; }
    button:hover:not(:disabled) { background:rgba(118,118,128,.2); }
    button:disabled { opacity:.4; cursor:not-allowed; }
    label.linha select { flex:1; }
    input { width:60px; }
    .chip[aria-pressed="true"], .primario { color:#fff; background:#0a84ff; }
    .primario:hover:not(:disabled) { background:#0077ed; }
    .grade { display:grid; grid-template-columns:repeat(3,1fr); gap:6px; }
    .miniatura { position:relative; display:block; width:100%; padding:0; overflow:hidden; background:#000; border:0; border-radius:10px; outline:3px solid transparent; outline-offset:-3px; }
    .miniatura[aria-pressed="true"] { outline-color:#0a84ff; }
    .miniatura img { display:block; width:100%; aspect-ratio:3/4; object-fit:cover; }
    .selo { position:absolute; left:4px; right:4px; bottom:4px; padding:2px 4px; color:#fff; background:rgba(0,0,0,.55); backdrop-filter:blur(8px); border-radius:6px; font-size:10px; font-weight:600; text-align:center; overflow-wrap:anywhere; }
    .destinos { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
    .destinos .primario { padding:9px 8px; }
  `;

  function el(tag, props = {}, ...filhos) {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...filhos.filter((f) => f !== null));
    return n;
  }

  let quantidadeEscolhida = null;

  function secaoSalvar() {
    const naoSalvas = estado.manuais.filter((m) => !m.salvo);
    const marcadas = naoSalvas.filter((m) => m.marcado);
    const opcoes = estado.tipoWorkflow === 'faceswap' ? [...FORMATOS, DATASET, SHEETS] : [...FORMATOS, SHEETS];
    const destinos = opcoes.map(([id, nome]) => {
      const botao = el('button', { className: 'primario', textContent: nome, disabled: !marcadas.length });
      botao.onclick = () => salvarSelecionadas(id, nome);
      return botao;
    });
    const semDestino = el('button', { textContent: 'Decidir depois', disabled: !marcadas.length, title: 'Salva em Aprovadas, sem destino' });
    semDestino.onclick = () => salvarSelecionadas(null, 'Aprovadas');

    if (!estado.manuais.length) {
      return el('div', { className: 'secao' },
        el('div', { className: 'suave', textContent: 'Nenhuma imagem nesta página ainda. Clique em Executar e ela aparece aqui.' }));
    }
    const modelo = estado.modelos.length ? el('select', { title: 'Modelo destas imagens' },
      el('option', { value: '', textContent: 'Sem modelo' }),
      ...estado.modelos.map((m) => el('option', { value: m.id, textContent: m.nome }))) : null;
    if (modelo) {
      modelo.value = estado.modeloId ?? '';
      modelo.onchange = () => {
        estado.modeloId = modelo.value || null;
        guardarPreferencias();
      };
    }
    return el('div', { className: 'secao' },
      el('div', { className: 'suave', textContent: 'Toque na imagem para marcar ou desmarcar.' }),
      el('div', { className: 'grade' }, ...estado.manuais.map((m) => {
        const botao = el('button', { className: 'miniatura', title: m.arquivo.nome, disabled: !!m.salvo },
          el('img', { src: miniatura(m.arquivo), alt: m.arquivo.nome, loading: 'lazy' }),
          m.salvo ? el('span', { className: 'selo', textContent: m.salvo }) : null);
        botao.setAttribute('aria-pressed', !m.salvo && m.marcado);
        botao.onclick = () => {
          m.marcado = !m.marcado;
          desenhar();
        };
        return botao;
      })),
      modelo ? el('label', { className: 'linha' }, el('span', { className: 'titulo', textContent: 'Modelo' }), modelo) : null,
      el('div', { className: 'titulo', textContent: 'Salvar em' }),
      el('div', { className: 'destinos' }, ...destinos),
      semDestino,
      estado.avisoSalvo ? el('div', { className: 'ok', textContent: estado.avisoSalvo }) : null,
    );
  }

  function secaoFila() {
    if (automatico) {
      const c = estado.controle;
      if (!c) return null;
      const texto = c.ligado
        ? `Fila ligada: ${estado.ativas.size} gerando nesta janela, ${c.rodando ?? 0} de ${c.limite} no total.`
        : c.motivo ? `Fila parada: ${c.motivo}` : `Fila desligada. ${estado.naFila} aguardando neste workflow; inicie pelo app.`;
      return el('div', { className: 'secao' }, el('div', { className: c.motivo && !c.ligado ? 'alerta' : 'suave', textContent: texto }));
    }
    if (!estado.naFila && !estado.rodando && !estado.mensagem && !estado.presos) return null;
    const chips = el('div', { className: 'linha' }, ...FORMATOS.map(([id, nome]) => {
      const chip = el('button', { className: 'chip', textContent: nome, disabled: estado.rodando });
      chip.setAttribute('aria-pressed', estado.destino.includes(id));
      chip.onclick = () => {
        estado.destino = estado.destino.includes(id) ? estado.destino.filter((x) => x !== id) : [...estado.destino, id];
        guardarPreferencias();
        desenhar();
      };
      return chip;
    }));
    const plano = el('select', { disabled: estado.rodando, title: 'Modo do RunningHub (a mesma escolha do app)' },
      el('option', { value: '', textContent: 'Escolha o modo', disabled: true }),
      ...Array.from(MAQUINAS, ([id, nome]) => el('option', { value: id, textContent: nome })));
    plano.value = estado.controle?.maquina ?? '';
    plano.onchange = async () => {
      const r = await chamarApi('/api/controle', { maquina: plano.value });
      if (r && !r.erro) estado.controle = r;
      desenhar();
    };
    const quantidade = el('input', { type: 'number', min: 1, disabled: estado.rodando, title: 'Quantos prompts rodar neste lote' });
    quantidade.value = quantidadeEscolhida ?? Math.min(estado.naFila, 10);
    quantidade.oninput = () => (quantidadeEscolhida = Number(quantidade.value) || null);
    const acao = estado.rodando
      ? el('button', { textContent: estado.parar ? 'Parando…' : 'Parar depois desta', disabled: estado.parar })
      : el('button', { className: 'primario', textContent: 'Rodar fila', disabled: !estado.naFila || !MAQUINAS.has(estado.controle?.maquina) });
    acao.onclick = () => {
      if (estado.rodando) {
        estado.parar = true;
        desenhar();
      } else {
        rodarFila(Math.max(1, Number(quantidade.value) || 1));
      }
    };
    return el('div', { className: 'secao' },
      el('div', { className: 'titulo', textContent: `Fila deste workflow: ${estado.naFila} aguardando` }),
      el('div', { className: 'suave', textContent: 'Destino dos prompts que vieram sem destino:' }),
      chips,
      el('div', { className: 'linha' }, plano, 'Rodar', quantidade, acao),
      estado.mensagem ? el('div', { className: 'suave', textContent: estado.mensagem }) : null,
      estado.presos ? el('div', { className: 'alerta', textContent: `${estado.presos} item(ns) ficaram em "Gerando" sem terminar. Confira na aba Fila do app antes de gerar de novo.` }) : null,
    );
  }

  function desenhar() {
    // Não redesenha o campo de quantidade enquanto ele está sendo editado.
    if (sombra.activeElement?.tagName === 'INPUT') return;
    const pendentes = estado.manuais.filter((m) => !m.salvo).length;
    const lateral = el('button', { className: 'lateral', textContent: 'Salvar', title: 'Salvar imagens no Controle de Modelos' },
      pendentes ? el('span', { className: 'contador', textContent: pendentes }) : null);
    lateral.onclick = () => {
      estado.aberto = !estado.aberto;
      estado.avisoSalvo = '';
      desenhar();
    };
    const conjunto = el('div', { className: 'conjunto' }, lateral);
    if (estado.aberto) {
      const fechar = el('button', { textContent: 'Fechar' });
      fechar.onclick = () => {
        estado.aberto = false;
        desenhar();
      };
      const abrirApp = el('button', { textContent: 'Abrir o app' });
      abrirApp.onclick = () => enviar({ tipo: 'abrirApp' });
      conjunto.append(el('div', { className: 'caixa' },
        el('div', { className: 'topo' }, 'Controle de Modelos', fechar),
        estado.servidorErro ? el('div', { className: 'secao alerta', textContent: estado.servidorErro }) : null,
        secaoSalvar(),
        secaoFila(),
        el('div', { className: 'secao' }, abrirApp),
      ));
    }
    sombra.replaceChildren(el('style', { textContent: ESTILO }), conjunto);
  }

  function iniciar() {
    document.documentElement.append(painel);
    desenhar();
    conectar();
    setInterval(conectar, 2000);
    atualizarContagem();
    setInterval(() => {
      if (!estado.rodando) atualizarContagem();
    }, 15000);
    if (automatico) setInterval(cicloAutomatico, 4000);
    // Às vezes a página do workflow abre em branco (sem o editor). Recarrega sozinha, até 3 vezes seguidas.
    if (workflowAtual()) {
      setTimeout(() => {
        const chave = 'controle-recargas';
        let vezes = 0;
        try { vezes = Number(sessionStorage.getItem(chave) ?? 0); } catch {}
        if (comfy()) {
          try { sessionStorage.removeItem(chave); } catch {}
          return;
        }
        const temEditor = [...document.querySelectorAll('iframe')].some((f) => /comfyui/i.test(f.src));
        if (!temEditor && vezes < 3) {
          try { sessionStorage.setItem(chave, String(vezes + 1)); } catch {}
          location.reload();
        }
      }, 45000);
    }
  }
  iniciar();
})();
