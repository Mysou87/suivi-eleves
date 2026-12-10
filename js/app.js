// App élève : connexion, jauges, écart vers l'objectif, conseil.
// Toute la logique de données est dans data.js, tout le calcul dans rules.js.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import {
  findStudent,
  findStudentById,
  loadClasses,
  loadDashboard,
  loadAdvice,
  loadHistory,
  compressHistory,
  loadSnapshots,
  saveTarget,
  studentFromCounters,
  markSeen,
} from './data.js';
import {
  LEVELS,
  LEVEL_LABELS,
  COUNTERS,
  counterLabel,
  countersAt,
  evaluate,
  gapTo,
  nextLevel,
  adviceKey,
  describeGap,
  socleForPeriod,
  currentPeriod,
  periodAwaitingFreeze,
  periodByNumber,
  yearJustStarted,
  paceGapTo,
  remainingCourseWeeks,
  onlyDlLeft,
  dlEncouragement,
  DEFAULT_ADVICE,
  bilanPassed,
  bilanPeriod,
  BILAN_LABELS,
} from './rules.js';
import { initSurveys } from './student-survey.js';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'suivi-eleve';
// Clé PARTAGÉE avec l'app Flashcards (même site mysou87.github.io, donc même
// stockage) : un élève connecté dans l'une est reconnu dans l'autre, et
// « Quitter » ici le déconnecte aussi là-bas.
const SHARED_ID_KEY = 'leitner_student_id';
const TAB_KEY = 'suivi-onglet';

function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible (navigation privée) */
  }
}

function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// Compteurs de démonstration, pour visualiser l'écran sans données réelles :
// ajouter ?demo=1 à l'adresse.
const DEMO = new URLSearchParams(location.search).has('demo');
const DEMO_ROW = {
  dl_dates: ['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'],
  quiz_dates: ['2026-09-14', '2026-09-28', '2026-10-12'],
  bex: [
    { index: 1, label: 'BEX1', attempts: 2 },
    { index: 2, label: 'BEX2', attempts: 1 },
    { index: 0, label: 'Dépassement', kind: 'depassement', attempts: 1 },
  ],
  missions: 1,
  depassements: 0,
  exam_level: null,
  bilans: [
    {
      number: 1,
      tot: 'JS',
      details: [
        { label: 'BX1', value: 'A' },
        { label: 'BX2', value: 'ECA' },
        { label: 'BX3', value: 'NA' },
      ],
    },
  ],
};

const state = {
  student: null,
  courses: [],
  advice: DEFAULT_ADVICE,
  activeCourseId: null,
};

// ------------------------------------------------------------------ connexion

async function initLogin() {
  // Reconnexion automatique : un rechargement de la page (« tirer vers le
  // bas » sur téléphone) ne doit pas renvoyer à l'écran de connexion.
  if (await autoLogin()) return;

  const select = $('class-name');
  const classes = await loadClasses(db);
  classes.forEach((c) => {
    const option = document.createElement('option');
    option.value = c;
    option.textContent = c;
    select.append(option);
  });

  const saved = stored(STORAGE_KEY);
  if (saved) {
    try {
      const { firstName, lastName, className } = JSON.parse(saved);
      $('first-name').value = firstName || '';
      $('last-name').value = lastName || '';
      if (className && classes.includes(className)) select.value = className;
    } catch {
      store(STORAGE_KEY, null);
    }
  }
}

/**
 * Retrouve l'élève mémorisé sur cet appareil (ici ou dans l'app Flashcards)
 * et ouvre directement son tableau de bord. Renvoie true si c'est fait.
 */
async function autoLogin() {
  // Seul l'identifiant partagé compte : le nom mémorisé (STORAGE_KEY) ne sert
  // qu'à pré-remplir le formulaire. Sinon, « Changer d'élève » dans l'app
  // Flashcards ne déconnecterait pas vraiment.
  const id = stored(SHARED_ID_KEY);
  if (!id) return false;

  $('login-form').hidden = true;
  $('login-loading').hidden = false;

  const result = await findStudentById(db, id);

  $('login-loading').hidden = true;
  $('login-form').hidden = false;

  if (!result.student) {
    // Élève introuvable ou désactivé : on oublie. Simple souci réseau : on
    // garde le mémo pour la prochaine fois.
    if (result.notFound) store(SHARED_ID_KEY, null);
    return false;
  }

  store(SHARED_ID_KEY, result.student.id);
  markSeen(db, result.student.id);
  await openDashboard(result.student);
  return true;
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const firstName = $('first-name').value.trim();
  const lastName = $('last-name').value.trim();
  const className = $('class-name').value;
  const error = $('login-error');
  const button = $('login-button');

  error.hidden = true;
  button.disabled = true;
  button.textContent = 'Recherche…';

  const result = await findStudent(db, { firstName, lastName, className });

  button.disabled = false;
  button.textContent = 'Voir ma progression';

  if (result.error) {
    error.textContent = result.error;
    error.hidden = false;
    return;
  }
  if (result.notFound) {
    error.textContent =
      "Je ne trouve personne à ce nom dans cette classe. Vérifie l'orthographe et la classe choisie, puis préviens-moi si ça ne marche toujours pas.";
    error.hidden = false;
    return;
  }

  store(STORAGE_KEY, JSON.stringify({ firstName, lastName, className }));
  store(SHARED_ID_KEY, result.student.id);
  markSeen(db, result.student.id);
  await openDashboard(result.student);
});

$('logout').addEventListener('click', () => {
  // Déconnecte aussi l'app Flashcards (connexion partagée).
  store(STORAGE_KEY, null);
  store(SHARED_ID_KEY, null);
  store(TAB_KEY, null);
  location.reload();
});

// ------------------------------------------------------------------ tableau

async function openDashboard(student) {
  state.student = student;
  $('student-name').textContent = `${student.first_name} ${student.last_name}`;
  $('student-class').textContent = student.class_name ? ` · ${student.class_name}` : '';

  const [dash, advice] = await Promise.all([loadDashboard(db, student.id), loadAdvice(db)]);
  if (advice && Object.keys(advice).length) state.advice = { ...DEFAULT_ADVICE, ...advice };

  if (dash.error) {
    $('login-error').textContent = dash.error;
    $('login-error').hidden = false;
    return;
  }

  state.courses = dash.courses || [];

  if (DEMO) {
    state.courses.forEach((c) => {
      c.counterRow = { ...DEMO_ROW };
      c.student = studentFromCounters(DEMO_ROW);
    });
  }

  $('login').hidden = true;
  $('app').hidden = false;
  initSurveys(db, student); // sans attendre : le tableau de bord ne dépend pas des questionnaires

  // Après un rechargement, on revient sur le cours qui était affiché.
  const remembered = Number(stored(TAB_KEY));
  state.activeCourseId = state.courses.some((c) => c.id === remembered)
    ? remembered
    : state.courses[0]?.id ?? null;
  renderTabs();
  await renderCourse();
}

// La période dépend du cours : la professeure fait passer chaque cours à la
// période suivante quand elle a fini ses bulletins.
function renderPeriodBanner(course) {
  const banner = $('period-banner');
  const number = course?.period ?? 1;
  const period = periodByNumber(number);

  banner.className = 'banner';
  // Vraies semaines de cours restantes (congés déjà exclus) d'après le
  // calendrier du cours. Sans calendrier connu, on retombe sur un calcul
  // calendaire simple (jours / 7).
  const realWeeks = remainingCourseWeeks(course?.dlWeekDates, period.lastCourse);
  const remaining = realWeeks ?? weeksUntil(period.lastCourse);
  banner.textContent =
    `Période ${number}` +
    (remaining > 0
      ? ` · il te reste ${remaining} semaine${remaining > 1 ? 's' : ''} de cours avant le ${formatDate(period.lastCourse)}.`
      : ` · la période va bientôt se clôturer : ce qui est encodé d'ici là compte encore.`);
}

function renderTabs() {
  const nav = $('course-tabs');
  nav.innerHTML = '';
  nav.hidden = state.courses.length < 2;
  if (nav.hidden) return;

  state.courses.forEach((course) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = courseTitle(course);
    button.setAttribute('aria-current', String(course.id === state.activeCourseId));
    button.addEventListener('click', async () => {
      state.activeCourseId = course.id;
      store(TAB_KEY, String(course.id));
      renderTabs();
      await renderCourse();
    });
    nav.append(button);
  });
}

function activeCourse() {
  return state.courses.find((c) => c.id === state.activeCourseId) || null;
}

async function renderCourse() {
  const course = activeCourse();
  if (!course || !course.student) return;
  renderPeriodBanner(course);

  const levels = course.thresholds[course.period];
  if (!levels) {
    $('gap-title').textContent = 'Seuils indisponibles';
    $('advice').textContent = 'Les seuils de cette période ne sont pas encore renseignés.';
    return;
  }

  const counters = countersAt(course.student, null, course.period);
  const context = {
    socle: socleForPeriod(course.socle, course.period),
    examLevel: course.student.examLevel,
    counters,
  };
  const assessment = evaluate(course.student, levels, context);
  const target = course.target || defaultTarget(assessment.level);

  renderTargetPicker(course, levels, counters, context, target, assessment);
  renderGauges(levels, counters, target);
  renderGap(course, levels, counters, context, target, assessment);
  renderBex(course);
  renderBilans(course);
  await renderHistory(course);
  await renderSnapshots(course);

  $('updated').textContent = course.updatedAt
    ? `Dernière mise à jour : ${formatDateTime(course.updatedAt)}`
    : '';
}

/** objectif proposé par défaut : le palier juste au-dessus du niveau atteint */
function defaultTarget(level) {
  return nextLevel(level) || 'TB';
}

function renderTargetPicker(course, levels, counters, context, target, assessment) {
  const box = $('target-picker');
  box.innerHTML = '';

  LEVELS.forEach((level) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(level === target));

    const name = document.createElement('span');
    name.textContent = LEVEL_LABELS[level];
    button.append(name);

    const reached = gapTo(level, course.student, levels, context).reached;
    if (reached) {
      const mark = document.createElement('span');
      mark.className = 'reached';
      mark.textContent = 'atteint';
      button.append(mark);
    }

    button.addEventListener('click', async () => {
      course.target = level;
      await saveTarget(db, state.student.id, course.id, course.period, level);
      await renderCourse();
    });

    box.append(button);
  });

  const hint = $('target-hint');
  if (assessment.pendingExam) {
    hint.textContent = `Tu remplis déjà les conditions du ${LEVEL_LABELS[assessment.pendingExam]} : il ne manque que l'examen de juin.`;
  } else if (assessment.level === 'I') {
    hint.textContent = "Choisis l'objectif que tu veux viser pour cette période.";
  } else {
    hint.textContent = `Pour l'instant, tu remplis les conditions du ${LEVEL_LABELS[assessment.level]}.`;
  }
}

function renderGauges(levels, counters, target) {
  const box = $('gauges');
  box.innerHTML = '';
  const wanted = levels[target] || {};

  COUNTERS.forEach((key) => {
    const have = counters[key] ?? 0;
    const need = wanted[key] ?? 0;
    const done = need === 0 || have >= need;
    const ratio = need === 0 ? 1 : Math.min(1, have / need);

    const gauge = document.createElement('div');
    gauge.className = `gauge${done ? ' done' : ''}`;

    const head = document.createElement('div');
    head.className = 'gauge-head';
    const name = document.createElement('span');
    name.textContent = capitalize(counterLabel(key, 2));
    const value = document.createElement('span');
    value.className = 'gauge-value';
    // Jamais de dénominateur : on affiche ce qui est acquis, pas ce qui était proposé.
    value.textContent = done ? `${have} ✓` : `${have}`;
    head.append(name, value);

    const track = document.createElement('div');
    track.className = 'gauge-track';
    const fill = document.createElement('div');
    fill.className = 'gauge-fill';
    fill.style.width = `${Math.round(ratio * 100)}%`;
    track.append(fill);

    gauge.append(head, track);
    box.append(gauge);
  });
}

function renderGap(course, levels, counters, context, target, assessment) {
  const gap = gapTo(target, course.student, levels, context);
  const title = $('gap-title');
  const list = $('gap-list');
  const advice = $('advice');
  list.innerHTML = '';

  const atTop = target === 'TB';

  if (gap.reached) {
    const after = nextLevel(target);
    title.textContent = `Objectif ${LEVEL_LABELS[target]} atteint`;
    if (after) {
      const nextGap = gapTo(after, course.student, levels, context);
      addGapItems(list, nextGap, course);
      advice.textContent = onlyDlLeft(nextGap.gaps)
        ? fill(state.advice['close-to-next-dl'], {
            next: LEVEL_LABELS[after],
            dl_phrase: dlEncouragement(nextGap.gaps.dl),
          })
        : fill(state.advice['target-reached'], {
            next: LEVEL_LABELS[after],
            ecart: describeGap(nextGap.gaps) || 'plus rien, tu y es déjà',
          });
    } else {
      advice.textContent = state.advice['level-max'];
    }
    return;
  }

  title.textContent = `Pour atteindre ${LEVEL_LABELS[target]}`;
  addGapItems(list, gap, course);

  const paceGaps = paceGapTo(target, course.student, levels, course.dlWeekDates, course.period, {
    ...context,
    evalDates: course.evalDates,
  });
  const key = adviceKey(gap, course.student, { atTop, yearJustStarted: yearJustStarted(), paceGaps });
  const biggest = Object.entries(gap.gaps).sort((a, b) => b[1] - a[1])[0];
  advice.textContent = fill(state.advice[key] || '', {
    X: biggest ? biggest[1] : '',
    // close-to-next-dl parle de L'OBJECTIF VISÉ (pas encore atteint), pas du
    // palier suivant comme les autres conseils de cette branche.
    next: key === 'close-to-next-dl' ? LEVEL_LABELS[target] : LEVEL_LABELS[nextLevel(target) || 'TB'],
    ecart: describeGap(gap.gaps),
    dl_phrase: gap.gaps.dl ? dlEncouragement(gap.gaps.dl) : '',
  });
}

function addGapItems(list, gap, course) {
  COUNTERS.forEach((key) => {
    const missing = gap.gaps[key];
    if (!missing || missing <= 0) return;
    const li = document.createElement('li');
    li.textContent = `${missing} ${counterLabel(key, missing)}`;
    list.append(li);
  });

  if (gap.socleMissing?.length) {
    const li = document.createElement('li');
    const names = gap.socleMissing.map((n) => course.bexLabels[n - 1] || `BEX${n}`);
    li.textContent = `les savoir-faire de base : ${names.join(', ')}`;
    list.append(li);
  }

  if (gap.examCondition) {
    const li = document.createElement('li');
    li.textContent = gap.examCondition.toLowerCase();
    list.append(li);
  }
}

function renderBex(course) {
  const box = $('bex-list');
  box.innerHTML = '';
  const socle = socleForPeriod(course.socle, 3);

  course.student.bex.forEach((bex) => {
    const row = document.createElement('div');
    const never = bex.attempts.length === 0;
    const bonus = bex.kind === 'depassement';
    row.className =
      `bex-row${never ? ' never' : ''}${socle.includes(bex.index) ? ' socle' : ''}${bonus ? ' bonus' : ''}`;

    const name = document.createElement('strong');
    // « Dépassement » = bonus réussi en bilan, qui recouvre plusieurs BEX.
    name.textContent = bonus ? 'Dépassement (bonus de bilan)' : course.bexLabels[bex.index - 1] || bex.label;

    const dots = document.createElement('span');
    dots.className = `dots${never ? ' empty' : ''}`;
    dots.textContent = never ? '—' : '●'.repeat(bex.attempts.length);

    row.append(name, dots);
    box.append(row);
  });
}

/**
 * Résultats des bilans et de l'examen. Un bilan raté s'affiche toujours
 * « Insuffisant », jamais plus dur (« TI » n'existe déjà plus en base).
 */
function renderBilans(course) {
  const card = $('bilans-card');
  const box = $('bilans');
  box.innerHTML = '';

  const bilans = [...(course.student.bilans || [])].sort((a, b) => a.number - b.number);
  const exam = course.student.examLevel;
  if (!bilans.length && !exam) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const resultText = (tot) =>
    BILAN_LABELS[tot] || 'Pas encore de note';
  let legend = false;

  const addRow = (title, tot, details = [], note = '') => {
    const block = document.createElement('div');
    block.className = 'bilan';

    const head = document.createElement('div');
    head.className = 'bilan-head';
    const name = document.createElement('strong');
    name.textContent = title;
    const result = document.createElement('span');
    result.className = `bilan-result ${bilanPassed({ tot }) ? 'passed' : tot === 'I' ? 'failed' : ''}`;
    result.textContent = resultText(tot);
    head.append(name, result);
    block.append(head);

    if (details.length) {
      const list = document.createElement('div');
      list.className = 'bilan-details';
      details.forEach((d) => {
        const chip = document.createElement('span');
        chip.className = 'bilan-chip';
        const value = d.value === 'abs' ? 'absent' : d.value === 'I' ? 'insuffisant' : d.value;
        if (/^(a|eca|na)$/i.test(value)) legend = true;
        chip.textContent = `${d.label} : ${value}`;
        list.append(chip);
      });
      block.append(list);
    }

    if (note) {
      const p = document.createElement('p');
      p.className = 'bilan-note';
      p.textContent = note;
      block.append(p);
    }
    box.append(block);
  };

  bilans.forEach((b) => {
    let note = '';
    if (bilanPassed(b)) {
      const from = bilanPeriod(b.number);
      note =
        course.period >= from
          ? 'Bilan réussi : il compte comme 1 validation en plus.'
          : `Bilan réussi : il comptera comme 1 validation en plus à partir de la période ${from}.`;
    }
    addRow(`Bilan ${b.number}`, b.tot, b.details || [], note);
  });
  if (exam) addRow('Examen', exam);

  $('bilans-legend').hidden = !legend;
}

async function renderHistory(course) {
  const rows = compressHistory(await loadHistory(db, state.student.id, course.id));
  const card = $('history-card');
  const box = $('history');
  box.innerHTML = '';

  // Rien de nouveau à raconter : on n'affiche pas la section.
  if (!rows.length) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  // Du plus récent au plus ancien : ce qui vient d'arriver intéresse le plus.
  rows
    .slice(-10)
    .reverse()
    .forEach((row) => {
      const line = document.createElement('div');
      line.className = 'history-row';

      const date = document.createElement('span');
      date.className = 'muted';
      date.textContent = formatDate(row.captured_at);

      const detail = document.createElement('span');
      detail.textContent = describeDelta(row.delta);

      line.append(date, detail);
      box.append(line);
    });
}

/** « +2 devoirs libres, +1 BEX différente » */
function describeDelta(delta) {
  const parts = COUNTERS.map((key) => {
    const value = delta?.[key];
    if (!value) return null;
    const sign = value > 0 ? '+' : '−';
    const size = Math.abs(value);
    return `${sign}${size} ${counterLabel(key, size)}`;
  }).filter(Boolean);
  return parts.join(', ');
}

async function renderSnapshots(course) {
  const rows = await loadSnapshots(db, state.student.id, course.id);
  const card = $('snapshots-card');
  const box = $('snapshots');
  box.innerHTML = '';

  if (!rows.length) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  rows.forEach((row) => {
    const line = document.createElement('div');
    line.className = 'history-row';
    const label = document.createElement('span');
    label.className = 'muted';
    label.textContent = `Bulletin ${row.period}`;
    const detail = document.createElement('span');
    detail.textContent =
      `${LEVEL_LABELS[row.level] || '—'} · DL ${row.dl} · quiz ${row.quiz} · ` +
      `validations ${row.validations} · BEX ${row.bex_diff}`;
    line.append(label, detail);
    box.append(line);
  });
}

// ------------------------------------------------------------------ utilitaires

function courseTitle(course) {
  return course.label;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function fill(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) =>
    values[key] === undefined ? '' : String(values[key])
  );
}

function formatDate(value) {
  const d = new Date(value);
  return d.toLocaleDateString('fr-BE', { day: 'numeric', month: 'long' });
}

function formatDateTime(value) {
  const d = new Date(value);
  return d.toLocaleDateString('fr-BE', { day: 'numeric', month: 'long' });
}

function weeksUntil(value) {
  const days = (new Date(value) - new Date()) / 86400000;
  return Math.max(0, Math.round(days / 7));
}

initLogin();
