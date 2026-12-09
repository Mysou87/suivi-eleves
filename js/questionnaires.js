// Page « Questionnaires » (professeurs), EN LIGNE.
//
// Tout passe par des fonctions de la base protégées par mot de passe
// (sql/questionnaires.sql) : le mot de passe donne le code prof (LVO, NIC…),
// et chacun ne voit que ses questionnaires et ses cours. Les réponses des
// élèves ne sont jamais lisibles avec la seule clé anon.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { parseSurvey, summarize, toCsv, TYPE_LABELS } from './survey.js';
import { renderStep, richText } from './survey-form.js';

const $ = (id) => document.getElementById(id);
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const SESSION_KEY = 'suivi-questionnaires-mdp';

// Groupe fixe pour essayer un questionnaire avant de l'envoyer : les fiches de
// test des deux profs (mêmes fiches que le groupe « Profs (test) » des Flashcards).
const PROFS_TEST = [
  'ad1cd925-4f25-4e2b-8748-1e148a3c79e2', // Laureline Van Overmeir
  '20762e51-057e-4350-88cd-e991050c2f46', // Nicolas Cormond
];
const PROFS_TEST_LABEL = 'Profs (test)';

function hasProfsTest(survey) {
  return PROFS_TEST.some((id) => (survey?.student_ids || []).includes(id));
}

const state = {
  password: null,
  teacher: null,
  courses: [],
  surveys: [],
  editing: null, // questionnaire en cours de modification (null = nouveau)
  results: null,
};

// --------------------------------------------------------------- connexion

function remembered() {
  try {
    return localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function remember(password, onThisDevice = false) {
  try {
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(SESSION_KEY);
    if (password) (onThisDevice ? localStorage : sessionStorage).setItem(SESSION_KEY, password);
  } catch {
    /* navigation privée */
  }
}

async function login(password, onThisDevice) {
  const { data, error } = await db.rpc('suivi_viewer_login', { p_password: password });
  if (error) return error.message.includes('incorrect') ? 'Mot de passe incorrect.' : `Connexion impossible : ${error.message}`;
  state.password = password;
  state.teacher = data;
  if (onThisDevice !== undefined) remember(password, onThisDevice);
  await start();
  return null;
}

$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('gate-form').querySelector('button');
  button.disabled = true;
  $('gate-error').hidden = true;
  const problem = await login($('password').value, $('remember').checked);
  button.disabled = false;
  if (problem) {
    $('gate-error').textContent = problem;
    $('gate-error').hidden = false;
  }
});

$('logout').addEventListener('click', () => {
  remember(null);
  location.reload();
});

// Nom affiché en haut de la page : l'Aperçu et cette page ont chacun leur propre
// connexion, il faut donc voir d'un coup d'œil sous quel compte on travaille.
const TEACHER_NAMES = { LVO: 'Laureline', NIC: 'Nico' };

async function start() {
  $('gate').hidden = true;
  $('main').hidden = false;
  $('who').textContent = `Connecté·e : ${TEACHER_NAMES[state.teacher] || state.teacher}`;
  const { data: courses } = await db
    .from('suivi_courses')
    .select('id, sheet_name, teacher, is_active')
    .order('sheet_name');
  state.courses = (courses || []).filter((c) => c.teacher === state.teacher && c.is_active !== false);
  await showList();
}

// -------------------------------------------------------------------- outils

async function call(fn, args = {}) {
  const { data, error } = await db.rpc(fn, { p_password: state.password, ...args });
  if (error) {
    const missing = /Could not find the function|does not exist/i.test(error.message);
    throw new Error(
      missing
        ? "La base n'est pas encore prête : il faut exécuter sql/questionnaires.sql dans Supabase."
        : error.message
    );
  }
  return data;
}

function flash(text, isError = false) {
  const box = $('message');
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle('frozen', isError);
  if (text && !isError) setTimeout(() => box.textContent === text && (box.hidden = true), 4000);
}

function show(view, keepMessage = false) {
  if (!keepMessage) $('message').hidden = true;
  ['list-view', 'edit-view', 'results-view'].forEach((id) => ($(id).hidden = id !== view));
  window.scrollTo(0, 0);
}

const STATUS = { draft: 'brouillon', open: 'ouvert aux élèves', closed: 'fermé' };

function courseNames(ids, survey) {
  const names = (ids || []).map((id) => state.courses.find((c) => c.id === id)?.sheet_name || `cours ${id}`);
  if (hasProfsTest(survey)) names.push(PROFS_TEST_LABEL);
  return names.length ? names.join(', ') : 'aucun cours choisi';
}

function plural(n, word) {
  return `${n} ${word}${n > 1 ? 's' : ''}`;
}

// --------------------------------------------------------------------- liste

async function showList(keepMessage = false) {
  show('list-view', keepMessage === true);
  const box = $('survey-list');
  box.textContent = 'Chargement…';
  try {
    state.surveys = await call('suivi_survey_list');
  } catch (error) {
    box.textContent = '';
    flash(error.message, true);
    return;
  }

  box.innerHTML = '';
  if (!state.surveys.length) {
    box.innerHTML = '<p class="muted">Aucun questionnaire pour l\'instant.</p>';
    return;
  }

  state.surveys.forEach((survey) => {
    const card = document.createElement('section');
    card.className = 'card survey-card';
    card.innerHTML =
      `<h2>${richText(survey.title)}<span class="status ${survey.status}">${STATUS[survey.status]}</span></h2>` +
      `<p class="meta">${richText(courseNames(survey.course_ids, survey))} · ` +
      `${survey.responses} réponse${survey.responses > 1 ? 's' : ''} sur ${plural(survey.targeted, 'élève')}</p>`;

    const actions = document.createElement('div');
    actions.className = 'actions';
    const add = (label, handler, className = 'secondary') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = className;
      b.textContent = label;
      b.addEventListener('click', handler);
      actions.append(b);
    };

    add('Résultats', () => showResults(survey), '');
    add('Modifier', () => showEditor(survey));
    if (survey.status !== 'open') {
      add(survey.status === 'closed' ? 'Rouvrir' : 'Ouvrir aux élèves', () => setStatus(survey, 'open'));
    } else {
      add('Fermer', () => setStatus(survey, 'closed'));
    }
    add('Dupliquer', () => duplicate(survey));
    add('Supprimer', () => remove(survey), 'danger');
    card.append(actions);
    box.append(card);
  });
}

async function setStatus(survey, status) {
  if (status === 'open') {
    if (!survey.course_ids?.length && !survey.student_ids?.length) {
      flash('Choisis au moins un groupe (bouton « Modifier ») avant d\'ouvrir le questionnaire.', true);
      return;
    }
    const { errors } = parseSurvey(survey.source);
    if (errors.length) {
      flash('Le texte du questionnaire contient encore des erreurs : corrige-les avant de l\'ouvrir.', true);
      return;
    }
    if (!confirm(`Ouvrir « ${survey.title} » ? Il apparaitra tout de suite chez : ${courseNames(survey.course_ids, survey)}.`)) return;
  } else if (!confirm(`Fermer « ${survey.title} » ? Les élèves qui n'ont pas encore répondu ne le verront plus.`)) {
    return;
  }
  try {
    await call('suivi_survey_set_status', { p_id: survey.id, p_status: status });
    flash(status === 'open' ? 'Questionnaire ouvert aux élèves.' : 'Questionnaire fermé.');
  } catch (error) {
    flash(error.message, true);
  }
  await showList(true);
}

async function duplicate(survey) {
  const title = `${survey.title} (copie)`;
  const source = survey.source.replace(/^(\s*TITRE\s*:\s*)(.*)$/im, (_, a, b) => `${a}${b} (copie)`);
  try {
    await call('suivi_survey_save', {
      p_id: null,
      p_title: title,
      p_source: source,
      p_definition: parseSurvey(source).definition,
      p_course_ids: survey.course_ids,
      p_student_ids: survey.student_ids || [],
    });
    flash('Copie créée (en brouillon).');
  } catch (error) {
    flash(error.message, true);
  }
  await showList(true);
}

async function remove(survey) {
  const warn = survey.responses
    ? `Supprimer « ${survey.title} » ET les ${survey.responses} réponses des élèves ? C'est définitif. Pense à télécharger les résultats avant.`
    : `Supprimer « ${survey.title} » ?`;
  if (!confirm(warn)) return;
  try {
    await call('suivi_survey_delete', { p_id: survey.id });
    flash('Questionnaire supprimé.');
  } catch (error) {
    flash(error.message, true);
  }
  await showList(true);
}

$('new-survey').addEventListener('click', () => showEditor(null));

// ------------------------------------------------------------------- éditeur

const NEW_SOURCE = `TITRE :
SOUS-TITRE :

Un petit mot d'introduction pour les élèves.

== A. Première partie

CHOIX : A1. Ta question ?
- réponse 1
- réponse 2

OUVERTE : A2. Un commentaire ?
`;

function showEditor(survey) {
  state.editing = survey;
  show('edit-view');
  $('edit-heading').textContent = survey ? `Modifier : ${survey.title}` : 'Nouveau questionnaire';
  $('save-state').textContent = '';

  const locked = Boolean(survey?.responses);
  $('edit-locked').hidden = !locked;
  $('source').readOnly = locked;
  $('source').value = survey ? survey.source : NEW_SOURCE;

  const chosen = new Set(survey?.course_ids || []);
  const box = $('course-choices');
  box.innerHTML = '';
  if (!state.courses.length) {
    box.innerHTML = '<p class="muted small">Aucun cours n\'est attribué à ton code professeur.</p>';
  }
  state.courses.forEach((course) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = course.id;
    input.checked = chosen.has(course.id);
    // Avec des réponses déjà reçues, on peut ajouter un cours mais pas en retirer.
    if (locked && chosen.has(course.id)) input.disabled = true;
    label.append(input, document.createTextNode(course.sheet_name));
    box.append(label);
  });

  const test = document.createElement('label');
  test.className = 'profs-test';
  test.title = 'Vos fiches de test (Laureline Van Overmeir, Nicolas Cormond) : pour essayer le questionnaire dans l\'app élève avant de l\'envoyer.';
  const testInput = document.createElement('input');
  testInput.type = 'checkbox';
  testInput.id = 'profs-test';
  testInput.checked = hasProfsTest(survey);
  test.append(testInput, document.createTextNode(PROFS_TEST_LABEL));
  box.append(test);

  refreshPreview();
}

let previewTimer = null;
$('source').addEventListener('input', () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshPreview, 250);
  $('save-state').textContent = '';
});

function refreshPreview() {
  const { definition, errors } = parseSurvey($('source').value);
  const list = $('parse-errors');
  list.innerHTML = '';
  errors.forEach((e) => {
    const li = document.createElement('li');
    li.textContent = `Ligne ${e.line} : ${e.message}`;
    list.append(li);
  });

  const box = $('preview');
  box.innerHTML = '';
  const head = document.createElement('div');
  head.innerHTML =
    `<h2 class="preview-title">${richText(definition.title || '(sans titre)')}</h2>` +
    (definition.subtitle ? `<p class="muted">${richText(definition.subtitle)}</p>` : '');
  box.append(head);
  definition.steps.forEach((step, index) => {
    const wrap = document.createElement('div');
    wrap.className = 'preview-step';
    const label = document.createElement('p');
    label.className = 'muted small';
    label.textContent = `Étape ${index + 1} sur ${definition.steps.length}`;
    const body = document.createElement('div');
    renderStep(body, step, { answers: {} });
    wrap.append(label, body);
    box.append(wrap);
  });
}

$('save').addEventListener('click', async () => {
  const source = $('source').value;
  const { definition, errors } = parseSurvey(source);
  if (errors.length) {
    flash(`À corriger avant d'enregistrer : ${errors.map((e) => `ligne ${e.line}, ${e.message}`).join(' ; ')}`, true);
    return;
  }
  const courseIds = [...$('course-choices').querySelectorAll('input:checked:not(#profs-test)')].map((i) => Number(i.value));
  const studentIds = $('profs-test').checked ? PROFS_TEST : [];
  const button = $('save');
  button.disabled = true;
  try {
    const id = await call('suivi_survey_save', {
      p_id: state.editing?.id ?? null,
      p_title: definition.title,
      p_source: source,
      p_definition: definition,
      p_course_ids: courseIds,
      p_student_ids: studentIds,
    });
    state.editing = { ...(state.editing || { responses: 0, status: 'draft' }), id, title: definition.title, source, course_ids: courseIds, student_ids: studentIds };
    $('edit-heading').textContent = `Modifier : ${definition.title}`;
    $('save-state').textContent = 'Enregistré ✓';
    flash(
      state.editing.status === 'open'
        ? 'Enregistré. Le questionnaire est ouvert : les élèves voient déjà cette version.'
        : 'Enregistré. Il reste en brouillon tant que tu ne l\'ouvres pas (depuis la liste).'
    );
  } catch (error) {
    flash(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$('edit-back').addEventListener('click', showList);

// ----------------------------------------------------------------- résultats

async function showResults(survey) {
  show('results-view');
  $('results-title').innerHTML = richText(survey.title);
  $('results-count').textContent = 'Chargement…';
  $('respondents').innerHTML = '';
  $('stats').innerHTML = '';

  let rows;
  try {
    rows = await call('suivi_survey_results', { p_id: survey.id });
  } catch (error) {
    $('results-count').textContent = '';
    flash(error.message, true);
    return;
  }
  state.results = { survey, rows };

  const done = rows.filter((r) => r.answers);
  const missing = rows.filter((r) => !r.answers);
  $('results-count').textContent =
    `${done.length} réponse${done.length > 1 ? 's' : ''} sur ${plural(rows.length, 'élève')} ` +
    `· ${STATUS[survey.status]}`;

  renderRespondents(survey, done, missing);
  renderStats(survey.definition, done);
}

function renderRespondents(survey, done, missing) {
  const box = $('respondents');
  box.innerHTML = '';

  const section = (title, list, withReset) => {
    const h = document.createElement('h3');
    h.className = 'small';
    h.textContent = title;
    box.append(h);
    const wrap = document.createElement('div');
    wrap.className = 'who-list';
    if (!list.length) wrap.innerHTML = '<span class="muted small">personne</span>';
    list.forEach((r) => {
      const row = document.createElement('div');
      row.className = `who-row${withReset ? '' : ' who-missing'}`;
      row.innerHTML =
        `<span>${richText(`${r.last_name} ${r.first_name}`)}</span>` +
        `<span class="muted">${richText([r.class_name, r.course_name].filter(Boolean).join(' · '))}` +
        `${r.submitted_at ? ` · ${new Date(r.submitted_at).toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>`;
      if (withReset) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'link';
        b.textContent = 'effacer sa réponse';
        b.title = "L'élève pourra répondre à nouveau (si le questionnaire est ouvert).";
        b.addEventListener('click', async () => {
          if (!confirm(`Effacer la réponse de ${r.first_name} ${r.last_name} ? Il pourra recommencer.`)) return;
          try {
            await call('suivi_survey_reset_response', { p_id: survey.id, p_student_id: r.student_id });
            flash('Réponse effacée.');
            await showResults(survey);
          } catch (error) {
            flash(error.message, true);
          }
        });
        row.append(b);
      }
      wrap.append(row);
    });
    box.append(wrap);
  };

  section(`Pas encore répondu (${missing.length})`, missing, false);
  section(`Ont répondu (${done.length})`, done, true);
}

function renderStats(definition, done) {
  const box = $('stats');
  box.innerHTML = '';
  if (!done.length) {
    box.innerHTML = '<p class="muted">Pas encore de réponse.</p>';
    return;
  }

  summarize(definition, done).forEach((stat) => {
    const q = stat.question;
    const block = document.createElement('div');
    block.className = 'stat';
    if (q.text) {
      block.innerHTML = `<p class="stat-question">${richText(q.text)} <span class="stat-type">${TYPE_LABELS[q.type]}</span></p>`;
    }

    if (stat.counts) {
      stat.counts.forEach((c) => {
        const pct = stat.count ? Math.round((c.n / stat.count) * 100) : 0;
        const row = document.createElement('div');
        row.className = 'bar-row';
        row.innerHTML =
          `<span>${richText(c.label)}</span>` +
          `<span class="bar"><div style="width:${pct}%"></div></span>` +
          `<span class="bar-n">${c.n} <span class="muted small">(${pct} %)</span></span>`;
        block.append(row);
      });
      if (stat.others?.length) block.append(openList(stat.others, 'Précisions :'));
    } else if (stat.rows) {
      const scroll = document.createElement('div');
      scroll.className = 'table-scroll';
      const table = document.createElement('table');
      table.className = 'grid-table';
      table.innerHTML =
        `<thead><tr><th></th>${stat.levels.map((l) => `<th class="n">${richText(l)}</th>`).join('')}</tr></thead>`;
      const body = document.createElement('tbody');
      stat.rows.forEach(({ row, counts }) => {
        const max = Math.max(...counts, 1);
        const tr = document.createElement('tr');
        tr.innerHTML =
          `<td>${richText(row.text)}</td>` +
          counts
            .map((n) => `<td class="n" style="background:rgba(47,111,143,${((n / max) * 0.35).toFixed(2)})">${n}</td>`)
            .join('');
        body.append(tr);
      });
      table.append(body);
      scroll.append(table);
      block.append(scroll);
    } else if (stat.parts) {
      stat.parts.forEach((p) => {
        const row = document.createElement('div');
        row.className = 'bar-row';
        const pct = p.mean === null ? 0 : Math.round((p.mean / q.total) * 100);
        row.innerHTML =
          `<span>${richText(p.part)}</span>` +
          `<span class="bar"><div style="width:${pct}%"></div></span>` +
          `<span class="bar-n">${p.mean === null ? '—' : `${p.mean.toFixed(1).replace('.', ',')} h`}</span>`;
        row.title = p.mean === null ? '' : `de ${p.min} à ${p.max} h selon les élèves`;
        block.append(row);
      });
      block.append(Object.assign(document.createElement('p'), {
        className: 'muted small',
        textContent: `Moyenne sur ${q.total} h (survole une ligne pour voir le minimum et le maximum).`,
      }));
    } else if (stat.answers) {
      block.append(openList(stat.answers));
    }
    box.append(block);
  });
}

function openList(items, title) {
  const wrap = document.createElement('div');
  if (title) wrap.append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: title }));
  const ul = document.createElement('ul');
  ul.className = 'open-answers';
  items.forEach((item) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="who">${richText(item.who)}</span>`;
    li.append(document.createTextNode(item.text));
    ul.append(li);
  });
  wrap.append(ul);
  return wrap;
}

$('export').addEventListener('click', () => {
  if (!state.results) return;
  const { survey, rows } = state.results;
  const csv = `﻿${toCsv(survey.definition, rows)}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${survey.title.replace(/[\\/:*?"<>|]/g, '').slice(0, 60)} - réponses.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
});

$('results-refresh').addEventListener('click', () => state.results && showResults(state.results.survey));
$('results-back').addEventListener('click', showList);

// --------------------------------------------------------------- démarrage

const saved = remembered();
if (saved) {
  login(saved).then((problem) => {
    if (problem) {
      remember(null);
      $('gate').hidden = false;
      $('main').hidden = true;
    }
  });
}
