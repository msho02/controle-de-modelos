// Testa o leitor (Qwen no RunningHub) sem gerar foto no Seedream: manda um ZIP com soLer=1 e mostra o texto cru
// e o que o app aceitou. Uso:
//   node ferramentas/ler-fotos.js <saida.json> --fotos <arq1> <arq2> ... [--modelo <id>] [--limite-min 20] [--simular]
// O app precisa estar aberto (servidor na porta 4877 e a janela do RunningHub rodando a fila).
const fs = require('node:fs');
const path = require('node:path');
const { criarZip } = require('../server/zip');

const BASE = 'http://127.0.0.1:4877';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function lerArgumentos(argv) {
  const a = { saida: null, fotos: [], modelo: null, limiteMin: 20, simular: false };
  let modo = null;
  for (const x of argv) {
    if (x === '--fotos') modo = 'fotos';
    else if (x === '--modelo') modo = 'modelo';
    else if (x === '--limite-min') modo = 'limite';
    else if (x === '--simular') { a.simular = true; modo = null; }
    else if (modo === 'fotos') a.fotos.push(x);
    else if (modo === 'modelo') { a.modelo = x; modo = null; }
    else if (modo === 'limite') { a.limiteMin = Number(x); modo = null; }
    else if (!a.saida) a.saida = x;
    else throw new Error(`Argumento sobrando: ${x}`);
  }
  if (!a.saida || !a.fotos.length) throw new Error('Uso: node ferramentas/ler-fotos.js <saida.json> --fotos <arquivo1> <arquivo2> ... [--modelo <id>] [--limite-min 20] [--simular]');
  if (!(a.limiteMin > 0)) throw new Error('--limite-min precisa ser um número maior que zero');
  return a;
}

async function chamar(metodo, rota, corpo, tipo) {
  const r = await fetch(BASE + rota, { method: metodo, headers: tipo ? { 'Content-Type': tipo } : undefined, body: corpo });
  const texto = await r.text();
  let dados;
  try { dados = JSON.parse(texto); } catch { dados = texto; }
  if (!r.ok) throw new Error(`${metodo} ${rota}: ${r.status} ${dados?.erro ?? texto}`);
  return dados;
}
const json = (metodo, rota, obj) => chamar(metodo, rota, obj === undefined ? undefined : JSON.stringify(obj), 'application/json');

async function principal() {
  const a = lerArgumentos(process.argv.slice(2));
  const arquivos = a.fotos.map((f) => ({ nome: path.basename(f), dados: fs.readFileSync(f) }));
  const nomes = arquivos.map((f) => f.nome);
  if (new Set(nomes).size !== nomes.length) throw new Error('Dois arquivos com o mesmo nome: renomeie um deles.');
  const zip = criarZip(arquivos);
  const nomeLote = `leitor-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.zip`;

  const montarUrl = (modeloId) => `${BASE}/api/legendas/zip?` + new URLSearchParams({
    modo: 'leitorprompt', gerador: 'seedream', soLer: '1', modeloId, nome: nomeLote, loteNome: 'TESTE leitor' });

  if (a.simular) {
    console.log('SIMULAÇÃO (nada é enviado)');
    console.log('URL:', montarUrl(a.modelo ?? '<primeira modelo de /api/modelos>'));
    console.log('Fotos:', nomes.join(', '));
    console.log(`ZIP: ${zip.length} bytes (${arquivos.length} fotos, sem compressão)`);
    return 0;
  }

  // App antigo ignora soLer=1 e GERARIA fotos no Seedream: só segue se a rota nova das leituras existir.
  let temSoLer = false;
  try {
    const r = await fetch(`${BASE}/api/legendas/leituras`);
    if (r.status === 200) temSoLer = Array.isArray((await r.json())?.leituras);
  } catch { /* app fechado */ }
  if (!temSoLer) {
    console.error('O app aberto não tem o modo "só ler" (ou está fechado). Feche e abra o app e rode de novo. Nada foi enviado.');
    return 1;
  }

  const modeloId = a.modelo ?? (await json('GET', '/api/modelos'))[0]?.id;
  if (!modeloId) throw new Error('Não há modelo cadastrada para identificar o item na fila. Use --modelo.');

  const controle = await json('GET', '/api/controle');
  const antes = await json('GET', '/api/fila');
  const aguardando = antes.filter((i) => i.status === 'aguardando').length;
  console.log(`Fila ${controle.ligado ? 'ligada' : 'desligada'}; itens aguardando que não são desta leitura: ${aguardando}.`);

  let liguei = false;
  const idsAntes = new Set(antes.map((i) => i.id));
  const voltar = async () => {
    // Item desta execução que ficou com erro: sai da fila (só os criados agora).
    try {
      const sobras = (await json('GET', '/api/fila')).filter((i) => !idsAntes.has(i.id) && i.leitura?.soLer && i.status === 'erro');
      for (const i of sobras) await json('POST', '/api/fila/item', { id: i.id, acao: 'remover' });
      if (sobras.length) console.log(`Item com erro desta leitura removido da fila (${sobras.length}).`);
    } catch (e) { console.error('ATENÇÃO: não consegui limpar o item desta leitura:', e.message); }
    if (liguei) {
      liguei = false;
      try { await json('POST', '/api/controle', { ligado: false, motivo: controle.motivo ?? undefined }); console.log('Fila desligada de novo (como estava).'); }
      catch (e) { console.error('ATENÇÃO: não consegui desligar a fila:', e.message); }
    }
    // O app desliga a fila sozinho quando um item dá erro: se estava ligada antes, liga de novo.
    if (controle.ligado) {
      try {
        const agora = await json('GET', '/api/controle');
        if (!agora.ligado) { await json('POST', '/api/controle', { ligado: true }); console.log('Fila ligada de novo (o app a desligou por causa desta leitura).'); }
      } catch (e) { console.error('ATENÇÃO: não consegui ligar a fila de novo:', e.message); }
    }
  };
  let voltando = null;
  const voltarUmaVez = () => (voltando ??= voltar());
  process.on('SIGINT', () => { voltarUmaVez().finally(() => process.exit(130)); });

  if (!controle.ligado) {
    if (aguardando) {
      console.error(`A fila está desligada e há ${aguardando} item(ns) aguardando. Ligar a fila rodaria os trabalhos dele; não vou ligar. Ligue por conta própria ou esvazie a fila e tente de novo.`);
      return 1;
    }
    try { await json('POST', '/api/controle', { ligado: true }); } catch (e) { console.error('Não consegui ligar a fila:', e.message); return 1; }
    liguei = true;
    console.log('Fila ligada para esta leitura.');
  }

  try {
    const enviado = await chamar('POST', montarUrl(modeloId).slice(BASE.length), zip);
    console.log(`ZIP enviado: ${enviado.fotos} foto(s) em ${enviado.partes} parte(s). Esperando o RunningHub...`);

    const prazo = Date.now() + a.limiteMin * 60000;
    let ultimo = '';
    let loteId = null;
    let registro = null;
    while (Date.now() < prazo) {
      await esperar(4000);
      const fila = await json('GET', '/api/fila');
      const meus = fila.filter((i) => !idsAntes.has(i.id) && i.leitura?.soLer);
      const resumo = meus.map((i) => i.status).join(',') || 'sem item';
      if (resumo !== ultimo) { console.log(`[${new Date().toLocaleTimeString('pt-BR')}] item: ${resumo}`); ultimo = resumo; }
      loteId = meus[0]?.leitura?.lote?.id ?? loteId;
      const comErro = meus.find((i) => i.status === 'erro');
      if (comErro) { console.error('A leitura deu erro na fila:\n' + comErro.erro); return 1; }
      if (meus.length && meus.every((i) => i.status === 'feito')) {
        const { leituras } = await json('GET', '/api/legendas/leituras');
        registro = leituras.find((l) => l.lote === loteId) ?? leituras.find((l) => l.origem?.startsWith(nomeLote));
        if (registro) break;
      }
    }
    if (!registro) { console.error(`Estourou o limite de ${a.limiteMin} min sem o registro da leitura.`); return 1; }

    fs.writeFileSync(a.saida, JSON.stringify(registro, null, 2));
    console.log(`\nRegistro gravado em ${a.saida}`);
    if (registro.erro) console.log(`ERRO do app ao ler o texto: ${registro.erro}\n--- texto cru ---\n${registro.textoCru}`);
    if (registro.erroExecucao) {
      const onde = [registro.noErro, registro.tipoNoErro && `(${registro.tipoNoErro})`].filter(Boolean).join(' ');
      // Com fotos lidas, o erro do fim do workflow é o esperado (o resultado já saiu pelo nó 125); só é falha sem texto.
      if (registro.fotos.length) console.log(`Erro do fim do workflow (esperado): nó ${onde || '?'}`);
      else console.log(`ERRO do RunningHub${onde ? ` no nó ${onde}` : ''}${registro.tipoErro ? ` [${registro.tipoErro}]` : ''}: ${registro.erroExecucao}`);
    }
    if (registro.statusQwen) console.log(`Estado do Qwen (nó 105, 3ª saída): ${registro.statusQwen}`);
    for (const f of registro.fotos) {
      console.log(`\n=== ${f.origem}: ${f.pulada ? 'PULADA' : f.revisar ? 'REVISAR' : 'ok'} ===`);
      console.log(f.pulada ? 'motivo (idade):' : 'motivos:', f.motivos.length ? f.motivos.join('; ') : '(nenhum)');
      console.log('--- bruto ---\n' + f.bruto);
    }
    return 0;
  } finally {
    await voltarUmaVez();
  }
}

principal().then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
