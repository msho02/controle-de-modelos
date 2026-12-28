// Sobe o app numa pasta temporária, com uma modelo e algumas mídias de exemplo, para testar as prévias
// sem mexer na biblioteca. Uso: node ferramentas/previas-demo.js <pasta-temporaria> [arquivos de mídia...]
const fsp = require('node:fs/promises');
const path = require('node:path');
const { iniciar } = require('../server/server');

(async () => {
  // --porta=4882 (opcional) para rodar ao lado de outro demo.
  const args = process.argv.slice(2);
  const porta = Number(args.find((a) => a.startsWith('--porta='))?.slice(8)) || 4881;
  const [raiz, ...entradas] = args.filter((a) => !a.startsWith('--porta='));
  // Aceita arquivos ou pastas (de uma pasta, entram as fotos e os vídeos, em ordem de nome, sem cópias repetidas).
  const crypto = require('node:crypto');
  const midias = [];
  const vistos = new Set();
  for (const e of entradas) {
    const lista = (await fsp.stat(e)).isDirectory()
      ? (await fsp.readdir(e)).filter((n) => /\.(png|jpe?g|webp|mp4|mov|webm)$/i.test(n)).sort().map((n) => path.join(e, n))
      : [e];
    for (const f of lista) {
      const hash = crypto.createHash('sha1').update(await fsp.readFile(f)).digest('hex');
      if (vistos.has(hash)) continue;
      vistos.add(hash);
      midias.push(f);
    }
  }
  if (!raiz) throw new Error('Informe a pasta temporária.');
  await fsp.mkdir(raiz, { recursive: true });
  const app = await iniciar({ raiz, porta, abrirPasta: () => {} });
  const base = `http://127.0.0.1:${app.porta}`;
  const modelos = await (await fetch(`${base}/api/modelos`)).json();
  if (!modelos.length) {
    const yas = await (await fetch(`${base}/api/modelos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nome: 'Yas', linkBot: 'https://t.me/exemplo_bot' }) })).json();
    for (const arquivo of midias) {
      const nome = path.basename(arquivo);
      await fetch(`${base}/api/manual?nome=${encodeURIComponent(nome)}&formatos=telegram&modeloId=${yas.id}`, { method: 'POST', body: await fsp.readFile(arquivo) });
    }
  }
  console.log(`Prévias de teste: ${base}`);
})().catch((e) => { console.error(e); process.exit(1); });
