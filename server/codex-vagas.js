// Vagas do Codex: quantos trabalhos (carrossel ou RealSnap) rodam ao mesmo tempo. Quem passa do limite espera
// na fila (a ordem de chegada). O limite não é guardado em arquivo: o servidor passa o `limitePadrao` (hoje sem fim).
const { erro } = require('./base');

// Mensagens de conta (limite de uso, login do Codex, créditos ou conta do Pollo): os trabalhos param, porque nenhum
// outro pedido vai passar. A fila inteira pausa até o usuário tocar em Continuar.
const PARADA_DE_CONTA = /limite de uso|Entre no Codex|Claude chegou ao limite de uso|Entre no Claude Code|Créditos insuficientes no Pollo|Conecte uma conta do Pollo|Entre de novo nesta conta/i;

const agora = () => new Date().toISOString();
const publico = ({ tipo, id, titulo, desde }) => ({ tipo, id, titulo, desde });

function criarVagasCodex({ limitePadrao = 2 } = {}) {
  const limite = limitePadrao;
  const trabalhando = [];
  const esperando = [];
  let parada = null;

  // Tira um trabalho da vaga e, se houver quem espere, a vaga passa para o primeiro da fila.
  function andar() {
    while (trabalhando.length < limite && esperando.length) {
      const entrada = esperando.shift();
      entrada.desde = agora();
      trabalhando.push(entrada);
      entrada.resolver();
    }
  }

  // `prioridade`: trabalho que já começou (ex.: a foto de um prompt recém-escrito) passa na frente de quem nem começou.
  function pedir({ tipo, id, titulo, prioridade = false }) {
    const entrada = { tipo, id, titulo, prioridade, desde: null, resolver: null, rejeitar: null };
    const pronto = new Promise((resolver, rejeitar) => { entrada.resolver = resolver; entrada.rejeitar = rejeitar; });
    // Quem usa o pedido encadeia o seu próprio tratamento; este evita o aviso de erro não tratado.
    pronto.catch(() => {});
    const soltar = () => {
      const i = trabalhando.indexOf(entrada);
      if (i < 0) return;
      trabalhando.splice(i, 1);
      andar();
    };
    const cancelar = () => {
      const i = esperando.indexOf(entrada);
      if (i >= 0) {
        esperando.splice(i, 1);
        const e = erro('Cancelado.', 409);
        e.cancelado = true;
        entrada.rejeitar(e);
        return;
      }
      soltar();
    };
    if (parada) {
      const e = erro(parada.motivo, 409);
      e.parada = true;
      entrada.rejeitar(e);
      return { imediato: false, pronto, soltar, cancelar };
    }
    if (trabalhando.length < limite && !esperando.length) {
      entrada.desde = agora();
      trabalhando.push(entrada);
      entrada.resolver();
      return { imediato: true, pronto, soltar, cancelar };
    }
    entrada.desde = agora();
    const depois = prioridade ? esperando.findIndex((e) => !e.prioridade) : -1;
    if (depois >= 0) esperando.splice(depois, 0, entrada);
    else esperando.push(entrada);
    return { imediato: false, pronto, soltar, cancelar };
  }

  function posicao(tipo, id) {
    const i = esperando.findIndex((e) => e.tipo === tipo && e.id === id);
    return i < 0 ? null : i + 1;
  }

  // Conta barrada: quem espera é recusado (com o motivo) e ninguém novo entra até continuar.
  function pausar(motivo) {
    parada = { motivo, em: agora() };
    for (const entrada of esperando.splice(0)) {
      const e = erro(motivo, 409);
      e.parada = true;
      entrada.rejeitar(e);
    }
  }

  function continuar() {
    parada = null;
  }

  function estado() {
    return {
      limite,
      parada,
      trabalhando: trabalhando.map(publico),
      esperando: esperando.map(publico),
    };
  }

  return { pedir, posicao, pausar, continuar, limite: () => limite, estado };
}

module.exports = { criarVagasCodex, PARADA_DE_CONTA };
