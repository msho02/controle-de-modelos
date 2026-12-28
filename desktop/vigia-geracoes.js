// Lógica da vigia das gerações do Wan (API e site da Pollo), sem Electron: o main.js usa para bloquear o repouso e avisar no Windows.

// Corpo do aviso: curto, para caber na notificação do Windows.
const cortar = (texto) => String(texto).slice(0, 200);

// Tem vídeo gerando ou na fila? Então o PC não pode entrar em repouso.
function ativo(lista) {
  return Boolean(lista?.itens?.some((i) => i.status === 'aguardando' || i.status === 'processando'));
}

// Compara a volta anterior (antes) com a atual (depois), os dois mapas por taskId.
// Item que não existia antes não gera aviso: senão abrir o app avisaria tudo de novo.
function avisosNovos(antes, depois) {
  const avisos = [];
  for (const [taskId, item] of Object.entries(depois)) {
    const anterior = antes[taskId];
    if (!anterior) continue;
    if (item.status !== anterior.status && item.status === 'concluido') {
      avisos.push({ titulo: 'Vídeo pronto', corpo: cortar(`${item.titulo} está pronto no cartão.`) });
    }
    if (item.status !== anterior.status && item.status === 'erro') {
      avisos.push({ titulo: 'Pollo AI falhou', corpo: cortar(`${item.titulo}: ${item.erro || 'falha na geração'}`) });
    }
    if (!anterior.decisao && item.decisao) {
      avisos.push({ titulo: 'Precisa de você', corpo: cortar(`${item.titulo}: ${item.decisao.texto}`) });
    }
    if (item.etapa === 'login' && anterior.etapa !== 'login') {
      avisos.push({ titulo: 'Entre na Pollo', corpo: item.vagaLogin ? `A geração pelo site espera você entrar na Conta ${item.vagaLogin} da Pollo.` : 'A geração pelo site espera você entrar na conta da Pollo.' });
    }
  }
  return avisos;
}

module.exports = { ativo, avisosNovos };
