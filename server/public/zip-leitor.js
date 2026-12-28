// Lê a lista de mídias de um arquivo .zip e extrai só os arquivos escolhidos, sem carregar o ZIP inteiro na memória.
// Roda na tela (com File/Blob e DecompressionStream) e no Node (nos testes).
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica(require('node:zlib'));
  else raiz.ZIP_LEITOR = fabrica(null);
}(typeof globalThis !== 'undefined' ? globalThis : this, function (zlibNode) {
  const MAX_ENTRADAS = 5000; // só fotos e vídeos
  const MAX_ENTRADAS_DIRETORIO = 10000; // tudo que está listado no ZIP (pastas e outros arquivos incluídos)
  const utf8Estrito = new TextDecoder('utf-8', { fatal: true });
  const win1252 = new TextDecoder('windows-1252');

  function decodificarNome(bytes) {
    try {
      return utf8Estrito.decode(bytes);
    } catch {
      return win1252.decode(bytes);
    }
  }

  function paraBlob(origem) {
    if (typeof Blob !== 'undefined' && origem instanceof Blob) return origem;
    return new Blob([origem]);
  }

  async function lerVista(blob, inicio, tamanho) {
    const buf = await blob.slice(inicio, inicio + tamanho).arrayBuffer();
    return { buf, dv: new DataView(buf), u8: new Uint8Array(buf) };
  }

  // Extrai do campo extra ZIP64 (0x0001) os valores de 64 bits que vieram marcados como 0xffffffff no cabeçalho comum.
  function lerExtraZip64(dv, pos, tamExtra, precisaDescomp, precisaComp, precisaOffset) {
    let fim = pos + tamExtra;
    const r = {};
    while (pos + 4 <= fim) {
      const id = dv.getUint16(pos, true);
      const tam = dv.getUint16(pos + 2, true);
      pos += 4;
      if (pos + tam > fim) break;
      if (id === 0x0001) {
        let p = pos;
        if (precisaDescomp && p + 8 <= pos + tam) { r.descompactado = Number(dv.getBigUint64(p, true)); p += 8; }
        if (precisaComp && p + 8 <= pos + tam) { r.compactado = Number(dv.getBigUint64(p, true)); p += 8; }
        if (precisaOffset && p + 8 <= pos + tam) { r.localOffset = Number(dv.getBigUint64(p, true)); p += 8; }
        break;
      }
      pos += tam;
    }
    return r;
  }

  // Tira a pasta de cima quando o ZIP inteiro foi criado a partir de uma única pasta raiz.
  function tirarPastaComum(lista) {
    if (!lista.length || !lista.every((x) => x.caminho.includes('/'))) return lista;
    const topo = lista[0].caminho.split('/')[0];
    if (!topo || !lista.every((x) => x.caminho.split('/')[0] === topo)) return lista;
    return lista.map((x) => {
      const caminho = x.caminho.slice(topo.length + 1);
      const partes = caminho.split('/');
      partes.pop();
      return { ...x, caminho, pasta: partes.join('/') };
    });
  }

  // Devolve as entradas válidas do ZIP em ordem natural, lendo só o diretório central no fim do arquivo.
  async function listarZip(origem, filtro = () => true) {
    const blob = paraBlob(origem);
    const tamanhoTotal = blob.size;
    if (tamanhoTotal < 22) throw new Error('O arquivo não é um ZIP válido.');

    const janela = Math.min(tamanhoTotal, 65558);
    const cauda = await lerVista(blob, tamanhoTotal - janela, janela);
    let eocd = -1;
    for (let i = cauda.u8.length - 22; i >= 0; i--) {
      if (cauda.dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('O arquivo não é um ZIP válido.');

    let total = cauda.dv.getUint16(eocd + 10, true);
    let tamCentral = cauda.dv.getUint32(eocd + 12, true);
    let offsetCentral = cauda.dv.getUint32(eocd + 16, true);

    // ZIP64: quando passa de 4 GB ou de 65.535 entradas, o ponteiro real fica logo antes do EOCD.
    if ((total === 0xffff || tamCentral === 0xffffffff || offsetCentral === 0xffffffff) && eocd >= 20 && cauda.dv.getUint32(eocd - 20, true) === 0x07064b50) {
      const pos64 = Number(cauda.dv.getBigUint64(eocd - 12, true));
      if (pos64 >= 0 && pos64 + 56 <= tamanhoTotal) {
        const z64 = await lerVista(blob, pos64, 56);
        if (z64.dv.getUint32(0, true) === 0x06064b50) {
          total = Number(z64.dv.getBigUint64(32, true));
          tamCentral = Number(z64.dv.getBigUint64(40, true));
          offsetCentral = Number(z64.dv.getBigUint64(48, true));
        }
      }
    }

    if (total > MAX_ENTRADAS_DIRETORIO) throw new Error(`O ZIP tem mais de ${MAX_ENTRADAS_DIRETORIO} arquivos.`);
    if (offsetCentral + tamCentral > tamanhoTotal) throw new Error('O arquivo ZIP está incompleto ou corrompido.');

    const central = await lerVista(blob, offsetCentral, tamCentral);
    const entradas = [];
    let naoLidas = 0;
    let pos = 0;
    for (let n = 0; n < total && pos < central.u8.length; n++) {
      if (pos + 46 > central.u8.length || central.dv.getUint32(pos, true) !== 0x02014b50) throw new Error('ZIP corrompido.');
      const flags = central.dv.getUint16(pos + 8, true);
      const metodo = central.dv.getUint16(pos + 10, true);
      let compactado = central.dv.getUint32(pos + 20, true);
      let descompactado = central.dv.getUint32(pos + 24, true);
      const tamNome = central.dv.getUint16(pos + 28, true);
      const tamExtra = central.dv.getUint16(pos + 30, true);
      const tamComentario = central.dv.getUint16(pos + 32, true);
      let localOffset = central.dv.getUint32(pos + 42, true);

      const fimCab = pos + 46 + tamNome + tamExtra + tamComentario;
      if (fimCab > central.u8.length) throw new Error('ZIP corrompido.');
      const brutoNome = decodificarNome(central.u8.subarray(pos + 46, pos + 46 + tamNome)).replace(/\\/g, '/').replace(/^\/+/, '');
      if (descompactado === 0xffffffff || compactado === 0xffffffff || localOffset === 0xffffffff) {
        const z = lerExtraZip64(central.dv, pos + 46 + tamNome, tamExtra, descompactado === 0xffffffff, compactado === 0xffffffff, localOffset === 0xffffffff);
        if (z.descompactado !== undefined) descompactado = z.descompactado;
        if (z.compactado !== undefined) compactado = z.compactado;
        if (z.localOffset !== undefined) localOffset = z.localOffset;
      }
      pos = fimCab;

      if (!brutoNome || brutoNome.endsWith('/')) continue;
      const partes = brutoNome.split('/').filter(Boolean);
      const nome = partes.pop();
      if (!nome || nome.startsWith('._') || partes[0] === '__MACOSX' || /^(thumbs\.db|desktop\.ini)$/i.test(nome)) continue;
      if (!filtro(nome, brutoNome)) continue;
      // Senha ou formato que não abrimos: pula só essa entrada e conta no aviso.
      if ((flags & 1) || (metodo !== 0 && metodo !== 8)) { naoLidas++; continue; }
      if (entradas.length >= MAX_ENTRADAS) throw new Error(`O ZIP tem mais de ${MAX_ENTRADAS} fotos e vídeos.`);

      entradas.push({
        nome,
        caminho: [...partes, nome].join('/'),
        pasta: partes.join('/'),
        tamanho: descompactado,
        compactado,
        metodo,
        localOffset,
      });
    }

    const limpas = tirarPastaComum(entradas);
    const ordenadas = limpas.sort((a, b) => a.caminho.localeCompare(b.caminho, 'pt-BR', { numeric: true }));
    // Quantas mídias ficaram de fora (senha ou formato); quem chama mostra o aviso.
    ordenadas.naoLidas = naoLidas;
    return ordenadas;
  }

  // Extrai uma única entrada do ZIP como File (ou Blob no Node antigo), lendo só a fatia daquele arquivo.
  async function extrairEntradaZip(origem, entrada, tipoMime = '') {
    const blob = paraBlob(origem);
    if (entrada.localOffset + 30 > blob.size) throw new Error(`ZIP corrompido ao ler ${entrada.nome}.`);
    const cab = await lerVista(blob, entrada.localOffset, 30);
    if (cab.dv.getUint32(0, true) !== 0x04034b50) throw new Error(`ZIP corrompido ao ler ${entrada.nome}.`);
    const inicio = entrada.localOffset + 30 + cab.dv.getUint16(26, true) + cab.dv.getUint16(28, true);
    if (inicio + entrada.compactado > blob.size) throw new Error(`ZIP incompleto ao ler ${entrada.nome}.`);

    const fatia = blob.slice(inicio, inicio + entrada.compactado);
    let parte;
    if (entrada.metodo === 0) {
      parte = fatia;
    } else if (typeof DecompressionStream === 'function' && !zlibNode) {
      try {
        const fluxo = fatia.stream().pipeThrough(new DecompressionStream('deflate-raw'));
        parte = await new Response(fluxo).blob();
      } catch {
        throw new Error(`Não consegui descompactar ${entrada.nome}.`);
      }
    } else if (zlibNode) {
      try {
        parte = zlibNode.inflateRawSync(Buffer.from(await fatia.arrayBuffer()));
      } catch {
        throw new Error(`Não consegui descompactar ${entrada.nome}.`);
      }
    } else {
      throw new Error('Seu sistema não suporta abrir este ZIP.');
    }

    if (typeof File === 'function') return new File([parte], entrada.nome, tipoMime ? { type: tipoMime } : {});
    return new Blob([parte], tipoMime ? { type: tipoMime } : {});
  }

  return { listarZip, extrairEntradaZip };
}));
