// Histórico de métricas recebido do Muse. Cada ponto pertence a uma conta e a uma coleta real.
const { erro, lerJson, gravarJson } = require('./base');
const { normalizarUsuario } = require('./muse');

const CAMPOS = ['views', 'likes', 'comentarios', 'compartilhamentos', 'salvamentos', 'alcance', 'seguidores', 'visitasPerfil', 'cliques', 'tempoMedioSegundos', 'retencaoPercentual'];
const TIPOS = ['reel', 'feed', 'carrossel', 'stories'];
const INICIO = 'CDM_METRICAS_BEGIN';
const FIM = 'CDM_METRICAS_END';

function lerRelatorio(entrada) {
  if (entrada && typeof entrada === 'object' && !Array.isArray(entrada)) return entrada;
  if (typeof entrada !== 'string') throw erro('Cole o relatório JSON do Muse.');
  let texto = entrada.trim();
  const inicio = texto.indexOf(INICIO);
  if (inicio !== -1) {
    const fim = texto.indexOf(FIM, inicio + INICIO.length);
    if (fim === -1) throw erro('O relatório do Muse está incompleto.');
    texto = texto.slice(inicio + INICIO.length, fim).trim();
  }
  const bloco = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(texto);
  if (bloco) texto = bloco[1];
  try { return JSON.parse(texto); }
  catch { throw erro('O Muse não devolveu um JSON válido. Use o pedido de métricas para receber no formato correto.'); }
}

function dataDia(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) {
    throw erro('Cada dia precisa ter data válida no formato AAAA-MM-DD.');
  }
  return v;
}

function instante(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(v) || !Number.isFinite(Date.parse(v))) {
    throw erro('A coleta precisa de data e hora ISO com fuso horário.');
  }
  dataDia(v.slice(0, 10));
  return new Date(v).toISOString();
}

function metricas(dados) {
  if (dados === undefined || dados === null) return {};
  if (typeof dados !== 'object' || Array.isArray(dados)) throw erro('As métricas precisam ser um objeto JSON.');
  const valores = {};
  for (const campo of CAMPOS) {
    const v = dados[campo];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > Number.MAX_SAFE_INTEGER || (campo === 'retencaoPercentual' && v > 100)) {
      throw erro(`Valor inválido na métrica ${campo}. Use número não negativo ou null.`);
    }
    valores[campo] = v;
  }
  return valores;
}

function lista(v, limite, rotulo) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > limite) throw erro(`Lista de ${rotulo} inválida (até ${limite}).`);
  return v;
}

const texto = (v, limite) => typeof v === 'string' ? v.trim().slice(0, limite) : '';
const ordem = (a, b) => a.localeCompare(b);

function linkInstagram(link) {
  if (!link) return '';
  try {
    const u = new URL(link);
    if (u.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(u.hostname) || u.username || u.password || u.port) throw Error();
    const m = /^\/(p|reel|tv)\/([A-Za-z0-9_-]{1,100})\/?$/.exec(u.pathname);
    if (!m) throw Error();
    return `https://www.instagram.com/${m[1]}/${m[2]}/`;
  } catch { throw erro('O link de um post precisa ser um permalink válido do Instagram.'); }
}

function normalizarPost(p, coletadoEm) {
  const link = linkInstagram(p?.link);
  const id = texto(p?.id, 120);
  if (!id && !link) throw erro('Cada post precisa de id estável ou link.');
  if (p?.tipo && !TIPOS.includes(p.tipo)) throw erro('Tipo de publicação inválido. Escolha reel, feed, carrossel ou stories.');
  const serie = lista(p.historico, 400, 'coletas do post').map((x) => ({ coletadoEm: instante(x?.coletadoEm), metricas: metricas(x?.metricas) }));
  const atual = metricas(p.metricas);
  if (Object.keys(atual).length) serie.push({ coletadoEm, metricas: atual });
  if (serie.some((x) => x.coletadoEm > coletadoEm)) throw erro('O histórico de uma publicação contém uma coleta posterior ao relatório.');
  return { id: id || link, link, tipo: p.tipo || '', titulo: texto(p.titulo, 300), publicadoEm: p.publicadoEm ? instante(p.publicadoEm) : null, serie };
}

function combinarPonto(pontos, chave, novo) {
  const atual = pontos.find((p) => p[chave] === novo[chave]);
  if (!atual) { pontos.push(novo); return; }
  const maisRecente = novo.coletadoEm >= atual.coletadoEm;
  atual.metricas = maisRecente ? { ...atual.metricas, ...novo.metricas } : { ...novo.metricas, ...atual.metricas };
  if (maisRecente) atual.coletadoEm = novo.coletadoEm;
}

function criarMetricasMuse({ arquivo, muse }) {
  const salvo = lerJson(arquivo, {});
  let contas = salvo && typeof salvo === 'object' && !Array.isArray(salvo) ? salvo : {};
  const vazio = () => ({ dias: [], posts: [], relatorio: null, ultimaColeta: null, autoMail: false, ultimaSincronia: null, erroSincronia: '' });
  const obter = (id) => {
    const conta = muse.obter(id);
    const dados = contas[id] ?? vazio();
    return { ...dados, autoMail: Boolean(dados.autoMail && dados.autoMailEndereco === conta.museEmail && conta.museEmail) };
  };

  function salvar(id, dados) {
    const novas = { ...contas, [id]: dados };
    gravarJson(arquivo, novas);
    contas = novas;
  }

  function importar(id, entrada) {
    const conta = muse.obter(id);
    const rel = lerRelatorio(entrada);
    if (!rel || rel.versao !== 1 || normalizarUsuario(rel.conta) !== conta.usuario) throw erro('Relatório inválido ou de outra conta. Selecione o @ correto.');
    const coletadoEm = instante(rel.coletadoEm);
    const dias = lista(rel.dias, 400, 'dias').map((d) => ({ dia: dataDia(d?.dia), coletadoEm, metricas: metricas(d?.metricas) }));
    const posts = lista(rel.posts, 500, 'publicações').map((p) => normalizarPost(p, coletadoEm));
    if (new Set(posts.map((p) => p.id)).size !== posts.length) throw erro('Há publicações repetidas no relatório.');
    const antigo = obter(id);
    const dados = structuredClone(antigo);
    for (const dia of dias) combinarPonto(dados.dias, 'dia', dia);
    dados.dias.sort((a, b) => ordem(a.dia, b.dia));
    for (const post of posts) {
      let salvo = dados.posts.find((p) => p.id === post.id || (post.link && post.link === p.link));
      if (!salvo) { salvo = { ...post, serie: [], atualizadoEm: coletadoEm }; dados.posts.push(salvo); }
      else if (!salvo.atualizadoEm || coletadoEm >= salvo.atualizadoEm) {
        for (const k of ['link', 'tipo', 'titulo', 'publicadoEm']) if (post[k]) salvo[k] = post[k];
        salvo.atualizadoEm = coletadoEm;
      }
      for (const ponto of post.serie) combinarPonto(salvo.serie, 'coletadoEm', ponto);
      salvo.serie.sort((a, b) => ordem(a.coletadoEm, b.coletadoEm));
    }
    if (!dados.ultimaColeta || coletadoEm >= dados.ultimaColeta) {
      dados.ultimaColeta = coletadoEm;
      dados.relatorio = { coletadoEm, resumo: texto(rel.resumo, 5000), alertas: lista(rel.alertas, 30, 'alertas').map((v) => texto(v, 500)).filter(Boolean), recomendacoes: lista(rel.recomendacoes, 30, 'recomendações').map((v) => texto(v, 500)).filter(Boolean) };
    }
    const alterado = JSON.stringify(antigo) !== JSON.stringify(dados);
    if (alterado) salvar(id, dados);
    return { alterado, dias: dados.dias.length, posts: dados.posts.length };
  }

  function configurarAuto(id, ligado) {
    const conta = muse.obter(id);
    if (ligado && !conta.museEmail) throw erro('Cadastre o Muse Mail da conta primeiro.');
    salvar(id, { ...obter(id), autoMail: Boolean(ligado), autoMailEndereco: ligado ? conta.museEmail : '' });
  }

  function registrarSincronia(id, mensagem = '') {
    salvar(id, { ...obter(id), ultimaSincronia: new Date().toISOString(), erroSincronia: texto(mensagem, 300) });
  }

  return { obter, importar, configurarAuto, registrarSincronia, contasAuto: () => muse.listar().filter((c) => c.museEmail && contas[c.id]?.autoMail && contas[c.id].autoMailEndereco === c.museEmail) };
}

module.exports = { criarMetricasMuse, lerRelatorio, CAMPOS, INICIO, FIM };
