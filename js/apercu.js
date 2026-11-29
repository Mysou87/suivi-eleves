// Page « Aperçu des élèves » : consultation EN LIGNE pour les collègues.
//
// Le mot de passe est vérifié par la base (fonction `suivi_viewer_login`,
// sql/apercu.sql), qui renvoie le code du professeur : on n'affiche que ses
// cours (colonne `teacher` de suivi_courses). « * » = tous les cours.
// Rien n'est écrit : la clé anon publiée suffit pour lire.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { loadAdminOverview, loadAdvice } from './data.js';
import { DEFAULT_ADVICE } from './rules.js';
import { renderCourses } from './overview.js';

const $ = (id) => document.getElementById(id);
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const SESSION_KEY = 'suivi-apercu-teacher';
const state = { courses: null, advice: null };

// Reste connecté le temps de l'onglet (un rechargement ne redemande rien).
function rememberedTeacher() {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function remember(teacher) {
  try {
    if (teacher) sessionStorage.setItem(SESSION_KEY, teacher);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* navigation privée : on redemandera le mot de passe */
  }
}

$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('gate-form').querySelector('button');
  button.disabled = true;
  $('gate-error').hidden = true;

  const { data, error } = await db.rpc('suivi_viewer_login', { p_password: $('password').value });
  button.disabled = false;

  if (error) {
    $('gate-error').textContent = error.message.includes('incorrect')
      ? 'Mot de passe incorrect.'
      : `Connexion impossible : ${error.message}`;
    $('gate-error').hidden = false;
    return;
  }
  remember(data);
  open(data);
});

$('logout').addEventListener('click', () => {
  remember(null);
  location.reload();
});

async function open(teacher) {
  $('gate').hidden = true;
  $('viewer').hidden = false;

  const [overview, advice] = await Promise.all([loadAdminOverview(db), loadAdvice(db)]);
  if (overview.error) {
    $('overview').textContent = `Lecture impossible : ${overview.error}`;
    return;
  }

  state.courses = overview.courses.filter((c) => teacher === '*' || c.teacher === teacher);
  state.advice = { ...DEFAULT_ADVICE, ...advice };

  const select = $('course-filter');
  select.innerHTML = state.courses.length > 1 ? '<option value="">Tous mes cours</option>' : '';
  state.courses.forEach((course) => {
    const option = document.createElement('option');
    option.value = course.id;
    option.textContent = `${course.sheet_name} (${course.rows.length})`;
    select.append(option);
  });
  select.addEventListener('change', render);
  $('only-behind').addEventListener('change', render);
  render();
}

function render() {
  const filter = $('course-filter').value;
  renderCourses(
    $('overview'),
    state.courses.filter((course) => !filter || String(course.id) === filter),
    { advice: state.advice, onlyBehind: $('only-behind').checked }
  );
}

const already = rememberedTeacher();
if (already) open(already);
