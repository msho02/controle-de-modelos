const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarRealsnap } = require('../server/realsnap-sheet');

for (const gerador of ['seedream', 'gpt-image']) test('RealSnap vincula as fotos prontas ao lote: ' + gerador, async t => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-resultados-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const arquivo = path.join(pasta, 'config.json');
  const arquivoLote = path.join(pasta, 'lote.json');
  fs.writeFileSync(arquivo, JSON.stringify({ sheets: { m: 'sheet' } }));
  const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
  let n = 0;
  const app = criarRealsnap({
    arquivo, arquivoLote, existeModelo: id => id === 'm',
    originais: { obter: id => id === 'sheet' ? { tipo: 'sheet-realsnap', arquivo: 'sheet.png' } : null, caminho: () => '/tmp/sheet.png' },
    gerarImagem: async () => ({ dados: png }),
    abrirCodexGpt: async () => ({ gerar: async () => png, fechar() {} }),
    registrarFoto: async f => ({ taskId: 'resultado-' + ++n, arquivos: [{ nome: f.nome }] }),
    escritor: async () => { throw new Error('Prompt pronto não exige modelador'); },
  });
  const [item] = app.adicionar({ modeloId: 'm', prompts: ['A still life of an apple on a table'], quantas: 2, formato: '1:1', gerador, gerarSozinho: true });
  const esperar = async () => {
    for (let i = 0; i < 150; i++) {
      const atual = app.listar().find(x => x.id === item.id);
      if (['feito', 'erro', 'bloqueado'].includes(atual.status)) return atual;
      await new Promise(r => setTimeout(r, 8));
    }
    assert.fail('Geração simulada não terminou');
  };
  let atual = await esperar();
  assert.equal(atual.status, 'feito', atual.erro);
  assert.deepEqual(atual.resultados.map(r => r.taskId), ['resultado-1', 'resultado-2']);
  assert.deepEqual(JSON.parse(fs.readFileSync(arquivoLote)).itens[0].resultados, atual.resultados);
  app.acao({ id: item.id, acao: 'gerar' });
  atual = await esperar();
  assert.equal(atual.status, 'feito', atual.erro);
  assert.deepEqual(atual.resultados.map(r => r.taskId), ['resultado-3', 'resultado-4']);
});
