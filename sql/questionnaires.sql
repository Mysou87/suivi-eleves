-- Questionnaires élèves — à exécuter dans l'éditeur SQL de Supabase, APRÈS
-- sql/periode.sql et sql/apercu.sql (il réutilise leurs mots de passe).
-- Relançable sans risque.
--
-- Un professeur (Laureline ou Nico) crée un questionnaire sur la page
-- `questionnaires.html`, coche ses groupes (et éventuellement « Profs (test) »
-- pour l'essayer sur les fiches de test), puis l'ouvre. Les élèves visés le
-- voient sur leur tableau de bord, le remplissent et l'envoient UNE fois.
--
-- Élèves visés = inscrits actifs à l'un des cours cochés (la liste suit donc le
-- classeur de cotes) + les fiches listées une à une (`student_ids`).
--
-- Les réponses sont NOMINATIVES : la clé anon publiée ne peut ni lire ni écrire
-- ces deux tables (RLS sans aucune policy). Tout passe par les fonctions
-- ci-dessous :
--   - côté élève : suivi_my_surveys, suivi_survey_submit (identifiant d'élève) ;
--   - côté prof : suivi_survey_* avec le mot de passe, qui donne le code prof
--     (LVO avec le mot de passe de periode.html, NIC avec le sien). Un prof ne
--     voit et ne modifie que SES questionnaires.

-- ------------------------------------------------------------------ tables

create table if not exists suivi_surveys (
  id          bigserial primary key,
  teacher     text not null,
  title       text not null,
  source      text not null default '',        -- texte saisi par le prof
  definition  jsonb not null default '{}',     -- version analysée (js/survey.js)
  course_ids  bigint[] not null default '{}',
  status      text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- fiches visées une à une (groupe « Profs (test) »)
alter table suivi_surveys add column if not exists student_ids uuid[] not null default '{}';

create table if not exists suivi_survey_responses (
  id           bigserial primary key,
  survey_id    bigint not null references suivi_surveys(id) on delete cascade,
  student_id   uuid not null references students(id) on delete cascade,
  course_id    bigint references suivi_courses(id) on delete set null,
  answers      jsonb not null,
  submitted_at timestamptz not null default now(),
  unique (survey_id, student_id)                -- une seule réponse par élève
);

alter table suivi_surveys enable row level security;           -- aucune policy
alter table suivi_survey_responses enable row level security;  -- aucune policy
revoke all on suivi_surveys, suivi_survey_responses from anon, authenticated;

-- ------------------------------------------- mot de passe → code professeur

-- Même règle que suivi_viewer_login (sql/apercu.sql). Fonction interne : pas
-- appelable avec la clé anon.
create or replace function suivi_teacher_for(p_password text)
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
        return 'LVO';
      end if;
      return substring(rec.key from 8);
    end if;
  end loop;
  perform pg_sleep(1);
  raise exception 'Mot de passe incorrect.';
end;
$$;

revoke all on function suivi_teacher_for(text) from public, anon, authenticated;

-- --------------------------------------------- élèves visés (fonction interne)

-- Un élève par ligne, avec le cours par lequel il est visé (null pour une fiche
-- ajoutée une à une). Inscrit à plusieurs cours cochés : le premier suffit.
create or replace function suivi_survey_targets(p_survey_id bigint)
returns table (student_id uuid, course_id bigint)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (t.student_id) t.student_id, t.course_id
  from (
    select e.student_id, e.course_id
    from suivi_surveys s
    join suivi_enrollments e on e.is_active and e.course_id = any (s.course_ids)
    where s.id = p_survey_id
    union all
    select x.student_id, null::bigint
    from suivi_surveys s, unnest(s.student_ids) as x(student_id)
    where s.id = p_survey_id
  ) t
  join students st on st.id = t.student_id and coalesce(st.is_active, true)
  order by t.student_id, t.course_id nulls last;
$$;

revoke all on function suivi_survey_targets(bigint) from public, anon, authenticated;

-- ------------------------------------------------------------ côté élève

-- Questionnaires ouverts qui visent l'élève et auxquels il n'a pas encore répondu.
create or replace function suivi_my_surveys(p_student_id uuid)
returns table (id bigint, title text, definition jsonb, course_id bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
begin
  return query
  select s.id, s.title, s.definition, t.course_id
  from suivi_surveys s
  cross join lateral suivi_survey_targets(s.id) t
  where s.status = 'open'
    and t.student_id = p_student_id
    and not exists (
      select 1 from suivi_survey_responses r
      where r.survey_id = s.id and r.student_id = p_student_id)
  order by s.id;
end;
$$;

revoke all on function suivi_my_surveys(uuid) from public;
grant execute on function suivi_my_surveys(uuid) to anon;

create or replace function suivi_survey_submit(p_survey_id bigint, p_student_id uuid, p_answers jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_found  boolean;
  v_course bigint;
begin
  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Réponses illisibles.';
  end if;

  select true, t.course_id into v_found, v_course
  from suivi_surveys s
  cross join lateral suivi_survey_targets(s.id) t
  where s.id = p_survey_id and s.status = 'open' and t.student_id = p_student_id;

  if v_found is null then
    raise exception 'Ce questionnaire n''est pas (ou plus) ouvert pour toi.';
  end if;

  insert into suivi_survey_responses (survey_id, student_id, course_id, answers)
  values (p_survey_id, p_student_id, v_course, p_answers);
exception
  when unique_violation then
    raise exception 'Tu as déjà répondu à ce questionnaire.';
end;
$$;

revoke all on function suivi_survey_submit(bigint, uuid, jsonb) from public;
grant execute on function suivi_survey_submit(bigint, uuid, jsonb) to anon;

-- ------------------------------------------------------------ côté prof

-- Ancienne version (avant les fiches visées une à une).
drop function if exists suivi_survey_list(text);
drop function if exists suivi_survey_save(text, bigint, text, text, jsonb, bigint[]);

-- Liste des questionnaires du prof, avec le nombre de réponses et d'élèves visés.
create or replace function suivi_survey_list(p_password text)
returns table (
  id bigint, title text, source text, definition jsonb, course_ids bigint[], student_ids uuid[],
  status text, created_at timestamptz, updated_at timestamptz,
  responses int, targeted int)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_teacher text := suivi_teacher_for(p_password);
begin
  return query
  select s.id, s.title, s.source, s.definition, s.course_ids, s.student_ids, s.status,
         s.created_at, s.updated_at,
         (select count(*)::int from suivi_survey_responses r where r.survey_id = s.id),
         (select count(*)::int from suivi_survey_targets(s.id))
  from suivi_surveys s
  where s.teacher = v_teacher
  order by s.created_at desc;
end;
$$;

revoke all on function suivi_survey_list(text) from public;
grant execute on function suivi_survey_list(text) to anon;

-- Crée (p_id null) ou modifie un questionnaire. Le contenu ne peut plus changer
-- dès qu'un élève a répondu (les réponses ne correspondraient plus aux
-- questions) ; les élèves visés, eux, peuvent encore changer.
create or replace function suivi_survey_save(
  p_password text, p_id bigint, p_title text, p_source text, p_definition jsonb,
  p_course_ids bigint[], p_student_ids uuid[] default '{}')
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_teacher text := suivi_teacher_for(p_password);
  v_id bigint;
  v_old record;
begin
  if coalesce(trim(p_title), '') = '' then
    raise exception 'Il manque un titre.';
  end if;

  if p_id is null then
    insert into suivi_surveys (teacher, title, source, definition, course_ids, student_ids)
    values (v_teacher, p_title, coalesce(p_source, ''), coalesce(p_definition, '{}'),
            coalesce(p_course_ids, '{}'), coalesce(p_student_ids, '{}'))
    returning suivi_surveys.id into v_id;
    return v_id;
  end if;

  select * into v_old from suivi_surveys s where s.id = p_id and s.teacher = v_teacher;
  if not found then
    raise exception 'Questionnaire introuvable.';
  end if;

  if exists (select 1 from suivi_survey_responses r where r.survey_id = p_id)
     and (v_old.source <> coalesce(p_source, '') or v_old.title <> p_title) then
    raise exception 'Des élèves ont déjà répondu : les questions ne peuvent plus changer. Duplique le questionnaire pour en faire une nouvelle version.';
  end if;

  update suivi_surveys
     set title = p_title, source = coalesce(p_source, ''), definition = coalesce(p_definition, '{}'),
         course_ids = coalesce(p_course_ids, '{}'), student_ids = coalesce(p_student_ids, '{}'),
         updated_at = now()
   where suivi_surveys.id = p_id;
  return p_id;
end;
$$;

revoke all on function suivi_survey_save(text, bigint, text, text, jsonb, bigint[], uuid[]) from public;
grant execute on function suivi_survey_save(text, bigint, text, text, jsonb, bigint[], uuid[]) to anon;

create or replace function suivi_survey_set_status(p_password text, p_id bigint, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_teacher text := suivi_teacher_for(p_password);
begin
  if p_status not in ('draft', 'open', 'closed') then
    raise exception 'État inconnu : %', p_status;
  end if;
  update suivi_surveys set status = p_status, updated_at = now()
   where id = p_id and teacher = v_teacher;
  if not found then
    raise exception 'Questionnaire introuvable.';
  end if;
end;
$$;

revoke all on function suivi_survey_set_status(text, bigint, text) from public;
grant execute on function suivi_survey_set_status(text, bigint, text) to anon;

create or replace function suivi_survey_delete(p_password text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_teacher text := suivi_teacher_for(p_password);
begin
  delete from suivi_surveys where id = p_id and teacher = v_teacher;
  if not found then
    raise exception 'Questionnaire introuvable.';
  end if;
end;
$$;

revoke all on function suivi_survey_delete(text, bigint) from public;
grant execute on function suivi_survey_delete(text, bigint) to anon;

-- Tous les élèves visés : ceux qui ont répondu (avec leurs réponses) et ceux
-- qui ne l'ont pas encore fait (answers null). Un élève qui a répondu puis
-- quitté le groupe reste dans les résultats.
create or replace function suivi_survey_results(p_password text, p_id bigint)
returns table (
  student_id uuid, first_name text, last_name text, class_name text,
  course_name text, answers jsonb, submitted_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_teacher text := suivi_teacher_for(p_password);
begin
  if not exists (select 1 from suivi_surveys s where s.id = p_id and s.teacher = v_teacher) then
    raise exception 'Questionnaire introuvable.';
  end if;

  return query
  with everyone as (
    select t.student_id, t.course_id from suivi_survey_targets(p_id) t
    union
    select r.student_id, r.course_id from suivi_survey_responses r
    where r.survey_id = p_id
      and r.student_id not in (select t2.student_id from suivi_survey_targets(p_id) t2)
  )
  select st.id, st.first_name, st.last_name, st.class_name,
         coalesce(c.sheet_name, 'Profs (test)'), r.answers, r.submitted_at
  from everyone ev
  join students st on st.id = ev.student_id
  left join suivi_survey_responses r on r.survey_id = p_id and r.student_id = ev.student_id
  left join suivi_courses c on c.id = coalesce(r.course_id, ev.course_id)
  order by c.sheet_name nulls first, st.last_name, st.first_name;
end;
$$;

revoke all on function suivi_survey_results(text, bigint) from public;
grant execute on function suivi_survey_results(text, bigint) to anon;

-- Permet de corriger une erreur : efface la réponse d'un élève, qui pourra
-- alors recommencer.
create or replace function suivi_survey_reset_response(p_password text, p_id bigint, p_student_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_teacher text := suivi_teacher_for(p_password);
begin
  if not exists (select 1 from suivi_surveys s where s.id = p_id and s.teacher = v_teacher) then
    raise exception 'Questionnaire introuvable.';
  end if;
  delete from suivi_survey_responses r where r.survey_id = p_id and r.student_id = p_student_id;
end;
$$;

revoke all on function suivi_survey_reset_response(text, bigint, uuid) from public;
grant execute on function suivi_survey_reset_response(text, bigint, uuid) to anon;
