// RealSnap: cada foto de referência, cada ideia (texto) ou cada prompt colado vira um item do lote. 1) Para a foto ou a ideia,
// quem lê (Codex ou Claude, escolha da tela, no PC) escreve o prompt pelo RealSnap_v41_Seedream.md (foto e ideia). 2) As fotos de identidade da modelo (ou o Sheet, se ela não
// tiver fotos) vão ao Seedream 5.5 da KIE; a foto de referência também vai no modo "Duas imagens", e a foto cai no Revisar. As fotos
// de identidade e o cabelo fixo ficam em biblioteca/realsnap.json. Só vão cópias pequenas, numa pasta temporária apagada no fim.
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const codex = require('./codex');
const claude = require('./claude');
const ffmpeg = require('./ffmpeg');
const { criarVagasCodex, PARADA_DE_CONTA } = require('./codex-vagas');
const { abrirCodexImagem } = require('./codex-imagem');
const { ARQUIVO_PROMPT, CELULAR_PADRAO } = require('./modelador-imagem');
const { extensaoDaFoto, formatoDaFoto, rotuloImagens, fraseDoCabelo, LUZ_COM_GUIA, LUZ_SEM_GUIA, FECHO_SHEET_FOTO } = require('./pollo-imagem');
const { prefixoGerar } = require('./cena-fixa');
const { ehFoto } = require('./public/destinos');
const { erro, lerJson, gravarJson } = require('./base');

// Os prompts que quem lê segue são os .md de server/prompts (lidos na hora). Foto e ideia: o v41. Mesmo lugar: o modelador do lugar (a foto do lugar + o pedido do dia).
const PASTA_PROMPTS = path.join(__dirname, 'prompts');
const ARQUIVO_PROMPT_LUGAR = path.join(PASTA_PROMPTS, 'RealSnap_MesmoLugar.md');
// Mesmo lugar: até 6 fotos por lugar, nome de até 60 letras, de 1 a 14 dias por pedido e ideia de até 300.
const MAX_FUNDOS = 6;
const MAX_NOME_LUGAR = 60;
const MAX_DIAS = 14;
const MAX_IDEIA_LUGAR = 300;
// Cor e pose de cada dia vêm destas listas (a ordem importa: cada dia anda uma casa). O início é sorteado por pedido.
const CORES_LUGAR = ['preto', 'vinho', 'cinza mescla', 'lilás', 'branco', 'verde-oliva', 'azul-bebê', 'rosa queimado', 'bege', 'marrom chocolate', 'azul-marinho', 'vermelho'];
const POSES_LUGAR = [
  { pose: 'de frente, peso numa perna, a mão livre na cintura', borda: 'joelhos' },
  { pose: 'três quartos de costas, a cabeça virada por cima do ombro para o espelho, as costas levemente arqueadas', borda: 'coxas' },
  { pose: 'de frente, a mão livre encostada na barriga, perto do cós', borda: 'coxas' },
  { pose: 'três quartos, o joelho da frente levemente dobrado, a mão livre encostada no que está perto (aparelho, grade ou parede)', borda: 'pés' },
  { pose: 'de frente, o joelho de um lado virado para dentro, a mão livre atrás da nuca', borda: 'joelhos' },
  { pose: 'três quartos de costas, a mão livre na cintura, sorrindo para a tela', borda: 'coxas' },
  { pose: 'de frente, corpo inteiro, os pés juntos, a mão livre solta ao lado do corpo', borda: 'pés' },
];
// O pedido do dia que vai ao modelador do lugar (o RealSnap_MesmoLugar.md lê IDEIA, COR, POSE e BORDA).
const pedidoDoDia = (item) => `IDEIA: ${item.ideia || '(vazia: a foto mais natural para esse lugar)'}\nCOR: ${item.variacao.cor}\nPOSE: ${item.variacao.pose}\nBORDA: ${item.variacao.borda}`;
// Quem lê a foto e a ideia: o Codex ou o Claude Code, escolha guardada em realsnap.json (padrão: Codex).
const LEITORES = ['codex', 'claude'];
const ROTULO_LEITOR = { codex: 'Codex', claude: 'Claude' };
// Até 4 fotos de identidade por modelo (são a identidade no Seedream; sem fotos, vale o Sheet).
const MAX_FOTOS_IDENTIDADE = 4;
const MAX_CABELO = 200;
const MAX_IDEIA = 1000;
const MSG_SEM_IDENTIDADE = 'Esta modelo ainda não tem o Sheet. Solte o Sheet em Ajustes da modelo, na tela do RealSnap.';
// Modos de foto: 'duas' (a foto vai como guia + a identidade), 'unica' (o Codex lê a foto, só a identidade vai ao Seedream).
// 'ideia' e 'colado' são os outros dois tipos de item.
const MODOS_FOTO = ['duas', 'unica'];
const MODO_SWAP = 'character-swap';
const promptSwap = () => require('node:fs').readFileSync(path.join(PASTA_PROMPTS, 'Character_Swap.md'), 'utf8').trim();
const FORMATOS = ['9:16', '2:3', '3:4', '1:1', '4:3', '3:2', '16:9'];
const ROTULO_MODO = { duas: 'duas imagens', unica: 'imagem única', ideia: 'ideia', colado: 'prompt colado', lugar: 'mesmo lugar', [MODO_SWAP]: 'Character Swap' };
// Rótulo do modo no nome de origem da foto no Revisar (só as fotos: ideia e prompt colado já dizem o que são).
const ROTULO_MODO_ORIGEM = { duas: 'Sheet + foto', unica: 'Só Sheet', lugar: 'Mesmo lugar', [MODO_SWAP]: 'Character Swap' };
// Modos que a ação gerar aceita num item com foto: 'ambos' faz o item em 'duas' e cria um irmão em 'unica' para comparar.
const MODOS_GERAR = ['duas', 'unica', 'ambos'];
const MSG_MODO_GERAR = 'O modo precisa ser Sheet + foto, Só Sheet ou As duas.';
// Formato da tela: 'auto' (ou nada) sai da foto; os outros são os de FORMATOS. Qualidade do Seedream: 1K se não vier.
const RESOLUCOES = ['1K', '1.5K', '2K'];
const GERADORES = ['seedream', 'gpt-image'];
const ROTULO_GERADOR = { seedream: 'Seedream 5.5', 'gpt-image': 'GPT Image' };
const conferirGerador = (gerador) => {
  if (!GERADORES.includes(gerador)) throw erro('Escolha Seedream 5.5 ou GPT Image.');
};
const MSG_FORMATO = 'Escolha o formato automático ou um destes: 9:16, 3:4, 1:1, 16:9, 2:3, 3:2 ou 4:3.';
const MSG_RESOLUCAO = 'Escolha a qualidade 1K, 1.5K ou 2K.';
// Modo de um item. Os itens antigos (sem `modo`) são 'duas' se têm foto de referência, e 'colado' se não.
const modoDoItem = (item) => item.modo ?? (item.referenciaId ? 'duas' : 'colado');
// Fim do pedido ao modelador: o texto do RealSnap_v41_Seedream.md vem antes, e a foto de referência vai anexada.
const FECHO = 'A imagem anexada é a foto de referência. Responda exatamente na saída pedida.';
const pedidoLeituraFoto = (instrucoes) => `${instrucoes.trim()}\n\n---\n\n${FECHO}`;

// Foto de referência para o Codex (lado maior de 1536, para ler bem os detalhes). Sem FFmpeg no PC, se a foto não for de um tipo que o Codex lê, o erro é este.
const prepararReferencia = (referencia, pasta) => ffmpeg.imagemParaCodex(referencia, path.join(pasta, 'referencia.jpg'),
  { lado: 1536, semFoto: () => erro('Não consegui preparar a foto de referência para o Codex.', 500) });

// Primeiro bloco de código (```text ... ``` ou ``` ... ```) vira o prompt; o que vem depois, o resumo.
function extrairBloco(resposta) {
  const m = /```[^\n`]*\r?\n([\s\S]*?)```/.exec(String(resposta ?? ''));
  const prompt = m?.[1].trim();
  if (!prompt) throw erro('O modelador não devolveu o prompt. Tente de novo.', 502);
  const resumo = String(resposta).slice(m.index + m[0].length).replace(/^\s*(\*\*)?Resumo[^\n:]*:(\*\*)?\s*/i, '').trim();
  return { prompt, resumo };
}

// Proporção que o modelador escreve no resumo ("Proporção: 9:16"). Fora da lista (ou sem ela), devolve null.
function lerProporcao(resumo) {
  const m = /Proporção:\s*(\d+:\d+)/.exec(String(resumo ?? ''));
  return m && FORMATOS.includes(m[1]) ? m[1] : null;
}

// O trigger da LoRA (369j77) não serve no Seedream: o prompt escrito troca por "the woman" (e "the woman's").
const trocarTrigger = (texto) => texto.replace(/369j77's/g, "the woman's").replace(/369j77/g, 'the woman');

// Prompt colado: se vier num bloco entre cercas ```, vale o conteúdo do bloco; a linha "Proporção: ..." sai do texto
// (e, se for um dos formatos aceitos, vira o formato do item quando a tela pede o automático); o trigger vira "the woman".
function limparPromptColado(texto) {
  const bruto = String(texto ?? '');
  const bloco = /```[^\n`]*\r?\n([\s\S]*?)```/.exec(bruto);
  const prompt = trocarTrigger((bloco ? bloco[1] : bruto).replace(/^[ \t]*Propor[çc][ãa]o\s*:[^\r\n]*(?:\r?\n|$)/gim, '')).trim();
  return { prompt, formato: lerProporcao(bruto) };
}

// Escritor padrão: quem escreve é o `leitor` (ou `leitorDe()`, a escolha da tela). Com `referencia`, a foto (cópia pequena,
// numa pasta temporária, apagada no fim) vai com o RealSnap_v41_Seedream.md. Com `ideia`, não vai imagem: o texto vai com o
// RealSnap_v41_Seedream.md e o leitor cria a cena a partir do texto em português. Com `lugar` ({ cena, pedido }), a foto do
// lugar vai com o RealSnap_MesmoLugar.md e o pedido do dia (IDEIA, COR, POSE e BORDA).
function criarEscritor({ arquivoPrompt = ARQUIVO_PROMPT, arquivoPromptIdeia = ARQUIVO_PROMPT, arquivoPromptLugar = ARQUIVO_PROMPT_LUGAR, leitorDe = () => 'codex', modeladorDe = () => null } = {}) {
  return async function escrever({ referencia = null, ideia = null, lugar = null } = {}, { leitor = leitorDe() } = {}) {
    // O Codex recebe o esforço baixo; o Claude só a foto e o pedido.
    const escrevendoCom = (opcoes) => (leitor === 'claude' ? claude.exec(opcoes) : codex.exec({ ...opcoes, esforco: 'low' }));
    const personalizado = lugar ? null : modeladorDe();
    const instrucoesPersonalizadas = personalizado ? `${personalizado}\n\n${CELULAR_PADRAO}\n\nResponda com o prompt final em um único bloco de código entre três crases, seguido de um resumo com a linha Proporção: 9:16, 2:3, 3:4, 1:1, 4:3, 3:2 ou 16:9, conforme a cena.` : null;
    if (ideia !== null) {
      const instrucoes = instrucoesPersonalizadas ?? (await fsp.readFile(arquivoPromptIdeia, 'utf8')).trim();
      return escrevendoCom({ pedido: instrucoes + `\n\n---\n\nIDEIA: ${ideia}\n\nNão veio foto: crie a cena a partir da ideia. Responda exatamente na saída pedida.` });
    }
    const instrucoes = instrucoesPersonalizadas ?? (await fsp.readFile(lugar ? arquivoPromptLugar : arquivoPrompt, 'utf8')).trim();
    const pedido = lugar
      ? instrucoes + '\n\n---\n\nPEDIDO DO DIA\n' + lugar.pedido + '\n\nA imagem anexada é a foto do lugar. Responda exatamente na saída pedida.'
      : pedidoLeituraFoto(instrucoes);
    const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'realsnap-'));
    try {
      const imagem = await prepararReferencia(lugar ? lugar.cena : referencia, pasta);
      return await escrevendoCom({ imagens: [imagem], pedido });
    } finally {
      await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {});
    }
  };
}

// Prompt que vai ao Seedream com as fotos de identidade. Com o guia, a foto de referência é a Image 1 e só dá composição,
// câmera, pose, roupa, cenário, texto e luz; as fotos de identidade vêm depois. `n` é quantas fotos de identidade.
// `sheet`: a identidade é o Sheet inteiro (uma imagem só, com várias vistas). `cabelo`: o cabelo fixo da modelo (texto).
function montarPromptPollo(prompt, { guia, n, sheet = false, cabelo = '' }) {
  // v38 (teste de 2026-11-23): só frases positivas (sem citar roupa, fundo ou painéis da identidade) e o bloco ROLE & REFERENCES.
  const quem = (ini) => {
    const rot = rotuloImagens(ini, sheet ? 1 : n);
    return sheet
      ? `the woman shown in ${rot}, a multi-view identity reference. Take only her face, facial proportions, skin tone and hair from ${rot}; her body shape follows the description below.`
      : `the woman shown in ${rot} (photos of her face and body). Take only her face, facial proportions, skin tone and hair from ${rot}; her body shape follows the description below.`;
  };
  const dono = ` ${fraseDoCabelo(cabelo)}`;
  // Depois da frase do corpo entra a da luz: o rosto e o corpo pegam a luz da cena, não a do Sheet.
  // A pele vem só da identidade; nenhuma tatuagem da pessoa da foto passa. A foto de referência não dá texto (o que está escrito
  // por cima dela não vem); o prompt termina dizendo que ela não tem tatuagem e que é só a foto, sem nada escrito por cima.
  if (guia) return `ROLE & REFERENCES: A single continuous candid smartphone photograph. Image 1 is the scene reference for camera angle, framing, pose, outfit, setting and lighting; the person in it is fully replaced by ${quem(2)}${LUZ_COM_GUIA} Her skin comes only from ${rotuloImagens(2, sheet ? 1 : n)}; no tattoo from Image 1 carries over.${dono}\n\n${prompt}\n\n${CELULAR_PADRAO}\n\n${FECHO_SHEET_FOTO}`;
  return `ROLE & REFERENCES: A single continuous candid smartphone photograph of ${quem(1)}${LUZ_SEM_GUIA}${dono}\n\n${prompt}\n\n${CELULAR_PADRAO}`;
}

const segundosDesde = (inicio) => Math.round((Date.now() - inicio) / 1000);

// urlDoOriginal(arquivo): endereço da foto para a tela (a camada de rotas monta).
// Lote: cada foto de referência (ou prompt colado) vira um item em realsnap-lote.json. O item escreve o prompt (se ainda não
// tem), gera as fotos pelo Seedream e as manda ao Revisar. Os itens dividem as vagas do Codex (codex-vagas.js).
// `gerarImagem({ imagens, prompt, formato, nome, aoPasso })` devolve `{ dados }` (a foto); o server passa a do Pollo.
// imagensDoSheet(caminho): as fotos de identidade do Sheet (por padrão, o Sheet inteiro, como uma imagem só).
function criarRealsnap({ arquivo, originais, existeModelo, escritor, gerarImagem, registrarFoto, urlDoOriginal = () => null,
  arquivoLote = null, vagas = criarVagasCodex({ limitePadrao: 1 }), relogio = () => new Date(),
  imagensDoSheet = async (caminho) => [caminho], ideias = null, modelador, abrirCodexGpt = abrirCodexImagem }) {
  let dados = { sheets: {}, prompts: {}, identidadeFotos: {}, guia: {}, cabelo: {}, modoPadrao: {}, lugares: [] };
  try { dados = { sheets: {}, prompts: {}, identidadeFotos: {}, guia: {}, cabelo: {}, modoPadrao: {}, lugares: [], ...lerJson(arquivo, {}) }; } catch {}
  const escrever = escritor ?? criarEscritor({ leitorDe, modeladorDe: () => modelador?.personalizado() });
  const itens = new Map();
  const pedidos = new Map(); // id do item → pedido de vaga (só enquanto o item espera ou roda)

  // Quem estava escrevendo ou gerando (ou detectando, do jeito antigo) quando o app fechou volta para a fila.
  let mudouNaAbertura = false;
  const guardado = arquivoLote ? lerJson(arquivoLote, { itens: [] }) : { itens: [] };
  for (const item of Array.isArray(guardado.itens) ? guardado.itens : []) {
    if (['detectando', 'escrevendo', 'gerando'].includes(item.status)) {
      item.status = 'fila';
      item.etapa = '';
      item.etapaDesde = '';
      registrar(item, 'O app fechou; voltou para a fila');
      mudouNaAbertura = true;
    }
    itens.set(item.id, item);
  }
  // Ideias salvas: as fotos do lote que já têm prompt entram no banco de ideias (só na primeira abertura com ele).
  ideias?.importarDoLote([...itens.values()].filter((i) => i.referenciaId && typeof i.prompt === 'string' && i.prompt.trim() && MODOS_FOTO.includes(modoDoItem(i))));

  function sheetDe(modeloId) {
    const id = dados.sheets[modeloId];
    const o = id ? originais.obter(id) : null;
    return o ? { originalId: o.id, url: urlDoOriginal(o.arquivo), nome: o.nome } : { originalId: null };
  }

  function definirSheet(modeloId, originalId) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    if (originalId == null || originalId === '') {
      const anterior = dados.sheets[modeloId];
      if (anterior) validarRemocaoOriginal(anterior);
      delete dados.sheets[modeloId];
      invalidarFilaDaModelo(modeloId, 'O Sheet foi removido. Escolha um novo antes de continuar.');
      gravarJson(arquivo, dados);
      return sheetDe(modeloId);
    }
    if (originais.obter(originalId)?.tipo !== 'sheet-realsnap') throw erro('Foto do Sheet não encontrada.');
    dados.sheets[modeloId] = originalId;
    gravarJson(arquivo, dados);
    return sheetDe(modeloId);
  }

  // Caminho do Sheet da modelo (identidade só quando ela não tem fotos). Sem Sheet, null.
  function caminhoSheet(modeloId) {
    const id = dados.sheets[modeloId];
    const o = id ? originais.obter(id) : null;
    return o?.tipo === 'sheet-realsnap' ? originais.caminho(o) : null;
  }

  // Modo padrão da modelo (o que a tela mostra ao abrir). Lê o `guia` antigo: ligado vira 'duas', desligado vira 'unica'.
  const modoPadraoDe = (modeloId) => {
    const salvo = dados.modoPadrao[modeloId];
    if (MODOS_FOTO.includes(salvo)) return salvo;
    return (dados.guia[modeloId] ?? false) ? 'duas' : 'unica'; // sem escolha salva: Só Sheet (teste do carro, 25/11)
  };
  // Quem lê a foto e a ideia (Codex ou Claude): uma escolha só, para todas as modelos. Sem escolha salva, é o Codex.
  function leitorDe() {
    return dados.leitor === 'claude' ? 'claude' : 'codex';
  }
  function definirLeitor(leitor) {
    if (!LEITORES.includes(leitor)) throw erro('Escolha Codex ou Claude.');
    dados.leitor = leitor;
    gravarJson(arquivo, dados);
    return { leitor };
  }
  const cabeloDaModelo = (modeloId) => dados.cabelo[modeloId] ?? '';
  // A identidade é só o Sheet da modelo. As fotos de identidade gravadas antes (identidadeFotos) são ignoradas.
  const temIdentidade = (modeloId) => caminhoSheet(modeloId) !== null;

  // Identidade da modelo: o Sheet. `modoPadrao`: 'duas' ou 'unica'
  // (`guia` continua na resposta, true só no modo duas, para quem ainda lê o campo antigo). `cabelo`: o cabelo fixo ('' quando não tem).
  function identidadeDe(modeloId) {
    const modoPadrao = modoPadraoDe(modeloId);
    return {
      fotos: [],
      modoPadrao,
      guia: modoPadrao === 'duas',
      usaSheet: caminhoSheet(modeloId) !== null,
      cabelo: cabeloDaModelo(modeloId),
    };
  }

  // Guarda as fotos (0 a 4), o modo padrão e o cabelo da modelo. Campo que não vier não mexe no que está guardado; cabelo vazio apaga.
  // `guia` (sim/não, o jeito antigo) vira o modo: sim = 'duas', não = 'unica'. Se vierem os dois, vale o modoPadrao.
  function definirIdentidade(modeloId, { originalIds, guia, modoPadrao, cabelo } = {}) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    // Confere tudo antes de gravar: um campo errado não deixa o outro pela metade.
    if (originalIds !== undefined) {
      if (!Array.isArray(originalIds) || originalIds.length > MAX_FOTOS_IDENTIDADE) throw erro(`Escolha de 0 a ${MAX_FOTOS_IDENTIDADE} fotos da identidade.`);
      if (new Set(originalIds).size !== originalIds.length) throw erro('Esta foto está repetida na identidade.');
      if (originalIds.some((id) => originais.obter(id)?.tipo !== 'sheet-realsnap')) throw erro('Foto da identidade não encontrada.');
    }
    if (guia !== undefined && typeof guia !== 'boolean') throw erro('O guia precisa ser sim ou não.');
    if (modoPadrao !== undefined && !MODOS_FOTO.includes(modoPadrao)) throw erro('O modo precisa ser Sheet + foto ou Só Sheet.');
    if (cabelo !== undefined && typeof cabelo !== 'string') throw erro('O cabelo precisa ser um texto.');
    if (cabelo !== undefined && cabelo.trim().length > MAX_CABELO) throw erro(`O cabelo pode ter no máximo ${MAX_CABELO} caracteres.`);
    if (originalIds !== undefined) {
      if (originalIds.length) dados.identidadeFotos[modeloId] = [...originalIds];
      else delete dados.identidadeFotos[modeloId];
    }
    // O modo novo substitui o `guia` antigo (que sai do arquivo).
    const novoModo = modoPadrao ?? (guia !== undefined ? (guia ? 'duas' : 'unica') : undefined);
    if (novoModo !== undefined) {
      dados.modoPadrao[modeloId] = novoModo;
      delete dados.guia[modeloId];
    }
    if (cabelo !== undefined) {
      const texto = cabelo.trim();
      if (texto) dados.cabelo[modeloId] = texto;
      else delete dados.cabelo[modeloId];
    }
    gravarJson(arquivo, dados);
    return identidadeDe(modeloId);
  }

  // Caminhos das fotos que vão ao Seedream como identidade: o Sheet inteiro (uma imagem só). Sem Sheet, lista vazia.
  async function caminhosIdentidade(modeloId) {
    const sheet = caminhoSheet(modeloId);
    return sheet ? imagensDoSheet(sheet) : [];
  }

  // ---------- Mesmo lugar ----------
  // Lugares servem a qualquer modelo: a foto do lugar vazio (ou até 6 delas). Guardados em realsnap.json; os originais ficam.
  const lugarDe = (id) => dados.lugares.find((l) => l.id === id) ?? null;
  // Confere nome e fotos antes de qualquer crédito (a rota limpa as fotos antes de criar o lugar).
  function conferirLugar({ nome, fundos } = {}) {
    if (typeof nome !== 'string' || !nome.trim() || nome.trim().length > MAX_NOME_LUGAR) throw erro(`O nome do lugar tem de 1 a ${MAX_NOME_LUGAR} caracteres.`);
    if (!Array.isArray(fundos) || fundos.length < 1 || fundos.length > MAX_FUNDOS) throw erro(`Escolha de 1 a ${MAX_FUNDOS} fotos do lugar.`);
    if (new Set(fundos).size !== fundos.length) throw erro('Esta foto está repetida no lugar.');
    if (fundos.some((id) => { const o = originais.obter(id); return !o || !ehFoto(o.arquivo); })) throw erro('Foto do lugar não encontrada.', 404);
  }
  // Lugares com as fotos na forma da tela: { id, nome, fundos: [{ id, url }], criadoEm }.
  function lugares() {
    return dados.lugares.map((l) => ({ ...l, fundos: l.fundos.map((id) => {
      const o = originais.obter(id);
      return { id, url: o ? urlDoOriginal(o.arquivo) : null };
    }) }));
  }
  // Guarda o lugar com as fotos já prontas (limpas, ou as próprias com `limpar: false`). Devolve o lugar como a tela lê.
  function criarLugar({ nome, fundos } = {}) {
    conferirLugar({ nome, fundos });
    const lugar = { id: randomUUID(), nome: nome.trim(), fundos: [...fundos], criadoEm: relogio().toISOString() };
    dados.lugares.push(lugar);
    gravarJson(arquivo, dados);
    return lugares().find((l) => l.id === lugar.id);
  }
  function removerLugar(id) {
    if (!lugarDe(id)) throw erro('Lugar não encontrado.', 404);
    dados.lugares = dados.lugares.filter((l) => l.id !== id);
    gravarJson(arquivo, dados);
  }

  const EM_ANDAMENTO = new Set(['escrevendo', 'gerando']);
  const PENDENTES = new Set(['fila', 'pronto', 'pausado']);

  // Uma exclusão direta espera tarefas ativas terminarem para não interromper leitura ou geração.
  function validarRemocaoOriginal(id) {
    const modelosDoSheet = new Set(Object.entries(dados.sheets).filter(([, originalId]) => originalId === id).map(([modeloId]) => modeloId));
    const ativa = [...itens.values()].find((item) => EM_ANDAMENTO.has(item.status)
      && (JSON.stringify(item).includes(id) || modelosDoSheet.has(item.modeloId)));
    if (ativa) throw erro('Esta imagem está sendo usada por uma tarefa do RealSnap. Espere essa tarefa terminar e tente de novo.', 409);
    return { modelosDoSheet: [...modelosDoSheet] };
  }

  // Solta configurações e evita que tarefas em espera tentem ler um arquivo apagado.
  // Saídas já geradas continuam no Revisar.
  function desanexarOriginais(ids) {
    const removidos = new Set(ids);
    const modelosDoSheet = new Set(Object.entries(dados.sheets).filter(([, id]) => removidos.has(id)).map(([modeloId]) => modeloId));
    let alterouConfig = false;
    for (const [modeloId, id] of Object.entries(dados.sheets)) {
      if (removidos.has(id)) { delete dados.sheets[modeloId]; alterouConfig = true; }
    }
    for (const [modeloId, fotos] of Object.entries(dados.identidadeFotos)) {
      const novas = fotos.filter((id) => !removidos.has(id));
      if (novas.length !== fotos.length) {
        if (novas.length) dados.identidadeFotos[modeloId] = novas;
        else delete dados.identidadeFotos[modeloId];
        alterouConfig = true;
      }
    }
    const fundosAntes = dados.lugares.reduce((total, l) => total + l.fundos.length, 0);
    const lugaresAntes = dados.lugares.length;
    dados.lugares = dados.lugares.map((l) => ({ ...l, fundos: l.fundos.filter((id) => !removidos.has(id)) })).filter((l) => l.fundos.length);
    const fundosDepois = dados.lugares.reduce((total, l) => total + l.fundos.length, 0);
    if (dados.lugares.length !== lugaresAntes || fundosDepois !== fundosAntes) alterouConfig = true;

    let tarefasMarcadas = 0;
    for (const item of itens.values()) {
      const perdeuReferencia = removidos.has(item.referenciaId) || [...removidos].some((id) => JSON.stringify(item).includes(id));
      const perdeuSheet = modelosDoSheet.has(item.modeloId);
      if (!PENDENTES.has(item.status) || (!perdeuReferencia && !perdeuSheet)) continue;
      if (item.status === 'fila') cancelarPedido(item.id);
      item.status = 'erro';
      item.erro = perdeuReferencia ? 'Foto de referência removida ou ausente da biblioteca.' : 'Sheet removido ou ausente; escolha outro Sheet para continuar.';
      item.etapa = '';
      item.etapaDesde = '';
      registrar(item, `Parou: ${item.erro}`);
      tarefasMarcadas++;
    }
    if (alterouConfig) gravarJson(arquivo, dados);
    if (alterouConfig || tarefasMarcadas) salvarLote();
    if (tarefasMarcadas) agendar();
    return { tarefasMarcadas, sheetsRemovidos: modelosDoSheet.size };
  }

  function invalidarFilaDaModelo(modeloId, mensagem) {
    let alterou = false;
    for (const item of itens.values()) {
      if (item.modeloId !== modeloId || !PENDENTES.has(item.status)) continue;
      if (item.status === 'fila') cancelarPedido(item.id);
      item.status = 'erro';
      item.erro = mensagem;
      item.etapa = '';
      item.etapaDesde = '';
      registrar(item, `Parou: ${mensagem}`);
      alterou = true;
    }
    if (alterou) {
      salvarLote();
      agendar();
    }
  }

  // ---------- Lote ----------
  function registrar(item, texto) {
    item.historico = [...(item.historico ?? []), { em: relogio().toISOString(), texto }].slice(-20);
  }
  function passo(item, texto) {
    item.etapa = texto;
    item.etapaDesde = relogio().toISOString();
  }
  function salvarLote() {
    if (arquivoLote) gravarJson(arquivoLote, { itens: [...itens.values()] });
  }
  // Item tirado durante um passo não volta para o arquivo.
  function salvarItem(item) {
    if (itens.get(item.id) === item) salvarLote();
  }
  function obterItem(id) {
    const item = itens.get(id);
    if (!item) throw erro('Item não encontrado.', 404);
    return item;
  }
  function publico(item) {
    const ref = item.referenciaId ? originais.obter(item.referenciaId) : item.cenaId ? originais.obter(item.cenaId) : null;
    return { ...item, refUrl: ref ? urlDoOriginal(ref.arquivo) : null, posicao: vagas.posicao('realsnap', item.id) };
  }
  function cancelarPedido(id) {
    const pedido = pedidos.get(id);
    pedidos.delete(id);
    pedido?.cancelar();
  }
  function parar(item, status, msg) {
    item.status = status;
    item.erro = msg;
    registrar(item, `Parou: ${msg}`);
  }
  // Erro de um passo: conta barrada para a fila inteira; bloqueio fica no item; falha passageira tenta de novo uma vez.
  function tratarErro(item, e) {
    const msg = e.message;
    if (PARADA_DE_CONTA.test(msg)) {
      vagas.pausar(msg);
      parar(item, 'pausado', msg);
    } else if (/bloqueou/i.test(msg)) {
      parar(item, 'bloqueado', msg);
    } else if (item.tentativas < 1 && !item.pararDepois && !e.semRepetir) {
      item.tentativas++;
      registrar(item, `Erro: ${msg} Tentando de novo.`);
      item.status = 'fila';
      item.erro = '';
    } else {
      parar(item, item.pararDepois ? 'pausado' : 'erro', msg);
    }
  }

  // Passo 1: a foto de referência (ou a ideia, em texto) vai ao Codex, que escreve o prompt (e o resumo).
  async function escreverPrompt(item) {
    const modo = modoDoItem(item);
    const ideia = modo === 'ideia';
    const lugar = modo === 'lugar';
    const ref = ideia || lugar ? null : originais.obter(item.referenciaId);
    if (!ideia && !lugar && (!ref || ref.tipo !== 'referencia')) throw erro('Foto de referência não encontrada.', 404);
    const fundo = lugar ? originais.obter(item.cenaId) : null;
    if (lugar && !fundo) throw erro('Foto do lugar não encontrada.', 404);
    item.status = 'escrevendo';
    // Quem escreve é a escolha da tela na hora; fica guardado no item (o histórico mostra quem leu).
    item.leitor = leitorDe();
    passo(item, 'Escrevendo o prompt');
    salvarItem(item);
    const inicio = Date.now();
    const entrada = lugar ? { lugar: { cena: originais.caminho(fundo), pedido: pedidoDoDia(item) } }
      : ideia ? { ideia: item.ideia } : { referencia: originais.caminho(ref) };
    const { prompt, resumo } = extrairBloco(await escrever(entrada, { leitor: item.leitor }));
    item.prompt = trocarTrigger(prompt);
    item.resumo = resumo;
    // Sem foto, o formato é a proporção que o modelador escreveu para a ideia (3:4 se não vier).
    if (ideia) item.formato = lerProporcao(resumo) ?? '3:4';
    item.segundosPrompt = segundosDesde(inicio);
    registrar(item, `Prompt pronto (${ROTULO_LEITOR[item.leitor] ?? ROTULO_LEITOR.codex}, ${item.segundosPrompt}s)`);
    // Foto de referência: o prompt vai para as Ideias salvas (ideia de texto e prompt colado não entram).
    if (MODOS_FOTO.includes(modo)) ideias?.salvar({ referenciaId: item.referenciaId, prompt: item.prompt, destinos: item.formatos });
    // Só guardar: a ideia já ficou salva, então o item sai do lote sem gerar nada. Erro de escrita não chega aqui (fica no lote).
    if (item.soGuardar) {
      itens.delete(item.id);
      salvarLote();
      return;
    }
    if (item.pararDepois) item.status = 'pausado';
    else item.status = item.querFoto ? 'fila' : 'pronto';
    salvarItem(item);
  }

  // Passo 2: a identidade (e a foto de referência, no modo Duas imagens) + o prompt → Seedream → uma foto por vez no Revisar.
  async function gerarFotos(item) {
    const modo = modoDoItem(item);
    const swap = modo === MODO_SWAP;
    const usaFoto = swap || modo === 'duas' || modo === 'unica';
    if (!temIdentidade(item.modeloId)) return parar(item, 'erro', MSG_SEM_IDENTIDADE);
    const ref = item.referenciaId ? originais.obter(item.referenciaId) : null;
    if (usaFoto && !ref) return parar(item, 'erro', 'Foto de referência não encontrada.');
    // Mesmo lugar: o fundo é a foto limpa do lugar (Image 1) e a identidade (o Sheet) vem depois.
    const lugar = modo === 'lugar';
    const fundo = lugar ? originais.obter(item.cenaId) : null;
    if (lugar && !fundo) return parar(item, 'erro', 'Foto do lugar não encontrada.');
    item.status = 'gerando';
    passo(item, 'Preparando a geração');
    salvarItem(item);
    // O Sheet da modelo (pode levar um instante na primeira vez).
    const identidade = await caminhosIdentidade(item.modeloId);
    // Só 'duas' manda a foto de referência ao Seedream (Image 1, como guia). 'unica', 'ideia' e 'colado' mandam só a identidade.
    const comGuia = swap || modo === 'duas';
    // A identidade é sempre o Sheet (uma imagem só, com várias vistas) e o cabelo é a frase geral.
    const prompt = swap ? 'Image 1 is the original scene. The remaining image(s) are the reference character identity Sheet. Replace the character in Image 1 with the identity from the Sheet.\n\n' + item.prompt.trim()
      : lugar ? prefixoGerar(identidade.length) + '\n\n' + item.prompt.trim() + '\n\n' + CELULAR_PADRAO
      : montarPromptPollo(item.prompt.trim(), { guia: comGuia, n: identidade.length, sheet: true, cabelo: '' });
    // Formato escolhido na tela vence. No 'auto': com foto, sai dela (mesmo na 'unica', que não a manda ao Seedream); no lugar, sai do fundo; na ideia, a proporção escrita; no prompt colado, 3:4.
    const formato = item.formatoEscolhido && item.formatoEscolhido !== 'auto' ? item.formatoEscolhido
      : (usaFoto || lugar ? await formatoDaFoto(originais.caminho(lugar ? fundo : ref)) : (modo === 'ideia' ? item.formato || '3:4' : '3:4'));
    const imagens = lugar ? [originais.caminho(fundo), ...identidade] : comGuia ? [originais.caminho(ref), ...identidade] : identidade;
    const gerador = item.gerador ?? 'seedream';
    registrar(item, `Modo: ${ROTULO_MODO[modo]} · ${ROTULO_GERADOR[gerador]}`);
    registrar(item, lugar ? `Identidade: Sheet, no fundo ${fundo.nome}` : `Identidade: Sheet${comGuia ? ', com a foto como guia' : ''}`);
    salvarItem(item);
    for (let k = item.feitas + 1; k <= item.quantas; k++) {
      if (item.pararDepois) {
        item.status = 'pausado';
        registrar(item, `Pausado com ${item.feitas} de ${item.quantas} fotos prontas`);
        salvarItem(item);
        return;
      }
      passo(item, `Gerando foto ${k} de ${item.quantas}`);
      salvarItem(item);
      const inicio = Date.now();
      const gerar = gerador === 'gpt-image' ? gerarComGpt : gerarImagem;
      const { dados: foto } = await gerar({
        imagens, prompt, formato, resolucao: item.resolucao || '1K', nome: 'RealSnap ' + item.origem,
        aoPasso: (texto) => {
          passo(item, `Foto ${k} de ${item.quantas}: ${texto}`);
          salvarItem(item);
        },
      });
      const salva = await registrarFoto({
        nome: `realsnap-${randomUUID().slice(0, 8)}.${extensaoDaFoto(foto)}`, dados: foto, prompt,
        origem: [item.origem, ROTULO_MODO_ORIGEM[modo], gerador === 'gpt-image' ? ROTULO_GERADOR[gerador] : null].filter(Boolean).join(' · '), modeloId: item.modeloId,
        referenciaId: ref?.id ?? fundo?.id, formatos: item.formatos, grupo: item.grupo,
      });
      const segundos = segundosDesde(inicio);
      if (salva?.taskId && salva.arquivos?.[0]?.nome) {
        (item.resultados ??= []).push({ taskId: salva.taskId, nome: salva.arquivos[0].nome });
      }
      item.feitas++;
      item.segundosFotos.push(segundos);
      registrar(item, `Foto ${k} pronta (${segundos}s)`);
      salvarItem(item);
    }
    item.status = 'feito';
    registrar(item, 'Fotos no Revisar');
    salvarItem(item);
    if (item.referenciaId && !swap) ideias?.marcarUsada(item.referenciaId, item.modeloId);
  }

  async function gerarComGpt({ imagens, prompt, formato, aoPasso }) {
    const etapas = { enviando: 'Enviando referências ao GPT Image', desenhando: 'Gerando com GPT Image', recebida: 'Salvando foto' };
    let sessao;
    try {
      sessao = await abrirCodexGpt({ somenteImagem: true, aoEvento: (etapa) => {
        if (etapas[etapa]) aoPasso(etapas[etapa]);
      } });
      const dados = await sessao.gerar({ anexos: imagens,
        prompt: `${prompt}\n\nGenerate one photograph with a ${formato} aspect ratio.`,
      });
      return { dados };
    } catch (e) {
      e.semRepetir = true;
      throw e;
    } finally {
      sessao?.fechar();
    }
  }

  // Modo Roupa pelo Seedream (Wan pelo site da Pollo): o quadro do vídeo vira a modelo nessa pose e roupa, com a identidade
  // (o Sheet). É o "Fiel à foto" sem lote: não vai ao Revisar, não salva ideia. Devolve a foto e o prompt que foi ao Seedream.
  async function fotoComoRealsnap({ modeloId, caminhoReferencia, aoPasso = () => {} }) {
    const identidade = await caminhosIdentidade(modeloId);
    if (!identidade.length) throw erro(MSG_SEM_IDENTIDADE);
    aoPasso('escrevendo a descrição da cena');
    const { prompt: cena } = extrairBloco(await escrever({ referencia: caminhoReferencia }, { leitor: leitorDe() }));
    aoPasso('o Seedream está desenhando');
    const prompt = montarPromptPollo(trocarTrigger(cena), { guia: true, n: identidade.length, sheet: true, cabelo: '' });
    const { dados } = await gerarImagem({
      imagens: [caminhoReferencia, ...identidade], prompt, formato: await formatoDaFoto(caminhoReferencia), resolucao: '1K', nome: 'Wan · roupa', aoPasso,
    });
    return { dados, prompt };
  }

  // Roda um passo do item que ganhou a vaga. Sempre devolve a vaga no fim e pede a próxima se o item ainda precisar.
  async function rodarPasso(item, pedido) {
    try {
      // Pode ter sido pausado ou tirado enquanto a vaga vinha.
      if (itens.get(item.id) !== item || item.status !== 'fila') return;
      if (modoDoItem(item) === MODO_SWAP && !item.prompt.trim()) item.prompt = promptSwap();
      if (!item.prompt.trim()) await escreverPrompt(item);
      else if (item.querFoto) await gerarFotos(item);
      else {
        item.status = 'pronto';
        salvarItem(item);
      }
    } catch (e) {
      if (itens.get(item.id) === item) tratarErro(item, e);
    } finally {
      if (item.status !== 'escrevendo' && item.status !== 'gerando') {
        item.etapa = '';
        item.etapaDesde = '';
        delete item.pararDepois;
      }
      if (pedidos.get(item.id) === pedido) pedidos.delete(item.id);
      salvarItem(item);
      // Pede a próxima vaga antes de soltar esta: a foto do prompt recém-escrito fica com a vez, e não outro prompt.
      agendar();
      pedido.soltar();
    }
  }

  // Pede vaga para cada item na fila que ainda não tem uma (a ordem de chegada).
  function agendar() {
    const esperando = [...itens.values()].filter((i) => i.status === 'fila' && !pedidos.has(i.id))
      .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
    for (const item of esperando) {
      // A foto de um prompt já escrito passa na frente: as fotos começam a sair sem esperar todos os prompts.
      const pedido = vagas.pedir({ tipo: 'realsnap', id: item.id, titulo: `RealSnap · ${item.origem}`, prioridade: Boolean(item.referenciaId && item.prompt.trim()) });
      pedidos.set(item.id, pedido);
      pedido.pronto.then(() => rodarPasso(item, pedido), (e) => {
        if (pedidos.get(item.id) === pedido) pedidos.delete(item.id);
        if (e.cancelado || itens.get(item.id) !== item) return;
        if (e.parada) {
          item.status = 'pausado';
          item.erro = e.message;
          registrar(item, `Saiu da fila: ${e.message}`);
          salvarItem(item);
        }
      }).catch((e) => console.error('RealSnap:', e.message));
    }
  }

  // A lista por data de entrada. O irmão da comparação sai logo depois do original (a leva inteira pode ter a mesma data).
  function listar() {
    const ordenados = [...itens.values()].sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
    const comOriginal = (i) => Boolean(i.irmaoDe && itens.has(i.irmaoDe));
    const irmaoDoOriginal = new Map(ordenados.filter(comOriginal).map((i) => [i.irmaoDe, i]));
    return ordenados.filter((i) => !comOriginal(i))
      .flatMap((i) => (irmaoDoOriginal.has(i.id) ? [i, irmaoDoOriginal.get(i.id)] : [i]))
      .map(publico);
  }

  // Cola de fotos, ideias e prompts: cada foto de referência, cada ideia e cada prompt vira um item. Devolve os itens criados.
  // `modo` ('duas' ou 'unica') vale para as fotos; as ideias são sempre 'ideia' e os prompts colados, 'colado'.
  // Mesmo lugar: `lugar` = { id, dias, ideia }. Cria um item por dia (1 a 14): a foto do lugar vai em rodízio e cada dia leva
  // uma cor e uma pose diferentes. Cor e pose andam uma casa por dia, com inícios sorteados em separado (não casam sempre igual).
  function adicionarLugar({ modeloId, lugar, formatos = [], grupo = null, formato = 'auto', resolucao = '1K', gerador = 'seedream' }) {
    const L = lugarDe(lugar.id);
    if (!L) throw erro('Lugar não encontrado.', 404);
    if (!Number.isInteger(lugar.dias) || lugar.dias < 1 || lugar.dias > MAX_DIAS) throw erro(`Escolha de 1 a ${MAX_DIAS} dias.`);
    if (lugar.ideia !== undefined && lugar.ideia !== null && typeof lugar.ideia !== 'string') throw erro('A ideia precisa ser um texto.');
    const ideia = String(lugar.ideia ?? '').trim();
    if (ideia.length > MAX_IDEIA_LUGAR) throw erro(`A ideia pode ter no máximo ${MAX_IDEIA_LUGAR} caracteres.`);
    if (formato !== 'auto' && !FORMATOS.includes(formato)) throw erro(MSG_FORMATO);
    if (!RESOLUCOES.includes(resolucao)) throw erro(MSG_RESOLUCAO);
    if (!temIdentidade(modeloId)) throw erro(MSG_SEM_IDENTIDADE);
    const criadoEm = relogio().toISOString();
    const formatosLista = Array.isArray(formatos) ? formatos : [];
    const inicioCor = Math.floor(Math.random() * CORES_LUGAR.length);
    const inicioPose = Math.floor(Math.random() * POSES_LUGAR.length);
    const novos = Array.from({ length: lugar.dias }, (_, k) => {
      const pose = POSES_LUGAR[(inicioPose + k) % POSES_LUGAR.length];
      return {
        id: randomUUID(), modeloId, criadoEm, modo: 'lugar', origem: `${L.nome} · dia ${k + 1}`,
        lugarId: L.id, cenaId: L.fundos[k % L.fundos.length], ideia,
        variacao: { cor: CORES_LUGAR[(inicioCor + k) % CORES_LUGAR.length], pose: pose.pose, borda: pose.borda },
        referenciaId: null, querFoto: true, prompt: '', resumo: '', quantas: 1, feitas: 0, formatos: formatosLista, grupo, formatoEscolhido: formato, resolucao, gerador,
        status: 'fila', etapa: '', etapaDesde: '', erro: '', tentativas: 0, historico: [], segundosPrompt: null, segundosFotos: [],
      };
    });
    for (const item of novos) {
      registrar(item, 'Entrou na fila');
      itens.set(item.id, item);
    }
    salvarLote();
    agendar();
    return novos.map(publico);
  }

  // `soGuardar` (só com fotos de referência): cada foto escreve o prompt, salva a ideia e sai do lote, sem gerar nada.
  // Confere, antes de gastar leitura (Legendar foto → Seedream), o que `adicionar` com `prontos` conferiria depois.
  function conferirPedidoProntos({ modeloId, quantas = 1, formato = 'auto', resolucao = '1K', modo } = {}) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    if (modo !== undefined && modo !== null && !MODOS_FOTO.includes(modo)) throw erro('O modo precisa ser Sheet + foto ou Só Sheet.');
    if (!Number.isInteger(quantas) || quantas < 1 || quantas > 4) throw erro('Escolha de 1 a 4 fotos por prompt.');
    if (formato !== 'auto' && !FORMATOS.includes(formato)) throw erro(MSG_FORMATO);
    if (!RESOLUCOES.includes(resolucao)) throw erro(MSG_RESOLUCAO);
    if (!temIdentidade(modeloId)) throw erro(MSG_SEM_IDENTIDADE);
  }

  // `prontos` ([{ referenciaId, prompt, resumo }]): fotos de referência com o prompt já escrito (Legendar foto → Seedream).
  // Nascem como as de "Com foto", mas com o prompt pronto: quem escreve não é chamado e a geração segue direto.
  function adicionar({ modeloId, referencias = [], prompts = [], prontos = [], ideias: textos = [], modo, quantas = 1, gerarSozinho = true, soGuardar = false, formatos = [], grupo = null,
    formato = 'auto', resolucao = '1K', gerador = 'seedream', lugar } = {}) {
    conferirGerador(gerador);
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    if (lugar !== undefined) {
      if (typeof lugar !== 'object' || lugar === null) throw erro('Escolha um lugar.', 404);
      return adicionarLugar({ modeloId, lugar, formatos, grupo, formato, resolucao, gerador });
    }
    if (!Array.isArray(referencias) || !Array.isArray(prompts) || !Array.isArray(textos) || !Array.isArray(prontos)) throw erro('Escolha fotos, escreva ideias ou cole prompts.');
    // Sem modo no pedido: 'duas' para as fotos escolhidas (como sempre) e o padrão da modelo para os prontos.
    const modoProntos = MODOS_FOTO.includes(modo) ? modo : modoPadraoDe(modeloId);
    modo ??= 'duas';
    const swap = modo === MODO_SWAP;
    if (!swap && !MODOS_FOTO.includes(modo)) throw erro('O modo precisa ser Sheet + foto, Só Sheet ou Character Swap.');
    if (swap && (prompts.length || textos.length || prontos.length || soGuardar || !gerarSozinho)) throw erro('Character Swap precisa de fotos de referência e geração direta.');
    const escolhidas = referencias.map((id) => {
      const o = originais.obter(id);
      if (!o || o.tipo !== 'referencia') throw erro('Foto de referência não encontrada.', 404);
      return o;
    });
    if (prompts.some((p) => typeof p !== 'string' || !p.trim())) throw erro('Cada prompt precisa ter texto.');
    // Prompt colado entra limpo (sem cercas, sem a linha de proporção, com o trigger trocado); a proporção vira o formato do item.
    const colados = prompts.map(limparPromptColado);
    if (colados.some((c) => !c.prompt)) throw erro('Cada prompt precisa ter texto.');
    if (textos.some((t) => typeof t !== 'string' || !t.trim())) throw erro('Cada ideia precisa ter texto.');
    if (textos.some((t) => t.trim().length > MAX_IDEIA)) throw erro(`Cada ideia pode ter no máximo ${MAX_IDEIA} caracteres.`);
    const dosProntos = prontos.map((p) => {
      const o = originais.obter(p?.referenciaId);
      if (!o || o.tipo !== 'referencia') throw erro('Foto de referência não encontrada.', 404);
      if (typeof p.prompt !== 'string' || !p.prompt.trim()) throw erro('Cada prompt precisa ter texto.');
      return { o, prompt: p.prompt.trim(), resumo: typeof p.resumo === 'string' ? p.resumo : '' };
    });
    const total = escolhidas.length + textos.length + prompts.length + dosProntos.length;
    if (!total) throw erro('Escolha fotos, escreva ideias ou cole prompts.');
    if (total > 200) throw erro('Envie no máximo 200 de uma vez.');
    if (!Number.isInteger(quantas) || quantas < 1 || quantas > 4) throw erro('Escolha de 1 a 4 fotos por prompt.');
    if (formato !== 'auto' && !FORMATOS.includes(formato)) throw erro(MSG_FORMATO);
    if (!RESOLUCOES.includes(resolucao)) throw erro(MSG_RESOLUCAO);
    if (soGuardar && (textos.length || prompts.length || dosProntos.length)) throw erro('Só guardar vale só para as fotos de referência.');
    // Só guardar não gera nada: não precisa do Sheet nem manda foto para o Seedream.
    const gera = !!gerarSozinho && !soGuardar;
    if ((prompts.length || dosProntos.length || gera) && !temIdentidade(modeloId)) throw erro(MSG_SEM_IDENTIDADE);
    const criadoEm = relogio().toISOString();
    const formatosLista = Array.isArray(formatos) ? formatos : [];
    const novos = [
      ...escolhidas.map((o) => ({ modo, origem: o.nome, referenciaId: o.id, querFoto: gera, prompt: swap ? promptSwap() : '', ...(soGuardar ? { soGuardar: true } : {}) })),
      ...textos.map((t) => ({ modo: 'ideia', origem: 'Ideia', ideia: t.trim(), referenciaId: null, querFoto: gera, prompt: '' })),
      ...colados.map((c) => ({ modo: 'colado', origem: 'Prompt colado', referenciaId: null, querFoto: true, prompt: c.prompt,
        ...(formato === 'auto' && c.formato ? { formatoEscolhido: c.formato } : {}) })),
      ...dosProntos.map(({ o, prompt, resumo }) => ({ modo: modoProntos, origem: 'Legendar foto', referenciaId: o.id, querFoto: true, prompt, resumo })),
    ].map((campos) => ({
      id: randomUUID(), modeloId, criadoEm, quantas, feitas: 0, formatos: formatosLista, grupo, formatoEscolhido: formato, resolucao, gerador, resumo: '', ...campos,
      status: 'fila', etapa: '', etapaDesde: '', erro: '', tentativas: 0, historico: [], segundosPrompt: null, segundosFotos: [],
    }));
    for (const item of novos) {
      registrar(item, 'Entrou na fila');
      itens.set(item.id, item);
    }
    salvarLote();
    agendar();
    return novos.map(publico);
  }

  // Fazer na modelo (Ideias salvas): cada ideia vira um item com o prompt já escrito; quem escreve não é chamado.
  // Tudo é conferido antes de criar qualquer item (ideia inexistente não deixa nada pela metade).
  function adicionarDeIdeias({ modeloId, ids, resolucao = '1K', modo } = {}) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    const modoFinal = modo ?? modoPadraoDe(modeloId);
    if (!MODOS_FOTO.includes(modoFinal)) throw erro('O modo precisa ser Sheet + foto ou Só Sheet.');
    if (!RESOLUCOES.includes(resolucao)) throw erro(MSG_RESOLUCAO);
    if (!Array.isArray(ids) || !ids.length) throw erro('Escolha pelo menos uma ideia.');
    if (new Set(ids).size !== ids.length) throw erro('Esta ideia está repetida.');
    if (!temIdentidade(modeloId)) throw erro(MSG_SEM_IDENTIDADE);
    const escolhidas = ids.map((id) => {
      const ideia = ideias?.obter(id);
      if (!ideia) throw erro('Ideia não encontrada.', 404);
      const original = originais.obter(ideia.referenciaId);
      if (!original) throw erro('Foto de referência não encontrada.', 404);
      return { ideia, original };
    });
    const criadoEm = relogio().toISOString();
    const novos = escolhidas.map(({ ideia, original }) => ({
      id: randomUUID(), modeloId, criadoEm, modo: modoFinal, origem: `${original.nome} · Ideia salva`,
      referenciaId: ideia.referenciaId, ideiaId: ideia.id, prompt: ideia.prompt, resumo: '', querFoto: true, quantas: 1, feitas: 0,
      formatos: [...(ideia.destinos ?? [])], grupo: null, formatoEscolhido: 'auto', resolucao,
      status: 'fila', etapa: '', etapaDesde: '', erro: '', tentativas: 0, historico: [], segundosPrompt: null, segundosFotos: [],
    }));
    for (const item of novos) {
      registrar(item, 'Entrou na fila');
      itens.set(item.id, item);
    }
    salvarLote();
    agendar();
    return novos.map(publico);
  }

  // Ações de um item: salvar prompt, gerar, reescrever, pausar, continuar e tirar.
  function acao({ id, acao: operacao, prompt, modo, gerador } = {}) {
    const item = obterItem(id);
    const rodando = item.status === 'escrevendo' || item.status === 'gerando';
    let irmao = null;
    if (operacao === 'prompt') {
      if (rodando) throw erro('Espere terminar o passo atual.', 409);
      if (typeof prompt !== 'string' || !prompt.trim()) throw erro('Escreva o prompt.');
      item.prompt = prompt.trim();
      if (item.status === 'bloqueado' || item.status === 'erro') {
        item.status = 'pronto';
        item.erro = '';
      }
    } else if (operacao === 'gerar') {
      if (item.status === 'fila') throw erro('Já está na fila.', 409);
      if (rodando) throw erro('Espere terminar o passo atual.', 409);
      if (!item.prompt.trim()) throw erro('Escreva o prompt antes de gerar a foto.');
      if (!temIdentidade(item.modeloId)) throw erro(MSG_SEM_IDENTIDADE);
      // Só item com foto escolhe o modo; ideia e prompt colado ignoram o que vier.
      const escolha = item.referenciaId && modoDoItem(item) !== MODO_SWAP ? modo : undefined;
      if (escolha !== undefined && !MODOS_GERAR.includes(escolha)) throw erro(MSG_MODO_GERAR);
      if (escolha === 'ambos' && (item.irmaoDe || [...itens.values()].some((i) => i.irmaoDe === item.id))) {
        throw erro('Este item já faz parte de uma comparação. Escolha Sheet + foto ou Só Sheet.', 409);
      }
      if (gerador !== undefined) {
        conferirGerador(gerador);
        item.gerador = gerador;
      }
      if (item.status === 'feito') { item.feitas = 0; item.resultados = []; }
      if (escolha === 'ambos') {
        // O original segue em 'duas'; o irmão copia o prompt e o resumo e vai para a fila em 'unica'.
        item.modo = 'duas';
        item.par = item.id;
        irmao = {
          id: randomUUID(), modeloId: item.modeloId, criadoEm: item.criadoEm, modo: 'unica', origem: item.origem,
          referenciaId: item.referenciaId, querFoto: true, prompt: item.prompt, resumo: item.resumo, quantas: item.quantas, formatoEscolhido: item.formatoEscolhido, resolucao: item.resolucao, gerador: item.gerador,
          feitas: 0, formatos: [...(item.formatos ?? [])], grupo: item.grupo, status: 'fila', etapa: '', etapaDesde: '', erro: '',
          tentativas: 0, historico: [], segundosPrompt: item.segundosPrompt, segundosFotos: [], irmaoDe: item.id, par: item.id,
        };
        registrar(irmao, 'Criado para comparar (imagem única)');
        itens.set(irmao.id, irmao);
      } else if (escolha) item.modo = escolha;
      item.querFoto = true;
      item.tentativas = 0;
      item.erro = '';
      item.status = 'fila';
      registrar(item, 'Entrou na fila');
    } else if (operacao === 'reescrever') {
      // Foto de referência, ideia ou lugar: o Codex escreve de novo (no lugar, com a mesma cor e pose do dia). Prompt colado não tem o que reescrever.
      if (!item.referenciaId && !['ideia', 'lugar'].includes(modoDoItem(item))) throw erro('Este item não tem foto de referência.');
      if (rodando) throw erro('Espere terminar o passo atual.', 409);
      item.prompt = modoDoItem(item) === MODO_SWAP ? promptSwap() : '';
      item.resumo = '';
      item.feitas = 0;
      item.resultados = [];
      item.erro = '';
      item.tentativas = 0;
      item.status = 'fila';
      registrar(item, 'Entrou na fila');
    } else if (operacao === 'pausar') {
      if (item.status === 'fila') {
        cancelarPedido(item.id);
        item.status = 'pausado';
        registrar(item, 'Tirado da fila');
      } else if (rodando) {
        // O passo atual termina; depois disso o item fica pausado em vez de seguir.
        item.pararDepois = true;
        registrar(item, 'Pausa pedida: para no fim deste passo');
      } else throw erro('Este item não está na fila nem em andamento.', 409);
    } else if (operacao === 'continuar') {
      if (item.status !== 'pausado') throw erro('Este item não está pausado.', 409);
      item.status = 'fila';
      item.erro = '';
      registrar(item, 'Entrou na fila');
    } else if (operacao === 'tirar') {
      if (rodando) throw erro('Espere terminar o passo atual.', 409);
      cancelarPedido(item.id);
      itens.delete(item.id);
      salvarLote();
      return publico(item);
    } else throw erro('Ação desconhecida.');
    salvarItem(item);
    agendar();
    // Com 'As duas', a resposta traz também o irmão (para a tela mostrar os dois juntos).
    return irmao ? { ...publico(item), irmao: publico(irmao) } : publico(item);
  }

  // Gera de uma vez os prontos da modelo no modo escolhido: os com foto, ou só os `ids` dados (aí entram ideia e prompt colado,
  // que ignoram o modo). Devolve quantos pedidos entraram e os erros (sem repetir a mesma mensagem).
  function gerarProntos({ modeloId, modo, ids, gerador } = {}) {
    if (!existeModelo(modeloId)) throw erro('Modelo não encontrada.', 404);
    if (!MODOS_GERAR.includes(modo)) throw erro(MSG_MODO_GERAR);
    if (gerador !== undefined) conferirGerador(gerador);
    if (ids !== undefined && !Array.isArray(ids)) throw erro('Os ids precisam ser uma lista.');
    const escolhidos = ids ? new Set(ids) : null;
    const alvo = [...itens.values()].filter((i) => i.modeloId === modeloId && i.status === 'pronto'
      && (escolhidos ? escolhidos.has(i.id) : i.referenciaId && modoDoItem(i) !== MODO_SWAP));
    const erros = [];
    let pedidos = 0;
    for (const item of alvo) {
      try {
        acao({ id: item.id, acao: 'gerar', modo, gerador });
        pedidos++;
      } catch (e) {
        erros.push(e.message);
      }
    }
    return { pedidos, erros: [...new Set(erros)] };
  }

  // Tira do lote as fotos já no Revisar (de uma modelo ou de todas).
  function limpar({ modeloId } = {}) {
    const feitos = [...itens.values()].filter((i) => i.status === 'feito' && (!modeloId || i.modeloId === modeloId));
    for (const item of feitos) itens.delete(item.id);
    if (feitos.length) salvarLote();
    return feitos.length;
  }

  // Itens que a conta barrou voltam para a fila quando o usuário continua.
  function continuarPausadosPorConta() {
    const pausados = [...itens.values()].filter((i) => i.status === 'pausado' && PARADA_DE_CONTA.test(i.erro ?? ''));
    for (const item of pausados) {
      item.status = 'fila';
      item.erro = '';
      registrar(item, 'Entrou na fila');
    }
    if (pausados.length) {
      salvarLote();
      agendar();
    }
    return pausados.length;
  }

  // Ao abrir o app, quem ficou na fila (ou voltou de um passo interrompido) entra na vaga de novo.
  setImmediate(() => {
    if (mudouNaAbertura) salvarLote();
    agendar();
  });

  return {
    sheetDe, definirSheet, identidadeDe, definirIdentidade, caminhosIdentidade, listar, adicionar, conferirPedidoProntos, acao,
    validarRemocaoOriginal, desanexarOriginais,
    gerarProntos, limpar, continuarPausadosPorConta, leitorDe, definirLeitor, adicionarDeIdeias,
    lugares, conferirLugar, criarLugar, removerLugar, fotoComoRealsnap,
  };
}

module.exports = { criarRealsnap, criarEscritor, extrairBloco, lerProporcao, montarPromptPollo, trocarTrigger, pedidoLeituraFoto, FECHO, ARQUIVO_PROMPT, ARQUIVO_PROMPT_LUGAR, CORES_LUGAR, POSES_LUGAR };
