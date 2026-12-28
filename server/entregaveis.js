// Entregáveis: pastas e arquivos que a modelo guarda só para entregar (ex.: FRONT › FOTOS). Cada modelo tem uma
// árvore em biblioteca/Entregáveis/<pasta da modelo>/. São pastas de verdade: o que for posto pelo Explorador também
// aparece no app. Nada daqui entra em posts, Semana, Telegram, pastas por modelo ou nuvem.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { erro, lerJson, gravarJson, chaveDe } = require('./base');
const { nomeSeguro } = require('./metadados');
const { ehFoto, ehVideo } = require('./public/destinos');

const MSG_NOME = 'Nome inválido. Não use / \\ : * ? " < > | e não comece com ponto.';
const MSG_EXISTE = 'Já existe um item com esse nome aqui.';
// Caracteres que o Windows não aceita em nome (e os de controle).
const CARACTERE_PROIBIDO = /[<>:"\/\\|?*\x00-\x1f]/;
// Nomes reservados do Windows (CON, COM1...), com ou sem extensão.
const RESERVADO = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;

// Nome de pasta ou arquivo como foi digitado: tira espaços das pontas e recusa o que o Windows não aceita.
function nomeValido(nome) {
  const limpo = String(nome ?? '').trim();
  const ruim = !limpo || limpo.length > 100 || limpo.startsWith('.') || CARACTERE_PROIBIDO.test(limpo) || /\.$/.test(limpo) || RESERVADO.test(limpo);
  if (ruim) throw erro(MSG_NOME, 400);
  return limpo;
}

// Caminho da tela ("FRONT/FOTOS"; "" é a raiz da modelo) em pedaços, cada um com as mesmas regras de nome.
function partesDo(caminho) {
  const texto = caminho == null ? '' : String(caminho);
  if (!texto) return [];
  return texto.split('/').map((pedaco) => {
    try {
      return nomeValido(pedaco);
    } catch {
      throw erro('Caminho inválido', 400);
    }
  });
}

const tipoDe = (nome) => (ehFoto(nome) ? 'foto' : ehVideo(nome) ? 'video' : 'outro');
const porNome = (a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true, sensitivity: 'base' });

function criarEntregaveis({ raiz, arquivo, modelos, lixeira, capturas }) {
  // Nome da pasta de cada modelo ({ pastas: { <modeloId>: 'Yas' } }), escolhido na primeira vez e guardado.
  const dados = { pastas: {}, arquivos: {}, ...lerJson(arquivo, {}) };
  const preparando = new Map();
  // Identidade do arquivo no disco. Continua a mesma ao renomear ou mover uma pasta no Explorador.
  const chaveArquivo = (modeloId, st) => `${modeloId}:${st.dev}:${st.ino}:${st.birthtimeNs}`;
  const versaoArquivo = (st) => `${st.size}:${st.mtimeNs}`;
  function midiaDisponivel(modeloId, registro, st) {
    if (!registro?.midiaId || registro.versao !== versaoArquivo(st)) return null;
    const alvo = capturas.acharPorChave(registro.midiaId);
    return alvo?.c.modeloId === modeloId && alvo.a.status === 'salvo' && alvo.a.etapa === 'pronta' && alvo.a.formatos.includes('telegram')
      ? registro.midiaId : null;
  }

  const infoDe = (caminho) => fsp.stat(caminho).catch(() => null);
  const existe = async (caminho) => !!(await infoDe(caminho));
  async function exigirPasta(caminho) {
    if (!(await infoDe(caminho))?.isDirectory()) throw erro('Pasta não encontrada', 404);
  }

  // Caminho dentro da pasta da modelo; nada que saia dela passa.
  function dentroDe(base, partes) {
    const abs = path.join(base, ...partes);
    const rel = path.relative(base, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw erro('Caminho inválido', 400);
    return abs;
  }

  // Endereço do arquivo para a tela: a partir da biblioteca, pela rota /biblioteca/ que o servidor já serve.
  const urlDe = (abs) => '/biblioteca/' + path.relative(path.dirname(raiz), abs).split(path.sep).map(encodeURIComponent).join('/');

  // Pasta da modelo (criada se faltar). O nome sai da modelo na primeira vez: "Yas", ou "Yas (2)" se outra já usa.
  async function pastaDaModelo(modeloId) {
    const modelo = modelos.obter(modeloId);
    if (!modelo) throw erro('Modelo não encontrada', 404);
    if (!dados.pastas[modeloId]) {
      const base = nomeSeguro(modelo.nome, 'Modelo');
      // Sem await entre ver os nomes usados e gravar o novo: dois pedidos juntos não escolhem o mesmo.
      const usados = new Set(Object.values(dados.pastas).map((n) => n.toLowerCase()));
      let nome = base;
      for (let n = 2; usados.has(nome.toLowerCase()); n += 1) nome = `${base} (${n})`;
      dados.pastas[modeloId] = nome;
      gravarJson(arquivo, dados);
    }
    const pasta = path.join(raiz, dados.pastas[modeloId]);
    await fsp.mkdir(pasta, { recursive: true });
    return pasta;
  }

  // Próximo nome livre na pasta: "foto.jpg", "foto (2).jpg", "foto (3).jpg"...
  async function nomeLivre(pasta, nome, ehPasta = false) {
    if (!(await existe(path.join(pasta, nome)))) return nome;
    const { name, ext } = ehPasta ? { name: nome, ext: '' } : path.parse(nome);
    for (let n = 2; ; n += 1) {
      const candidato = `${name} (${n})${ext}`;
      if (!(await existe(path.join(pasta, candidato)))) return candidato;
    }
  }

  async function listar(modeloId, caminho) {
    const partes = partesDo(caminho);
    const abs = dentroDe(await pastaDaModelo(modeloId), partes);
    await exigirPasta(abs);
    const entradas = (await fsp.readdir(abs, { withFileTypes: true })).filter((e) => !e.name.startsWith('.'));
    const pastas = [];
    const arquivos = [];
    for (const e of entradas) {
      const alvo = path.join(abs, e.name);
      if (e.isDirectory()) {
        const filhos = (await fsp.readdir(alvo, { withFileTypes: true })).filter((n) => !n.name.startsWith('.'));
        // As fotos e vídeos de dentro (só a marca de cada um): a tela conta quantos já estão no grupo do Telegram.
        const midias = [];
        for (const n of filhos) {
          if (!n.isFile() || tipoDe(n.name) === 'outro') continue;
          const st = await fsp.stat(path.join(alvo, n.name), { bigint: true }).catch(() => null);
          const registro = st ? dados.arquivos[chaveArquivo(modeloId, st)] : null;
          midias.push({ postado: !!registro?.postado, envios: (registro?.envios ?? []).map((x) => ({ chat: x.chat, topico: x.topico ?? null })) });
        }
        pastas.push({ nome: e.name, itens: filhos.length, midias });
      } else if (e.isFile()) {
        const st = await fsp.stat(alvo, { bigint: true });
        const registro = dados.arquivos[chaveArquivo(modeloId, st)];
        arquivos.push({ nome: e.name, tipo: tipoDe(e.name), tamanho: Number(st.size), alterado: st.mtime.toISOString(), url: urlDe(alvo),
          postado: !!registro?.postado, postadoEm: registro?.postadoEm ?? null, midiaId: midiaDisponivel(modeloId, registro, st),
          envios: registro?.envios ?? [] });
      }
    }
    return { caminho: partes.join('/'), partes, pastas: pastas.sort(porNome), arquivos: arquivos.sort(porNome) };
  }

  async function criarPasta(modeloId, caminho, nome) {
    const partes = partesDo(caminho);
    const limpo = nomeValido(nome);
    const pai = dentroDe(await pastaDaModelo(modeloId), partes);
    await exigirPasta(pai);
    const abs = path.join(pai, limpo);
    if (await existe(abs)) throw erro(MSG_EXISTE, 409);
    // EEXIST: outro pedido criou a mesma pasta no meio tempo.
    await fsp.mkdir(abs).catch((e) => {
      throw e.code === 'EEXIST' ? erro(MSG_EXISTE, 409) : e;
    });
    return { caminho: [...partes, limpo].join('/') };
  }

  async function renomear(modeloId, caminho, nome) {
    const partes = partesDo(caminho);
    if (!partes.length) throw erro('Escolha uma pasta ou arquivo.', 400);
    const limpo = nomeValido(nome);
    const abs = dentroDe(await pastaDaModelo(modeloId), partes);
    if (!(await infoDe(abs))) throw erro('Pasta ou arquivo não encontrado', 404);
    const destino = path.join(path.dirname(abs), limpo);
    // Trocar só maiúsculas e minúsculas do mesmo item é permitido: o Windows trata os dois nomes como um só.
    const mesmoItem = limpo.toLowerCase() === path.basename(abs).toLowerCase();
    if (!mesmoItem && (await existe(destino))) throw erro(MSG_EXISTE, 409);
    await fsp.rename(abs, destino);
    return { caminho: [...partes.slice(0, -1), limpo].join('/') };
  }

  async function mover(modeloId, caminho, para) {
    const partes = partesDo(caminho);
    if (!partes.length) throw erro('Escolha uma pasta ou arquivo.', 400);
    const partesPara = partesDo(para);
    const base = await pastaDaModelo(modeloId);
    const abs = dentroDe(base, partes);
    const info = await infoDe(abs);
    if (!info) throw erro('Pasta ou arquivo não encontrado', 404);
    const destinoPasta = dentroDe(base, partesPara);
    await exigirPasta(destinoPasta);
    // Uma pasta não pode ir para dentro dela mesma nem de uma subpasta sua.
    const rel = path.relative(abs, destinoPasta);
    if (info.isDirectory() && !rel.startsWith('..') && !path.isAbsolute(rel)) throw erro('Não dá para mover uma pasta para dentro dela mesma.', 400);
    // Já está nesta pasta: nada a fazer.
    if (path.dirname(abs) === destinoPasta) return { caminho: partes.join('/') };
    const nome = await nomeLivre(destinoPasta, path.basename(abs), info.isDirectory());
    await fsp.rename(abs, path.join(destinoPasta, nome));
    return { caminho: [...partesPara, nome].join('/') };
  }

  // Grava o corpo da requisição (sem limite e sem juntar tudo na memória) como arquivo da pasta. Vai primeiro para
  // um temporário oculto: se a conexão cair no meio, o arquivo pela metade não aparece e o temporário é apagado.
  async function guardar(modeloId, caminho, nome, req) {
    const pasta = dentroDe(await pastaDaModelo(modeloId), partesDo(caminho));
    await exigirPasta(pasta);
    // Sem ponto no começo: arquivo oculto some da lista.
    const limpo = nomeSeguro(nome, 'arquivo').replace(/^\.+/, '') || 'arquivo';
    const temp = path.join(pasta, `.enviando-${crypto.randomUUID()}`);
    try {
      await pipeline(req, fs.createWriteStream(temp));
      const final = await nomeLivre(pasta, limpo);
      await fsp.rename(temp, path.join(pasta, final));
      return { nome: final };
    } catch (e) {
      await fsp.rm(temp, { force: true }).catch(() => {});
      throw e;
    }
  }

  // Manda a pasta ou o arquivo para a Lixeira do Windows (quem chama decide como; o teste troca a função).
  async function apagar(modeloId, caminho) {
    const partes = partesDo(caminho);
    if (!partes.length) throw erro('A pasta da modelo não pode ser apagada.', 400);
    const abs = dentroDe(await pastaDaModelo(modeloId), partes);
    const info = await infoDe(abs);
    if (!info) throw erro('Pasta ou arquivo não encontrado', 404);
    await lixeira(abs, info.isDirectory());
    return { ok: true };
  }

  // Caminho completo de uma pasta ou arquivo (para abrir no Explorador ou ler a miniatura).
  async function caminhoCompleto(modeloId, caminho) {
    const abs = dentroDe(await pastaDaModelo(modeloId), partesDo(caminho));
    const info = await infoDe(abs);
    if (!info) throw erro('Pasta ou arquivo não encontrado', 404);
    return { abs, ehPasta: info.isDirectory() };
  }

  async function arquivoParaUso(modeloId, caminho) {
    const base = await fsp.realpath(await pastaDaModelo(modeloId));
    const { abs } = await caminhoCompleto(modeloId, caminho);
    const real = await fsp.realpath(abs);
    const relativo = path.relative(base, real);
    if (!relativo || relativo.startsWith('..' + path.sep) || relativo === '..' || path.isAbsolute(relativo)) throw erro('Escolha um arquivo da modelo.');
    const st = await fsp.stat(real, { bigint: true });
    if (!st.isFile()) throw erro('Escolha um arquivo.');
    return { abs: real, st, chave: chaveArquivo(modeloId, st) };
  }

  async function marcarPostado(modeloId, caminho, postado) {
    if (typeof postado !== 'boolean') throw erro('Marcação inválida.');
    const { chave } = await arquivoParaUso(modeloId, caminho);
    const registro = { ...dados.arquivos[chave], postado };
    // A data é de quando foi marcado; desmarcar apaga a data.
    if (postado) registro.postadoEm = new Date().toISOString();
    else delete registro.postadoEm;
    dados.arquivos[chave] = registro;
    gravarJson(arquivo, dados);
    return { postado };
  }

  // Todos os arquivos marcados como postados na pasta da modelo (e subpastas, até 8 níveis), mais novos primeiro.
  async function postados(modeloId) {
    const base = await pastaDaModelo(modeloId);
    const achados = [];
    async function percorrer(pasta, partes) {
      const entradas = (await fsp.readdir(pasta, { withFileTypes: true })).filter((e) => !e.name.startsWith('.'));
      for (const e of entradas) {
        const alvo = path.join(pasta, e.name);
        if (e.isDirectory()) {
          if (partes.length < 8) await percorrer(alvo, [...partes, e.name]);
        } else if (e.isFile()) {
          const st = await fsp.stat(alvo, { bigint: true });
          const registro = dados.arquivos[chaveArquivo(modeloId, st)];
          if (!registro?.postado) continue;
          achados.push({ nome: e.name, caminho: [...partes, e.name].join('/'), pasta: partes.join('/'), tipo: tipoDe(e.name),
            url: urlDe(alvo), postadoEm: registro.postadoEm ?? null });
        }
      }
    }
    await percorrer(base, []);
    // Data mais nova primeiro; sem data vai para o fim; empate por nome.
    achados.sort((a, b) => {
      if (a.postadoEm !== b.postadoEm) {
        if (!a.postadoEm) return 1;
        if (!b.postadoEm) return -1;
        return a.postadoEm < b.postadoEm ? 1 : -1;
      }
      return porNome(a, b);
    });
    return achados;
  }

  async function paraPrevias(modeloId, caminho) {
    const { abs, st, chave } = await arquivoParaUso(modeloId, caminho);
    if (!st.size || tipoDe(abs) === 'outro') throw erro('Escolha uma foto ou um vídeo com conteúdo.');
    const midiaId = midiaDisponivel(modeloId, dados.arquivos[chave], st);
    if (midiaId) return { midiaId };
    if (preparando.has(chave)) return preparando.get(chave);
    const preparar = async () => {
      const c = await capturas.registrarManual({ nome: path.basename(abs), arquivoLocal: abs, modeloId,
        formatos: ['telegram'], titulo: 'De Entregáveis' });
      const id = chaveDe(c, c.arquivos[0]);
      dados.arquivos[chave] = { ...dados.arquivos[chave], midiaId: id, versao: versaoArquivo(st) };
      gravarJson(arquivo, dados);
      return { midiaId: id };
    };
    preparando.set(chave, preparar().finally(() => preparando.delete(chave)));
    return preparando.get(chave);
  }

  // Guarda uma cópia (não o original) de mídias do app numa pasta de Entregáveis. A mídia continua no destino dela.
  async function copiar(modeloId, caminho, itens) {
    if (!Array.isArray(itens) || itens.length < 1 || itens.length > 200) throw erro('Escolha de 1 a 200 mídias.', 400);
    const partes = partesDo(caminho);
    const pasta = dentroDe(await pastaDaModelo(modeloId), partes);
    await exigirPasta(pasta);
    const relativo = partes.join('/');
    const resultado = { copiados: 0, jaEstavam: 0, falhas: [], caminho: relativo };
    for (const item of itens) {
      const nome = String(item?.nome ?? '');
      const achado = capturas.acharArquivo(String(item?.taskId ?? ''), nome);
      if (!achado || achado.a.status !== 'salvo') {
        resultado.falhas.push({ nome, erro: 'Mídia não encontrada' });
        continue;
      }
      const { c, a } = achado;
      if (c.modeloId && c.modeloId !== modeloId) {
        resultado.falhas.push({ nome, erro: 'É de outra modelo' });
        continue;
      }
      // Já guardada nesta pasta e o arquivo ainda está lá: não copia de novo.
      const ja = (a.entregaveis ?? []).find((r) => r.modeloId === modeloId && r.caminho === relativo);
      if (ja && (await existe(path.join(pasta, ja.nome)))) {
        resultado.jaEstavam += 1;
        continue;
      }
      const novo = await nomeLivre(pasta, a.nome);
      // Cópia de verdade (não atalho): editar o arquivo de Entregáveis não mexe no original do app.
      try {
        await fsp.copyFile(path.join(capturas.pastaDe(c), a.nome), path.join(pasta, novo), fs.constants.COPYFILE_EXCL);
      } catch {
        resultado.falhas.push({ nome, erro: 'Não consegui copiar o arquivo' });
        continue;
      }
      await capturas.comTrava(c.taskId, async () => {
        // Registro antigo desta pasta (o arquivo sumiu) sai; fica só o novo.
        a.entregaveis = (a.entregaveis ?? []).filter((r) => !(r.modeloId === modeloId && r.caminho === relativo));
        a.entregaveis.push({ modeloId, caminho: relativo, nome: novo, em: new Date().toISOString() });
        await capturas.salvar(c);
      });
      if (c.modeloId === modeloId && a.etapa === 'pronta' && a.formatos.includes('telegram')) {
        const st = await fsp.stat(path.join(pasta, novo), { bigint: true });
        const chave = chaveArquivo(modeloId, st);
        dados.arquivos[chave] = { ...dados.arquivos[chave], midiaId: chaveDe(c, a), versao: versaoArquivo(st) };
        gravarJson(arquivo, dados);
      }
      resultado.copiados += 1;
    }
    return resultado;
  }

  // Traz arquivos do PC (ex.: Downloads) para uma pasta de Entregáveis MOVENDO: o original sai de onde estava. Só arquivo comum:
  // pasta, atalho (.lnk, link simbólico) e qualquer coisa dentro de biblioteca/ são recusados. Confere todos antes de mexer
  // no primeiro. Se a origem está em outro disco, copia e só apaga o original depois da cópia pronta. O nome vira "foto (2).jpg"
  // se já existir. Devolve os nomes novos.
  async function moverDoPc(modeloId, caminho, origens) {
    if (!Array.isArray(origens) || origens.length < 1 || origens.length > 200) throw erro('Escolha de 1 a 200 arquivos.', 400);
    const pasta = dentroDe(await pastaDaModelo(modeloId), partesDo(caminho));
    await exigirPasta(pasta);
    const biblioteca = await fsp.realpath(path.dirname(raiz));
    const dentroDaBiblioteca = (abs) => {
      const rel = path.relative(biblioteca, abs);
      return rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
    };
    const validos = [];
    for (const origem of origens) {
      const texto = String(origem ?? '');
      if (!path.isAbsolute(texto)) throw erro(`Caminho inválido: ${texto || '(vazio)'}.`, 400);
      const nome = path.basename(texto);
      const info = await fsp.lstat(texto).catch(() => null);
      if (!info) throw erro(`${nome} não foi encontrado.`, 404);
      if (info.isSymbolicLink() || /\.(lnk|url)$/i.test(nome)) throw erro(`${nome} é um atalho. Escolha o arquivo de verdade.`, 400);
      if (info.isDirectory()) throw erro(`${nome} é uma pasta. Escolha só arquivos.`, 400);
      if (!info.isFile()) throw erro(`${nome} não é um arquivo comum.`, 400);
      if (dentroDaBiblioteca(await fsp.realpath(texto))) throw erro(`${nome} já está na biblioteca do app. Use mover dentro dos Entregáveis.`, 400);
      validos.push({ origem: texto, nome });
    }
    const nomes = [];
    const falhas = [];
    for (const { origem, nome } of validos) {
      const limpo = nomeSeguro(nome, 'arquivo').replace(/^\.+/, '') || 'arquivo';
      const final = await nomeLivre(pasta, limpo);
      const destino = path.join(pasta, final);
      try {
        try {
          await fsp.rename(origem, destino);
        } catch (e) {
          if (e.code !== 'EXDEV') throw e;
          // Outro disco: copia para um temporário oculto, confere o tamanho e só então apaga o original.
          const temp = path.join(pasta, `.enviando-${crypto.randomUUID()}`);
          try {
            await fsp.copyFile(origem, temp);
            if ((await fsp.stat(temp)).size !== (await fsp.stat(origem)).size) throw erro('A cópia saiu incompleta.', 500);
            await fsp.rename(temp, destino);
          } catch (copia) {
            await fsp.rm(temp, { force: true }).catch(() => {});
            throw copia;
          }
          await fsp.rm(origem, { force: true });
        }
        nomes.push(final);
      } catch (e) {
        falhas.push({ arquivo: nome, erro: e.message });
      }
    }
    if (!nomes.length) throw erro(falhas[0]?.erro ?? 'Não consegui mover os arquivos.', 500);
    return { nomes, movidos: nomes.length, falhas, caminho: partesDo(caminho).join('/') };
  }

  // Cria a pasta se faltar e devolve o nome que ficou (se já existe, com outras maiúsculas, vale o nome do disco).
  async function garantirPasta(modeloId, caminho, nome) {
    const limpo = nomeValido(nome);
    try {
      await criarPasta(modeloId, caminho, limpo);
    } catch (e) {
      if (e.message !== MSG_EXISTE) throw e;
    }
    const { pastas } = await listar(modeloId, caminho);
    const achada = pastas.find((p) => p.nome.toLowerCase() === limpo.toLowerCase());
    if (!achada) throw erro('Já existe um arquivo com esse nome aqui.', 409);
    return achada.nome;
  }

  // Anota que o arquivo foi enviado a um tópico do VIP (fica na lista de envios dele).
  async function marcarEnviado(modeloId, caminho, envio) {
    const { chave } = await arquivoParaUso(modeloId, caminho);
    const antes = dados.arquivos[chave];
    dados.arquivos[chave] = { ...antes, envios: [...(antes?.envios ?? []), envio] };
    gravarJson(arquivo, dados);
    return { ok: true };
  }

  async function jaEnviado(modeloId, caminho, chat, topico) {
    const { chave } = await arquivoParaUso(modeloId, caminho);
    return (dados.arquivos[chave]?.envios ?? []).some((e) => String(e.chat) === String(chat) && String(e.topico ?? '') === String(topico ?? ''));
  }

  // Tira só as marcas "já está no grupo" (manual: true) deste arquivo naquele chat e tópico. Envio de verdade nunca sai daqui.
  // Devolve quantas marcas saíram.
  async function desmarcarEnviado(modeloId, caminho, chat, topico) {
    const { chave } = await arquivoParaUso(modeloId, caminho);
    const antes = dados.arquivos[chave]?.envios ?? [];
    const manual = (e) => e.manual === true && String(e.chat) === String(chat) && String(e.topico ?? '') === String(topico ?? '');
    const depois = antes.filter((e) => !manual(e));
    if (depois.length === antes.length) return 0;
    dados.arquivos[chave] = { ...dados.arquivos[chave], envios: depois };
    gravarJson(arquivo, dados);
    return antes.length - depois.length;
  }

  // "Excluir tópico": tira TODOS os registros de envio (de verdade e "já está no grupo") deste chat e tópico nos arquivos da pasta.
  // Os arquivos ficam. Devolve quantos registros saíram.
  async function tirarEnviosDoTopico(modeloId, caminho, chat, topico) {
    const { arquivos } = await listar(modeloId, caminho);
    const doTopico = (e) => String(e.chat) === String(chat) && String(e.topico ?? '') === String(topico ?? '');
    let tirados = 0;
    for (const a of arquivos) {
      if (!(a.envios ?? []).some(doTopico)) continue;
      const { chave } = await arquivoParaUso(modeloId, `${caminho}/${a.nome}`);
      const antes = dados.arquivos[chave]?.envios ?? [];
      const depois = antes.filter((e) => !doTopico(e));
      tirados += antes.length - depois.length;
      dados.arquivos[chave] = { ...dados.arquivos[chave], envios: depois };
    }
    if (tirados) gravarJson(arquivo, dados);
    return tirados;
  }

  return { listar, criarPasta, renomear, mover, guardar, apagar, caminhoCompleto, arquivoParaUso, copiar, marcarPostado, postados, paraPrevias, moverDoPc, garantirPasta, marcarEnviado, jaEnviado, desmarcarEnviado, tirarEnviosDoTopico };
}

module.exports = { criarEntregaveis };
