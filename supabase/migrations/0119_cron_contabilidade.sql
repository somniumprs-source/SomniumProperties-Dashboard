-- Alertas diarios do fecho contabilistico (prazo dia 5). Corre de hora a hora;
-- a funcao so actua entre as 08h e as 11h de Lisboa e envia no maximo um email por dia.
-- Reutiliza o comando do cron-followup (mesmo URL base e chave interna).
SELECT cron.unschedule('cron-contabilidade') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'cron-contabilidade');
SELECT cron.schedule('cron-contabilidade', '5 * * * *', replace(command, '/cron-followup', '/cron-contabilidade'))
FROM cron.job WHERE jobname = 'cron-followup';
