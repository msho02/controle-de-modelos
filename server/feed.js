// Carrossel e foto base: o que a biblioteca precisa saber para tratar a foto de um carrossel como "reservada".
// Só consultas (sem Telegram): quem prepara e coloca o carrossel no Feed é server/carrossel-feed.js.
const { erro } = require('./base');

function criarFeed({ capturas, carrosseis }) {
  // Fotos que estão sendo preparadas como base de um carrossel agora (ainda sem o conjunto criado).
  const emPreparo = new Set();
  const reservar = (a) => emPreparo.add(a);
  const liberar = (a) => emPreparo.delete(a);

  // A foto é base de um carrossel (já criado ou em criação): não se mexe nela por fora do conjunto.
  const baseReservada = (c, a) => emPreparo.has(a) || !!carrosseis.daBase(c.taskId, a.nome);

  // O conjunto aprovado que já está no Feed no lugar desta foto, ou null.
  const carrosselNoFeed = (c, a) => {
    if (!a.carrosselId) return null;
    const album = carrosseis.daBase(c.taskId, a.nome);
    return album?.id === a.carrosselId && album.status === 'aprovado' ? album : null;
  };

  const erroBase = () => erro('Esta foto é base de um carrossel. Abra o conjunto em Revisar › Carrosséis.', 409);

  // O conjunto como a tela vê: com a etapa da foto base no Feed.
  function carrosselPublico(conjunto) {
    const achado = capturas.acharArquivo(conjunto.base.taskId, conjunto.base.nome);
    const feed = achado?.a.carrosselId === conjunto.id ? achado.a.etapa : null;
    return { ...carrosseis.publico(conjunto), feed };
  }

  return { reservar, liberar, baseReservada, carrosselNoFeed, erroBase, carrosselPublico };
}

module.exports = { criarFeed };
