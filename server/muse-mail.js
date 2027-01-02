// Remetente universal. O destinatário e os caminhos dos anexos são resolvidos pelo cadastro do Muse.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const nodemailer = require('nodemailer');
const { erro } = require('./base');

const LIMITE_ANEXOS = 18 * 1024 ** 2;
const EMAIL_GMAIL = /^[a-z0-9][a-z0-9._+-]*@(?:gmail\.com|googlemail\.com)$/i;
const EMAIL_MUSE = /^[a-z0-9][a-z0-9._+-]*@muse\.ai$/i;

function transporteGmail({ email, senha }) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: email, pass: senha },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 120000,
    disableUrlAccess: true,
  });
}

function criarMuseMail({ arquivo, muse, transporte = transporteGmail }) {
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw erro('Não consegui ler a configuração privada do Muse Mail.');
  }
  let configurando = false;
  const enviando = new Set();
  const status = () => ({ email: config?.email || '', conectado: Boolean(config?.email && config?.senha) });

  async function configurar({ email, senha } = {}) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    senha = typeof senha === 'string' ? senha.replace(/\s/g, '') : '';
    if (!EMAIL_GMAIL.test(email) || !/^[a-z]{16}$/i.test(senha)) throw erro('Informe um Gmail e a senha de app de 16 caracteres.');
    if (configurando || enviando.size) throw erro('Aguarde o envio ou a configuração em andamento.', 409);
    configurando = true;
    const nova = { email, senha };
    try {
      try { await transporte(nova).verify(); }
      catch { throw erro('Não foi possível autenticar no Gmail. Confira a senha de app e a conexão.', 502); }
      const temporario = arquivo + '.' + randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temporario, JSON.stringify(nova), { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporario, arquivo);
      } finally {
        fs.rmSync(temporario, { force: true });
      }
      config = nova;
      return status();
    } finally { configurando = false; }
  }

  async function enviar({ contaId, modeloId, usuario, museEmail, texto, fuso, itens } = {}) {
    if (!status().conectado) throw erro('Conecte o Gmail universal em Contas do Muse.');
    if (configurando || enviando.has(contaId)) throw erro('Aguarde a operação em andamento.', 409);
    const conta = muse.obter(contaId);
    if (conta.modeloId !== modeloId || conta.usuario !== usuario || conta.museEmail !== museEmail) {
      throw erro('A conta foi alterada. Atualize a tela e confira o destinatário.', 409);
    }
    if (!EMAIL_MUSE.test(conta.museEmail) || muse.listar().filter(c => String(c.museEmail || '').toLowerCase() === conta.museEmail.toLowerCase()).length !== 1) {
      throw erro('Cadastre um endereço Muse Mail exclusivo para esta conta.');
    }
    if (typeof texto !== 'string' || !texto.trim() || texto.length > 20000) throw erro('Escreva um pedido de até 20.000 caracteres.');
    if (!Array.isArray(itens)) throw erro('Seleção de mídias inválida.');
    const caminhos = itens.length ? muse.arquivosDaConta(conta.id, itens) : [];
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
      const resultado = await transporte(config).sendMail({
        from: config.email, to: conta.museEmail, subject: 'Pedido Controle de Modelos · @' + conta.usuario,
        text: corpo, attachments: anexos,
      });
      if (!resultado.accepted?.some(e => e.toLowerCase() === conta.museEmail.toLowerCase())) throw new Error('Envio não aceito');
      return { enviado: true, usuario: conta.usuario, destinatario: conta.museEmail, quantidade: anexos.length };
    } catch {
      throw erro('O Gmail não confirmou o envio. Confira a caixa Enviados antes de tentar novamente.', 502);
    } finally { enviando.delete(conta.id); }
  }

  return { status, configurar, enviar };
}

module.exports = { criarMuseMail };
