// Consulta somente mensagens do endereço Muse da conta selecionada.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { erro } = require('./base');

function criarRespostasMuse({ muse, credencial }) {
  const cache = new Map();
  async function consultar(contaId) {
    const conta = muse.obter(contaId);
    if (!conta.museEmail || muse.listar().filter(c => c.museEmail === conta.museEmail).length !== 1) {
      throw erro('Cadastre um endereço Muse exclusivo para esta conta.');
    }
    const config = credencial();
    if (!config || (config.provedor || 'gmail') !== 'gmail') {
      return { disponivel: false, motivo: 'Leitura de respostas disponível com remetente Gmail.' };
    }
    const chave = config.email + ':' + conta.id + ':' + conta.museEmail;
    const anterior = cache.get(chave);
    if (anterior && Date.now() - anterior.em < 60000) return anterior.resultado;
    const cliente = new ImapFlow({
      host: 'imap.gmail.com', port: 993, secure: true,
      auth: { user: config.email, pass: config.senha }, logger: false,
      connectionTimeout: 15000, socketTimeout: 30000,
    });
    try {
      await cliente.connect();
      const lock = await cliente.getMailboxLock('INBOX', { readOnly: true });
      try {
        const uids = await cliente.search({ from: conta.museEmail }, { uid: true });
        const respostas = [];
        for (const uid of uids.slice(-20).reverse()) {
          const msg = await cliente.fetchOne(uid, { source: { maxLength: 1024 * 1024 }, envelope: true, internalDate: true }, { uid: true });
          if (!msg?.source) continue;
          const parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true, skipHtmlToText: true });
          const remetente = parsed.from?.value?.[0]?.address?.toLowerCase();
          if (remetente !== conta.museEmail.toLowerCase()) continue;
          respostas.push({ id: String(uid), assunto: parsed.subject || '', data: parsed.date?.toISOString() || null, texto: (parsed.text || 'Mensagem sem texto disponível.').slice(0, 30000) });
        }
        const resultado = { disponivel: true, respostas, consultadoEm: new Date().toISOString() };
        cache.set(chave, { em: Date.now(), resultado });
        return resultado;
      } finally { lock.release(); }
    } catch {
      throw erro('Não consegui consultar respostas no Gmail. Confira a senha de app e o acesso IMAP.', 502);
    } finally { await cliente.logout().catch(() => {}); }
  }
  return { consultar };
}
module.exports = { criarRespostasMuse };
