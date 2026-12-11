-- SOP 23 v3.1 (aprovado a 10/12/2026): a única versão em uso no CRM.
--
-- 1. Estado "Aguarda Oportunidade" passa a "Aguardar Oportunidades" (nome do SOP).
--    Só entra quem cumpriu o teste de compromisso; os que já lá estavam ficam
--    marcados 'por_confirmar' (ou 'nda_assinado' se a ficha já o indica).
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS teste_compromisso TEXT;
UPDATE investidores SET status = 'Aguardar Oportunidades', updated_at = NOW()::TEXT
  WHERE status = 'Aguarda Oportunidade';
UPDATE investidores
   SET teste_compromisso = CASE WHEN COALESCE(nda_assinado, 0) = 1 THEN 'nda_assinado' ELSE 'por_confirmar' END
 WHERE status = 'Aguardar Oportunidades' AND teste_compromisso IS NULL;

-- 2. A Discovery deixa de ser uma call à parte (cold call com discovery).
--    As tarefas abertas passam a Cold Call; as concluídas ficam como estão (histórico).
UPDATE tarefas SET categoria = 'Cold Call a Investidores', updated_at = NOW()::TEXT
 WHERE categoria = 'Discovery Call a Investidores'
   AND COALESCE(arquivada, false) = false
   AND COALESCE(status, '') NOT IN ('Concluída', 'Concluida', 'Cancelada');

-- 3. Repontuação leve com o scorecard da v3.1: estado da fila e resultado.
ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS repontuacao_estado TEXT;
ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS repontuacao JSONB;
