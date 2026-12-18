-- PRC-1 v1.4 – Aquisição de Imóveis (decisões de 17/12/2026): registos que
-- faltavam no CRM para medir o processo e o objetivo de 2027.
--   criterio_*            regra 3: dois de três critérios, com o equity sempre
--   pre_estudo_*          regra 1 e ponto 20: o pré-estudo decide se há visita
--   (ponto 15, Off Market: usa-se o campo tipo_oportunidade = 'Off-Market', que já existe)
--   mao                   regra 2: MAO aprovado pelos dois sócios (só o valor)
--   data/valor_reserva    fase Reservado: transferência do valor de reserva
--   parceiro_referencia_id ponto 13: parceiro da Somnium (tabela parceiros) que
--                         referenciou o imóvel, com origem «Referência por outros parceiros»
--   (ponto 14, CPCV: conta a data em que o cartão passa para Wholesaling, CAEP ou
--    Fix and Flip, que já fica no histórico de alterações; não há campo próprio)
-- As datas seguem o tipo das outras datas do funil (texto AAAA-MM-DD).
ALTER TABLE imoveis
  ADD COLUMN IF NOT EXISTS criterio_equity      BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS criterio_obra        BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS criterio_pressao     BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS pre_estudo_data      TEXT,
  ADD COLUMN IF NOT EXISTS pre_estudo_resultado TEXT,
  ADD COLUMN IF NOT EXISTS mao                  REAL,
  ADD COLUMN IF NOT EXISTS data_reserva         TEXT,
  ADD COLUMN IF NOT EXISTS valor_reserva        REAL,
  ADD COLUMN IF NOT EXISTS parceiro_referencia_id TEXT;
