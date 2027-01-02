// Remetente universal. O destinatário e os caminhos dos anexos são resolvidos pelo cadastro do Muse.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const nodemailer = require('nodemailer');
const dns = require('node:dns/promises');
const { BlockList } = require('node:net');
const { criarOutlookOAuth } = require('./muse-mail-outlook');
const { erro } = require('./base');

const LIMITE_ANEXOS = 18 * 1024 ** 2;
const EMAIL = /^[a-z0-9][a-z0-9._+-]*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const EMAIL_MUSE = /^[a-z0-9][a-z0-9._+-]*@muse\.ai$/i;
const SERVIDORES = {
  gmail: { host: 'smtp.gmail.com', porta: 465 },
  outlook: { host: 'smtp-mail.outlook.com', porta: 587 },
  outlook365: { host: 'smtp.office365.com', porta: 587 },
  yahoo: { host: 'smtp.mail.yahoo.com', porta: 465 },
  icloud: { host: 'smtp.mail.me.com', porta: 587 },
};
const IP_PRIVADO = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 3]]) IP_PRIVADO.addSubnet(ip, bits);

async function transporteSmtp(config, acesso) {
  const { host, porta } = SERVIDORES[config.provedor || 'gmail'] || config;
  // Resolve o SMTP personalizado antes de conectar e usa o IP validado, mantendo o nome para validar o certificado TLS.
  const [ip] = await dns.lookup(host, { family: 4, all: true });
  if (!ip || IP_PRIVADO.check(ip.address)) throw erro('O servidor SMTP precisa ter um endereço público.');
  return nodemailer.createTransport({
    host: ip.address, port: porta, secure: porta === 465, requireTLS: porta !== 465,
    tls: { servername: host }, auth: acesso
      ? { type: 'OAuth2', user: config.email, accessToken: acesso }
      : { user: config.usuarioSmtp || config.email, pass: config.senha },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 120000,
    disableUrlAccess: true,
  });
}

function criarMuseMail({ arquivo, muse, carrosseis, transporte = transporteSmtp, outlook = criarOutlookOAuth() }) {
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw erro('Não consegui ler a configuração privada do Muse Mail.');
  }
  let configurando = false;
  let pendencia = null;
  const enviando = new Set();
  const status = () => ({
    email: config?.email || '', provedor: config?.provedor || 'gmail',
    conectado: Boolean(config?.email && (config?.senha || config?.renovacao)),
    ...(config?.provedor === 'smtp' ? { host: config.host, porta: config.porta, usuarioSmtp: config.usuarioSmtp } : {}),
    ...(config?.renovacao ? { clientId: config.clientId } : {}),
  });

  function salvar(nova) {
    const temporario = arquivo + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporario, JSON.stringify(nova), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporario, arquivo);
    } finally { fs.rmSync(temporario, { force: true }); }
    config = nova;
    return status();
  }

  function conferirEmail(email) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!EMAIL.test(email) || email.length > 254) throw erro('Informe um endereço de e-mail válido.');
    return email;
  }

  function livre() {
    if (configurando || enviando.size) throw erro('Aguarde o envio ou a configuração em andamento.', 409);
  }

  async function configurar({ email, senha, provedor = 'gmail', host, porta, usuarioSmtp } = {}) {
    email = conferirEmail(email);
    if (!['gmail', 'yahoo', 'icloud', 'smtp'].includes(provedor)) throw erro('Selecione um provedor SMTP ou conecte o Outlook pelo login Microsoft.');
    if (typeof senha !== 'string' || !senha.trim() || senha.length > 512) throw erro('Informe a senha de app ou SMTP.');
    if (provedor === 'gmail') {
      senha = senha.replace(/\s/g, '');
      if (!/^[a-z]{16}$/i.test(senha)) throw erro('Informe a senha de app do Google de 16 caracteres.');
    }
    const nova = { email, senha, provedor };
    if (provedor === 'smtp') {
      host = typeof host === 'string' ? host.trim().toLowerCase() : '';
      porta = Number(porta);
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) || ![465, 587, 2525].includes(porta)) throw erro('Informe o host SMTP público e uma porta segura (465, 587 ou 2525).');
      nova.host = host;
      nova.porta = porta;
      nova.usuarioSmtp = typeof usuarioSmtp === 'string' && usuarioSmtp.trim() ? usuarioSmtp.trim().slice(0, 254) : email;
    }
    livre();
    configurando = true;
    try {
      try { await (await transporte(nova)).verify(); }
      catch (e) { if (e.status) throw e; throw erro('Não foi possível autenticar no servidor de e-mail. Confira as configurações e a senha de app.', 502); }
      pendencia = null;
      return salvar(nova);
    } finally { configurando = false; }
  }

  async function iniciarOutlook({ email, clientId, provedor = 'outlook' } = {}) {
    email = conferirEmail(email);
    if (!['outlook', 'outlook365'].includes(provedor)) throw erro('Selecione Outlook ou Microsoft 365.');
    livre();
    configurando = true;
    try {
      const d = await outlook.iniciar(clientId);
      pendencia = { ...d, id: randomUUID(), email, clientId, provedor, proxima: Date.now() + d.intervalo * 1000 };
      return { id: pendencia.id, codigo: d.codigo, expiraEm: d.expiraEm, intervalo: d.intervalo };
    } finally { configurando = false; }
  }

  async function consultarOutlook({ id } = {}) {
    livre();
    const p = pendencia;
    if (!p || p.id !== id || Date.now() >= p.expiraEm) throw erro('Código do Outlook expirado. Inicie novamente.');
    if (Date.now() < p.proxima) return { pendente: true, intervalo: p.intervalo };
    configurando = true;
    try {
      const tokens = await outlook.consultar(p.clientId, p.codigoPrivado);
      if (tokens.pendente) {
        if (tokens.lento) p.intervalo += 5;
        p.proxima = Date.now() + p.intervalo * 1000;
        return { pendente: true, intervalo: p.intervalo };
      }
      const nova = { email: p.email, provedor: p.provedor, clientId: p.clientId, renovacao: tokens.renovacao };
      // Autentica a caixa informada com o token antes de substituir o remetente atual.
      try { await (await transporte(nova, tokens.acesso)).verify(); }
      catch { throw erro('O Outlook não autorizou o SMTP dessa caixa. Confira a conta usada no login e a permissão SMTP.Send.', 502); }
      pendencia = null;
      return salvar(nova);
    } catch (e) {
      pendencia = null;
      throw e;
    } finally { configurando = false; }
  }

  async function enviar({ contaId, modeloId, usuario, museEmail, texto, fuso, itens } = {}) {
    if (!status().conectado) throw erro('Conecte o remetente universal em Contas do Muse.');
    if (configurando || enviando.size) throw erro('Aguarde a operação em andamento.', 409);
    const conta = muse.obter(contaId);
    if (conta.modeloId !== modeloId || conta.usuario !== usuario || conta.museEmail !== museEmail) {
      throw erro('A conta foi alterada. Atualize a tela e confira o destinatário.', 409);
    }
    if (!EMAIL_MUSE.test(conta.museEmail) || muse.listar().filter(c => String(c.museEmail || '').toLowerCase() === conta.museEmail.toLowerCase()).length !== 1) {
      throw erro('Cadastre um endereço Muse Mail exclusivo para esta conta.');
    }
    if (typeof texto !== 'string' || !texto.trim() || texto.length > 20000) throw erro('Escreva um pedido de até 20.000 caracteres.');
    if (!Array.isArray(itens)) throw erro('Seleção de mídias inválida.');
    const caminhos = [];
    for (const item of itens) {
      if (item?.carrosselId) {
        const c = carrosseis.obter(item.carrosselId);
        if (c.modeloId !== conta.modeloId || c.status !== 'aprovado' || c.ordem.length < 2) {
          throw erro('Carrossel indisponível para esta conta.');
        }
        for (const foto of carrosseis.arquivosFeed(c)) {
          const caminho = fs.realpathSync(foto.caminho);
          caminhos.push(caminho);
        }
      } else {
        caminhos.push(...muse.arquivosDaConta(conta.id, [item]));
      }
    }
    if (new Set(caminhos).size !== caminhos.length || caminhos.length > 20) throw erro('Selecione até 20 arquivos distintos.');
    let total = 0;
    const anexos = caminhos.map((caminho, n) => {
      total += fs.statSync(caminho).size;
      if (total > LIMITE_ANEXOS) throw erro('Os anexos ultrapassam 18 MB. Divida o pedido em mais de um envio.');
      return { filename: (n + 1) + '-' + path.basename(caminho), path: caminho };
    });
    const corpo = [
      'Conta Instagram autorizada para este pedido: @' + conta.usuario,
      'Use exclusivamente essa conta. Se houver divergência, interrompa e peça confirmação.',
      'Fuso horário: ' + (typeof fuso === 'string' ? fuso.slice(0, 100) : 'não informado'),
      '', texto.trim(), '',
      ...anexos.map((a, n) => (n + 1) + '. ' + a.filename),
    ].join('\n');
    enviando.add(conta.id);
    try {
      let acesso;
      if (config.renovacao) {
        const tokens = await outlook.renovar(config.clientId, config.renovacao);
        acesso = tokens.acesso;
        if (tokens.renovacao !== config.renovacao) salvar({ ...config, renovacao: tokens.renovacao });
      }
      const resultado = await (await transporte(config, acesso)).sendMail({
        from: config.email, to: conta.museEmail, subject: 'Pedido Controle de Modelos · @' + conta.usuario,
        text: corpo, attachments: anexos,
      });
      if (!resultado.accepted?.some(e => e.toLowerCase() === conta.museEmail.toLowerCase())) throw new Error('Envio não aceito');
      return { enviado: true, usuario: conta.usuario, destinatario: conta.museEmail, quantidade: anexos.length };
    } catch (e) {
      if (e.status) throw e;
      throw erro('O provedor de e-mail não confirmou o envio. Confira a caixa Enviados antes de tentar novamente.', 502);
    } finally { enviando.delete(conta.id); }
  }

  return { status, configurar, iniciarOutlook, consultarOutlook, enviar, credencial: () => config };
}

module.exports = { criarMuseMail };
