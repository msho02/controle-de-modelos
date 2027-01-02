const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarFlow } = require('../server/flow');

test('Flow importa um download para a modelo escolhida e impede duplicações entre modelos', async t => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-flow-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const inbox = path.join(pasta, 'downloads');
  fs.mkdirSync(inbox);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSjcAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(inbox, 'flow.png'), png);
  fs.writeFileSync(path.join(inbox, 'em-andamento.png.crdownload'), png);
  fs.symlinkSync(path.join(inbox, 'flow.png'), path.join(inbox, 'link.png'));
  const salvas = new Map();
  const app = criarFlow({ pasta: inbox, arquivo: path.join(pasta, 'importados.json'),
    capturas: { obter: id => salvas.get(id), registrarFotoGerada: async d => { salvas.set(d.taskId,d); } },
    existeModelo: id => ['m1','m2'].includes(id), grupoExiste: () => false, formatosValidos: ['feed'] });
  const lista = await app.listar();
  assert.equal(lista.arquivos.length, 1);
  const arquivo = lista.arquivos[0];
  const dados = { modeloId: 'm1', formatos: ['feed'], arquivos: [arquivo], prompt: '' };
  const r = await app.importar(dados);
  assert.equal(r.resultados[0].salvo, true);
  assert.deepEqual([...salvas.values()][0].dados, png);
  const duplicado = await app.importar({ ...dados, modeloId: 'm2' });
  assert.equal(duplicado.resultados[0].duplicado, true);
  assert.equal(duplicado.resultados[0].modeloId, 'm1');
  assert.equal(salvas.size, 1);
  fs.writeFileSync(path.join(inbox, 'flow.png'), Buffer.concat([png, Buffer.from('alterado')]));
  const mudou = await app.importar(dados);
  assert.match(mudou.resultados[0].erro, /mudou/);
  const traversal = await app.importar({ ...dados, arquivos: [{ nome: '../flow.png', id: arquivo.id }] });
  assert.match(traversal.resultados[0].erro, /inválido/);
});
