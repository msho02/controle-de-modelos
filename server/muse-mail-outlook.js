// OAuth de dispositivo da Microsoft. O client ID deve ser de um aplicativo público registrado pelo usuário.
const { erro } = require('./base');
const BASE = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const ESCOPO = 'https://outlook.office.com/SMTP.Send offline_access';

function criarOutlookOAuth({ http = fetch } = {}) {
  async function requisitar(rota, campos) {
    const r = await http(BASE + rota, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(campos), signal: AbortSignal.timeout(20000),
    });
    const d = await r.json();
    return { ok: r.ok, dados: d };
  }

  async function iniciar(clientId) {
    if (typeof clientId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)) {
      throw erro('Informe o ID do aplicativo Microsoft Entra.');
    }
    const { ok, dados } = await requisitar('devicecode', { client_id: clientId, scope: ESCOPO });
    if (!ok || !dados.device_code || !dados.user_code) throw erro('A Microsoft não aceitou o aplicativo. Confira o ID e habilite os fluxos de cliente público.');
    return {
      codigoPrivado: dados.device_code, codigo: dados.user_code,
      expiraEm: Date.now() + Number(dados.expires_in || 900) * 1000,
      intervalo: Math.max(5, Number(dados.interval || 5)),
    };
  }

  async function consultar(clientId, codigoPrivado) {
    const { ok, dados } = await requisitar('token', {
      client_id: clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: codigoPrivado,
    });
    if (!ok && ['authorization_pending', 'slow_down'].includes(dados.error)) return { pendente: true, lento: dados.error === 'slow_down' };
    if (!ok || !dados.access_token || !dados.refresh_token) throw erro('Autorização do Outlook não concluída. Inicie novamente.');
    return { acesso: dados.access_token, renovacao: dados.refresh_token };
  }

  async function renovar(clientId, renovacao) {
    const { ok, dados } = await requisitar('token', {
      client_id: clientId, grant_type: 'refresh_token', refresh_token: renovacao, scope: ESCOPO,
    });
    if (!ok || !dados.access_token) throw erro('A autorização do Outlook expirou. Conecte novamente.', 502);
    return { acesso: dados.access_token, renovacao: dados.refresh_token || renovacao };
  }

  return { iniciar, consultar, renovar };
}

module.exports = { criarOutlookOAuth };
