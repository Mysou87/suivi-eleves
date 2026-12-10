// Tableau de bord des élèves, partagé entre l'admin locale (admin.html) et la
// page de consultation en ligne pour les collègues (apercu.html). Les deux
// pages affichent donc exactement la même chose.

import {
  LEVEL_LABELS,
  COUNTERS,
  countersAt,
  evaluate,
  gapTo,
  socleForPeriod,
  adviceKey,
  nextLevel,
  yearJustStarted,
  describeGap,
  paceGapTo,
  onlyDlLeft,
  dlEncouragement,
  bilanPassed,
  bilanPeriod,
  BILAN_LABELS,
} from './rules.js';

function fill(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) =>
    values[key] === undefined ? '' : String(values[key])
  );
}

/**
 * Remplit `box` avec un tableau par cours.
 * `courses` vient de loadAdminOverview, `advice` = textes de conseil complets.
 */
export function renderCourses(box, courses, { advice, onlyBehind = false } = {}) {
  box.innerHTML = '';

  courses.forEach((course) => {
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
      '<th>Bilans</th><th>Niveau</th><th>Objectif</th><th>Conseil</th><th>Connexion</th><th></th></tr></thead>';

    const body = document.createElement('tbody');
    let shown = 0;

    course.rows.forEach((entry) => {
      const counters = countersAt(entry.student_model, null, period);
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
            adviceText = fill(advice['close-to-next-dl'], {
              next: LEVEL_LABELS[after],
              dl_phrase: dlEncouragement(nextGap.gaps.dl),
            });
          } else {
            adviceKeyShown = 'target-reached';
            adviceText = fill(advice['target-reached'], {
              next: LEVEL_LABELS[after],
              ecart: describeGap(nextGap.gaps) || 'plus rien, tu y es déjà',
            });
          }
        } else {
          adviceKeyShown = 'level-max';
          adviceText = advice['level-max'];
        }
      } else {
        const atTop = target === 'TB';
        adviceKeyShown = adviceKey(gap, entry.student_model, {
          atTop,
          yearJustStarted: yearJustStarted(),
          paceGaps,
        });
        const biggest = Object.entries(gap.gaps).sort((a, b) => b[1] - a[1])[0];
        adviceText = fill(advice[adviceKeyShown] || '', {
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
        bilansCell(entry.student_model, period) +
        `<td><span class="pill ${assessment.level}">${LEVEL_LABELS[assessment.level]}</span></td>` +
        `<td>${entry.target ? LEVEL_LABELS[entry.target] : '—'}</td>` +
        `<td class="advice-cell" title="${escape(adviceText)}"><code>${escape(adviceKeyShown)}</code></td>` +
        `<td>${entry.lastSeen ? formatShort(entry.lastSeen) : 'jamais'}</td>` +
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
      (detail.missions ? ` (dont ${detail.missions} mission${detail.missions > 1 ? 's' : ''})` : '') +
      (detail.bilans ? ` (dont ${detail.bilans} bilan${detail.bilans > 1 ? 's' : ''} réussi${detail.bilans > 1 ? 's' : ''})` : ''),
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

/**
 * Résultats des bilans : « B1 S » en pastille, le détail au survol. Un bilan
 * réussi qui ne compte pas encore (période pas atteinte) est signalé.
 */
function bilansCell(student, period) {
  const bilans = [...(student.bilans || [])].sort((a, b) => a.number - b.number);
  if (!bilans.length) return '<td class="muted">—</td>';
  return (
    '<td>' +
    bilans
      .map((b) => {
        const lines = [`Bilan ${b.number} : ${BILAN_LABELS[b.tot] || 'pas de note'}`];
        (b.details || []).forEach((d) => lines.push(`${d.label} : ${d.value}`));
        if (bilanPassed(b)) {
          lines.push(
            bilanPeriod(b.number) <= period
              ? '+1 validation'
              : `+1 validation à partir de la P${bilanPeriod(b.number)}`
          );
        }
        const level = b.tot === 'AB' ? 'S' : LEVEL_LABELS[b.tot] ? b.tot : '';
        return (
          `<span class="pill ${level}" title="${escape(lines.join('\n'))}">` +
          `${{ I: 'Insuf.', nr: 'non rendu' }[b.tot] || b.tot || '?'}</span>`
        );
      })
      .join(' ') +
    '</td>'
  );
}

function shortLabel(key) {
  return { dl: 'DL', quiz: 'Quiz', validations: 'Valid.', bexDiff: 'BEX', depassements: 'Dép.' }[key];
}

/** « Données du classeur enregistré aujourd'hui à 13:33 (envoyé à 13:42). » */
export function freshnessText(freshness) {
  if (!freshness) return 'Date de la dernière mise à jour inconnue.';
  if (!freshness.savedAt) return `Dernière mise à jour ${formatWhen(freshness.importedAt)}.`;
  return (
    `Données du classeur enregistré ${formatWhen(freshness.savedAt)} ` +
    `(mis en ligne ${formatWhen(freshness.importedAt)}).`
  );
}

// ----------------------------------------------------------------- utilitaires

/**
 * « il y a 20 minutes », « hier à 18:40 »… pour juger de la fraicheur.
 *
 * « Aujourd'hui »/« hier » se décide par vraie date civile (jour/mois/année
 * locaux), pas par un écart glissant de 24h : une connexion d'hier soir à
 * 21h55 doit rester « hier », même si moins de 24h se sont écoulées depuis.
 */
export function formatWhen(iso) {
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

/** « 10/12 14:05 » : date courte et numérique, pour les colonnes du tableau */
export function formatShort(iso) {
  const d = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function formatDate(value) {
  return new Date(value).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function escape(text) {
  return String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
