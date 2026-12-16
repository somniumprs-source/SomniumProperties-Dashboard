-- SOP-2.3 v1.7 (PRC-2), decisão de 16/12/2026: quando um imóvel passa ao estado
-- "Criar Proposta ao Proprietário" há negócio para apresentar aos investidores.
-- Cria na Agenda, para os dois sócios, a tarefa "Chamadas de Oportunidade — <imóvel>"
-- (30 min, na meia hora seguinte; depois das 17h ou ao fim de semana passa para
-- as 9h30 do dia útil seguinte). Excepção à geração automática desligada na
-- Agenda, como a pesquisa e o agendamento semanais. Não usa a categoria
-- "Chamada de Oportunidade a Investidores" para não contar como chamada nas métricas.

CREATE OR REPLACE FUNCTION criar_aviso_chamadas_oportunidade() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  agora  timestamp := now() AT TIME ZONE 'Europe/Lisbon';
  ini    timestamp;
  ini_s  text;
  fim_s  text;
BEGIN
  IF NEW.estado IS DISTINCT FROM 'Criar Proposta ao Proprietário'
     OR OLD.estado IS NOT DISTINCT FROM NEW.estado THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM tarefas WHERE origem_tipo = 'imovel' AND origem_id = NEW.id::text
               AND origem_campo = 'aviso_chamadas_oportunidade'
               AND COALESCE(status,'') NOT IN ('Concluída','Concluida','Cancelada')) THEN
    RETURN NEW;
  END IF;
  ini := date_trunc('hour', agora) + CASE WHEN extract(minute FROM agora) < 30 THEN interval '30 min' ELSE interval '60 min' END;
  IF ini::time > time '17:00' OR ini::time < time '09:30' OR extract(isodow FROM ini) > 5 THEN
    ini := (CASE WHEN ini::time < time '09:30' THEN ini::date ELSE ini::date + 1 END) + time '09:30';
    WHILE extract(isodow FROM ini) > 5 LOOP ini := ini + interval '1 day'; END LOOP;
  END IF;
  ini_s := to_char((ini AT TIME ZONE 'Europe/Lisbon') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
  fim_s := to_char(((ini + interval '30 min') AT TIME ZONE 'Europe/Lisbon') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"');
  INSERT INTO tarefas (id, tarefa, status, categoria, prioridade, inicio, fim, data_limite, funcionario, tempo_horas,
                       origem_tipo, origem_id, origem_campo, created_at, updated_at)
  VALUES (gen_random_uuid()::text, 'Chamadas de Oportunidade — ' || COALESCE(NEW.nome, 'imóvel') || ' (SOP-2.3)',
          'A fazer', 'Prospeção de Investidores', 'alta', ini_s, fim_s, ini::date::text,
          'João Abreu, Alexandre Mendes', 0.5, 'imovel', NEW.id::text, 'aviso_chamadas_oportunidade',
          now()::text, now()::text);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_aviso_chamadas_oportunidade ON imoveis;
CREATE TRIGGER trg_aviso_chamadas_oportunidade
  AFTER UPDATE OF estado ON imoveis
  FOR EACH ROW EXECUTE FUNCTION criar_aviso_chamadas_oportunidade();
