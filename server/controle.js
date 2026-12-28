// Liga e desliga a fila automática e guarda quantas gerações podem rodar ao mesmo tempo.
const { erro, lerJson, gravarJson } = require('./base');
const { IDS_MAQUINA: MAQUINAS } = require('./public/workflow-comum');

const LIMITE_MAXIMO = 4;

function criarControle(arquivo) {
  let estado = { ligado: false, limite: 2, motivo: null, maquina: 'standard' };
  estado = { ...estado, ...lerJson(arquivo, {}) };
  // A divisão das vagas saiu do app; controle.json antigo pode ainda ter o campo.
  delete estado.divisao;
  // A antiga opção Ultra Light não corresponde a nenhum dos botões atuais.
  if (!MAQUINAS.includes(estado.maquina)) {
    estado.maquina = null;
    estado.ligado = false;
  }

  function salvar() {
    gravarJson(arquivo, estado);
  }

  function atualizar({ ligado, limite, motivo, maquina }) {
    // Confere todos os campos antes de mudar qualquer coisa: um inválido não deixa o resto pela metade.
    if (maquina !== undefined && !MAQUINAS.includes(maquina)) {
      throw erro('Máquina inválida');
    }
    if (ligado && !(maquina ?? estado.maquina)) {
      throw erro('Escolha o modo do RunningHub antes de iniciar a fila');
    }
    let n = null;
    if (limite !== undefined) {
      n = Number(limite);
      if (!Number.isInteger(n) || n < 1 || n > LIMITE_MAXIMO) {
        throw erro(`O limite vai de 1 a ${LIMITE_MAXIMO}`);
      }
    }
    if (maquina !== undefined) estado.maquina = maquina;
    if (ligado !== undefined) {
      estado.ligado = Boolean(ligado);
      // Quem desliga por erro explica o motivo; ligar de novo limpa o aviso.
      estado.motivo = estado.ligado ? null : typeof motivo === 'string' ? motivo.slice(0, 300) : null;
    }
    if (n !== null) estado.limite = n;
    salvar();
    return estado;
  }

  return { obter: () => estado, atualizar };
}

module.exports = { criarControle };
