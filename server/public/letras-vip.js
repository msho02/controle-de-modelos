// Letras especiais dos nomes de tópico do VIP (𝑽𝒊𝒅𝒆𝒐𝒔, 𝐁𝐄𝐌 𝐕𝐈𝐍𝐃𝐎). Uma função só para a tela e para os testes:
// estilizar(texto, estilo) troca as letras e os dígitos; o app guarda a pasta com letras normais (isso é no servidor).
// Estilos: 'normal', 'negritoItalico' (𝑨𝒃𝒄) e 'negrito' (𝐀𝐛𝐜). Global LETRAS_VIP na tela.
(function (raiz) {
  // Onde começam as letras maiúsculas e minúsculas de cada estilo (Mathematical Alphanumeric Symbols).
  const INICIOS = { negritoItalico: { A: 0x1D468, a: 0x1D482 }, negrito: { A: 0x1D400, a: 0x1D41A } };
  const DIGITO_NEGRITO = 0x1D7CE;
  const ESTILOS = ['normal', 'negritoItalico', 'negrito'];
  // Emoji, seletor de emoji, junção e cor de pele ficam como estão (e o dígito de um emoji de tecla também).
  const EMOJI = /\p{Extended_Pictographic}|[️‍⃣]|\p{Emoji_Modifier}/u;
  const MARCAS = /[̀-ͯ]/g;

  // Volta tudo para letras normais, sem acento (𝑽𝒊𝒅𝒆𝒐𝒔 -> Videos, ç -> c). O emoji não muda.
  function simples(texto) {
    const letras = [...String(texto ?? '')];
    let saida = '';
    for (let k = 0; k < letras.length; k++) {
      const c = letras[k];
      // Dígito de emoji de tecla (1️⃣): fica como está junto com as marcas que vêm depois dele.
      if (/[0-9#*]/.test(c) && /^[️⃣]/.test(letras[k + 1] ?? '')) {
        saida += c;
        continue;
      }
      saida += EMOJI.test(c) ? c : c.normalize('NFKD').replace(MARCAS, '');
    }
    return saida;
  }

  // O texto com o estilo pedido. Texto já estilizado é primeiro desfeito, para não estilizar duas vezes.
  function estilizar(texto, estilo = 'normal') {
    const base = simples(texto);
    const inicio = INICIOS[estilo];
    if (!inicio) return base;
    const letras = [...base];
    let saida = '';
    for (let k = 0; k < letras.length; k++) {
      const c = letras[k];
      const chaveTecla = /[0-9#*]/.test(c) && /^[️⃣]/.test(letras[k + 1] ?? '');
      if (!chaveTecla && c >= 'A' && c <= 'Z') saida += String.fromCodePoint(inicio.A + c.charCodeAt(0) - 65);
      else if (!chaveTecla && c >= 'a' && c <= 'z') saida += String.fromCodePoint(inicio.a + c.charCodeAt(0) - 97);
      else if (!chaveTecla && c >= '0' && c <= '9') saida += String.fromCodePoint(DIGITO_NEGRITO + c.charCodeAt(0) - 48);
      else saida += c;
    }
    return saida;
  }

  // O estilo de um nome: o que tem mais letras estilizadas ('normal' se não tem nenhuma).
  function estiloDe(nome) {
    let italico = 0;
    let negrito = 0;
    for (const c of String(nome ?? '')) {
      const p = c.codePointAt(0);
      if (p >= 0x1D468 && p <= 0x1D49B) italico += 1;
      else if (p >= 0x1D400 && p <= 0x1D433) negrito += 1;
    }
    if (!italico && !negrito) return 'normal';
    return italico >= negrito ? 'negritoItalico' : 'negrito';
  }

  // O estilo que uma lista de nomes (os tópicos que já existem) mais usa. Sem nomes estilizados, null.
  function estiloDaLista(nomes) {
    const contagem = { negritoItalico: 0, negrito: 0 };
    for (const n of nomes ?? []) {
      const e = estiloDe(n);
      if (e !== 'normal') contagem[e] += 1;
    }
    if (!contagem.negritoItalico && !contagem.negrito) return null;
    return contagem.negritoItalico >= contagem.negrito ? 'negritoItalico' : 'negrito';
  }

  const api = { estilizar, simples, estiloDe, estiloDaLista, ESTILOS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.LETRAS_VIP = api;
})(typeof window !== 'undefined' ? window : globalThis);
