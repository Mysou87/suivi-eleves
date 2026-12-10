-- Résultats des bilans (Bilan 1, Bilan 2) par élève et par cours.
-- À exécuter UNE fois dans Supabase (SQL Editor), puis relancer un import.
--
-- Format : [{ "number": 1, "tot": "S", "details": [{ "label": "BX1", "value": "A" }, …] }]
--   tot = I / JS / S / AB (assez bien) / B / TB / abs (absent) / nr (non rendu) (« TI » est ramené à « I » dès la lecture
--   du classeur : il n'est jamais stocké).
-- La table garde sa politique de lecture actuelle (sql/policies.sql) : rien à
-- ajouter côté droits.

alter table suivi_counters
  add column if not exists bilans jsonb not null default '[]'::jsonb;
