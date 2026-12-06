-- Fase 1: meses a que a despesa respeita (JSON ["2026-09","2026-10"]).
-- O valor reparte-se em partes iguais por esses meses; vazio = mês da data.
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS meses_referencia TEXT;

-- Fase 2: lançamentos ligados ao modelo de subscrição (despesa Mensalmente/Anual).
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS subscricao_id TEXT;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS subscricao_ativa BOOLEAN DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS despesas_subscricao_id_idx ON despesas (subscricao_id);

-- Lançamentos automáticos antigos: id "auto-<modelo>-AAAA-MM".
UPDATE despesas
   SET subscricao_id = substring(id from '^auto-(.+)-\d{4}-\d{2}$'),
       meses_referencia = '["' || substring(id from '(\d{4}-\d{2})$') || '"]'
 WHERE id LIKE 'auto-%' AND subscricao_id IS NULL;

-- Fase 3: entradas de capital dos sócios (financiamento, fora do P&L).
CREATE TABLE IF NOT EXISTS entradas_capital (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  socio       TEXT NOT NULL,
  data        TEXT NOT NULL,
  valor       NUMERIC NOT NULL CHECK (valor > 0),
  tipo        TEXT NOT NULL DEFAULT 'Suprimento',
  notas       TEXT,
  documentos  TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE entradas_capital ENABLE ROW LEVEL SECURITY;
