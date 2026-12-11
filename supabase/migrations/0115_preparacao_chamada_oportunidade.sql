-- SOP 23 v3.1: a preparação de chamada passa a ter o tipo "Chamada de oportunidade".
-- "qualificacao" mantém-se no CHECK para as preparações antigas guardadas.
-- Rollback: repor o CHECK sem 'oportunidade' (depois de apagar as linhas desse tipo).
ALTER TABLE preparacoes_chamada DROP CONSTRAINT IF EXISTS preparacoes_chamada_tipo_chamada_check;
ALTER TABLE preparacoes_chamada ADD CONSTRAINT preparacoes_chamada_tipo_chamada_check
  CHECK (tipo_chamada IN ('qualificacao', 'discovery', 'recontacto', 'oportunidade', 'fora_sop23'));
