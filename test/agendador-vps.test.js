const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarPreviasEstrelas } = require('../server/previas-estrelas');

function preparar(t, publicarLocal) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'previas-vps-'));
  t.after(() => fs.rmSync(pasta, { recursive: true, force: true }));
  const arquivo = path.join(pasta, 'fila.json');
  fs.writeFileSync(arquivo, JSON.stringify({ modelos: { sophia: { itens: [{
    id: 'item', midiaId: 'foto', tipo: 'foto', data: '2027-01-02', hora: '12:00',
    reserva: { chat: -1001, mensagem: 2, midiaId: 'foto' },
  }] } } }));
  const botPrevias = {
    publico: () => ({ automatico: { sophia: 'oficial' }, reserva: -1001 }),
    canalDaModelo: () => -1002,
    publicarLocal,
    apagarDaReserva: async () => {},
  };
  const fila = criarPreviasEstrelas({
    arquivo, botPrevias, existeModelo: () => true,
    midiaDePrevias: { marcarPostada: async () => {} },
    relogio: () => new Date('2027-01-02T12:01:00-03:00'),
  });
  return { fila, ler: () => JSON.parse(fs.readFileSync(arquivo)).modelos.sophia.itens[0] };
}

test('posta uma vez e persiste o resultado', async (t) => {
  let chamadas = 0;
  const { fila, ler } = preparar(t, async (p) => {
    chamadas++;
    assert.equal(p.chat, -1002);
    return { message_id: 42 };
  });
  await Promise.all([fila.postarLocal(), fila.postarLocal()]);
  await fila.postarLocal();
  assert.equal(chamadas, 1);
  assert.equal(ler().envio.mensagem, 42);
});

test('falha ambígua não repete postagem', async (t) => {
  let chamadas = 0;
  const { fila, ler } = preparar(t, async () => { chamadas++; throw new Error('timeout'); });
  await fila.postarLocal();
  await fila.postarLocal();
  assert.equal(chamadas, 1);
  assert.equal(ler().auto.situacao, 'erro');
});
