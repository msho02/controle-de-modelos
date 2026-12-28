// As regras do Wan 3.0 (Pollo) que o servidor e a tela usam: como o vídeo é dividido em partes, o limite de
// fotos e as opções aceitas. Ficam aqui, uma vez só: o servidor usa com require, a tela com <script>
// (global PARTES_WAN).
(function (raiz) {
  const TEMPO_MINIMO_PARTE = 2;
  const TEMPO_LIMITE_PARTE = 15; // teto por parte; não é a duração padrão do vídeo
  // O Pollo só aceita segundos inteiros. Meio segundo de tolerância evita que ruído de quadros/container
  // transforme um clipe que aparece como 15 s (ex.: 15,16 s) em duas partes. Empates ficam no segundo menor.
  const FOLGA_ARREDONDAMENTO = 0.5;
  const MAX_FOTOS = 10;
  const MODELOS_WAN = ['wan-v3-0-prime', 'wan-v3-0'];
  // Na ordem em que a tela mostra as opções.
  const FORMATOS_WAN = ['9:16', 'adaptive', '16:9', '1:1', '3:4', '4:3'];
  const RESOLUCOES_WAN = ['480p', '720p', '1080p'];
  const AUDIOS_WAN = ['original', 'gerado', 'mudo'];

  const erroDeRegra = (msg) => Object.assign(new Error(msg), { status: 400 });

  // Arredonda a duração para o segundo inteiro mais próximo; só divide quando o trecho ultrapassa o limite,
  // preenchendo cada parte até o máximo primeiro.
  // Se a sobra final ficaria menor que 2 s, encurta a parte anterior para deixar 2 s para a última.
  // O Pollo recebe segundos inteiros; a diferença sub-segundo fica dentro da precisão suportada pelo modelo.
  // Com `cortes` (segundos relativos ao início do trecho, 1 casa) as partes seguem esses pontos, com decimais.
  function calcularPartes(duracaoTotal, tempoMaximo = TEMPO_LIMITE_PARTE, cortes = null) {
    const dur = Math.max(1, Math.ceil(duracaoTotal - FOLGA_ARREDONDAMENTO));
    const maximo = Math.min(tempoMaximo, TEMPO_LIMITE_PARTE);
    if (Array.isArray(cortes) && cortes.length) {
      const arred = (n) => Math.round(n * 1000) / 1000;
      const msg = `Cada parte precisa ter entre ${TEMPO_MINIMO_PARTE} e ${TEMPO_LIMITE_PARTE} s. Arraste o corte.`;
      const pontos = cortes.map((c) => Math.round(Number(c) * 10) / 10).sort((a, b) => a - b);
      if (pontos.some((c) => !Number.isFinite(c))) throw erroDeRegra(msg);
      const limites = [0, ...pontos, duracaoTotal];
      const partes = [];
      for (let i = 0; i < limites.length - 1; i++) {
        const duracao = arred(limites[i + 1] - limites[i]);
        if (duracao < TEMPO_MINIMO_PARTE - FOLGA_ARREDONDAMENTO || duracao > maximo + FOLGA_ARREDONDAMENTO) throw erroDeRegra(msg);
        partes.push({ inicio: arred(limites[i]), duracao });
      }
      if (partes.length < Math.ceil(dur / maximo)) throw erroDeRegra(msg);
      return partes;
    }
    if (dur <= maximo) {
      return [{ inicio: 0, duracao: Math.max(TEMPO_MINIMO_PARTE, dur) }];
    }
    const partes = [];
    let inicio = 0;
    let restante = dur;
    while (restante > maximo) {
      const sobra = restante - maximo;
      const duracao = sobra < TEMPO_MINIMO_PARTE ? restante - TEMPO_MINIMO_PARTE : maximo;
      partes.push({ inicio, duracao });
      inicio += duracao;
      restante = dur - inicio;
    }
    if (restante > 0) partes.push({ inicio, duracao: restante });
    return partes;
  }

  // O Pollo só aceita segundos inteiros: arredonda a parte para cima (com a folga).
  function duracaoPollo(parte) {
    return Math.max(TEMPO_MINIMO_PARTE, Math.ceil(parte.duracao - FOLGA_ARREDONDAMENTO));
  }

  // Cabe em uma geração só (sem cortar): a folga aceita o ruído de arredondamento do arquivo.
  function cabeNumaParte(segundos) {
    return segundos <= TEMPO_LIMITE_PARTE + FOLGA_ARREDONDAMENTO;
  }

  const api = {
    TEMPO_MINIMO_PARTE, TEMPO_LIMITE_PARTE, FOLGA_ARREDONDAMENTO, MAX_FOTOS,
    MODELOS_WAN, FORMATOS_WAN, RESOLUCOES_WAN, AUDIOS_WAN, calcularPartes, duracaoPollo, cabeNumaParte,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.PARTES_WAN = api;
})(typeof window !== 'undefined' ? window : globalThis);
