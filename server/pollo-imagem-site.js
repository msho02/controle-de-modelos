// Gerador antigo do Seedream pelo site da Pollo. O servidor atual não o usa: as imagens passam pela KIE em kie-imagem.js.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { erro } = require('./base');
const ffmpegPadrao = require('./ffmpeg');
const { formatoMaisProximo, tamanhoJpeg, SENSIVEL } = require('./pollo-imagem');

// Lado maior das fotos de referência (01/12: subiu de 2048 para o Sheet de 3600 px ir inteiro; cada painel fica com mais detalhe).
const LADO_REFERENCIA = 4096;
const RESOLUCOES = ['1K', '1.5K', '2K'];

// Espera `ms`; se o sinal for abortado antes, sai na hora com o motivo do abort.
function esperarComSinal(ms, signal) {
  return new Promise((resolver, rejeitar) => {
    if (signal?.aborted) return rejeitar(signal.reason);
    const aoAbortar = () => { clearTimeout(relogio); rejeitar(signal.reason); };
    const relogio = setTimeout(() => {
      signal?.removeEventListener('abort', aoAbortar);
      resolver();
    }, ms);
    signal?.addEventListener('abort', aoAbortar, { once: true });
  });
}

// Mensagem de recusa (no envio ou na geração). "bloqueou" é a palavra que o RealSnap usa para o status Bloqueada.
function mensagemDeRecusa(motivo) {
  const texto = String(motivo ?? '');
  if (/copyright/i.test(texto)) return 'O Seedream bloqueou esta foto (direitos autorais: tire marcas e personagens do prompt). Os créditos voltaram.';
  if (SENSIVEL.test(texto)) return 'O Seedream bloqueou esta foto (conteúdo sensível). Os créditos voltaram.';
  return 'O Seedream recusou a foto: ' + (texto || 'motivo não informado');
}

// `navegador`: o piloto do site da Pollo (server/pollo-site-piloto.js). `vagas` (server/pollo-vagas.js): com os dois navegadores,
// cada foto usa só a conta em uso, escolhida quando a foto começa (trocar de conta no meio não muda a foto que já saiu). `ffmpeg` e os tempos só mudam nos testes.
// `atividade`: a lista do painel "Atividade da Pollo" (server/pollo-atividade.js); quem registra nunca trava por ela.
function criarPolloImagemSite({ navegador: navegadorUnico = null, vagas = null, ffmpeg = ffmpegPadrao, pastaTemp = os.tmpdir(), intervaloMs = 5000, limiteMs = 15 * 60_000,
  procurarMs = 5 * 60_000, falhasMax = 10, esperar = esperarComSinal, atividade = null } = {}) {
  const registrar = (dados) => { try { atividade?.registrar(dados); } catch {} };
  let numeroFoto = 0;

  // Procura o pedido no histórico depois de um envio incerto (a Pollo pode ter recebido mesmo assim).
  // Acha pelo prompt, ignorando os ids que já estavam no histórico antes do clique (`antes`).
  async function procurarPedido(navegador, prompt, antes, signal) {
    const fim = Date.now() + procurarMs;
    for (;;) {
      const achados = (await navegador.historico({ prompt, paginas: 2 }).catch(() => [])) ?? [];
      const novos = achados.filter((r) => !antes.includes(String(r.id)));
      if (novos.length) return novos[0];
      if (Date.now() >= fim) return null;
      await esperar(intervaloMs, signal);
      signal?.throwIfAborted();
    }
  }

  // Gera uma foto. `aoPasso` avisa o passo atual (a tela mostra). Devolve { dados, taskId }, como pollo-imagem.gerar.
  // A lista de atividade guarda cada passo desta foto (o título leva a hora do começo, então cada foto tem o seu).
  async function gerar({ imagens, prompt, formato, resolucao = '1K', signal, aoPasso: aoPassoDaTela = () => {} }) {
    // Número da foto + hora do começo: duas fotos que começam no mesmo segundo não se misturam na lista
    const titulo = `Seedream · foto ${++numeroFoto} (${new Date().toTimeString().slice(0, 8)})`;
    const anotar = (texto, fim = false) => registrar({ tipo: 'foto', titulo, texto, fim });
    const aoPasso = (texto) => { anotar(texto); aoPassoDaTela(texto); };
    try {
      return await gerarFoto({ imagens, prompt, formato, resolucao, signal, aoPasso, anotar });
    } catch (e) {
      anotar(signal?.aborted ? 'Cancelada.' : `Parou: ${e.message}`, true);
      throw e;
    }
  }

  async function gerarFoto({ imagens, prompt, formato, resolucao, signal, aoPasso, anotar }) {
    signal?.throwIfAborted();
    // A conta em uso é fixada aqui: envio, histórico e download desta foto vão todos por ela
    const navegador = vagas ? vagas.navegador(vagas.emUso()) : navegadorUnico;
    if (!navegador) throw erro('O site da Pollo só funciona dentro do app.');
    if (!Array.isArray(imagens) || imagens.length < 1 || imagens.length > 10) throw erro('Escolha de 1 a 10 fotos de referência.');
    if (!RESOLUCOES.includes(resolucao)) throw erro(`A resolução ${resolucao} não existe no Seedream. Use 1K, 1.5K ou 2K.`);

    const pasta = await fs.mkdtemp(path.join(pastaTemp, 'seedream-site-'));
    try {
      // Todas as fotos têm o nome pelo conteúdo (fixo): a biblioteca da Pollo reaproveita a que já subiu, e a
      // Pollo não guarda o nome das fotos pelo site, então nenhuma leva marca. Foto igual sobe uma vez só.
      const arquivos = [];
      const vistas = new Set();
      let primeira = null;
      for (const [i, caminho] of imagens.entries()) {
        signal?.throwIfAborted();
        const jpeg = await ffmpeg.quadroJpeg(caminho, { lado: LADO_REFERENCIA });
        if (i === 0) primeira = tamanhoJpeg(jpeg);
        const hash = crypto.createHash('sha1').update(jpeg).digest('hex').slice(0, 12);
        if (vistas.has(hash)) continue;
        vistas.add(hash);
        const copia = path.join(pasta, `${i}.jpg`);
        await fs.writeFile(copia, jpeg);
        arquivos.push({ nome: `Foto-${hash}.jpg`, caminho: copia, fixo: true });
      }
      const formatoFinal = formato || formatoMaisProximo(primeira?.largura, primeira?.altura);

      signal?.throwIfAborted();
      aoPasso('Enviando pelo site da Pollo');
      const r = await navegador.enviarImagem({
        arquivos, prompt, opcoes: { formato: formatoFinal, resolucao },
        aoAndamento: (t) => aoPasso(String(t).replace(/\.+$/, '')),
      });
      if (r?.resultado === 'login') throw erro('Entre no site da Pollo: Ajustes › Pollo › Site da Pollo › Abrir. Nenhum crédito foi gasto.');
      if (r?.resultado === 'erro') throw erro(`${r.motivo} Nenhum crédito foi gasto.`);
      // Saldo recusado pelo site: nada foi gasto, e a mensagem leva a frase que pausa a fila (ver codex-vagas.js).
      if (r?.resultado === 'recusada' && /insufficient|not enough credit|balance/i.test(String(r?.motivo ?? ''))) {
        throw Object.assign(erro('Créditos insuficientes no Pollo (o site recusou por saldo). Nenhum crédito foi gasto.'), { semRepetir: true });
      }
      // Recusada no envio: não repete (a mesma foto seria recusada de novo).
      if (r?.resultado === 'recusada') throw Object.assign(erro(mensagemDeRecusa(r.motivo)), { semRepetir: true });

      let id = r?.resultado === 'enviada' ? String(r.id) : null;
      if (!id) {
        // Envio incerto: se o pedido aparecer no histórico, segue como enviado; se não, não repete (poderia gastar em dobro).
        const achado = await procurarPedido(navegador, prompt, r?.antes ?? [], signal);
        if (!achado) throw Object.assign(erro('Não deu para confirmar se a Pollo recebeu o pedido. Confira em pollo.ai (Creations) antes de gerar de novo.'), { semRepetir: true });
        id = String(achado.id);
      }

      anotar('Pedido achado na Pollo.');
      aoPasso('O Seedream está desenhando');
      const inicio = Date.now();
      let falhasSeguidas = 0;
      for (;;) {
        await esperar(intervaloMs, signal);
        signal?.throwIfAborted();
        if (Date.now() - inicio > limiteMs) throw Object.assign(erro('O Seedream demorou demais. Veja no site da Pollo; os créditos podem ter sido gastos.'), { semRepetir: true });

        let registros;
        try {
          registros = await navegador.historico({ ids: [id], paginas: 3 });
          falhasSeguidas = 0;
        } catch (e) {
          if (e.login) throw Object.assign(erro('Entre no site da Pollo: Ajustes › Pollo › Site da Pollo › Abrir.'), { semRepetir: true });
          if (++falhasSeguidas > falhasMax) throw Object.assign(erro('Não consegui ler o histórico da Pollo. Confira em pollo.ai antes de gerar de novo.'), { semRepetir: true });
          continue;
        }
        const reg = registros.find((x) => String(x.id) === id) ?? registros[0];
        if (!reg) continue;
        if (reg.estado === 'falhou') throw erro(mensagemDeRecusa(reg.motivo));
        if (reg.estado === 'pronta') {
          const destino = path.join(pasta, 'resultado');
          await navegador.baixar({ url: reg.url, id: reg.id, videoId: reg.videoId }, destino);
          const dados = await fs.readFile(destino);
          anotar('Foto pronta.', true);
          return { dados, taskId: id };
        }
      }
    } finally {
      await fs.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { gerar };
}

module.exports = { criarPolloImagemSite };
