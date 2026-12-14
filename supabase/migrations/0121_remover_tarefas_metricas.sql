-- 14/12/2026: a tarefa "Pesquisa de Investidores" fica só como tarefa (Agenda é
-- só agenda). As métricas da landing page passaram para o Dashboard (Comercial >
-- Investidores), calculadas a partir dos investidores. A coluna criada na 0117
-- deixa de ser usada (0 linhas com dados à data da remoção).
ALTER TABLE tarefas DROP COLUMN IF EXISTS metricas;
