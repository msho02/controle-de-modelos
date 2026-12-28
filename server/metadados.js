function nomeSeguro(nome, reserva = 'arquivo') {
  const limpo = String(nome ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  return limpo && limpo !== '..' ? limpo : reserva;
}

module.exports = { nomeSeguro };
