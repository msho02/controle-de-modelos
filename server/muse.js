// Cadastro local de contas do Muse. Credenciais e sessões ficam no navegador do próprio Muse.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { erro, lerJson, gravarJson } = require('./base');
const { ehFoto, ehVideo } = require('./public/destinos');

const MAX_ANEXOS = 20;
const normalizarUsuario = (valor) => typeof valor === 'string' ? valor.trim().replace(/^@/, '').toLowerCase() : '';

function criarMuse({ arquivo, biblioteca, modelos, capturas }) {
  const salvo = lerJson(arquivo, []);
  let contas = Array.isArray(salvo) ? salvo : [];

  function listar() {
    return contas.filter((c) => modelos.obter(c.modeloId));
  }

  function obter(id) {
    const conta = listar().find((c) => c.id === id);
    if (!conta) throw erro('Conta do Muse não cadastrada.', 404);
    return conta;
  }

  function salvar({ usuario, modeloId, museEmail } = {}) {
    const nome = normalizarUsuario(usuario);
    if (!/^[a-z0-9._]{1,30}$/.test(nome)) throw erro('Digite o @ de uma conta do Instagram válida.');
    if (!modelos.obter(modeloId)) throw erro('Escolha a modelo.');
    const existente = contas.find((c) => c.usuario === nome);
    const email = museEmail === undefined ? (existente?.museEmail ?? '') : (typeof museEmail === 'string' ? museEmail.trim().toLowerCase() : null);
    if (email === null || email.length > 100 || (email && !/^[a-z0-9][a-z0-9._+-]*@muse\.ai$/.test(email))) {
      throw erro('Informe o endereço oficial @muse.ai do seu agente.');
    }
    if (email && contas.some(c => c.usuario !== nome && String(c.museEmail || '').toLowerCase() === email)) throw erro('Este endereço Muse Mail já pertence a outra conta.');
    if (existente && modelos.obter(existente.modeloId)) {
      if (existente.modeloId !== modeloId) throw erro('Esta conta já está vinculada a outra modelo.');
      if ((existente.museEmail ?? '') === email) return existente;
    }
    const conta = { id: existente?.id ?? randomUUID(), usuario: nome, modeloId, museEmail: email };
    const novas = [...contas.filter((c) => c.usuario !== nome), conta];
    gravarJson(arquivo, novas);
    contas = novas;
    return conta;
  }

  function remover(id) {
    obter(id);
    const novas = contas.filter((c) => c.id !== id);
    gravarJson(arquivo, novas);
    contas = novas;
  }

  // A janela recebe somente os arquivos explicitamente selecionados da modelo da conta.
  function arquivosDaConta(id, itens) {
    const conta = obter(id);
    if (!Array.isArray(itens) || itens.length < 1 || itens.length > MAX_ANEXOS) throw erro(`Escolha de 1 a ${MAX_ANEXOS} arquivos.`);
    const raiz = fs.realpathSync(biblioteca);
    const arquivos = itens.map((item) => {
      const achado = capturas.acharArquivo(item?.taskId, item?.nome);
      if (!achado || achado.c.modeloId !== conta.modeloId || achado.a.status !== 'salvo' || achado.a.cacheLocalRemovido || achado.a.etapa === 'reprovada') {
        throw erro('Uma mídia selecionada não está disponível para esta conta.');
      }
      const { c, a } = achado;
      if (!(ehFoto(a.nome) || ehVideo(a.nome)) || (a.formatos?.length && a.formatos.every((f) => f === 'sheets'))) throw erro('Somente mídias de conteúdo podem ser anexadas.');
      const alvo = path.resolve(capturas.pastaDe(c), a.nome);
      const caminho = fs.realpathSync(alvo);
      const esperado = path.resolve(raiz, path.relative(path.resolve(biblioteca), alvo));
      if (caminho !== esperado) throw erro('Links de arquivos não podem ser anexados ao Muse.');
      const relativo = path.relative(raiz, caminho);
      if (!relativo || relativo.startsWith('..' + path.sep) || relativo === '..' || path.isAbsolute(relativo) || !fs.statSync(caminho).isFile()) {
        throw erro('O arquivo selecionado não está na biblioteca.');
      }
      return caminho;
    });
    if (new Set(arquivos).size !== arquivos.length) throw erro('Há arquivos repetidos na seleção.');
    return arquivos;
  }

  return { listar, obter, salvar, remover, arquivosDaConta };
}

module.exports = { criarMuse, normalizarUsuario, MAX_ANEXOS };
