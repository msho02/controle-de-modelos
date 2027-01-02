// Rotas da extensão do Instagram: ela manda a foto ou o vídeo (os bytes) e a tela do RealSnap lista as fotos novas.
const { erro } = require('../base');
const { Buffer } = require('node:buffer');
const { lerBytes, lerCorpo } = require('../http');
const { MAX_MIDIA } = require('../zip');
const { EXT_ORIGINAL } = require('../cadastros');
const { urlDoOriginal } = require('./cadastros');
const fs = require('node:fs');

function rotasInsta({ insta, originais, capturas, existeModelo, emUso = () => false, aLixeira = async () => {} }) {
  const resumoOriginal = (o) => ({ ...o, url: urlDoOriginal(o.arquivo) });
  const comUrl = (item) => {
    const o = originais.obter(item.originalId);
    return { ...item, url: o ? urlDoOriginal(o.arquivo) : null, nome: o?.nome ?? null };
  };
  return {
    // A extensão usa para saber se o app está aberto.
    'GET /api/insta/ping': () => ({ ok: true, app: 'controle-modelos' }),
    'POST /api/insta/receber': async ({ req, params }) => {
      const nome = params.get('nome') ?? '';
      if (!EXT_ORIGINAL.test(nome)) throw erro(`Formato não suportado: ${nome}`);
      const meta = Object.fromEntries(['usuario', 'codigo', 'link', 'curtidas', 'views', 'comentarios', 'publicadoEm']
        .map((k) => [k, params.get(k)]));
      const legenda64 = params.get('legenda64');
      if (legenda64 !== null) {
        if (legenda64.length > 16000 || !/^[A-Za-z0-9_-]+$/.test(legenda64)) throw erro('Legenda da extensão inválida.');
        meta.legenda = Buffer.from(legenda64, 'base64url').toString('utf8');
      }
      const item = insta.receber({ nome, tipo: params.get('tipo'), dados: await lerBytes(req, MAX_MIDIA), meta });
      return { item: comUrl(item), original: resumoOriginal(originais.obter(item.originalId)) };
    },
    'GET /api/insta': () => ({
      itens: insta.listar().filter((item) => {
        const original = originais.obter(item.originalId);
        return original && fs.existsSync(originais.caminho(original));
      }).map(comUrl),
    }),
    'POST /api/insta/marcar': async ({ req }) => {
      const { ids, situacao } = await lerCorpo(req);
      return { mudaram: insta.marcar(ids, situacao) };
    },
    'POST /api/insta/biblioteca': async ({ req }) => {
      const { ids, categoria } = await lerCorpo(req);
      return { guardados: insta.guardarBiblioteca(ids, categoria) };
    },
    'POST /api/insta/excluir': async ({ req }) => {
      const { ids } = await lerCorpo(req);
      return insta.excluir(ids, { emUso, aLixeira });
    },
    // Vídeo parado vira foto (um quadro do meio). Em sequência; a falha de um não impede os outros.
    'POST /api/insta/so-foto': async ({ req }) => {
      const { ids } = await lerCorpo(req);
      if (!Array.isArray(ids) || !ids.length || ids.length > 50) throw erro('Lista de itens inválida');
      const resultado = { feitos: 0, erros: [] };
      for (const id of ids) {
        try {
          await insta.soFoto(id, { emUso, aLixeira });
          resultado.feitos++;
        } catch (e) {
          resultado.erros.push({ id, mensagem: e.message });
        }
      }
      return resultado;
    },
    // Foto do Instagram vai direto para Stories, levando a legenda original para o futuro envio ao Telegram.
    'POST /api/insta/para-stories': async ({ req }) => {
      const { ids, modeloId, manterNaBiblioteca = false } = await lerCorpo(req);
      if (!Array.isArray(ids) || !ids.length || ids.length > 50) throw erro('Lista de itens inválida');
      if (typeof modeloId !== 'string' || !existeModelo(modeloId)) throw erro('Escolha a modelo.');
      const fichas = ids.map((id) => insta.listar().find((i) => i.id === id));
      if (fichas.some((f) => !f)) throw erro('Item do Instagram não encontrado', 404);
      if (fichas.some((f) => f.tipo !== 'foto')) throw erro('Use Só foto antes: este item ainda é um vídeo.');
      if (manterNaBiblioteca && fichas.some((f) => f.situacao !== 'biblioteca')) throw erro('Só fotos da biblioteca podem ser reutilizadas sem sair dela.', 409);
      const resultado = { feitos: 0, erros: [] };
      for (const ficha of fichas) {
        try {
          const original = originais.obter(ficha.originalId);
          if (!original) throw erro('A foto não está mais no app', 404);
          await capturas.registrarManual({
            nome: original.nome,
            arquivoLocal: originais.caminho(original),
            formatos: ['stories'],
            modeloId,
            titulo: 'Do Instagram',
            ...(ficha.legenda ? { extras: { legendaInstagram: ficha.legenda } } : {}),
          });
          if (!manterNaBiblioteca) insta.marcar([ficha.id], 'usada');
          resultado.feitos++;
        } catch (e) {
          resultado.erros.push({ id: ficha.id, mensagem: e.message });
        }
      }
      return resultado;
    },
  };
}

module.exports = { rotasInsta };
