(() => {
  const botao = document.getElementById('privacidade-toggle');
  let ligado = localStorage.getItem('controle-privacidade') === '1';
  let nomes = '';
  let padrao = null;
  const escapar = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function atualizarPadrao() {
    const lista = (estado.modelos ?? []).map((m) => m.nome?.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
    const assinatura = JSON.stringify(lista);
    if (assinatura !== nomes) {
      nomes = assinatura;
      padrao = lista.length ? new RegExp(lista.map(escapar).join('|'), 'gi') : null;
    }
  }

  function ocultarTexto(no) {
    if (!padrao || !no.parentElement || no.parentElement.closest('script,style,textarea,option,svg,.nome-oculto,#privacidade-toggle')) return;
    const texto = no.textContent;
    padrao.lastIndex = 0;
    if (!padrao.test(texto)) return;
    padrao.lastIndex = 0;
    const fragmento = document.createDocumentFragment();
    let fim = 0;
    for (const match of texto.matchAll(padrao)) {
      fragmento.append(texto.slice(fim, match.index));
      const nome = document.createElement('span');
      nome.className = 'nome-oculto';
      nome.textContent = match[0];
      fragmento.append(nome);
      fim = match.index + match[0].length;
    }
    fragmento.append(texto.slice(fim));
    no.replaceWith(fragmento);
  }

  function aplicar() {
    if (!ligado) return;
    atualizarPadrao();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const textos = [];
    while (walker.nextNode()) textos.push(walker.currentNode);
    textos.forEach(ocultarTexto);
    document.querySelectorAll('select,input:not([type=checkbox]):not([type=radio])').forEach((campo) => {
      const texto = campo.tagName === 'SELECT' ? campo.textContent : campo.value;
      if (padrao) padrao.lastIndex = 0;
      campo.classList.toggle('campo-oculto', Boolean(padrao && padrao.test(texto)));
    });
  }

  let agendado = false;
  const observar = new MutationObserver(() => {
    if (!ligado || agendado) return;
    agendado = true;
    requestAnimationFrame(() => { agendado = false; aplicar(); });
  });
  function alternar() {
    document.documentElement.classList.toggle('privacidade-ativa', ligado);
    botao.setAttribute('aria-pressed', String(ligado));
    botao.title = ligado ? 'Mostrar imagens e nomes' : 'Desfocar imagens e nomes';
    botao.setAttribute('aria-label', ligado ? 'Mostrar imagens e nomes' : 'Ocultar imagens e nomes');
    botao.querySelector('span').textContent = ligado ? 'Oculto' : 'Privacidade';
    observar.disconnect();
    if (ligado) {
      aplicar();
      observar.observe(document.body, { childList: true, subtree: true, characterData: true });
    } else {
      document.querySelectorAll('.nome-oculto').forEach((nome) => nome.replaceWith(document.createTextNode(nome.textContent)));
      document.querySelectorAll('.campo-oculto').forEach((campo) => campo.classList.remove('campo-oculto'));
    }
  }
  botao.onclick = () => {
    ligado = !ligado;
    localStorage.setItem('controle-privacidade', ligado ? '1' : '0');
    alternar();
  };
  alternar();
})();
