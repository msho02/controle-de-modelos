// De onde vem a mídia das prévias: a biblioteca. Só lê (e marca como postada); quem usa é a fila com Estrelas (previas-estrelas.js).
const path = require('node:path');
const { chaveDe } = require('./base');
const { destinoPrincipal, ehVideo } = require('./public/destinos');

function criarMidiaDePrevias({ capturas, modelos }) {
  // Uma mídia da biblioteca pela chave taskId/arquivo. Reprovada ou ainda sem arquivo salvo não vale.
  function midia(chave) {
    const achado = capturas.acharPorChave(chave);
    if (!achado) return null;
    const { c, a } = achado;
    if (a.etapa === 'reprovada' || a.status !== 'salvo' || a.cacheLocalRemovido) return null;
    return { chave, tipo: ehVideo(a.nome) ? 'video' : 'foto', nome: a.nome, titulo: a.titulo ?? c.titulo ?? null, modeloId: c.modeloId ?? null, caminho: path.join(capturas.pastaDe(c), a.nome), postada: a.etapa === 'postada' };
  }

  // Fila de Prévias: prontas da modelo com destino principal Prévias, das mais antigas para as novas.
  // Elas não entram na rotina nem no Estoque: quem organiza é a fila de Prévias.
  function fila(modeloId) {
    const lista = [];
    for (const c of capturas.todas()) {
      if (c.modeloId !== modeloId) continue;
      for (const a of c.arquivos) {
        if (a.status === 'salvo' && a.etapa === 'pronta' && destinoPrincipal(a) === 'telegram') lista.push({ k: chaveDe(c, a), quando: Date.parse(a.datas?.pronta ?? c.criadoEm ?? 0) || 0 });
      }
    }
    return lista.sort((x, y) => x.quando - y.quando).map((x) => x.k);
  }

  // A mídia saiu no canal oficial (nuvem): vai para Postadas, como o ✅ Postado. Falha só avisa.
  // Só a mídia cujo destino principal é Prévias Telegram: a de Feed ou Reels usada numa prévia segue no seu destino.
  async function marcarPostada(chave, quando = new Date().toISOString()) {
    const achado = midia(chave) ? capturas.acharPorChave(chave) : null;
    if (!achado || destinoPrincipal(achado.a) !== 'telegram') return;
    try {
      await capturas.comTrava(achado.c.taskId, async () => {
        if (capturas.marcarPostada(achado.a, quando)) await capturas.salvar(achado.c);
      });
    } catch (e) {
      console.warn(`Prévias: não consegui marcar a mídia como postada: ${e.message}`);
    }
  }

  // As mídias da modelo que já saíram como Prévias Telegram (etapa postada): [{ c, a }].
  function postadasComCaptura(modeloId) {
    const lista = [];
    for (const c of capturas.todas()) {
      if (c.modeloId !== modeloId) continue;
      for (const a of c.arquivos) {
        if (a.status === 'salvo' && a.etapa === 'postada' && destinoPrincipal(a) === 'telegram') lista.push({ c, a });
      }
    }
    return lista;
  }

  // As chaves das mídias postadas da modelo (as que voltariam no "Recomeçar do zero").
  const postadas = (modeloId) => postadasComCaptura(modeloId).map(({ c, a }) => chaveDe(c, a));

  // Devolve cada mídia postada da modelo para a etapa "pronta" (volta para a fila de Prévias). Devolve quantas voltaram.
  async function voltarPostadas(modeloId) {
    let voltaram = 0;
    for (const { c, a } of postadasComCaptura(modeloId)) {
      // A mídia continua no histórico de Postadas, mas não volta à fila sem o arquivo local.
      if (a.cacheLocalRemovido) continue;
      await capturas.comTrava(c.taskId, async () => {
        if (capturas.desmarcarPostada(a)) {
          await capturas.salvar(c);
          voltaram++;
        }
      });
    }
    return voltaram;
  }

  return { midia, fila, marcarPostada, postadas, voltarPostadas };
}

module.exports = { criarMidiaDePrevias };
