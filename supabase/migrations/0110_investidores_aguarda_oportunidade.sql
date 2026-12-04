-- 5.o estado de investidor (04/12/2026): "Aguarda Oportunidade".
-- Tem capital disponivel e quer receber oportunidades, mas ainda nao
-- transferiu. Parceria passa a ser so quem ja entregou capital a Somnium.
-- Quem esta em Parceria sem montante investido volta para Aguarda Oportunidade.
UPDATE investidores SET status = 'Aguarda Oportunidade', updated_at = NOW()::TEXT
  WHERE status = 'Parceria' AND COALESCE(montante_investido, 0) = 0;
