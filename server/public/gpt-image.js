// Aba de geração por referência do GPT Image. O Codex roda no PC que hospeda o app.
(() => {
  const rascunho = { foto: null, ajuste: '', fonte: null, busca: '', limite: 60, enviando: false };
  let atualizarFormulario = () => {};

  const ROTA_MODELADOR = '/api/codex/imagem/modelador';
  const ROTULOS_MODELADOR = { padrao: 'RealSnap v41 (padrão)', personalizado: 'Personalizado' };
  const rotuloModelador = () => ROTULOS_MODELADOR[estado.codex.modeladorGptImage] ?? ROTULOS_MODELADOR.padrao;

  const originalComoReferencia = (o) => ({ chave: `original:${o.id}`, nome: o.nome, url: o.url, dados: { originalId: o.id } });
  const capturaComoReferencia = (i) => ({ chave: chaveDe(i), nome: i.nome, url: urlDe(i), miniatura: urlMiniatura(i), dados: { taskId: i.c.taskId, nome: i.nome } });

  function trocarFoto(foto) {
    if (rascunho.foto?.arquivo) URL.revokeObjectURL(rascunho.foto.url);
    rascunho.foto = foto;
    atualizarFormulario();
  }

  function atualizarRotuloModelador() {
    for (const atual of document.querySelectorAll('[data-modelador-imagem]')) atual.textContent = rotuloModelador();
  }

  async function abrirModelador() {
    const entrada = estado.modoGerar;
    const dados = await ler(ROTA_MODELADOR);
    if (estado.pagina !== 'gerar' || estado.modoGerar !== entrada) return;
    estado.codex.modeladorGptImage = dados.modo;
    atualizarRotuloModelador();

    let modo = dados.modo;
    let personalizado = dados.personalizado || dados.padrao;
    const prompt = el('textarea', { className: 'campo', rows: 14, maxLength: dados.limite, spellcheck: false });
    const salvar = botao('Salvar modelador', 'azul', (ev) => comBotao(ev.currentTarget, async () => {
      const config = modo === 'personalizado' ? { modo, personalizado } : { modo };
      const salvo = await postar(ROTA_MODELADOR, config);
      estado.codex.modeladorGptImage = salvo.modo;
      atualizarRotuloModelador();
      if (prompt.isConnected && dialogo.open) dialogo.close();
      avisar('Modelador salvo.');
    }));
    const opcoes = segmentado(Object.entries(ROTULOS_MODELADOR), modo, (v) => {
      modo = v;
      desenharPrompt();
    });
    prompt.oninput = () => {
      if (modo === 'personalizado') personalizado = prompt.value;
      salvar.disabled = modo === 'personalizado' && !personalizado.trim();
    };

    function desenharPrompt() {
      prompt.readOnly = modo === 'padrao';
      prompt.value = prompt.readOnly ? dados.padrao : personalizado;
      salvar.disabled = modo === 'personalizado' && !personalizado.trim();
    }

    desenharPrompt();
    const dialogo = folha('Modelador da imagem', [opcoes,
      el('div', { className: 'suave pequeno-texto', textContent: 'Estas instruções guiam a leitura da foto no RealSnap e no GPT Image. O celular visível segue o iPhone 14 Pro Max branco.' }),
      campo('Prompt do modelador', prompt)],
    [botao('Cancelar', 'neutro', () => dialogo.close()), salvar]);
  }

  function controleModeladorImagem() {
    const atual = el('span', { className: 'suave pequeno-texto', textContent: rotuloModelador() });
    atual.dataset.modeladorImagem = '';
    return el('div', { className: 'linha-form' },
      el('span', { className: 'suave pequeno-texto', textContent: 'Modelador da imagem' }), atual,
      botao('Trocar modelador', 'pequeno neutro', (ev) => comBotao(ev.currentTarget, abrirModelador), { icone: 'ajustes' }));
  }

  function bibliotecaDeReferencias() {
    const fontes = {
      originais: estado.originais.filter((o) => o.tipo === 'referencia' && DESTINOS_APP.ehFoto(o.arquivo)).slice().reverse().map(originalComoReferencia),
      biblioteca: estado.itens.filter((i) => arquivoLocalDisponivel(i) && DESTINOS_APP.ehFoto(i.nome)).slice().reverse().map(capturaComoReferencia),
    };
    let fonte = rascunho.fonte ?? (fontes.originais.length || !fontes.biblioteca.length ? 'originais' : 'biblioteca');
    const busca = el('input', { type: 'search', className: 'campo maxw-260', value: rascunho.busca, placeholder: 'Buscar foto pelo nome' });
    busca.setAttribute('aria-label', 'Buscar foto pelo nome');
    busca.dataset.livre = 'true';
    const grade = el('div', { className: 'grade-sheets col-84 maxh-240' });
    const vazio = el('div', { className: 'suave pequeno-texto' });
    const mais = botao('Mostrar mais', 'pequeno', () => { rascunho.limite += 60; desenharFotos(); });
    const abas = segmentado([['originais', 'Referências'], ['biblioteca', 'Fotos']], fonte, (v) => {
      rascunho.fonte = fonte = v;
      rascunho.limite = 60;
      grade.scrollTop = 0;
      desenharFotos();
    });
    busca.oninput = () => {
      rascunho.busca = busca.value;
      rascunho.limite = 60;
      grade.scrollTop = 0;
      desenharFotos();
    };

    function marcarReferencia() {
      for (const b of grade.children) {
        b.setAttribute('aria-pressed', String(b.dataset.referencia === rascunho.foto?.chave));
        b.disabled = rascunho.enviando;
      }
    }

    function desenharFotos() {
      const termo = rascunho.busca.trim().toLowerCase();
      const fotos = fontes[fonte].filter((o) => o.nome.toLowerCase().includes(termo));
      const posicao = grade.scrollTop;
      const cards = fotos.slice(0, rascunho.limite).map((o) => {
        const img = el('img', { src: o.miniatura ?? o.url, alt: '', loading: 'lazy' });
        if (o.miniatura) img.onerror = () => { img.onerror = null; img.src = o.url; };
        const b = el('button', { type: 'button', className: 'sheet-opcao', title: o.nome }, img, el('span', { className: 'nome-opcao', textContent: o.nome }));
        b.dataset.referencia = o.chave;
        b.onclick = () => trocarFoto(o);
        return b;
      });
      trocarFilhos(grade, ...cards);
      grade.style.display = cards.length ? '' : 'none';
      grade.scrollTop = posicao;
      vazio.hidden = fotos.length > 0;
      vazio.textContent = termo ? 'Nenhuma foto com esse nome.' : 'Nenhuma foto nesta parte da Biblioteca.';
      mais.hidden = fotos.length <= rascunho.limite;
      marcarReferencia();
    }
    desenharFotos();
    return { painel: el('div', { className: 'pilha gap-2' }, el('h2', { className: 'm-0', textContent: 'Biblioteca de referências' }),
      el('div', { className: 'linha-form' }, abas, busca), grade, vazio, mais), marcarReferencia };
  }

  function paginaGptImage(modos, modeloId) {
    if (!modeloId) return el('div', { className: 'pilha' }, modos,
      el('div', { className: 'cartao' }, vazio('modelos', 'Cadastre a modelo para usar o Sheet', null, botao('Cadastrar modelo', 'azul', () => formularioModelo()))));

    const mesmaModelo = $('gpt-image-formulario')?.dataset.modelo === modeloId;
    const arquivo = el('input', { type: 'file', accept: '.png,.jpg,.jpeg,.webp', hidden: true });
    arquivo.onchange = () => {
      const foto = arquivo.files[0];
      arquivo.value = '';
      if (!foto) return;
      if (!DESTINOS_APP.ehFoto(foto.name)) return avisarErro('Escolha uma foto em PNG, JPG ou WebP.');
      trocarFoto({ nome: foto.name, url: URL.createObjectURL(foto), arquivo: foto });
    };
    const doPc = botao('Adicionar foto do computador', 'neutro', () => arquivo.click(), { icone: 'enviar' });
    const biblioteca = bibliotecaDeReferencias();
    const previa = el('div', { className: 'linha-form gap-3' });
    const ajuste = el('textarea', { className: 'campo', rows: 3, maxLength: 4000, value: rascunho.ajuste,
      placeholder: 'Ex.: mantenha a pose e mude a iluminação para fim de tarde.' });
    ajuste.dataset.livre = 'true';
    ajuste.oninput = () => { rascunho.ajuste = ajuste.value; };
    const observacao = el('details', { className: 'bloco-inspetor', open: Boolean(rascunho.ajuste) },
      el('summary', { className: 'rotulo clicavel', textContent: 'Ajuste da foto (opcional)' }),
      el('div', { className: 'mt-2' }, campo('O que você quer mudar na referência?', ajuste)));
    let mexendoNoSheet = false;
    const sheet = controleSheetRealsnap(modeloId, (_atual, ocupado) => {
      mexendoNoSheet = ocupado;
      atualizarFormulario();
    });

    const gerar = botao('Gerar foto', 'azul', async () => {
      const sheetId = estado.realsnapSheets[modeloId]?.originalId;
      if (!rascunho.foto || !sheetId || mexendoNoSheet || rascunho.enviando) return;
      const foto = rascunho.foto;
      const nota = rascunho.ajuste;
      rascunho.enviando = true;
      atualizarFormulario();
      try {
        await comBotao(gerar, async () => {
          let referencia = foto.dados;
          if (foto.arquivo) {
            const o = await enviarArquivo(`/api/originais?${new URLSearchParams({ tipo: 'referencia', nome: foto.nome })}`, foto.arquivo);
            const escolhida = originalComoReferencia(o);
            referencia = escolhida.dados;
            trocarFoto(escolhida);
          }
          try {
            await postar('/api/codex/imagem', { referencia, ajuste: nota, modeloId, sheetId });
          } catch (e) {
            if (e.status === 409) await sheet.carregar(true);
            throw e;
          }
          avisar('O Codex vai ler a referência e gerar com o Sheet.');
          await atualizar();
        });
      } finally {
        rascunho.enviando = false;
        atualizarFormulario();
      }
    }, { icone: 'gerar' });

    atualizarFormulario = () => {
      const foto = rascunho.foto;
      previa.hidden = !foto;
      trocarFilhos(previa, foto ? el('img', { src: foto.url, alt: 'Foto de referência', className: 'miniatura-sheet larg-96 alt-128 img-contem' }) : null,
        foto ? el('span', { textContent: foto.nome }) : null,
        foto ? botao('', 'redondo neutro', () => trocarFoto(null), { icone: 'x', title: 'Remover referência', disabled: rascunho.enviando }) : null);
      const temSheet = Boolean(estado.realsnapSheets[modeloId]?.originalId);
      gerar.disabled = !foto || !temSheet || mexendoNoSheet || rascunho.enviando;
      gerar.title = !temSheet ? 'Adicione o Sheet da modelo.' : !foto ? 'Selecione uma foto de referência.' : '';
      doPc.disabled = ajuste.disabled = rascunho.enviando;
      biblioteca.marcarReferencia();
    };
    sheet.carregar(!mesmaModelo);

    const codex = el('section', { className: 'cartao', id: 'codex-painel' });
    desenharPainelCodex(codex);
    const resultados = el('section', { className: 'cartao pilha', id: 'gpt-image-resultados' });
    atualizarResultadosGptImage(resultados);
    const modelador = controleModeladorImagem();

    const formulario = el('section', { className: 'cartao pilha', id: 'gpt-image-formulario' },
      sheet.painel, biblioteca.painel, el('div', { className: 'linha-form' }, doPc, arquivo), previa, modelador, observacao,
      el('div', { className: 'linha-form' }, gerar, el('span', { className: 'suave pequeno-texto', textContent: 'A referência guia a pose e a cena. O Sheet define quem aparece.' })));
    formulario.dataset.modelo = modeloId;
    return el('div', { className: 'pilha' }, modos, formulario, resultados, codex);
  }

  function atualizarResultadosGptImage(painel = $('gpt-image-resultados')) {
    atualizarRotuloModelador();
    if (!painel) return;
    const fotos = estado.itens.filter((i) => i.c.taskId.startsWith('gpt-image-') && daModelo(i) && arquivoLocalDisponivel(i) && DESTINOS_APP.ehFoto(i.nome))
      .sort((a, b) => Date.parse(b.c.criadoEm) - Date.parse(a.c.criadoEm));
    const ativos = (estado.codex.trabalhos ?? []).filter(t => t.tipo === 'gpt-image' && !t.edicao && (!estado.modeloAtivo || estado.modeloAtivo === t.modeloId));
    const erros = (estado.codex.errosGptImage ?? []).filter((t) => !estado.modeloAtivo || estado.modeloAtivo === t.modeloId);
    const limite = limiteDe('gpt-image', 48);
    const assinatura = JSON.stringify([estado.modeloAtivo, limite, fotos.map((i) => [chaveDe(i), i.etapa, i.formatos]), ativos, erros]);
    if (painel.dataset.assinatura === assinatura) return;
    painel.dataset.assinatura = assinatura;
    trocarFilhos(painel, el('h2', { className: 'm-0', textContent: 'Fotos geradas' }),
      ...erros.slice(0, 3).map((t) => el('div', { className: 'aviso-erro', textContent: `${t.titulo} · ${t.erro}` })),
      ativos.length ? el('div', { className: 'geracao-resultados' }, ...ativos.map(t =>
        previaGerando({ url: t.refUrl, status: t.status, etapa: t.etapa, feitas: t.feitas, total: t.total }))) : null,
      fotos.length
        ? el('div', { className: 'galeria revisao-limpa' }, ...comMostrarMais('gpt-image', fotos, 48, (i) => tile(i, {
          semSelecao: true, aoAbrir: () => { estado.listaAtual = fotos; abrir(i); },
        }), () => atualizarResultadosGptImage(painel)))
        : ativos.length ? null : vazio('fotos', 'Nenhuma foto gerada ainda'));
  }

  Object.assign(window, { paginaGptImage, atualizarResultadosGptImage, controleModeladorImagem });
})();
