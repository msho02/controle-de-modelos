// Publica o worker no Cloudflare da sua conta (grátis), com o npx wrangler, sem instalar nada global.
// Uso: node nuvem/publicar.js login   (uma vez só). O resto o app faz pelos botões de Ajustes › Nuvem.
// Este arquivo não lê nem grava nada da biblioteca: quem chama (server/nuvem.js) passa os tokens dos bots e os
// segredos que já existem, e recebe de volta o que mudou (endereço, segredos, marca) para guardar no nuvem.json.
// Os tokens e os segredos vão para os "secrets" do worker e nunca aparecem no log.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { marcaDoWorker } = require('./versao');
const { spawn } = require('node:child_process');

const PASTA = __dirname;
const NOME = 'controle-modelos';
const WRANGLER = ['--yes', 'wrangler@4'];

// Roda o wrangler e devolve a saída. entrada: texto mandado pelo stdin (os segredos).
// prazo (ms): só as chamadas curtas (whoami) têm; o login e o deploy esperam o tempo que precisarem.
function wrangler(args, { entrada, log = () => {}, ocultar = [], prazo = 0 } = {}) {
  return new Promise((ok, falha) => {
    const filho = spawn('npx', [...WRANGLER, ...args], {
      cwd: PASTA,
      shell: process.platform === 'win32',
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', FORCE_COLOR: '0', NO_COLOR: '1' },
      windowsHide: true,
    });
    let saida = '';
    const ler = (d) => {
      let t = d.toString();
      for (const s of ocultar) if (s) t = t.split(s).join('•••');
      saida += t;
      log(t);
    };
    let estourou = false;
    const relogio = prazo ? setTimeout(() => {
      estourou = true;
      // No Windows o npx roda dentro de um shell: taskkill derruba a árvore toda.
      if (process.platform === 'win32' && filho.pid) spawn('taskkill', ['/pid', String(filho.pid), '/t', '/f'], { windowsHide: true }).on('error', () => {});
      else filho.kill();
      falha(Object.assign(new Error('O Cloudflare demorou para responder. Tente de novo.'), { demorou: true, saida }));
    }, prazo) : null;
    filho.stdout.on('data', ler);
    filho.stderr.on('data', ler);
    filho.on('error', (e) => { clearTimeout(relogio); falha(e); });
    filho.on('close', (codigo) => {
      clearTimeout(relogio);
      if (estourou) return;
      codigo === 0 ? ok(saida) : falha(Object.assign(new Error(ultimaLinha(saida) || `wrangler saiu com código ${codigo}`), { saida }));
    });
    if (entrada !== undefined) filho.stdin.end(entrada);
    else filho.stdin.end();
  });
}

const ultimaLinha = (t) => t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^[─⛅]/.test(l)).slice(-3).join(' ');

async function logado(log) {
  // Sem resposta em 60 s o erro sobe (a tela mostra); não vale como "não conectado".
  const saida = await wrangler(['whoami'], { log, prazo: 60 * 1000 }).catch((e) => { if (e.demorou) throw e; return e.saida ?? ''; });
  return !/not authenticated|wrangler login/i.test(saida) && /logged in|associated with/i.test(saida);
}

// Abre o navegador para você autorizar o wrangler na sua conta do Cloudflare.
const entrar = (log) => wrangler(['login'], { log });

function configWrangler(idBanco, marca) {
  return `# Gerado por nuvem/publicar.js. O id do banco não é segredo.
name = "${NOME}"
main = "worker.mjs"
compatibility_date = "2025-09-01"
workers_dev = true

[vars]
MARCA_CODIGO = "${marca}"

# A cada 5 minutos: as prévias aprovadas saem na hora do cartão. O resto (Agenda, Estoque, avisos) roda só na
# virada da hora: o worker vê a hora no fuso do Brasil e manda a lista na hora escolhida no app.
[triggers]
crons = ["*/5 * * * *"]

[[d1_databases]]
binding = "DB"
database_name = "${NOME}"
database_id = "${idBanco}"

[observability]
enabled = true
`;
}

async function idDoBanco(log) {
  const listar = async () => {
    const saida = await wrangler(['d1', 'list', '--json'], { log: () => {} });
    const json = saida.slice(saida.indexOf('['));
    return JSON.parse(json).find((b) => b.name === NOME)?.uuid ?? null;
  };
  let id = await listar();
  if (!id) {
    log('Criando o banco (D1)...\n');
    await wrangler(['d1', 'create', NOME], { log });
    id = await listar();
  }
  if (!id) throw new Error('Não consegui criar o banco D1');
  return id;
}

// nuvem: o que já está guardado ({ segredoPc, segredoWebhook }). tokens: { controle, previas } (o de prévias é opcional).
// Devolve { url, segredoPc, segredoWebhook, marcaPublicada }.
async function publicar({ nuvem = {}, tokens = {}, log = (t) => process.stdout.write(t) } = {}) {
  if (!tokens.controle) throw new Error('Configure o bot do Telegram no app primeiro');
  if (!(await logado(() => {}))) throw new Error('Entre no Cloudflare primeiro (botão "Entrar no Cloudflare" ou npx wrangler login)');
  const segredoPc = nuvem.segredoPc ?? crypto.randomBytes(32).toString('hex');
  const segredoWebhook = nuvem.segredoWebhook ?? crypto.randomBytes(32).toString('hex');

  const marca = marcaDoWorker();
  const id = await idDoBanco(log);
  fs.writeFileSync(path.join(PASTA, 'wrangler.toml'), configWrangler(id, marca));
  log('Publicando o worker...\n');
  let saida;
  try {
    saida = await wrangler(['deploy'], { log });
  } catch (e) {
    if (/workers\.dev subdomain/i.test(e.saida ?? '')) {
      const link = e.saida.match(/https:\/\/dash\.cloudflare\.com\/\S+?\/workers\/onboarding/)?.[0] ?? 'https://dash.cloudflare.com (Workers e Pages)';
      throw new Error(`Falta escolher o endereço workers.dev da sua conta. Abra ${link}, digite um nome só seu (ex.: modelos-seunome), confirme e publique de novo.`);
    }
    throw e;
  }
  const url = saida.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
  if (!url) throw new Error('Publicou, mas não achei o endereço do worker na saída');
  log('Guardando os segredos no worker...\n');
  const segredos = { TELEGRAM_TOKEN: tokens.controle, SEGREDO_PC: segredoPc, SEGREDO_WEBHOOK: segredoWebhook };
  // Bot de prévias (se já estiver ligado no app): o worker posta as prévias aprovadas com ele.
  if (tokens.previas) segredos.TOKEN_PREVIAS = tokens.previas;
  await wrangler(['secret', 'bulk'], { entrada: JSON.stringify(segredos), log, ocultar: Object.values(segredos) });
  log(`Pronto: ${url}\n`);
  return { url, segredoPc, segredoWebhook, marcaPublicada: marca };
}

module.exports = { publicar, entrar, logado, configWrangler };

if (require.main === module) {
  const comando = process.argv[2] ?? 'whoami';
  const acao = comando === 'login' ? entrar() : comando === 'whoami' ? logado().then((s) => console.log(s ? 'Conectado ao Cloudflare' : 'Não conectado')) : Promise.reject(new Error('Para publicar, use o app: Ajustes › Telegram › Publicar a nuvem. Por aqui só existem "login" e "whoami".'));
  acao.catch((e) => {
    console.error(`\nErro: ${e.message}`);
    process.exit(1);
  });
}
