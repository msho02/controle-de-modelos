// Lista do que a janela da Pollo do app está fazendo nos fluxos de vídeo, para a tela mostrar ao vivo.
// Só na memória: some ao fechar o app. Quem registra nunca espera nem trava por causa dela.

const TAMANHO_TEXTO = 300;
const ATIVO_ATE_MS = 3 * 60 * 1000; // sem passo novo por esse tempo, deixa de parecer "fazendo agora"

function criarAtividade({ limite = 300, agora = () => Date.now() } = {}) {
  const registros = [];
  let contador = 0;
  // Último registro de cada título: serve para medir o tempo do passo e para não repetir o mesmo texto.
  const ultimoPorTitulo = new Map();

  const cortar = (valor) => String(valor ?? '').slice(0, TAMANHO_TEXTO);

  function registrar({ tipo, titulo, texto, fim = false } = {}) {
    const txt = cortar(texto);
    if (!txt.trim()) return null;
    const tit = cortar(titulo);
    const anterior = ultimoPorTitulo.get(tit);
    // O progresso às vezes repete o mesmo texto: repetido igual ao último do título não entra de novo
    if (anterior && anterior.texto === txt) return null;

    const momento = agora();
    const registro = {
      n: ++contador,
      em: new Date(momento).toISOString(),
      tipo,
      titulo: tit,
      texto: txt,
      fim: !!fim,
      // Tempo desde o passo anterior do mesmo título (não conta se ele já tinha terminado)
      ms: anterior && !anterior.fim ? momento - anterior.momento : null,
    };
    registros.push(registro);
    if (registros.length > limite) registros.splice(0, registros.length - limite);

    // Re-inserir move o título para o fim da ordem; assim o mapa também fica do tamanho do limite
    ultimoPorTitulo.delete(tit);
    ultimoPorTitulo.set(tit, { texto: txt, fim: !!fim, momento });
    if (ultimoPorTitulo.size > limite) ultimoPorTitulo.delete(ultimoPorTitulo.keys().next().value);
    return registro;
  }

  function lista({ desde = 0 } = {}) {
    return registros.filter((r) => r.n > desde).map((r) => ({ ...r }));
  }

  function agoraFazendo() {
    const ultimo = registros[registros.length - 1];
    if (!ultimo) return { ativo: false, titulo: null, texto: null, em: null };
    const ativo = !ultimo.fim && agora() - Date.parse(ultimo.em) < ATIVO_ATE_MS;
    return { ativo, titulo: ultimo.titulo, texto: ultimo.texto, em: ultimo.em };
  }

  return { registrar, lista, agoraFazendo };
}

module.exports = { criarAtividade };
