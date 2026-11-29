-- Page de consultation en ligne pour les collègues (`apercu.html`) — à
-- exécuter dans l'éditeur SQL de Supabase. Relançable sans risque.
--
-- Un collègue entre avec SON mot de passe ; la base répond par son code de
-- professeur (ex. « NIC »), et la page n'affiche que les cours dont la colonne
-- `teacher` porte ce code. Le mot de passe de la page « Périodes »
-- (`period_password`) ouvre les cours de Laureline (« LVO ») ; l'admin locale,
-- elle, montre toujours tous les cours.
--
-- Consultation seulement : cette fonction n'écrit rien.
-- Les mots de passe sont hachés dans `suivi_private` (illisible de l'extérieur,
-- voir sql/periode.sql) et ne doivent JAMAIS être écrits dans ce fichier : le
-- dépôt est public.

-- ------------------------------------------------- cours de chaque professeur

-- Les cours de maths sont ceux de Nico. Un cours qui apparait pour la première
-- fois à l'import reçoit « LVO » par défaut : penser à relancer cette ligne
-- (ou l'adapter) si un nouveau cours de maths est ajouté au classeur.
update suivi_courses set teacher = 'NIC' where sheet_name ilike '%math%';

-- -------------------------------------------------------------- connexion

create or replace function suivi_viewer_login(p_password text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  rec record;
begin
  for rec in
    select key, value from suivi_private
    where key like 'viewer:%' or key = 'period_password'
  loop
    if crypt(coalesce(p_password, ''), rec.value) = rec.value then
      if rec.key = 'period_password' then
        return 'LVO';                       -- la professeure : ses cours (l'admin locale montre tout)
      end if;
      return substring(rec.key from 8);     -- 'viewer:NIC' → 'NIC'
    end if;
  end loop;

  perform pg_sleep(1);  -- freine les essais au hasard
  raise exception 'Mot de passe incorrect.';
end;
$$;

revoke all on function suivi_viewer_login(text) from public;
grant execute on function suivi_viewer_login(text) to anon;

-- ------------------------------------------- régler le mot de passe de Nico
--
-- À exécuter UNE fois, séparément, en remplaçant le texte entre guillemets.
-- Ne jamais l'enregistrer dans ce fichier.
--
--   insert into suivi_private (key, value)
--   values ('viewer:NIC', extensions.crypt('MOT DE PASSE DE NICO', extensions.gen_salt('bf')))
--   on conflict (key) do update set value = excluded.value;
