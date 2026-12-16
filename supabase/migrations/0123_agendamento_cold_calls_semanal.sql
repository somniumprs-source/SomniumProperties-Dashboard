-- SOP-2.2 (PRC-2), Dia 1: "Agendamento de Cold Calls" (decisão de 16/12/2026).
-- Rotina semanal: todos os sábados, 23h-00h (Europe/Lisbon), para os dois sócios.
-- Mesmo mecanismo da pesquisa semanal (0117). O push para o Google Calendar é o do cron-sync-calendar.

CREATE OR REPLACE FUNCTION criar_tarefa_agendamento_cold_calls() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  hoje   date := (now() AT TIME ZONE 'Europe/Lisbon')::date;
  sabado date := hoje + ((6 - EXTRACT(DOW FROM hoje)::int + 7) % 7);
  ini    timestamptz := (sabado + time '23:00') AT TIME ZONE 'Europe/Lisbon';
  ini_s  text := to_char(ini AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
  fim_s  text := to_char((ini + interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
BEGIN
  IF EXISTS (SELECT 1 FROM tarefas WHERE origem_campo = 'agendamento_cold_calls' AND inicio = ini_s) THEN
    RETURN;
  END IF;
  INSERT INTO tarefas (id, tarefa, status, categoria, inicio, fim, funcionario, tempo_horas,
                       origem_tipo, origem_campo, created_at, updated_at)
  VALUES (gen_random_uuid()::text, 'Agendamento de Cold Calls', 'A fazer', 'Prospeção de Investidores',
          ini_s, fim_s, 'João Abreu, Alexandre Mendes', 1,
          'rotina', 'agendamento_cold_calls', now()::text, now()::text);
END $$;

-- Cria já a do próximo sábado; depois, todas as segundas às 06:00 UTC.
SELECT criar_tarefa_agendamento_cold_calls();
SELECT cron.unschedule('tarefa-agendamento-cold-calls') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tarefa-agendamento-cold-calls');
SELECT cron.schedule('tarefa-agendamento-cold-calls', '0 6 * * 1', 'SELECT criar_tarefa_agendamento_cold_calls()');
