-- Fotos de obra passam a ter espelho no Google Drive (pasta Fotos/05 Fotos do imóvel).
ALTER TABLE projeto_fotos ADD COLUMN IF NOT EXISTS drive_file_id TEXT;
