-- Estado "Enviada mensagem landing page" (13/12/2026, SOP-2.1 opção A).
-- Criado pela Ficha Rápida em lote de CRM > Investidores. Quem preenche a
-- landing page passa para "Por contactar" (webhook-landing-lead). Quem não
-- preenche em 14 dias (1.º envio + 2.ª mensagem na sessão seguinte + 1 semana)
-- passa sozinho para "Descartado".

ALTER TABLE investidores ADD COLUMN IF NOT EXISTS landing_enviada_em DATE;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS landing_onde TEXT;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS landing_perfil TEXT;

CREATE OR REPLACE FUNCTION descartar_landing_sem_resposta() RETURNS void
LANGUAGE sql AS $$
  UPDATE investidores
     SET status = 'Descartado',
         motivo_inatividade = 'Não preencheu a landing page em 14 dias (SOP-2.1)',
         updated_at = now()::text
   WHERE status = 'Enviada mensagem landing page'
     AND landing_enviada_em IS NOT NULL
     AND landing_enviada_em <= (now() AT TIME ZONE 'Europe/Lisbon')::date - 14;
$$;

SELECT cron.unschedule('descartar-landing-sem-resposta') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'descartar-landing-sem-resposta');
SELECT cron.schedule('descartar-landing-sem-resposta', '0 5 * * *', 'SELECT descartar_landing_sem_resposta()');
