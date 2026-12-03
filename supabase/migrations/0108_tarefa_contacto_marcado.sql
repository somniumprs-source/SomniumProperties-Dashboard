-- Tarefa de contacto (Cold Call / Discovery Call / Follow-up) ligada a uma pessoa
-- passa a ser o contacto marcado na ficha (origem_campo = 'proximo_contacto'),
-- se essa pessoa ainda não tiver outro pendente e a data for desta semana em diante. Atualiza também a data espelho.
CREATE OR REPLACE FUNCTION tarefa_marca_contacto() RETURNS trigger AS $$
DECLARE dia date;
BEGIN
  IF NEW.origem_campo IS NULL AND NEW.origem_id IS NOT NULL
     AND NEW.origem_tipo IN ('investidor','consultor','parceiro')
     AND NEW.categoria ~* '^(cold call|discovery call|follow-up)'
     AND COALESCE(NEW.status,'') NOT IN ('Concluída','Concluida')
     AND COALESCE(NEW.arquivada,false) = false
     AND NOT EXISTS (SELECT 1 FROM tarefas t WHERE t.origem_tipo = NEW.origem_tipo AND t.origem_id = NEW.origem_id
                     AND t.origem_campo = 'proximo_contacto' AND COALESCE(t.arquivada,false) = false AND t.id <> NEW.id)
  THEN
    dia := COALESCE(NULLIF(substr(NEW.inicio::text,1,10),'')::date, NULLIF(substr(NEW.data_limite::text,1,10),'')::date);
    -- Só contactos desta semana em diante: tarefas antigas por concluir não viram contacto em atraso.
    IF dia IS NOT NULL AND dia >= date_trunc('week', CURRENT_DATE)::date THEN
      NEW.origem_campo := 'proximo_contacto';
      IF NEW.data_limite IS NULL THEN NEW.data_limite := dia; END IF;
      IF NEW.origem_tipo = 'investidor' THEN UPDATE investidores SET data_proxima_acao = dia WHERE id = NEW.origem_id;
      ELSIF NEW.origem_tipo = 'consultor' THEN UPDATE consultores SET data_proximo_follow_up = dia WHERE id = NEW.origem_id;
      ELSE UPDATE parceiros SET data_proximo_contacto = dia WHERE id = NEW.origem_id; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tarefa_marca_contacto ON tarefas;
CREATE TRIGGER trg_tarefa_marca_contacto BEFORE INSERT OR UPDATE ON tarefas
  FOR EACH ROW EXECUTE FUNCTION tarefa_marca_contacto();

-- Corrigir as tarefas já existentes (uma a uma: a mais próxima de cada pessoa fica marcada).
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT id FROM tarefas
    WHERE origem_campo IS NULL AND origem_tipo IN ('investidor','consultor','parceiro')
      AND categoria ~* '^(cold call|discovery call|follow-up)'
      AND COALESCE(status,'') NOT IN ('Concluída','Concluida') AND COALESCE(arquivada,false) = false
    ORDER BY COALESCE(NULLIF(inicio::text,''), data_limite::text, created_at::text) ASC
  LOOP UPDATE tarefas SET updated_at = updated_at WHERE id = r.id; END LOOP;
END $$;
