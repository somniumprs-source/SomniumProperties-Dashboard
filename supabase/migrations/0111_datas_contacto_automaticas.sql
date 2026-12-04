-- Datas da ficha do investidor calculadas automaticamente:
--  data_primeiro_contacto = 1ª chamada/reunião com sucesso (investidor_interacoes, resultado 'Feito')
--  data_ultimo_contacto   = última chamada/reunião com sucesso
--  data_proxima_acao      = próximo contacto agendado (tarefa Cold Call/Discovery Call/Follow-up por concluir)
-- Sem chamadas com sucesso, mantém-se o 1º/último contacto existente.
-- Mudança numa tarefa sem agendamento futuro => próximo contacto fica vazio.
-- O retroactivo não limpa o próximo contacto (preserva prazos de Follow Up existentes).
CREATE OR REPLACE FUNCTION recalc_datas_contacto_investidor(p_id TEXT, p_limpar_proximo BOOLEAN DEFAULT false) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_pri TEXT; v_ult TEXT; v_prox TEXT;
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  SELECT min(left(data_hora, 10)), max(left(data_hora, 10)) INTO v_pri, v_ult
  FROM investidor_interacoes
  WHERE investidor_id = p_id AND resultado = 'Feito' AND canal IN ('Chamada', 'Reunião')
    AND data_hora ~ '^\d{4}-\d{2}-\d{2}';

  SELECT min(d)::text INTO v_prox FROM (
    SELECT COALESCE(NULLIF(substr(t.inicio::text, 1, 10), '')::date, NULLIF(substr(t.data_limite::text, 1, 10), '')::date) d
    FROM tarefas t
    WHERE t.origem_tipo = 'investidor' AND t.origem_id = p_id
      AND t.categoria ~* '^(cold call|discovery call|follow-up)'
      AND COALESCE(t.status, '') NOT IN ('Concluída', 'Concluida')
      AND COALESCE(t.arquivada, false) = false
  ) x WHERE d >= CURRENT_DATE;

  UPDATE investidores SET
    data_primeiro_contacto = COALESCE(v_pri, data_primeiro_contacto),
    data_ultimo_contacto   = COALESCE(v_ult, data_ultimo_contacto),
    data_proxima_acao      = CASE WHEN p_limpar_proximo THEN v_prox ELSE COALESCE(v_prox, data_proxima_acao) END
  WHERE id = p_id
    AND (data_primeiro_contacto IS DISTINCT FROM COALESCE(v_pri, data_primeiro_contacto)
      OR data_ultimo_contacto IS DISTINCT FROM COALESCE(v_ult, data_ultimo_contacto)
      OR data_proxima_acao IS DISTINCT FROM CASE WHEN p_limpar_proximo THEN v_prox ELSE COALESCE(v_prox, data_proxima_acao) END);
END $$;

CREATE OR REPLACE FUNCTION trg_recalc_datas_interacao() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM recalc_datas_contacto_investidor(OLD.investidor_id); END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.investidor_id IS DISTINCT FROM OLD.investidor_id) THEN
    PERFORM recalc_datas_contacto_investidor(NEW.investidor_id);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS recalc_datas_interacao ON investidor_interacoes;
CREATE TRIGGER recalc_datas_interacao AFTER INSERT OR UPDATE OR DELETE ON investidor_interacoes
  FOR EACH ROW EXECUTE FUNCTION trg_recalc_datas_interacao();

CREATE OR REPLACE FUNCTION trg_recalc_datas_tarefa() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.origem_tipo = 'investidor' THEN PERFORM recalc_datas_contacto_investidor(OLD.origem_id, true); END IF;
  IF TG_OP <> 'DELETE' AND NEW.origem_tipo = 'investidor'
     AND (TG_OP = 'INSERT' OR NEW.origem_id IS DISTINCT FROM OLD.origem_id OR OLD.origem_tipo IS DISTINCT FROM 'investidor') THEN
    PERFORM recalc_datas_contacto_investidor(NEW.origem_id, true);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS recalc_datas_tarefa ON tarefas;
CREATE TRIGGER recalc_datas_tarefa AFTER INSERT OR UPDATE OR DELETE ON tarefas
  FOR EACH ROW EXECUTE FUNCTION trg_recalc_datas_tarefa();

-- Retroactivo.
SELECT recalc_datas_contacto_investidor(id) FROM investidores;
