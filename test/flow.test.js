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

test('Flow prepara Sheet da modelo e referências escolhidas, sem misturar capturas', async t => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-flow-refs-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSjcAAAAASUVORK5CYII=', 'base64');
  const itens = ['sheet1','sheet2','ref'].map(id => ({ id, nome: id + '.png', tipo: id === 'ref' ? 'referencia' : 'sheet-realsnap' }));
  for (const o of itens) fs.writeFileSync(path.join(pasta, o.nome), png);
  const app = criarFlow({ pasta, referencias: path.join(pasta, 'refs'), arquivo: path.join(pasta, 'importados.json'),
    originais: { obter: id => itens.find(o => o.id === id), caminho: o => path.join(pasta, o.nome) },
    sheetDe: id => ({originalId: id === 'm1' ? 'sheet1' : 'sheet2'}),
    capturas: { acharArquivo: () => ({c:{modeloId:'m2'}, a:{status:'salvo', nome:'ref.png'}}) },
    existeModelo: id => ['m1','m2'].includes(id), grupoExiste: () => false, formatosValidos: ['feed'] });
  t.after(() => app.parar());
  const pedido = {modeloId:'m1', selecionadas:[{originalId:'ref'}]};
  const r = await app.preparar(pedido);
  assert.deepEqual(r.arquivos.map(f => f.originalId), ['sheet1','ref']);
  assert.deepEqual(fs.readFileSync(path.join(r.pasta, r.arquivos[0].nome)), png);
  assert.equal((await app.preparar(pedido)).pasta, r.pasta);
  assert.notEqual((await app.preparar({...pedido, modeloId:'m2'})).pasta, r.pasta);
  await assert.rejects(app.preparar({...pedido, selecionadas:[{taskId:'t', nome:'ref.png'}]}), /pertencer/);
  await assert.rejects(app.preparar({...pedido, selecionadas:[{originalId:'sheet2'}]}), /Referência não encontrada/);
});

test('Flow recebe apenas novos downloads no lote vinculado à modelo', async t => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-flow-receber-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSjcAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(pasta,'anterior.png'), png);
  const salvas = new Map();
  const app = criarFlow({ pasta, arquivo: path.join(pasta, 'importados.json'),
    capturas: { obter: id => salvas.get(id), registrarFotoGerada: async d => { salvas.set(d.taskId,d); } },
    existeModelo: id => ['m1','m2'].includes(id), grupoExiste: () => false, formatosValidos: ['feed'] });
  t.after(() => app.parar());
  await app.armar({modeloId:'m1', formatos:['feed'], quantidade:1});
  await assert.rejects(app.armar({modeloId:'m2', formatos:['feed'], quantidade:1}), /lote/);
  await app.cuidarRecebimento();
  assert.equal(salvas.size, 0);
  fs.writeFileSync(path.join(pasta,'novo.png'), png);
  const passado = new Date(Date.now()-5000);
  fs.utimesSync(path.join(pasta,'novo.png'), passado, passado);
  await app.cuidarRecebimento();
  assert.equal(salvas.size, 1);
  assert.equal([...salvas.values()][0].modeloId,'m1');
  assert.equal((await app.listar()).recebimento.ativo,false);
  assert.equal((await app.listar()).recebimento.recebidas,1);
});
