-- IMT de afetação mista: % do VPT do prédio afeto a serviços/comércio.
-- Essa parte paga 6,5% (outros prédios urbanos); o resto segue a tabela de habitação.
ALTER TABLE analises ADD COLUMN IF NOT EXISTS perc_servicos REAL DEFAULT 0;
