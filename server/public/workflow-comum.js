// O que o servidor, a tela e o page-hook (que roda dentro do RunningHub) precisam combinar sobre os workflows:
// os modos de máquina, os papéis e os nomes de cada tipo de workflow, os números fixos da leitura do ZIP, a palavra-gatilho
// padrão e o link da página do workflow.
// Fica definido aqui, uma vez só (mesmo jeito do destinos.js: require no Node, global WORKFLOW_CONTROLE no navegador).
(function (raiz) {
  // Os botões Executar do RunningHub: id guardado no app e o rótulo que aparece na página.
  const MAQUINAS = [['standard', 'Lite/Standard'], ['plus', 'Lite/Plus'], ['ultra6000d', 'Ultra·6000D']];
  const IDS_MAQUINA = MAQUINAS.map(([id]) => id);

  // Os papéis que o app preenche num workflow, o campo que cada um mexe e o título padrão do nó
  // (o número do nó guardado no cadastro vale primeiro; o título é o plano B).
  const PAPEIS = ['PROMPT', 'REFERENCIA', 'ROSTO', 'FORMATO'];
  const CAMPO_DO_PAPEL = { PROMPT: 'text', REFERENCIA: 'image', ROSTO: 'image', FORMATO: 'aspect_ratio' };
  const TITULOS_PADRAO = { PROMPT: /prompt/i, REFERENCIA: /REFERENCIA|REFERÊNCIA/i, ROSTO: /ROSTO/i, FORMATO: /FORMATO/i };
  // Quais papéis cada tipo de workflow usa (o MASTER, o resultado final, vale para todos).
  const PAPEIS_DO_TIPO = { txt2img: ['PROMPT', 'FORMATO'], img2img: ['PROMPT', 'REFERENCIA'], faceswap: ['REFERENCIA', 'ROSTO'] };
  // Nome que a tela mostra para cada tipo (inclui os de leitura).
  const NOMES_TIPO = { txt2img: 'Txt2img', img2img: 'Img2img', faceswap: 'Faceswap', video: 'Vídeo', leitorprompt: 'Legendar para TXT2IMG', leitordataset: 'Legendar dataset' };

  // Workflow RealSnap que lê o ZIP de fotos e devolve uma legenda por foto: o nó com o texto final, o separador
  // que o nó 110 usa entre os textos e o tipo esperado de cada nó (se mudar no RunningHub, o app recusa em vez de errar calado).
  const LEITURA = {
    NO_RESULTADO: '125',
    // Índice da saída "status" do Qwen (nó 105); o nó de status do workflow e a sonda do "só ler" leem dela.
    SAIDA_STATUS: 2,
    SEPARADOR: '<<<REALSNAP-V24-NEXT-PHOTO>>>',
    // Marca que o app põe no início do prompt para reconhecer a leitura de volta (tentativa n).
    MARCA: (tentativa) => `<<<LEITURA ${tentativa}>>>`,
    CLASSES: {
      104: 'RHUploadZip', 105: 'VRGDG_QwenGGUF', 110: '1hew_TextListToString',
      120: 'Any2ListNode', 122: 'PrimitiveStringMultiline', 123: 'PrimitiveStringMultiline', 125: 'easy showAnything',
    },
    // Os nós 111, 126 e 112 (Python que casava nome e prompt, e o ZIP do prompts.txt) não entram mais: o RunningHub
    // tirou o tipo VRGDG_PythonCodeRunner. O nó 125 recebe direto a lista crua do 110 e o servidor faz o resto
    // (server/legendas.js). Eles podem estar no workflow, quebrados ou não: ficam fora do pedido.
  };

  // Quais nós do grafo de leitura ficam ligados no pedido (os outros vão em mode 2). Recebe a lista de nós como
  // { id, type, entradas: [{ de, saida }] } (de onde vem cada ligação) e acha tudo pelas ligações, sem números fixos:
  // 1) os nós de LEITURA.CLASSES; 2) a cadeia do erro do fim: todo nó que recebe, direto ou por outros, a saída do nó de
  // resultado; 3) o nó de status: um "easy showAnything" ligado à saída 2 (status) do Qwen; 4) tudo de que a cadeia e o
  // status dependem, para cima (VAELoader, EmptyLatentImage...), sem entrar nos nós que já estão (o 125 não puxa o 111 de volta).
  // Workflow sem cadeia nem status (Krea, Dataset) fica só com os de LEITURA.CLASSES.
  function nosAtivosDaLeitura(nos) {
    const { CLASSES, NO_RESULTADO } = LEITURA;
    const ids = new Set(Object.keys(CLASSES));
    const porId = new Map(nos.map((no) => [String(no.id), no]));
    const entradasDe = (no) => (no.entradas ?? []).filter((e) => e && e.de != null);
    const qwen = Object.keys(CLASSES).find((id) => CLASSES[id] === 'VRGDG_QwenGGUF');
    let noStatus = null;
    for (const no of nos) {
      if (no.type !== 'easy showAnything' || ids.has(String(no.id))) continue;
      if (entradasDe(no).some((e) => String(e.de) === qwen && Number(e.saida) === LEITURA.SAIDA_STATUS)) { noStatus = String(no.id); break; }
    }
    const novos = new Set();
    if (noStatus) novos.add(noStatus);
    // Cadeia depois do resultado (para baixo).
    const cadeia = new Set([String(NO_RESULTADO)]);
    for (let mudou = true; mudou;) {
      mudou = false;
      for (const no of nos) {
        const id = String(no.id);
        if (cadeia.has(id)) continue;
        if (entradasDe(no).some((e) => cadeia.has(String(e.de)))) { cadeia.add(id); novos.add(id); mudou = true; }
      }
    }
    // Dependências dos nós novos (para cima).
    const fila = [...novos];
    while (fila.length) {
      for (const e of entradasDe(porId.get(fila.pop()) ?? {})) {
        const de = String(e.de);
        if (ids.has(de) || novos.has(de) || !porId.has(de)) continue;
        novos.add(de);
        fila.push(de);
      }
    }
    novos.forEach((id) => ids.add(id));
    return { ids, noStatus };
  }

  // Palavra-gatilho usada quando a modelo não tem uma cadastrada.
  const GATILHO_PADRAO = '369j77';

  // No Seedream a modelo vem do Sheet: o Qwen escreve "the woman" em vez da palavra-gatilho.
  const GATILHO_SEEDREAM = 'the woman';

  // O que o pedido de leitura troca nos nós do Qwen (105, 122, 123). Devolve null no caminho antigo (Krea/TXT2IMG):
  // nada muda além da palavra-gatilho da modelo. No Seedream devolve a regra (nó 122), a instrução (nó 123, ou null para
  // manter a do workflow) e a palavra que substitui o gatilho padrão.
  function textosDaLeitura(leitura, gatilhoDaModelo) {
    if (leitura?.gerador !== 'seedream' || !leitura.regra) return null;
    return { regra: leitura.regra, instrucao: leitura.instrucao || null, gatilho: GATILHO_SEEDREAM };
  }

  // Página do workflow no RunningHub (o link "Abrir e conferir" da tela e as janelas da fila do desktop).
  const linkDoWorkflow = (id) => `https://www.runninghub.ai/pt-br/workflow/${id}?source=workspace`;

  const api = { MAQUINAS, IDS_MAQUINA, PAPEIS, CAMPO_DO_PAPEL, TITULOS_PADRAO, PAPEIS_DO_TIPO, NOMES_TIPO, LEITURA, GATILHO_PADRAO, GATILHO_SEEDREAM, textosDaLeitura, nosAtivosDaLeitura, linkDoWorkflow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.WORKFLOW_CONTROLE = api;
})(typeof window !== 'undefined' ? window : globalThis);
