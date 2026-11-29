// Panneau d'administration : import du classeur, tableau de bord, textes de
// conseil, figeage des bulletins.

import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SCHOOL_YEAR_START,
  IGNORED_SHEETS,
  loadLocalSecrets,
  MISSING_SERVICE_KEY,
} from './config.js';
import { parseWorkbook } from './parser.js';
import { syncWorkbook } from './sync.js';
import { loadAdminOverview, loadAdvice } from './data.js';
import {
  LEVELS,
  LEVEL_LABELS,
  COUNTERS,
  counterLabel,
  countersAt,
  evaluate,
  gapTo,
  socleForPeriod,
  currentPeriod,
  periodByNumber,
  PERIODS,
  adviceKey,
  nextLevel,
  yearJustStarted,
  describeGap,
  paceGapTo,
  onlyDlLeft,
  dlEncouragement,
  DEFAULT_ADVICE,
  ADVICE_ORDER,
  ADVICE_CONDITIONS,
} from './rules.js';

const $ = (id) => document.getElementById(id);
const state = { parsed: null, fileName: null, overview: null, advice: null };

function fill(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) =>
    values[key] === undefined ? '' : String(values[key])
  );
}

// --------------------------------------------------------------------- accès

// Le mot de passe et la clé d'écriture viennent d'un fichier local, jamais
// publié. En ligne, ce fichier est absent : l'administration est donc
// inaccessible, et c'est le but.
const secrets = await loadLocalSecrets();

// La clé anon ne sait plus que lire (sql/policies.sql). Tout ce que l'admin
// écrit — conseils, bulletins figés, import d'un fichier choisi à la main —
// passe donc par la clé `service_role`. Sans elle, on se connecte quand même :
// le tableau de bord se lit, seules les écritures refuseront, avec un message.
const db = window.supabase.createClient(
  SUPABASE_URL,
  secrets.SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY
);

if (!secrets.ADMIN_PASSWORD) {
  $('gate-error').textContent =
    "L'administration ne fonctionne que depuis l'ordinateur de la professeure.";
  $('gate-error').hidden = false;
  $('password').disabled = true;
  $('gate-form').querySelector('button').disabled = true;
}

$('gate-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!secrets.ADMIN_PASSWORD || $('password').value !== secrets.ADMIN_PASSWORD) {
    $('gate-error').textContent = 'Mot de passe incorrect.';
    $('gate-error').hidden = false;
    return;
  }
  $('gate').hidden = true;
  $('admin').hidden = false;
  $('period-info').innerHTML = 'Période choisie cours par cours · <a href="periode.html">changer de période</a>';
  if (!secrets.SUPABASE_SERVICE_KEY) {
    $('no-write-key').textContent = `Lecture seule. ${MISSING_SERVICE_KEY}`;
    $('no-write-key').hidden = false;
  }

  renderAdvice();
  renderFreeze();
  detectLocalServer();
});

// ------------------------------------------------- mise à jour en un clic
//
// Un navigateur ne peut pas ouvrir un fichier par son chemin : c'est le petit
// serveur local (« Ouvrir l'administration.bat ») qui lit le classeur OneDrive
// et l'envoie. Il n'existe que sur cet ordinateur, donc si la page est ouverte
// en ligne, on ne propose que le choix d'un fichier à la main.

async function detectLocalServer() {
  let info;
  try {
    const answer = await fetch('api/workbook');
    if (!answer.ok) return;
    info = await answer.json();
  } catch {
    return; // pas de serveur local : on garde seulement l'import par fichier
  }

  $('auto-import').hidden = false;
  $('manual-import').open = false;

  if (!info.exists) {
    $('auto-file').innerHTML =
      `<span class="error">Classeur introuvable :</span> <code>${escape(info.path)}</code><br>` +
      `<span class="small">Dépose-le dans tes téléchargements ou sur le bureau et recharge la page, ` +
      `indique son chemin dans <code>js/config.local.js</code>, ou importe-le à la main ci-dessous.</span>`;
    $('do-auto-import').disabled = true;
    $('manual-import').open = true;
    return;
  }

  // Quand le fichier a été trouvé tout seul, on le dit : sur un ordinateur où
  // traînent plusieurs classeurs (copies, année précédente), il faut pouvoir
  // repérer une mauvaise pioche avant d'envoyer.
  const origin =
    info.how === 'trouvé automatiquement'
      ? ` · trouvé automatiquement${info.alternatives ? `, ${info.alternatives} autre(s) candidat(s) écarté(s)` : ''}`
      : '';

  $('auto-file').innerHTML =
    `Classeur lu directement : <code>${escape(info.name)}</code><br>` +
    `<span class="small">Enregistré ${formatWhen(info.modifiedAt)} · ` +
    `${escape(info.path)}${origin}</span>`;

  await warnIfStale(info);
}

/**
 * D'un ordinateur à l'autre, le classeur n'est pas toujours le même fichier :
 * sur un poste sans OneDrive, c'est une copie téléchargée, qui peut être plus
 * ancienne que celle déjà importée ailleurs. L'envoyer ferait REDESCENDRE des
 * compteurs, puisque l'import écrit des valeurs absolues.
 *
 * On compare donc la date d'enregistrement de CE fichier à celle du fichier
 * réellement importé la dernière fois — et non à l'heure de l'import, qui est
 * forcément postérieure à l'enregistrement et ferait crier au loup à chaque
 * ouverture.
 */
async function warnIfStale(info) {
  const { data } = await db
    .from('suivi_imports')
    .select('imported_at, file_name, summary')
    .order('imported_at', { ascending: false })
    .limit(20);

  const stamped = (data || [])
    .map((row) => ({ ...row, fileTime: Date.parse(row.summary?.file_modified_at ?? '') }))
    .filter((row) => !Number.isNaN(row.fileTime))
    .sort((a, b) => b.fileTime - a.fileTime);

  const newest = stamped[0];
  if (!newest) return; // aucun import ne porte encore cette information

  if (new Date(info.modifiedAt).getTime() >= newest.fileTime) return;

  const warning = document.createElement('p');
  warning.className = 'error small';
  warning.innerHTML =
    `⚠️ Une version <strong>plus récente</strong> de ce classeur a déjà été importée ` +
    `(enregistrée ${formatWhen(new Date(newest.fileTime).toISOString())}, ` +
    `${escape(newest.file_name || 'fichier inconnu')}, envoyée ${formatWhen(newest.imported_at)}).<br>` +
    `Le fichier trouvé ici est plus ancien : l'envoyer ferait redescendre des compteurs. ` +
    `Récupère la version à jour avant de mettre à jour.`;
  $('auto-file').after(warning);
}

$('do-auto-import').addEventListener('click', async () => {
  const button = $('do-auto-import');
  const status = $('auto-status');
  button.disabled = true;
  button.textContent = 'Lecture et envoi…';
  status.textContent = '';

  let result;
  try {
    const answer = await fetch('api/import', { method: 'POST' });
    result = await answer.json();
    if (!answer.ok) throw new Error(result.error || `Erreur ${answer.status}`);
  } catch (error) {
    status.className = 'error small';
    status.textContent = error.message;
    button.disabled = false;
    button.textContent = 'Mettre à jour maintenant';
    return;
  }

  button.disabled = false;
  button.textContent = 'Mettre à jour maintenant';
  status.className = 'saved';
  status.textContent = result.errors.length
    ? 'Terminé, avec des erreurs'
    : `À jour (${result.seconds} s)`;

  const box = $('auto-result');
  box.innerHTML = '';
  box.hidden = false;
  box.append(
    reportGrid({
      Onglets: result.sheets,
      Inscriptions: result.inscriptions,
      ...labelSteps(result.steps),
    })
  );
  if (result.errors.length) box.append(warnList(result.errors));
  else if (result.warnings.length) box.append(warnList(result.warnings, 'remarque(s) de lecture'));

  // Le tableau de bord doit repartir de la base après un import.
  state.overview = null;
  const refreshed = document.createElement('p');
  refreshed.className = 'muted small';
  refreshed.textContent = 'Les élèves voient la nouvelle version dès qu\'ils rechargent leur page.';
  box.append(refreshed);
});

/**
 * « il y a 20 minutes », « hier à 18:40 »… pour juger de la fraicheur.
 *
 * « Aujourd'hui »/« hier » se décide par vraie date civile (jour/mois/année
 * locaux), pas par un écart glissant de 24h : une connexion d'hier soir à
 * 21h55 doit rester « hier », même si moins de 24h se sont écoulées depuis.
 */
function formatWhen(iso) {
  const date = new Date(iso);
  const now = new Date();
  const minutes = Math.round((now.getTime() - date.getTime()) / 60000);
  const time = date.toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' });

  if (minutes < 2) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} minutes`;

  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((dayStart(now) - dayStart(date)) / 86400000);

  if (daysAgo === 0) return `aujourd'hui à ${time}`;
  if (daysAgo === 1) return `hier à ${time}`;
  return `le ${formatDate(iso)} à ${time}`;
}

function warnList(messages, label = 'erreur(s)') {
  const wrapper = document.createElement('div');
  const title = document.createElement('p');
  title.className = 'muted small';
  title.textContent = `${messages.length} ${label} :`;
  const list = document.createElement('ul');
  list.className = 'warn-list';
  messages.forEach((message) => {
    const li = document.createElement('li');
    li.textContent = message;
    list.append(li);
  });
  wrapper.append(title, list);
  return wrapper;
}

// -------------------------------------------------------------------- onglets

$('admin-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-panel]');
  if (!button) return;
  const wanted = button.dataset.panel;

  document.querySelectorAll('#admin-tabs button').forEach((b) => {
    b.setAttribute('aria-current', String(b.dataset.panel === wanted));
  });
  document.querySelectorAll('.panel').forEach((panel) => {
    panel.hidden = panel.dataset.panel !== wanted;
  });

  if (wanted === 'overview') renderOverview();
});

// --------------------------------------------------------------------- import

$('file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  const buffer = await file.arrayBuffer();
  const wb = window.XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheets = wb.SheetNames.map((name) => ({
    name,
    rows: window.XLSX.utils.sheet_to_json(wb.Sheets[name], {
      header: 1,
      raw: false,
      defval: '',
      blankrows: true,
    }),
  }));

  state.parsed = parseWorkbook(sheets, {
    startYear: SCHOOL_YEAR_START,
    ignore: IGNORED_SHEETS,
  });
  state.fileName = file.name;
  // Même mémo que pour l'import automatique : sert à repérer, plus tard et
  // depuis un autre poste, qu'on enverrait une copie plus ancienne.
  state.fileModifiedAt = file.lastModified ? new Date(file.lastModified).toISOString() : null;
  renderPreview();
});

function renderPreview() {
  const parsed = state.parsed;
  const box = $('preview-body');
  box.innerHTML = '';
  $('import-result').hidden = true;

  const inscriptions = parsed.groups.reduce((n, g) => n + g.students.length, 0);
  const counted = parsed.groups.reduce(
    (n, g) => n + g.students.filter((s) => countersAt(s).validations > 0).length,
    0
  );

  box.append(
    reportGrid({
      Onglets: parsed.groups.length,
      Inscriptions: inscriptions,
      'Avec au moins une validation': counted,
      'Grilles de seuils': parsed.thresholds.length,
      Nomenclatures: parsed.nomenclature.length,
    })
  );

  const table = document.createElement('table');
  table.innerHTML =
    '<thead><tr><th>Onglet</th><th>Élèves</th><th>BEX</th><th>Semaines DL</th><th>Semaines quiz</th><th>Examen</th></tr></thead>';
  const body = document.createElement('tbody');
  parsed.groups.forEach((g) => {
    const row = document.createElement('tr');
    row.innerHTML =
      `<td>${escape(g.sheetName)}</td>` +
      `<td class="num">${g.students.length}</td>` +
      `<td class="num">${g.layout.bexGroups.length}</td>` +
      `<td class="num">${g.layout.dlWeeks}</td>` +
      `<td class="num">${g.layout.quizWeeks}</td>` +
      `<td>${g.layout.examColumn === null ? '—' : 'colonne ' + g.layout.examColumn}</td>`;
    body.append(row);
  });
  table.append(body);
  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  scroll.append(table);
  box.append(scroll);

  if (parsed.warnings.length) {
    const title = document.createElement('p');
    title.className = 'muted small';
    title.textContent = `${parsed.warnings.length} remarque(s) de lecture :`;
    const list = document.createElement('ul');
    list.className = 'warn-list';
    parsed.warnings.forEach((w) => {
      const li = document.createElement('li');
      li.textContent = w;
      list.append(li);
    });
    box.append(title, list);
  }

  $('preview').hidden = false;
}

$('cancel-import').addEventListener('click', () => {
  state.parsed = null;
  $('file').value = '';
  $('preview').hidden = true;
});

$('do-import').addEventListener('click', async () => {
  if (!state.parsed) return;
  const button = $('do-import');
  button.disabled = true;
  button.textContent = 'Envoi…';

  const report = await syncWorkbook(db, state.parsed, {
    fileName: state.fileName,
    source: 'manuel',
    fileModifiedAt: state.fileModifiedAt,
  });

  button.disabled = false;
  button.textContent = "Envoyer vers l'application";

  const box = $('import-result');
  box.innerHTML = '';
  box.hidden = false;

  const heading = document.createElement('h3');
  heading.textContent = report.errors.length ? 'Import terminé avec des erreurs' : 'Import terminé';
  box.append(heading, reportGrid(labelSteps(report.steps)));

  if (report.errors.length) {
    const list = document.createElement('ul');
    list.className = 'warn-list';
    report.errors.forEach((e) => {
      const li = document.createElement('li');
      li.textContent = e;
      list.append(li);
    });
    box.append(list);
  }

  $('preview').hidden = true;
  state.overview = null;
});

function labelSteps(steps) {
  return {
    Cours: steps.courses ?? 0,
    'Noms (BEX, quiz, rôles)': steps.items ?? 0,
    Seuils: steps.thresholds ?? 0,
    'Élèves créés': steps.studentsCreated ?? 0,
    'Élèves mis à jour': steps.studentsUpdated ?? 0,
    Inscriptions: steps.enrollments ?? 0,
    Compteurs: steps.counters ?? 0,
    'Nouvelles étapes': steps.historyAdded ?? 0,
    'Sans changement': steps.unchanged ?? 0,
  };
}

// ----------------------------------------------------------- tableau de bord

async function renderOverview() {
  const box = $('overview');
  if (!state.overview) {
    box.textContent = 'Chargement…';
    const [overview, advice] = await Promise.all([loadAdminOverview(db), loadAdvice(db)]);
    state.overview = overview;
    state.advice = { ...DEFAULT_ADVICE, ...advice };
    const select = $('course-filter');
    select.innerHTML = '<option value="">Tous les cours</option>';
    state.overview.courses.forEach((course) => {
      const option = document.createElement('option');
      option.value = course.id;
      option.textContent = `${course.sheet_name} (${course.rows.length})`;
      select.append(option);
    });
    select.addEventListener('change', renderOverview);
    $('only-behind').addEventListener('change', renderOverview);
  }

  const { courses } = state.overview;
  const filter = $('course-filter').value;
  const onlyBehind = $('only-behind').checked;
  box.innerHTML = '';

  courses
    .filter((course) => !filter || String(course.id) === filter)
    .forEach((course) => {
      const period = course.period;
      const levels = course.thresholds[period];
      if (!levels) return;

      const heading = document.createElement('h3');
      heading.textContent = `${course.sheet_name} — P${period} — seuils de « ${course.course_label} »`;

      // Une colonne par bulletin déjà passé pour ce cours (B1 en P2, B1 et B2 en P3).
      const pastPeriods = Array.from({ length: Math.max(0, period - 1) }, (_, i) => i + 1);

      const table = document.createElement('table');
      table.innerHTML =
        '<thead><tr><th>Élève</th><th>Classe</th>' +
        COUNTERS.map((k) => `<th class="num">${shortLabel(k)}</th>`).join('') +
        pastPeriods.map((p) => `<th>B${p}</th>`).join('') +
        '<th>Niveau</th><th>Objectif</th><th>Conseil affiché</th><th>Dernière connexion</th><th></th></tr></thead>';

      const body = document.createElement('tbody');
      let shown = 0;

      course.rows.forEach((entry) => {
        const counters = countersAt(entry.student_model);
        const context = {
          socle: socleForPeriod(course.socle, period),
          examLevel: entry.student_model.examLevel,
          counters,
        };
        const assessment = evaluate(entry.student_model, levels, context);
        const behind = assessment.level === 'I';
        if (onlyBehind && !behind) return;
        shown++;

        // Un objectif atteint surtout grâce aux missions mérite un œil : les
        // savoir-faire individuels restent la base de la note.
        const missionsHeavy =
          counters.missions >= 3 && counters.bexValidations <= counters.bexDiff;

        // Reproduit exactement ce que l'élève voit sur son écran (app.js,
        // renderGap) : même cible par défaut, même choix de conseil, mêmes
        // valeurs insérées dans le texte.
        const target = entry.target || nextLevel(assessment.level) || 'TB';
        const gap = gapTo(target, entry.student_model, levels, context);
        // Calculé une seule fois, réutilisé à la fois pour le choix du
        // conseil et pour colorer chaque compteur au rythme (vert = à jour,
        // rouge = en retard, ni l'un ni l'autre si le calendrier du cours
        // n'est pas encore connu — pas de couleur trompeuse dans ce cas).
        const paceGaps = gap.reached
          ? null
          : paceGapTo(target, entry.student_model, levels, course.dl_week_dates, period, {
              ...context,
              evalDates: course.eval_dates,
            });

        let adviceKeyShown;
        let adviceText;
        if (gap.reached) {
          const after = nextLevel(target);
          if (after) {
            const nextGap = gapTo(after, entry.student_model, levels, context);
            if (onlyDlLeft(nextGap.gaps)) {
              adviceKeyShown = 'close-to-next-dl';
              adviceText = fill(state.advice['close-to-next-dl'], {
                next: LEVEL_LABELS[after],
                dl_phrase: dlEncouragement(nextGap.gaps.dl),
              });
            } else {
              adviceKeyShown = 'target-reached';
              adviceText = fill(state.advice['target-reached'], {
                next: LEVEL_LABELS[after],
                ecart: describeGap(nextGap.gaps) || 'plus rien, tu y es déjà',
              });
            }
          } else {
            adviceKeyShown = 'level-max';
            adviceText = state.advice['level-max'];
          }
        } else {
          const atTop = target === 'TB';
          adviceKeyShown = adviceKey(gap, entry.student_model, {
            atTop,
            yearJustStarted: yearJustStarted(),
            paceGaps,
          });
          const biggest = Object.entries(gap.gaps).sort((a, b) => b[1] - a[1])[0];
          adviceText = fill(state.advice[adviceKeyShown] || '', {
            X: biggest ? biggest[1] : '',
            next:
              adviceKeyShown === 'close-to-next-dl'
                ? LEVEL_LABELS[target]
                : LEVEL_LABELS[nextLevel(target) || 'TB'],
            ecart: describeGap(gap.gaps),
            dl_phrase: gap.gaps.dl ? dlEncouragement(gap.gaps.dl) : '',
          });
        }

        const counterCell = (k) => {
          const value = counters[k] ?? 0;
          if (gap.reached) return `<td class="num ok">${value}</td>`;
          if (!paceGaps) return `<td class="num">${value}</td>`;
          return `<td class="num ${paceGaps[k] > 0 ? 'late' : 'ok'}">${value}</td>`;
        };

        const row = document.createElement('tr');
        row.innerHTML =
          `<td>${escape(entry.student.last_name)}, ${escape(entry.student.first_name)}</td>` +
          `<td>${escape(entry.student.class_name || '—')}</td>` +
          COUNTERS.map(counterCell).join('') +
          pastPeriods.map((p) => bulletinCell(entry.snapshots.find((s) => s.period === p))).join('') +
          `<td><span class="pill ${assessment.level}">${LEVEL_LABELS[assessment.level]}</span></td>` +
          `<td>${entry.target ? LEVEL_LABELS[entry.target] : '—'}</td>` +
          `<td class="advice-cell" title="${escape(adviceText)}"><code>${escape(adviceKeyShown)}</code></td>` +
          `<td>${entry.lastSeen ? formatWhen(entry.lastSeen) : 'jamais'}</td>` +
          `<td class="flag">${missionsHeavy ? 'surtout des missions' : ''}` +
          `${assessment.pendingExam ? ' examen attendu' : ''}</td>`;
        body.append(row);
      });

      table.append(body);
      const scroll = document.createElement('div');
      scroll.className = 'table-scroll';
      scroll.append(table);

      const count = document.createElement('p');
      count.className = 'muted small';
      count.textContent = `${shown} élève(s) affiché(s) sur ${course.rows.length}`;

      box.append(heading, scroll, count);
    });

  if (!box.children.length) {
    box.textContent = 'Aucun élève à afficher.';
  }
}

/**
 * Cellule d'un bulletin figé : la note en pastille, le détail au survol.
 * Pas de bulletin (élève arrivé après le figeage) → tiret.
 */
function bulletinCell(snapshot) {
  if (!snapshot) return '<td class="muted">—</td>';
  const detail = snapshot.detail || {};
  const lines = [
    `DL : ${snapshot.dl ?? 0}`,
    `Quiz : ${snapshot.quiz ?? 0}`,
    `Validations : ${snapshot.validations ?? 0}` +
      (detail.missions ? ` (dont ${detail.missions} mission${detail.missions > 1 ? 's' : ''})` : ''),
    `BEX différentes : ${snapshot.bex_diff ?? 0}`,
    `Dépassements : ${snapshot.depassements ?? 0}`,
  ];
  const passed = (detail.bex || []).filter((b) => b.attempts > 0);
  if (passed.length) {
    lines.push(
      `BEX validées : ${passed.map((b) => b.label + (b.attempts > 1 ? ` (×${b.attempts})` : '')).join(', ')}`
    );
  }
  if (snapshot.target_level) lines.push(`Objectif : ${LEVEL_LABELS[snapshot.target_level]}`);
  if (detail.socleMissing?.length) lines.push(`Socle manquant : BEX ${detail.socleMissing.join(', ')}`);
  if (detail.pendingExam) lines.push(`Suspendu à l'examen (${LEVEL_LABELS[detail.pendingExam]})`);
  if (detail.frozenAt) lines.push(`Figé le ${formatDate(detail.frozenAt)}`);

  return (
    `<td class="advice-cell" title="${escape(lines.join('\n'))}">` +
    `<span class="pill ${snapshot.level}">${LEVEL_LABELS[snapshot.level] ?? snapshot.level}</span></td>`
  );
}

function shortLabel(key) {
  return { dl: 'DL', quiz: 'Quiz', validations: 'Valid.', bexDiff: 'BEX', depassements: 'Dép.' }[key];
}

// -------------------------------------------------------------------- conseils

async function renderAdvice() {
  const box = $('advice-list');
  const advice = await loadAdvice(db);
  box.innerHTML = '';

  Object.entries(advice)
    .sort(([a], [b]) => ADVICE_ORDER.indexOf(a) - ADVICE_ORDER.indexOf(b))
    .forEach(([key, body], i) => {
      const row = document.createElement('div');
      row.className = 'advice-row';

      const label = document.createElement('label');
      const name = document.createElement('code');
      name.textContent = `${i + 1}. ${key}`;
      const condition = document.createElement('p');
      condition.className = 'muted small advice-condition';
      condition.textContent = ADVICE_CONDITIONS[key] || '';
      const area = document.createElement('textarea');
      area.value = body;
      label.append(name, condition, area);

      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Enregistrer';
      const saved = document.createElement('span');
      saved.className = 'saved';

      save.addEventListener('click', async () => {
        save.disabled = true;
        const { error } = await db
          .from('suivi_advice')
          .update({ body: area.value, updated_at: new Date().toISOString() })
          .eq('key', key);
        save.disabled = false;
        saved.textContent = error ? `Erreur : ${error.message}` : 'Enregistré';
        setTimeout(() => {
          saved.textContent = '';
        }, 3000);
      });

      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.append(save, saved);

      row.append(label, actions);
      box.append(row);
    });
}

// -------------------------------------------------------------------- figeage

// Le figeage se fait désormais cours par cours, au moment où la professeure
// fait passer un cours à la période suivante (page `periode.html`, en ligne).
async function renderFreeze() {
  $('freeze-list').innerHTML =
    '<p>Les bulletins se figent cours par cours, au moment où tu fais passer un cours à la ' +
    'période suivante : <a href="periode.html">changer de période</a>.</p>';
}

// ----------------------------------------------------------------- utilitaires

function reportGrid(values) {
  const grid = document.createElement('dl');
  grid.className = 'report report-grid';
  Object.entries(values).forEach(([key, value]) => {
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    dd.textContent = value;
    grid.append(dt, dd);
  });
  return grid;
}

function escape(text) {
  return String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function formatDate(value) {
  return new Date(value).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' });
}
