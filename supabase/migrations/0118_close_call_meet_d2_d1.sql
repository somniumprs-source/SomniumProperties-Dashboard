-- Close Call (categoria "Apresentação de Negócio a Investidores", SOP 11):
-- link Google Meet criado com o evento, email para onde foi o convite e
-- registo manual dos lembretes D-2 (enviado) e D-1 (confirmado), SOP 2.3.
ALTER TABLE tarefas
  ADD COLUMN IF NOT EXISTS meet_link TEXT,
  ADD COLUMN IF NOT EXISTS convite_email TEXT,
  ADD COLUMN IF NOT EXISTS d2_enviado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS d1_confirmado_em TIMESTAMPTZ;
