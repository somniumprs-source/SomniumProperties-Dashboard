-- 14/12/2026: métricas de actividade do SOP 23 e limpeza de automações.
--
-- 1. metas_comerciais: objectivos semanais definidos na app (Dashboard >
--    Comercial > Investidores). Sem valor = "a definir".
-- 2. Crons removidos: follow-up automático e reclassificação semanal (sem
--    efeito), Auto-Inactivo (Follow Up só passa a Descartado à mão) e a
--    sincronização do Fireflies. Fica o descarte da landing aos 14 dias.
-- 3. Preparação de calls: semanal, à segunda às 05:00 Lisboa (o pg_cron chama
--    às 04h e 05h UTC por causa da hora de verão; a função filtra a hora).
-- 4. Categorias de tarefas duplicadas unificadas.
-- 5. Fila IA: apagadas as preparações com erro (antigas); extracções e
--    reuniões de investidores pausadas, adiadas ou com erro voltam à fila
--    (o worker só as corre das 01h às 07h).

CREATE TABLE IF NOT EXISTS metas_comerciais (
  chave TEXT PRIMARY KEY,
  valor NUMERIC,
  atualizado_por TEXT,
  atualizado_em TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.metas_comerciais ENABLE ROW LEVEL SECURITY;

SELECT cron.unschedule(jobname) FROM cron.job
 WHERE jobname IN ('cron-followup', 'cron-reclassificacao', 'cron-auto-inactivo', 'cron-sync-fireflies');

SELECT cron.alter_job(jobid, schedule => '0 4,5 * * 1') FROM cron.job WHERE jobname = 'cron-preparacao-calls';

UPDATE tarefas SET categoria = 'Follow-up de Investidores', updated_at = NOW()::TEXT WHERE categoria = 'Follow Up Investidores';
UPDATE tarefas SET categoria = 'Reunião com Investidores', updated_at = NOW()::TEXT WHERE categoria = 'Reunião Investidores';

DELETE FROM ia_fila WHERE tipo = 'preparacao_call' AND estado = 'erro';
UPDATE ia_fila SET estado = 'aguarda', erro = NULL, updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 WHERE tipo IN ('extracao_investidor', 'reuniao_investidor') AND estado IN ('pausado', 'adiado', 'erro');
