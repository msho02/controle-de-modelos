const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { criarGptImage } = require('../server/gpt-image');
const { criarVagasCodex } = require('../server/codex-vagas');

for (const extraId of [undefined, 'ref']) test('Edição em Revisar ' + (extraId ? 'com' : 'sem') + ' referência', async (t) => {
  const pasta = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editar-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const bytes = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
  const arquivos = ['foto.png', 'ref.png'].map(nome => path.join(pasta, nome));
  for (const f of arquivos) fs.writeFileSync(f, bytes);
  const a = { nome: 'foto.png', etapa: 'nova', status: 'salvo', formatos: ['feed'] };
  let pedido, copia;
  const app = criarGptImage({
    capturas: { acharArquivo: () => ({ c: { taskId: 'base', modeloId: 'm' }, a }),
      resumo: () => ({ pasta: 'base' }), pastaDe: () => pasta, registrarFotoGerada: async d => { copia = d; } },
    existeModelo: () => true, vagas: criarVagasCodex(), modelador: { personalizado: () => null },
    originais: { obter: () => ({ tipo: 'referencia', nome: 'ref.png', arquivo: 'ref.png', id: 'ref' }), caminho: () => arquivos[1] },
    abrirCodex: async () => ({ gerar: async p => { pedido = p; return bytes; }, fechar() {} })
  });
  const dados = { edicao: true, referencia: { taskId: 'base', nome: a.nome }, ajuste: 'Luz suave', extraId };
  assert.throws(() => app.iniciar({ ...dados, modeloId: 'outra' }), /desta modelo/);
  app.iniciar({ ...dados, modeloId: 'm' });
  for (let n = 0; n < 100 && app.listar().length; n++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(app.listar(), []);
  assert.deepEqual(pedido.anexos, arquivos.slice(0, extraId ? 2 : 1));
  assert.notEqual(copia.taskId, 'base');
  assert.deepEqual(copia.formatos, ['feed']);
  assert.equal(copia.edicao.raiz, 'base/foto.png');
  assert.equal(copia.edicao.de, 'base/foto.png');
  assert.deepEqual(fs.readFileSync(arquivos[0]), bytes);
});

test('Seedream usa as opções escolhidas e salva cada versão separadamente', async (t) => {
  const pasta = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'editar-seedream-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const bytes = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
  const caminhoFoto = path.join(pasta, 'foto.png');
  fs.writeFileSync(caminhoFoto, bytes);
  const a = { nome: 'foto.png', etapa: 'nova', status: 'salvo', formatos: ['stories'] };
  const pedidos = [];
  const salvas = [];
  const vagas = criarVagasCodex();
  vagas.pausar('Codex atingiu o limite de uso');
  const app = criarGptImage({
    capturas: { acharArquivo: () => ({ c: { taskId: 'base', modeloId: 'm' }, a }),
      resumo: () => ({ pasta: 'base' }), pastaDe: () => pasta, registrarFotoGerada: async d => { salvas.push(d); } },
    existeModelo: () => true, vagas, modelador: { personalizado: () => null },
    originais: {},
    abrirCodex: async () => assert.fail('Seedream não usa o Codex'),
    gerarImagem: async (p) => { pedidos.push(p); return { dados: bytes }; },
  });
  const dados = { edicao: true, referencia: { taskId: 'base', nome: a.nome }, ajuste: 'Ajustar exposição',
    modeloId: 'm', gerador: 'seedream', formato: '9:16', resolucao: '2K', quantas: 3 };
  assert.throws(() => app.iniciar({ ...dados, quantas: 5 }), /1 a 4/);
  const trabalho = app.iniciar(dados);
  assert.equal(app.iniciar(dados).id, trabalho.id);
  for (let n = 0; n < 100 && app.listar().length; n++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(app.listar(), []);
  assert.equal(pedidos.length, 3);
  for (const p of pedidos) {
    assert.deepEqual(p.imagens, [caminhoFoto]);
    assert.equal(p.formato, '9:16');
    assert.equal(p.resolucao, '2K');
    assert.match(p.prompt, /Ajustar exposição/);
  }
  assert.equal(salvas.length, 3);
  assert.equal(new Set(salvas.map(f => f.taskId)).size, 3);
  assert.deepEqual(salvas.map(f => f.edicao.indice), [1, 2, 3]);
  assert.ok(salvas.every(f => f.edicao.raiz === 'base/foto.png' && f.edicao.trabalho === trabalho.id));
  assert.ok(salvas.every(f => f.modeloId === 'm' && f.formatos.includes('stories')));
  assert.deepEqual(fs.readFileSync(caminhoFoto), bytes);
});
