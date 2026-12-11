-- SOP-2.1 (PRC-2): sessão semanal "Pesquisa de Investidores" (decisão de 11/12/2026).
--
-- 1. tarefas.metricas (JSONB): números registados na própria tarefa. Para esta
--    rotina: links_skool, links_whatsapp, segundas_mensagens.
-- 2. Rotina semanal: todos os sábados, 22h-23h (Europe/Lisbon), para os dois
--    sócios. Única excepção à geração automática desligada na Agenda (além do
--    relatório WhatsApp). O push para o Google Calendar é o do cron-sync-calendar.

ALTER TABLE tarefas ADD COLUMN IF NOT EXISTS metricas JSONB;

CREATE OR REPLACE FUNCTION criar_tarefa_pesquisa_investidores() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  hoje   date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  sabado date := hoje + ((6 - EXTRACT(DOW FROM hoje)::int + 7) % 7);
  ini    timestamptz := (sabado + time '22:00') AT TIME ZONE 'Europe/Lisbon';
  ini_s  text := to_char(ini AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
  fim_s  text := to_char((ini + interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
BEGIN
  IF EXISTS (SELECT 1 FROM tarefas WHERE origem_campo = 'pesquisa_investidores' AND inicio = ini_s) THEN
    RETURN;
  END IF;
  INSERT INTO tarefas (id, tarefa, status, categoria, inicio, fim, funcionario, tempo_horas,
                       origem_tipo, origem_campo, created_at, updated_at)
  VALUES (gen_random_uuid()::text, 'Pesquisa de Investidores', 'A fazer', 'Prospeção de Investidores',
          ini_s, fim_s, 'João Abreu, Alexandre Mendes', 1,
          'rotina', 'pesquisa_investidores', now()::text, now()::text);
END $$;

-- Cria já a do próximo sábado; depois, todas as segundas às 06:00 UTC.
SELECT criar_tarefa_pesquisa_investidores();
SELECT cron.unschedule('tarefa-pesquisa-investidores') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tarefa-pesquisa-investidores');
SELECT cron.schedule('tarefa-pesquisa-investidores', '0 6 * * 1', 'SELECT criar_tarefa_pesquisa_investidores()');
