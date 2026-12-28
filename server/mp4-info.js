// Lê duração (microssegundos), largura e altura de um .mp4/.mov sem programas externos.
// Nunca lança erro: se não achar o que procura, devolve zeros.
const fs = require('node:fs');

function infoMp4(arquivo) {
  const res = { duracaoUs: 0, largura: 0, altura: 0 };
  let fd;
  try {
    fd = fs.openSync(arquivo, 'r');
    const tam = fs.fstatSync(fd).size;
    const ler = (pos, n) => {
      const b = Buffer.alloc(n);
      fs.readSync(fd, b, 0, n, pos);
      return b;
    };
    // Percorre as "caixas" do mp4: cada uma tem tamanho (4 bytes) e tipo (4 bytes).
    const caixas = (ini, fim, cb) => {
      let p = ini;
      while (p + 8 <= fim) {
        const h = ler(p, 16);
        let t = h.readUInt32BE(0);
        const tipo = h.toString('latin1', 4, 8);
        let cab = 8;
        if (t === 1) {
          t = Number(h.readBigUInt64BE(8));
          cab = 16;
        } else if (t === 0) t = fim - p;
        if (t < cab) break;
        cb(tipo, p + cab, p + t);
        p += t;
      }
    };
    caixas(0, tam, (tipo, i, f) => {
      if (tipo !== 'moov') return;
      caixas(i, f, (t2, i2, f2) => {
        if (t2 === 'mvhd') {
          const b = ler(i2, 32);
          const v = b[0];
          const escala = v === 1 ? b.readUInt32BE(20) : b.readUInt32BE(12);
          const dur = v === 1 ? Number(b.readBigUInt64BE(24)) : b.readUInt32BE(16);
          if (escala) res.duracaoUs = Math.round((dur / escala) * 1e6);
        }
        if (t2 === 'trak') {
          caixas(i2, f2, (t3, i3) => {
            if (t3 !== 'tkhd') return;
            const b = ler(i3, 92);
            const o = b[0] === 1 ? 88 : 76;
            const w = b.readUInt32BE(o) / 65536;
            const h = b.readUInt32BE(o + 4) / 65536;
            if (w && h && !res.largura) {
              res.largura = Math.round(w);
              res.altura = Math.round(h);
            }
          });
        }
      });
    });
  } catch {
    return { duracaoUs: 0, largura: 0, altura: 0 };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return res;
}

module.exports = { infoMp4 };
