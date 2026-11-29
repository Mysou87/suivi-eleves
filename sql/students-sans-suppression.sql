-- Table `students` : interdire la SUPPRESSION avec la clé publique (anon).
-- À exécuter dans l'éditeur SQL de Supabase. Relançable sans risque.
--
-- Pourquoi : `students` est partagée avec l'app Leitner, dont l'admin (en
-- ligne, clé anon) ajoute, modifie et désactive des élèves — mais ne supprime
-- JAMAIS (un élève parti est désactivé). Or supprimer un élève efface en
-- cascade tout son historique de suivi et de Leitner. On retire donc ce seul
-- droit ; lecture, ajout et modification restent ouverts pour Leitner.
--
-- Supprimer reste possible avec la clé `service_role` (js/config.local.js),
-- qui ignore ces règles.

-- 1. Effacer toutes les règles existantes sur students (noms inconnus).
do $$
declare p record;
begin
  for p in select policyname from pg_policies
           where schemaname = 'public' and tablename = 'students'
  loop
    execute format('drop policy %I on public.students', p.policyname);
  end loop;
end $$;

-- 2. Recréer lecture, ajout, modification — pas de suppression.
alter table public.students enable row level security;

create policy students_read   on public.students for select to anon, authenticated using (true);
create policy students_insert on public.students for insert to anon, authenticated with check (true);
create policy students_update on public.students for update to anon, authenticated using (true) with check (true);

-- 3. Ceinture et bretelles : même sans règle, retirer le droit lui-même.
revoke delete on public.students from anon, authenticated;
