// Do carrossel ao Feed: preparar o conjunto a partir de uma foto de Feed, colocá-lo no Feed depois de aprovado
// e consertar, na abertura do app, o que uma versão antiga deixou aprovado e fora do Feed.
const path = require('node:path');
const fs = require('node:fs');
const { erro } = require('./base');
const { EXT_CARROSSEL } = require('./carrosseis');

// entrega: { enviando(a), cuidar() } do Telegram (uma foto já enviada ou em envio não vira carrossel).
function criarCarrosselNoFeed({ capturas, carrosseis, feed, modelos, entrega, relogio, lixeira }) {
  const iso = () => relogio().toISOString();

  async function preparar({ taskId, nome, quantidade = 3, formatos, jeito, motor }) {
    const achado = capturas.acharArquivo(taskId, nome);
    const a = achado?.a;
    if (!a || a.status !== 'salvo' || !EXT_CARROSSEL.test(a.nome)) {
      throw erro('Escolha uma foto de Feed que esteja salva.');
    }
    const c = achado.c;
    return capturas.comTrava(c.taskId, async () => {
      const existente = carrosseis.daBase(taskId, nome);
      if (existente) return carrosseis.publico(existente);
      if (a.status !== 'salvo' || (a.etapa === 'nova' ? !(Array.isArray(formatos) && formatos.includes('feed')) : !a.formatos.includes('feed')) ||
          !['nova', 'aprovada', 'pronta'].includes(a.etapa)) {
        throw erro('Escolha o destino Feed para esta foto.');
      }
      if (a.telegram || entrega.enviando(a)) {
        throw erro('Esta foto já entrou no Telegram. Escolha uma foto de Feed que ainda não foi enviada.', 409);
      }
      const modelo = modelos.obter(c.modeloId);
      if (!modelo) throw erro('Escolha a modelo da foto.');
      feed.reservar(a);
      const antes = { etapa: a.etapa, formatos: a.formatos, datas: a.datas };
      try {
        a.etapa = 'aprovada';
        a.formatos = ['feed'];
        a.datas = { ...a.datas, aprovada: iso() };
        await capturas.salvar(c);
        const conjunto = await carrosseis.criar({
          base: { taskId, nome, caminho: path.join(capturas.pastaDe(c), nome) }, modelo, quantidade, jeito, motor,
        });
        try {
          return carrosseis.iniciar(conjunto.id);
        } catch (e) {
          if (e.status !== 409) throw e;
          return carrosseis.publico(conjunto);
        }
      } catch (e) {
        if (!carrosseis.daBase(taskId, nome)) {
          Object.assign(a, antes);
          await capturas.salvar(c);
        }
        throw e;
      } finally {
        feed.liberar(a);
      }
    });
  }

  async function colocarNoFeed(id) {
    const conjunto = carrosseis.obter(id);
    const { taskId, nome } = conjunto.base;
    return capturas.comTrava(taskId, async () => {
      const achado = capturas.acharArquivo(taskId, nome);
      const a = achado?.a;
      if (!a || a.status !== 'salvo' || a.cacheLocalRemovido || achado.c.modeloId !== conjunto.modeloId || !modelos.obter(achado.c.modeloId)) {
        throw erro('A foto base ou a modelo deste carrossel não está disponível.', 409);
      }
      const c = achado.c;
      if (feed.carrosselNoFeed(c, a)) return feed.carrosselPublico(conjunto);
      if (a.telegram || entrega.enviando(a)) throw feed.erroBase();
      await carrosseis.prepararFeed(conjunto);
      a.carrosselId = conjunto.id;
      a.etapa = 'pronta';
      a.formatos = ['feed'];
      a.datas = { ...a.datas, pronta: iso() };
      await capturas.salvar(c);
      entrega.cuidar();
      return feed.carrosselPublico(conjunto);
    });
  }

  // Muda a ordem de um carrossel já aprovado, enquanto a foto base não foi ao Telegram (inclui ou tira fotos).
  async function trocarOrdem(id, ordem) {
    const conjunto = carrosseis.obter(id);
    const { taskId, nome } = conjunto.base;
    return capturas.comTrava(taskId, async () => {
      const achado = capturas.acharArquivo(taskId, nome);
      const a = achado?.a;
      if (!a || !feed.carrosselNoFeed(achado.c, a) || a.etapa !== 'pronta' || a.telegram || entrega.enviando(a)) {
        throw erro('Este carrossel já foi ao Telegram ou já foi postado; não dá mais para mudar as fotos.', 409);
      }
      const c = achado.c;
      const antiga = [...conjunto.ordem];
      carrosseis.trocarOrdemAprovado(id, ordem);
      try {
        await carrosseis.prepararFeed(conjunto);
      } catch (e) {
        // Se não deu para preparar as fotos novas, volta a ordem antiga (e as fotos antigas) antes de avisar.
        carrosseis.trocarOrdemAprovado(id, antiga);
        await carrosseis.prepararFeed(conjunto).catch(() => {});
        throw e;
      }
      await capturas.salvar(c);
      entrega.cuidar();
      return feed.carrosselPublico(conjunto);
    });
  }

  // Volta à foto avulsa: o carrossel é cancelado e, se a foto original só estava aprovada, ela volta pronta para o Feed.
  async function voltarParaAvulsa(id) {
    const conjunto = carrosseis.obter(id);
    const { taskId, nome } = conjunto.base;
    return capturas.comTrava(taskId, async () => {
      const cancelado = carrosseis.cancelar(id);
      const achado = capturas.acharArquivo(taskId, nome);
      const a = achado?.a;
      if (a && a.status === 'salvo' && a.etapa === 'aprovada' && !a.carrosselId) {
        a.etapa = 'pronta';
        a.formatos = ['feed'];
        a.datas = { ...a.datas, pronta: iso() };
        await capturas.salvar(achado.c);
        entrega.cuidar();
      }
      return cancelado;
    });
  }

  // Exclui as cópias e imagens geradas do carrossel e também a foto original da Biblioteca.
  // A trava evita que a exclusão concorra com mudanças no mesmo capture.json.
  async function excluir(id) {
    const conjunto = carrosseis.obter(id);
    const { taskId, nome } = conjunto.base;
    return capturas.comTrava(taskId, async () => {
      const achado = capturas.acharArquivo(taskId, nome);
      const a = achado?.a;
      if (a && entrega.enviando(a)) throw erro('A foto está sendo enviada agora. Tente excluir o carrossel quando o envio terminar.', 409);
      return carrosseis.excluir(id, async () => {
        const atual = capturas.acharArquivo(taskId, nome);
        if (!atual) return;
        const { c, a: arquivo } = atual;
        const caminho = path.join(capturas.pastaDe(c), arquivo.nome);
        if (arquivo.status === 'salvo' && fs.existsSync(caminho)) {
          if (!lixeira) throw erro('A Lixeira do Windows não está disponível.');
          await lixeira(caminho, false);
        }
        arquivo.status = 'excluido';
        delete arquivo.carrosselId;
        await capturas.salvar(c);
        entrega.cuidar();
      });
    });
  }

  // Carrossel aprovado por versão antiga ficou sem entrar no Feed: coloca sozinho, para não depender do botão.
  function consertarAntigos() {
    for (const conjunto of carrosseis.listar()) {
      if (conjunto.status !== 'aprovado') continue;
      const achado = capturas.acharArquivo(conjunto.base.taskId, conjunto.base.nome);
      if (!achado || feed.carrosselNoFeed(achado.c, achado.a)) continue;
      colocarNoFeed(conjunto.id).catch((e) => console.error('Carrossel:', e.message));
    }
  }

  return { preparar, colocarNoFeed, consertarAntigos, trocarOrdem, voltarParaAvulsa, excluir };
}

module.exports = { criarCarrosselNoFeed };
