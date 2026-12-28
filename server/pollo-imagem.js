// Seedream 5.5 pelo Pollo: gera uma foto a partir de 1 a 10 fotos de referência (ex.: a cena e o Sheet da modelo).
// As fotos sobem reduzidas em JPEG, o pedido vai ao Pollo, o app espera a foto ficar pronta e a baixa.
const crypto = require('node:crypto');
const { erro } = require('./base');
const ffmpegPadrao = require('./ffmpeg');
const { lerSituacaoTarefa } = require('./pollo-video');

const MODELO_SEEDREAM = { brand: 'bytedance', model: 'seedream-5-5' };
const FORMATOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
// Lado maior das fotos de referência (01/12: subiu de 2048 para o Sheet de 3600 px ir inteiro; cada painel fica com mais detalhe).
const LADO_REFERENCIA = 4096;
const PRAZO_BAIXAR_MS = 2 * 60_000;
// Por quanto tempo a foto já enviada ao Pollo é reaproveitada (ex.: o Sheet da modelo, que é sempre o mesmo)
const REAPROVEITAR_MS = 6 * 60 * 60_000;
const FALHAS_STATUS_MAX = 10;
// Fila cheia do Pollo: espera e tenta de novo.
const OCUPADO = /concurrent|too many|limit|busy/i;
const CREDITO = /credit|insufficient|balance/i;
const SENSIVEL = /sensitive|flagged|nsfw|moderat|inappropriate|policy/i;

const lerResposta = (r) => r?.structuredContent ?? JSON.parse(r?.content?.[0]?.text || '{}');
const textoDoResultado = (r) => (r?.content ?? []).map((c) => c?.text ?? '').join(' ').trim();

// Formato da lista que tem a razão de lado mais perto da foto (1080x1920 → 9:16). Entrada inválida → 3:4.
function formatoMaisProximo(largura, altura) {
  const w = Number(largura);
  const h = Number(altura);
  if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) return '3:4';
  const alvo = Math.log(w / h);
  let melhor = '3:4';
  let menor = Infinity;
  for (const formato of FORMATOS) {
    const [a, b] = formato.split(':').map(Number);
    const diferenca = Math.abs(Math.log(a / b) - alvo);
    if (diferenca < menor) {
      menor = diferenca;
      melhor = formato;
    }
  }
  return melhor;
}

// Largura e altura de um JPEG, lidas do marcador SOF (0xFFC0..0xFFCF, menos C4, C8 e CC). Não é JPEG → null.
function tamanhoJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let i = 2;
  while (i + 1 < buffer.length) {
    if (buffer[i] !== 0xff) { i++; continue; }
    const marcador = buffer[i + 1];
    if (marcador === 0xff) { i++; continue; }
    if (marcador >= 0xc0 && marcador <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marcador)) {
      if (i + 9 > buffer.length) return null;
      return { largura: buffer.readUInt16BE(i + 7), altura: buffer.readUInt16BE(i + 5) };
    }
    // Marcadores sem tamanho (início, fim, RST e TEM) só ocupam os 2 bytes.
    if (marcador === 0xd8 || marcador === 0xd9 || marcador === 0x01 || (marcador >= 0xd0 && marcador <= 0xd7)) { i += 2; continue; }
    if (i + 4 > buffer.length) return null;
    i += 2 + buffer.readUInt16BE(i + 2);
  }
  return null;
}

// Formato da lista pelo tamanho da foto de referência (o lado maior em 1024 basta para a razão). Sem medida, 3:4.
async function formatoDaFoto(caminho, ffmpeg = ffmpegPadrao) {
  const tamanho = tamanhoJpeg(await ffmpeg.quadroJpeg(caminho, { lado: 1024 }));
  return formatoMaisProximo(tamanho?.largura, tamanho?.altura);
}

// Nome das imagens no prompt do Seedream: "Image 2", ou "Images 2 to 4" (n imagens a partir de `ini`).
const rotuloImagens = (ini, n) => (n === 1 ? `Image ${ini}` : `Images ${ini} to ${ini + n - 1}`);
// Frase que mantém o cabelo da modelo. Sem texto próprio (o padrão), vale a frase geral: cor, comprimento e textura vêm
// da imagem de identidade, para qualquer modelo. Com texto (em inglês, guardado por modelo), ele é dito com todas as letras.
const fraseDoCabelo = (cabelo = '') => (String(cabelo).trim()
  ? `Her hair is always her own ${String(cabelo).trim()}.`
  : 'Her hair keeps the exact colour, length and texture shown in the identity image.');
// Frases da luz (começam com espaço): o rosto e o corpo pegam a luz da cena, nunca a do Sheet. Uma para cada jeito de apresentar o Sheet.
const LUZ_COM_GUIA = ' Her face and body are lit exactly like the person in Image 1 was, with the same direction, shadows, colour tint and exposure; the identity reference gives her features, never its lighting.';
const LUZ_SEM_GUIA = ' Her face and body are lit only by this scene\'s own light, with the same direction, shadows, colour tint and exposure as everything around her; the identity reference gives her features, never its lighting.';
const LUZ_CARROSSEL = ' She is lit exactly as in Image 1, with the same direction, shadows, colour tint and exposure; the identity reference gives her features, never its lighting.';
const LUZ_LUGAR = ' Her face and body are lit only by the light of the place in Image 1, with the same direction, shadows, colour tint and exposure as everything around her; the identity reference gives her features, never its lighting.';
// Fim do prompt do Sheet + foto (RealSnap e carrossel). Pedidos dele em 2026-11-28: a frase da pele sozinha deixava passar
// as tatuagens da foto (da pessoa da referência ou da foto base), e nada escrito por cima da foto (legenda, figurinha, @)
// deve vir junto: só a foto, limpa. Vale para toda modelo; o Só Sheet não leva.
const FECHO_SHEET_FOTO = 'She has no tattoos: her arms, shoulders, chest, back and legs show clean, bare skin. Only the photograph itself: no captions, stickers, emojis, usernames, watermarks, app interface or any text overlay from Image 1.';

// Extensão da foto pelos bytes iniciais (png, jpg ou webp). Sem reconhecer, png.
function extensaoDaFoto(buffer) {
  if (Buffer.isBuffer(buffer)) {
    if (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
    if (buffer.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  }
  return 'png';
}

// Espera `ms` milissegundos; se o sinal for abortado antes, sai na hora com o motivo do abort.
function esperar(ms, signal) {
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

// `pollo`: a ponte com o Pollo (pollo.js). `ffmpeg` só muda nos testes. `baixar` busca a foto pronta (fetch-padrão).
// `maxSimultaneas`: quantas fotos podem estar em andamento no Pollo ao mesmo tempo (o resto espera a vez).
function criarPolloImagem({ pollo, ffmpeg = ffmpegPadrao, intervaloMs = 4000, limiteMs = 15 * 60_000, esperaOcupadoMs = 60_000,
  tentativasOcupado = 5, baixar = (url, opcoes) => fetch(url, opcoes), maxSimultaneas = 6, reaproveitarMs = REAPROVEITAR_MS } = {}) {
  // Fotos já enviadas: chave "conta:sha1 do JPEG" → endereço devolvido pelo Pollo. Assim a mesma referência não sobe de novo.
  const enviadas = new Map();
  // Freio: as fotos em andamento não passam de `maxSimultaneas`; as outras esperam numa fila (a ordem de chegada).
  let emAndamento = 0;
  const esperando = [];
  // Pega uma vaga, ou espera por ela. Abortado enquanto espera, sai da fila e lança o motivo do abort.
  function pegarVaga(signal) {
    // Já abortado antes de entrar na fila: o listener abaixo nunca dispararia.
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (emAndamento < maxSimultaneas) {
      emAndamento++;
      return Promise.resolve();
    }
    return new Promise((resolver, rejeitar) => {
      const vez = () => {
        signal?.removeEventListener('abort', aoAbortar);
        emAndamento++;
        resolver();
      };
      const aoAbortar = () => {
        const i = esperando.indexOf(vez);
        if (i >= 0) esperando.splice(i, 1);
        rejeitar(signal.reason);
      };
      esperando.push(vez);
      signal?.addEventListener('abort', aoAbortar, { once: true });
    });
  }
  // Solta a vaga (sucesso, erro ou abort) e passa para a próxima da fila.
  function soltarVaga() {
    emAndamento--;
    esperando.shift()?.();
  }

  // Sobe uma foto para o CDN do Pollo (URL assinada) e devolve o endereço dela.
  async function enviarFoto(contaId, jpeg, nomeArquivo) {
    const r = await pollo.chamar(contaId, 'tools/call', { name: 'upload_image', arguments: { filename: nomeArquivo, type: 'image' } });
    const { sign, accessURL, contentType } = lerResposta(r);
    if (!sign || !accessURL) throw erro('Falha ao obter URL de envio do Pollo.');
    const put = await fetch(sign, { method: 'PUT', headers: { 'Content-Type': contentType || 'image/jpeg' }, body: jpeg });
    if (!put.ok) throw erro(`Falha ao enviar ${nomeArquivo} ao Pollo (${put.status}).`);
    return accessURL;
  }

  // Foto já enviada dentro do prazo usa o endereço guardado; senão sobe e guarda. Entrada vencida é apagada na hora.
  async function enviarOuReaproveitar(contaId, chave, jpeg, nomeArquivo) {
    const guardada = enviadas.get(chave);
    if (guardada && Date.now() - guardada.em < reaproveitarMs) return guardada.url;
    enviadas.delete(chave);
    const url = await enviarFoto(contaId, jpeg, nomeArquivo);
    enviadas.set(chave, { url, em: Date.now() });
    return url;
  }

  // Pede a foto ao Pollo e devolve o taskId. Fila cheia espera e tenta de novo (até tentativasOcupado vezes).
  async function pedirFoto(contaId, argumentos, signal) {
    for (let espera = 1; ; espera++) {
      signal?.throwIfAborted();
      let r;
      let lancado = null;
      try {
        r = await pollo.chamar(contaId, 'tools/call', { name: 'generate_image', arguments: argumentos });
      } catch (e) {
        lancado = e;
        r = { isError: true, content: [{ text: e.message ?? '' }] };
      }
      if (!r?.isError) {
        const dados = lerResposta(r);
        const taskId = dados.taskId || dados.tasks?.[0]?.taskId;
        if (!taskId) throw erro('O Pollo não devolveu o número da tarefa da foto.');
        return taskId;
      }
      const texto = textoDoResultado(r);
      // Crédito antes de ocupado: "credit limit" é falta de crédito, não fila cheia.
      if (CREDITO.test(texto)) throw erro('Créditos insuficientes no Pollo.');
      if (lancado?.ocupado || OCUPADO.test(texto)) {
        if (espera > tentativasOcupado) throw erro('O Pollo está ocupado demais agora. Tente de novo daqui a pouco.');
        await esperar(esperaOcupadoMs, signal);
        continue;
      }
      if (lancado) throw lancado;
      throw erro('O Pollo recusou o pedido: ' + (texto || 'motivo não informado'));
    }
  }

  // Consulta a tarefa a cada intervaloMs até ficar pronta (devolve o endereço da foto) ou falhar.
  async function esperarFoto(contaId, taskId, signal) {
    const inicio = Date.now();
    let falhasSeguidas = 0;
    for (;;) {
      await esperar(intervaloMs, signal);
      if (Date.now() - inicio > limiteMs) throw erro('O Seedream demorou demais. Veja no site do Pollo; os créditos podem ter sido gastos.');
      let r;
      try {
        r = await pollo.chamar(contaId, 'tools/call', { name: 'get_generation_status', arguments: { taskId } });
      } catch {
        if (++falhasSeguidas > FALHAS_STATUS_MAX) throw erro('Não consegui falar com o Pollo para ver o andamento.');
        continue;
      }
      falhasSeguidas = 0;
      const dados = lerResposta(r);
      const tarefas = Array.isArray(dados?.tasks) ? dados.tasks : dados?.taskId ? [dados] : [];
      const tinfo = tarefas.find((t) => t.taskId === taskId) ?? (tarefas.length === 1 ? tarefas[0] : null);
      const sit = lerSituacaoTarefa(tinfo);
      if (sit.situacao === 'pronta') return sit.url;
      if (sit.situacao === 'falhou') {
        const motivo = String(sit.motivo ?? '');
        // Antes do sensível: o aviso de direitos autorais também traz "flagged".
        if (/copyright/i.test(motivo)) throw erro('O Seedream bloqueou esta foto (direitos autorais: tire marcas e personagens do prompt). Os créditos voltaram.');
        if (SENSIVEL.test(motivo)) throw erro('O Seedream bloqueou esta foto (conteúdo sensível). Os créditos voltaram.');
        throw erro('O Seedream recusou a foto: ' + motivo);
      }
    }
  }

  // Baixa a foto pronta (prazo de 2 minutos; o sinal do pedido também para o download).
  async function baixarFoto(url, taskId, signal) {
    const prazo = AbortSignal.timeout(PRAZO_BAIXAR_MS);
    try {
      const r = await baixar(url, { signal: signal ? AbortSignal.any([signal, prazo]) : prazo });
      if (!r.ok) throw erro(`Não consegui baixar a foto pronta do Seedream (${r.status}).`);
      return { dados: Buffer.from(await r.arrayBuffer()), taskId };
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e.status) throw e;
      throw erro('Não consegui baixar a foto pronta do Seedream.');
    }
  }

  // Gera uma foto. `formato` vazio: calcula pela primeira foto de referência. `aoPasso` avisa o passo atual.
  async function gerar({ imagens, prompt, formato, resolucao = '1K', nome = 'Controle de Modelos', signal, aoPasso = () => {} }) {
    signal?.throwIfAborted();
    if (!Array.isArray(imagens) || imagens.length < 1 || imagens.length > 10) throw erro('Escolha de 1 a 10 fotos de referência.');
    const conta = (await pollo.listarPublico()).find((c) => c.conectada && !c.pausada); // conta pausada não gasta
    if (!conta) throw erro('Conecte uma conta do Pollo em Vídeos › Pollo.');

    if (emAndamento >= maxSimultaneas) aoPasso('Esperando a vez no Pollo');
    await pegarVaga(signal);
    // Chaves das fotos usadas nesta chamada: se ela falhar, saem do cache (a próxima tentativa sobe de novo)
    const usadas = [];
    try {
      aoPasso('Enviando as fotos ao Pollo');
      const urls = [];
      let primeira = null;
      for (const [i, caminho] of imagens.entries()) {
        signal?.throwIfAborted();
        const jpeg = await ffmpeg.quadroJpeg(caminho, { lado: LADO_REFERENCIA });
        if (i === 0) primeira = tamanhoJpeg(jpeg);
        const chave = `${conta.id}:${crypto.createHash('sha1').update(jpeg).digest('hex')}`;
        usadas.push(chave);
        urls.push(await enviarOuReaproveitar(conta.id, chave, jpeg, `ref-${i + 1}.jpg`));
      }
      const aspecto = formato || formatoMaisProximo(primeira?.largura, primeira?.altura);

      aoPasso('Pedindo a foto ao Seedream');
      const taskId = await pedirFoto(conta.id, {
        ...MODELO_SEEDREAM,
        name: String(nome).slice(0, 100),
        input: { images: urls, prompt, aspectRatio: aspecto, resolution: resolucao },
      }, signal);

      aoPasso('O Seedream está desenhando');
      const url = await esperarFoto(conta.id, taskId, signal);
      signal?.throwIfAborted();
      // `await` aqui: a vaga só é solta depois do download.
      return await baixarFoto(url, taskId, signal);
    } catch (e) {
      for (const chave of usadas) enviadas.delete(chave);
      throw e;
    } finally {
      soltarVaga();
    }
  }

  return { gerar };
}

module.exports = { criarPolloImagem, formatoMaisProximo, formatoDaFoto, rotuloImagens, fraseDoCabelo, LUZ_COM_GUIA, LUZ_SEM_GUIA, LUZ_CARROSSEL, LUZ_LUGAR, FECHO_SHEET_FOTO, tamanhoJpeg, extensaoDaFoto, MODELO_SEEDREAM, SENSIVEL };
