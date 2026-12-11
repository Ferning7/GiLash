-- 015: região pública ("Itaipu · Barreiro").
--
-- O endereço exato sai de GET /api/config (aberto a qualquer um) e passa
-- a ser servido só para quem está logada, em /api/agendamentos/contato.
-- A tela de login mostra apenas a região.
ALTER TABLE agenda_config
  ADD COLUMN IF NOT EXISTS regiao text
  CHECK (regiao IS NULL OR char_length(regiao) <= 80);

UPDATE agenda_config SET regiao = 'Itaipu · Barreiro' WHERE id = 1 AND regiao IS NULL;
