// Leitura do histórico do site da Pollo (pollo.ai): cada registro vira um formato só, para o motor do site
// conferir se uma parte já ficou pronta, falhou ou ainda está gerando. A marca no nome do arquivo é o que liga
// um registro ao envio que o app fez.

const FALHOU = /fail|error|reject|block|violat|cancel/i;
const PRONTA = /succe/i;

// Data do histórico em ISO; data que não se lê vira null.
function data(valor) {
  const t = valor ? Date.parse(valor) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// Link sem marca d'água: é o que tem `/ori/` (o `/wm/` tem a marca e não serve). Quando não há link limpo, fica null
// e o navegador pede o link pelo videoId depois.
function linkSemMarca(...candidatos) {
  const achado = candidatos.find((u) => typeof u === 'string' && u.includes('/ori/'));
  return achado || null;
}

// Um registro do histórico, no formato que o motor usa. Quem já foi lido (tem estado e nomes) volta igual.
function lerRegistro(r) {
  if (!r || typeof r !== 'object' || r.id === undefined || r.id === null || r.id === '') return null;
  if (typeof r.estado === 'string' && Array.isArray(r.nomes)) return { ...r, id: String(r.id) };
  const status = String(r.status ?? '');
  const estado = FALHOU.test(status) ? 'falhou' : PRONTA.test(status) ? 'pronta' : 'gerando';
  const nomes = (r.generateRecord?.recipe?.userInput?.refs ?? [])
    .map((ref) => ref?.name)
    .filter((n) => typeof n === 'string');
  return {
    id: String(r.id),
    videoId: r.videoId ?? null,
    estado,
    url: estado === 'pronta'
      ? linkSemMarca(r.mediaUrl, r.videoUrlNoWatermark, r.generations?.[0]?.mediaUrl, r.generations?.[0]?.videoUrlNoWatermark)
      : null,
    motivo: estado === 'falhou' ? (r.failMsg || r.generateRecord?.failMsg || 'motivo não informado') : null,
    criadoEm: data(r.createdDate),
    nomes,
  };
}

// O registro tem o arquivo com a marca? A marca vem entre hífens e antes do ponto: `-<marca>.`
function temMarca(registro, marca) {
  if (!marca || !registro || !Array.isArray(registro.nomes)) return false;
  return registro.nomes.some((nome) => nome.includes(`-${marca}.`));
}

// Os registros lidos que têm a marca, do mais novo para o mais velho, sem repetir o id.
function acharPorMarca(registros, marca) {
  const vistos = new Set();
  return (registros || [])
    .map((r) => lerRegistro(r))
    .filter((r) => r && temMarca(r, marca))
    .sort((a, b) => String(b.criadoEm ?? '').localeCompare(String(a.criadoEm ?? '')))
    .filter((r) => (vistos.has(r.id) ? false : vistos.add(r.id)));
}

module.exports = { lerRegistro, temMarca, acharPorMarca };
