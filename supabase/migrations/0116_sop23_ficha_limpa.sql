-- SOP 23 v3.1: ficha do investidor limpa (decisão de 11/12/2026).
--
-- 1. Arquivo dos campos que deixam de ser usados (e do scorecard v2.1).
--    As colunas continuam na tabela por compatibilidade, mas saem da ficha.
-- 2. Campos novos do Anexo B: perfil (ativo/passivo), sinais coerentes,
--    intervalo de montante, expectativa, próximo passo (hora, motivo, ângulo),
--    permissão de gravação, frases do investidor e critérios de compra.
-- 3. Compatibilidade: perfil e intervalo alimentam tipo_principal e
--    capital_min/capital_max (matching e KPIs antigos continuam a funcionar).
-- 4. C4: aplica as sugestões da repontuação v3.1 (IA) ao scorecard.

-- 1. Arquivo
CREATE TABLE IF NOT EXISTS investidores_arquivo (
  investidor_id TEXT PRIMARY KEY,
  campos JSONB NOT NULL,
  arquivado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO investidores_arquivo (investidor_id, campos)
SELECT id, jsonb_strip_nulls(jsonb_build_object(
  'capital_min', capital_min, 'capital_max', capital_max, 'ticket_por_operacao', ticket_por_operacao,
  'roi_pretendido', roi_pretendido, 'roi_minimo_aceitavel', roi_minimo_aceitavel,
  'roi_anualizado_pretendido', roi_anualizado_pretendido, 'roi_anualizado_investidor', roi_anualizado_investidor,
  'roi_investidor', roi_investidor, 'tipo_investidor', tipo_investidor, 'tipo_principal', tipo_principal,
  'estrategia', estrategia, 'data_follow_up', data_follow_up, 'proxima_acao', proxima_acao,
  'data_entrevista_estrategica', data_entrevista_estrategica, 'data_reuniao', data_reuniao,
  'grau_interferencia', grau_interferencia, 'tolerancia_imprevistos', tolerancia_imprevistos,
  'tolerancia_imprevistos_nota', tolerancia_imprevistos_nota, 'pontuacao', pontuacao,
  'scorecard_v21', CASE WHEN scorecard_discovery->>'versao' IS DISTINCT FROM '3.1' THEN scorecard_discovery END,
  'classificacao_v21', classificacao, 'pontuacao_discovery_v21', pontuacao_discovery))
FROM investidores
ON CONFLICT (investidor_id) DO NOTHING;

-- 2. Campos novos
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS perfil TEXT CHECK (perfil IN ('ativo', 'passivo'));
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS sinais_coerentes BOOLEAN;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS intervalo_montante TEXT CHECK (intervalo_montante IN ('ate_25', '25_50', '50_200', '200_300', 'mais_300'));
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS expectativa TEXT;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS proximo_passo_hora TEXT;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS follow_up_motivo TEXT;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS proximo_angulo TEXT;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS permissao_gravacao BOOLEAN;
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS frases_investidor TEXT;
-- criterios_compra (só investidor ativo, SOP-2.2 Ramo B): tipologia, zona,
-- teto_compra_obra, custo_obra_m2 (valor médio de obra por m² do próprio
-- investidor, usado no cálculo de rentabilidade), margem_minima, prazo_decisao.
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS criterios_compra JSONB;

-- Preenchimento a partir dos campos antigos
UPDATE investidores SET perfil = CASE
    WHEN tipo_principal ILIKE '%Ativo%' AND tipo_principal NOT ILIKE '%Passivo%' THEN 'ativo'
    WHEN tipo_principal ILIKE '%Passivo%' AND tipo_principal NOT ILIKE '%Ativo%' THEN 'passivo' END
 WHERE perfil IS NULL;
UPDATE investidores SET intervalo_montante = CASE
    WHEN capital_max <= 25000 THEN 'ate_25' WHEN capital_max <= 50000 THEN '25_50'
    WHEN capital_max <= 200000 THEN '50_200' WHEN capital_max <= 300000 THEN '200_300' ELSE 'mais_300' END
 WHERE intervalo_montante IS NULL AND capital_max > 0;
UPDATE investidores SET expectativa = NULLIF(concat_ws('; ',
    NULLIF(btrim(roi_pretendido), ''),
    CASE WHEN NULLIF(btrim(roi_minimo_aceitavel), '') IS NOT NULL THEN 'mínimo ' || btrim(roi_minimo_aceitavel) END,
    CASE WHEN NULLIF(btrim(roi_anualizado_pretendido), '') IS NOT NULL THEN 'anualizado ' || btrim(roi_anualizado_pretendido) END), '')
 WHERE expectativa IS NULL;
UPDATE investidores SET proximo_angulo = btrim(proxima_acao)
 WHERE proximo_angulo IS NULL AND NULLIF(btrim(proxima_acao), '') IS NOT NULL;
UPDATE investidores SET data_proxima_acao = data_follow_up
 WHERE NULLIF(data_proxima_acao, '') IS NULL AND NULLIF(data_follow_up, '') IS NOT NULL;

-- 3. Compatibilidade com o código antigo
CREATE OR REPLACE FUNCTION investidores_sync_perfil_intervalo() RETURNS trigger AS $$
BEGIN
  IF NEW.perfil IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.perfil IS DISTINCT FROM OLD.perfil) THEN
    NEW.tipo_principal := CASE NEW.perfil WHEN 'ativo' THEN '["Ativo"]' ELSE '["Passivo"]' END;
  END IF;
  IF NEW.intervalo_montante IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.intervalo_montante IS DISTINCT FROM OLD.intervalo_montante) THEN
    NEW.capital_min := CASE NEW.intervalo_montante WHEN 'ate_25' THEN 0 WHEN '25_50' THEN 25000 WHEN '50_200' THEN 50000 WHEN '200_300' THEN 200000 ELSE 300000 END;
    NEW.capital_max := CASE NEW.intervalo_montante WHEN 'ate_25' THEN 25000 WHEN '25_50' THEN 50000 WHEN '50_200' THEN 200000 ELSE 300000 END;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_investidores_sync_perfil_intervalo ON investidores;
CREATE TRIGGER trg_investidores_sync_perfil_intervalo BEFORE INSERT OR UPDATE ON investidores
  FOR EACH ROW EXECUTE FUNCTION investidores_sync_perfil_intervalo();

-- 4. C4: sugestões da repontuação v3.1 passam a scorecard (a mais recente por critério).
--    Sem prova, o critério fica em branco. Expectativa vale 1 enquanto não houver gama interna.
--    Capital e decisor têm o mesmo sentido na v2.1: aproveitam-se quando a IA não os trouxe.
--    Com os 6 critérios, a classe é recalculada; sem eles, a classe atual mantém-se.
WITH sug AS (
  SELECT DISTINCT ON (investidor_id, campo) id, investidor_id, split_part(campo, '.', 2) AS k,
         (valor->>'nota')::int AS nota, evidencia, minuto, origem_id, origem_data
    FROM investidor_campos_ia
   WHERE motivo = 'repontuacao_v3.1' AND estado = 'pendente'
   ORDER BY investidor_id, campo, origem_data DESC NULLS LAST, created_at DESC
), novo AS (
  SELECT s.investidor_id, jsonb_object_agg(s.k, jsonb_build_object('nota', s.nota, 'origem', 'ia', 'data', s.origem_data,
           'evidencia', s.evidencia, 'minuto', s.minuto, 'fonte', 'Repontuação v3.1', 'fonte_tipo', 'gravacao', 'fonte_id', s.origem_id)) AS sc
    FROM sug s GROUP BY s.investidor_id
), comp AS (
  SELECT i.id, i.classificacao AS antes, i.pontuacao_discovery AS pont_antes,
         n.sc
         || CASE WHEN n.sc ? 'expectativa' THEN '{}'::jsonb ELSE jsonb_build_object('expectativa', jsonb_build_object('nota', 1, 'origem', 'regra', 'evidencia', 'Gama interna por definir')) END
         || CASE WHEN NOT n.sc ? 'capital' AND i.scorecard_discovery ? 'capital' THEN jsonb_build_object('capital', i.scorecard_discovery->'capital') ELSE '{}'::jsonb END
         || CASE WHEN NOT n.sc ? 'decisor' AND i.scorecard_discovery ? 'decisor' THEN jsonb_build_object('decisor', i.scorecard_discovery->'decisor') ELSE '{}'::jsonb END
         || jsonb_build_object('versao', '3.1', 'origem', 'ia', 'preenchido_por', 'IA (repontuação v3.1)', 'preenchido_em', NOW()::text) AS sc
    FROM investidores i JOIN novo n ON n.investidor_id = i.id
   WHERE i.scorecard_discovery->>'versao' IS DISTINCT FROM '3.1'
), calc AS (
  SELECT c.*,
         (SELECT count(*) FROM unnest(ARRAY['capital','objetivo_urgencia','perfil','expectativa','decisor','compromisso']) k WHERE c.sc->k ? 'nota') AS n_crit,
         (SELECT sum((c.sc->k->>'nota')::int) FROM unnest(ARRAY['capital','objetivo_urgencia','perfil','expectativa','decisor','compromisso']) k) AS total
    FROM comp c
), fim AS (
  SELECT calc.*, CASE WHEN n_crit = 6 THEN CASE WHEN total >= 11 THEN 'A' WHEN total >= 9 THEN 'B' WHEN total >= 7 THEN 'C' ELSE 'D' END END AS classe
    FROM calc
), upd AS (
  UPDATE investidores i SET scorecard_discovery = f.sc,
         pontuacao_discovery = CASE WHEN f.n_crit = 6 THEN f.total::smallint END,
         classificacao = COALESCE(f.classe, i.classificacao),
         classificacao_origem = CASE WHEN f.classe IS NOT NULL THEN 'discovery' ELSE i.classificacao_origem END,
         classificacao_definida_em = CASE WHEN f.classe IS NOT NULL THEN NOW() ELSE i.classificacao_definida_em END,
         updated_at = NOW()::text
    FROM fim f WHERE f.id = i.id
  RETURNING i.id
), hist AS (
  INSERT INTO classificacao_historico (id, investidor_id, classificacao_anterior, classificacao_nova, pontuacao_anterior, pontuacao_nova, motivo, tipo, autor, created_at)
  SELECT gen_random_uuid()::text, f.id, f.antes, f.classe, f.pont_antes, f.total, 'Repontuação com o scorecard do SOP 23 v3.1 (gravações)', 'repontuacao_v31', 'IA', NOW()::text
    FROM fim f WHERE f.classe IS NOT NULL
  RETURNING 1
)
UPDATE investidor_campos_ia SET estado = 'aplicado', decidido_por = 'migração 0116', decidido_em = NOW()::text
 WHERE motivo = 'repontuacao_v3.1' AND estado = 'pendente' AND investidor_id IN (SELECT id FROM upd);
