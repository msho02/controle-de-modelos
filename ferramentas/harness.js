// Página que imita o RunningHub para testar o painel e a fila sem gastar créditos.
// Uso: node ferramentas/harness.js <pasta-temporaria>  e abra http://127.0.0.1:4880
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { iniciar } = require('../server/server');
const { tratarMensagem } = require('../desktop/mensagens');

const raiz = process.argv[2];
if (!raiz) throw new Error('Informe uma pasta temporária: a biblioteca real não deve ser usada aqui.');
const PAGINA = `<!doctype html><meta charset="utf-8"><title>WORKFLOW DE TESTE</title>
<script>if (location.search.includes("auto")) window.controleApp = { automatico: true };</script>
<script src="/destinos.js"></script>
<script src="/workflow-comum.js"></script>
<div class="right-btn-wrap">
  <div class="execute-btn-wrap">
    <button class="run-btn" id="s">Executar <span class="plus-tags">Lite/Standard</span></button>
    <div><button class="run-btn" id="p">Executar</button><span class="plus-tags">Lite/Plus</span></div>
    <div><button class="run-btn" id="u">Executar</button><span class="plus-tags">Ultra·6000D</span></div>
  </div>
</div>
<div id="log"></div><iframe src="/comfyUI.html" width="400" height="120"></iframe>
<script>
// Ponte falsa: faz o papel do preload.js. O servidor do harness trata a mensagem como o app de desktop (desktop/mensagens.js).
window.capturas = [];
addEventListener('message', async (e) => {
  if (!e.data?.__controleModelos) return;
  const { id, msg } = e.data;
  if (msg.tipo !== 'api' && msg.tipo !== 'abrirApp') window.capturas.push(msg);
  const r = await fetch('/ponte', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg) });
  if (id !== undefined) postMessage({ __controleResposta: true, id, resposta: await r.json() }, location.origin);
});
window.cenario = 'erro-depois';
window.cliques = 0;
window.maquinasClicadas = [];
window.atraso = 100;
window.simultaneas = 0;
window.maxSimultaneas = 0;
let n = 1000;
document.querySelectorAll('.right-btn-wrap button').forEach((b) => b.onclick = async () => {
  window.cliques++;
  window.maquinasClicadas.push(b.id);
  if (window.cenario === 'recusar') return;
  const w = document.querySelector('iframe').contentWindow;
  const { output } = await w.app.graphToPrompt();
  const taskId = String(++n);
  const x = new XMLHttpRequest();
  x.open('POST', '/task/create?id=' + taskId);
  window.simultaneas++;
  window.maxSimultaneas = Math.max(window.maxSimultaneas, window.simultaneas);
  x.onload = () => setTimeout(() => {
    window.simultaneas--;
    const detalhe = (node, nome) => ({ prompt_id: taskId, node, output: { images: [{ filename: nome + '_' + taskId + '.png', type: 'output', cos_url: location.origin + '/media/' + nome + '.png', width: 10, height: 10 }, { filename: 'temp.png', type: 'temp' }] } });
    const api = w.api;
    if (window.cenario !== 'sem-saida') {
      api.dispatchEvent(new w.CustomEvent('executed', { detail: detalhe('16', 'raw') }));
      api.dispatchEvent(new w.CustomEvent('executed', { detail: detalhe('32', 'lixo') }));
    }
    // Como no RunningHub real: o fim chega pelo histórico, sem evento do ComfyUI.
    if (window.cenario === 'so-historico') {
      const h = new XMLHttpRequest();
      h.open('POST', '/api/output/v2/history?id=' + taskId);
      h.send('{}');
      return;
    }
    const fim = window.cenario === 'sucesso' ? 'execution_success' : 'execution_error';
    api.dispatchEvent(new w.CustomEvent(fim, { detail: { prompt_id: taskId, exception_message: 'tensor' } }));
  }, window.atraso);
  x.send(JSON.stringify({ workflowId: '99', promptContent: JSON.stringify({ prompt: output }) }));
});
</script>
<!-- Depois da ponte falsa: no app de verdade o preload já está pronto quando o page-hook começa. -->
<script src="/page-hook.js"></script>`;
const QUADRO = `<!doctype html><script>
window.api = new EventTarget();
const titulos = [['10','7. PROMPT','CLIPTextEncode'],['16','13. RAW','SaveImage'],['32','Save Image','SaveImage']];
const nos = titulos.map(([id,title,type]) => ({ id, title, type, mode: 0, widgets: id === '10' ? [{ name: 'text', value: 'inicial' }] : [] }));
// Nós de LoRA e sampler para testar a conferência e os ajustes feitos pelo app.
const lista = { values: ['pessoas/yas_v1.safetensors', 'pessoas/yas_v2.safetensors', 'estilo/realismo.safetensors'] };
const lora = (id, title) => ({ id, title, type: 'LoraLoaderModelOnly', mode: 0, widgets: [{ name: 'lora_name', type: 'combo', value: lista.values[0], options: lista }, { name: 'strength_model', type: 'number', value: 0.8, options: { min: 0, max: 2, step: 0.1 } }] });
const sampler = { id: '6', title: 'KSampler', type: 'KSampler', mode: 0, widgets: [
  { name: 'seed', type: 'number', value: 1 }, { name: 'steps', type: 'number', value: 20, options: { min: 1, max: 100, step: 10 } },
  { name: 'cfg', type: 'number', value: 4, options: { min: 0, max: 30, step: 1 } },
  { name: 'sampler_name', type: 'combo', value: 'euler', options: { values: ['euler', 'dpmpp_2m'] } },
  { name: 'scheduler', type: 'combo', value: 'normal', options: { values: ['normal', 'karras'] } },
  { name: 'denoise', type: 'number', value: 1, options: { min: 0, max: 1, step: 0.1 } }] };
nos.push(lora('4', '4. LoRA IDENTIDADE'), lora('5', '5. LoRA REALISMO'), sampler);
// Devolve também os nós novos com os valores atuais dos widgets.
const extras = () => Object.fromEntries(nos.filter((n) => ['4', '5', '6'].includes(n.id)).map((n) => [n.id, { class_type: n.type, inputs: Object.fromEntries(n.widgets.map((w) => [w.name, w.value])), _meta: { title: n.title } }]));
window.app = { api, graph: { _nodes: nos }, graphToPrompt: async () => ({ output: { 10: { class_type: 'CLIPTextEncode', inputs: { text: nos[0].widgets[0].value }, _meta: { title: '7. PROMPT' } }, ...extras() } }) };
</script>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

(async () => {
  const app = await iniciar({ raiz, porta: 4879, urlPermitida: () => true });
  http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    // Em /workflow/<número> a página se comporta como um workflow cadastrado (conferência e ajustes).
    if (url === '/' || /^\/workflow\/\d+$/.test(url)) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGINA);
    if (url === '/comfyUI.html') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(QUADRO);
    if (url === '/destinos.js' || url === '/workflow-comum.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(__dirname, '../server/public', url)));
    if (url === '/ponte' && req.method === 'POST') {
      const pedacos = [];
      req.on('data', (p) => pedacos.push(p));
      return req.on('end', async () => {
        const resposta = await tratarMensagem(JSON.parse(Buffer.concat(pedacos).toString() || '{}'), { servidor: `http://127.0.0.1:${app.porta}`, abrirApp: () => {} });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(resposta ?? null));
      });
    }
    if (url === '/page-hook.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(__dirname, '../extension/page-hook.js')));
    if (url.startsWith('/media/')) return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (url === '/task/create') {
      req.resume();
      const taskId = new URL(req.url, 'http://x').searchParams.get('id');
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data: { taskId } }));
    }
    if (url === '/api/output/v2/history') {
      req.resume();
      const taskId = new URL(req.url, 'http://x').searchParams.get('id');
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 0, data: [{ taskId, taskStatus: 'FAILED' }] }));
    }
    if (url.startsWith('/api/')) {
      const proxy = http.request({ host: '127.0.0.1', port: app.porta, path: req.url, method: req.method, headers: { 'content-type': req.headers['content-type'] ?? 'application/json' } }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      return req.pipe(proxy);
    }
    res.writeHead(404).end();
  }).listen(4880, '127.0.0.1', () => console.log('Harness em http://127.0.0.1:4880'));
})();
