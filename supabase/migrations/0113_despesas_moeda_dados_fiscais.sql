-- Despesas em moeda estrangeira + dados fiscais lidos da fatura.
-- custo_mensal / custo_anual continuam em EUR (os totais do CRM somam isto).
-- Quando moeda <> 'EUR': valor_moeda é o valor na moeda da fatura e
-- custo_mensal = valor_moeda × cambio (câmbio BCE do dia cambio_data).
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS moeda TEXT NOT NULL DEFAULT 'EUR';
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS valor_moeda NUMERIC;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS cambio NUMERIC;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS cambio_data DATE;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS numero_fatura TEXT;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS fornecedor_nif TEXT;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS valor_sem_iva NUMERIC;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS valor_iva NUMERIC;
-- Despesa criada a partir de uma fatura e ainda à espera da leitura.
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS por_rever BOOLEAN NOT NULL DEFAULT FALSE;
