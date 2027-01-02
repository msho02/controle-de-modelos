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
  assert.deepEqual(fs.readFileSync(arquivos[0]), bytes);
});
