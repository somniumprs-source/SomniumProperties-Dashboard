-- Pipeline de investidores simplificado (04/12/2026, SOP 23 v3.0): 4 estados.
--   Por contactar -> Follow Up (1, 3 ou 6 meses) | Parceria | Descartado
-- A Discovery Call e o 1.o contacto; a Close Call acontece na oportunidade.
-- Parceria = aceitou receber oportunidades. Quem ja tem classe ja teve call.
-- O prazo do Follow Up gera data_proxima_acao, que o motor da agenda ja
-- transforma na tarefa "Follow-up de Investidores".
ALTER TABLE investidores ADD COLUMN IF NOT EXISTS follow_up_meses INTEGER;

UPDATE investidores SET status = 'Parceria'
  WHERE status IN ('Investidor em parceria','Em Parceria','Investidor Ativo','Investidor Activo',
                   'Investidor Qualificado em Carteira','Negociação de Deal');
UPDATE investidores SET status = 'Follow Up'
  WHERE classificacao IS NOT NULL AND status IN ('Pendente de Aprovação','Potencial Investidor','Potencial',
                   'Marcar call','Marcar Call','Discovery call marcada','Call marcada','Call Marcada');
UPDATE investidores SET status = 'Por contactar'
  WHERE status IN ('Pendente de Aprovação','Potencial Investidor','Potencial','Marcar call','Marcar Call',
                   'Discovery call marcada','Call marcada','Call Marcada') OR status IS NULL OR status = '';
UPDATE investidores SET status = 'Follow Up'
  WHERE status IN ('Investidor classificado','Classificado','Investidor em espera','Acesso a Off-Market','Follow UP');
UPDATE investidores SET status = 'Descartado'
  WHERE status IN ('Não qualificado','Inactivo');

-- Prazo por defeito pela classe SOP 23 (A 1M, B 3M, C/D 6M; sem classe 3M).
UPDATE investidores SET follow_up_meses = CASE classificacao WHEN 'A' THEN 1 WHEN 'B' THEN 3 WHEN 'C' THEN 6 WHEN 'D' THEN 6 ELSE 3 END
  WHERE status = 'Follow Up' AND follow_up_meses IS NULL;
-- Proximo contacto: mantem o que ja estava marcado no futuro; senao hoje + prazo.
UPDATE investidores SET data_proxima_acao = to_char(CURRENT_DATE + make_interval(months => follow_up_meses), 'YYYY-MM-DD')
  WHERE status = 'Follow Up' AND (data_proxima_acao IS NULL OR data_proxima_acao = ''
        OR substr(data_proxima_acao,1,10) < to_char(CURRENT_DATE,'YYYY-MM-DD'));

ALTER TABLE investidores ALTER COLUMN status SET DEFAULT 'Por contactar';
