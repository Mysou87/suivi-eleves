// Questionnaires : lecture du texte saisi par le professeur, vérification des
// réponses, statistiques et export. Aucun DOM ici (testable en ligne de
// commande : tools/test-survey.mjs). L'affichage est dans survey-form.js.
//
// Format du texte (une ligne = une instruction) :
//
//   TITRE : Ton avis sur le cours de maths
//   SOUS-TITRE : Séries d'exercices, BEX…
//   Un paragraphe de texte libre s'écrit tel quel (**gras** possible).
//   == A. Les séries d'exercices | entrainement, avec méthode et solutions
//   CHOIX : A1. Quelle part des séries as-tu faite ?
//   - presque rien
//   - presque tout
//   CHOIX MULTIPLE : C9. Qu'as-tu fait ?
//   - relu le correctif
//   - autre : …                  ← une option terminée par « : » ajoute une case de texte
//   ACCORD :                      ← échelle d'accord (4 niveaux + « Pas utilisé »)
//   - A3. La méthode m'aide.
//   DOSAGE : D2. Le temps consacré à chaque activité est…
//   - Construire le savoir
//   RÉPARTITION 10 : D3. Sur 10 heures, combien pour chaque activité ?
//   - Construire le savoir
//   OUVERTE : E3. Ce qui t'aide le plus
//
// Toutes les questions sont obligatoires. Une ligne vide termine une question.
// Les lignes commençant par « // » sont des commentaires.

export const SCALES = {
  accord: ["Pas du tout d'accord", "Plutôt pas d'accord", "Plutôt d'accord", "Tout à fait d'accord", 'Pas utilisé'],
  dosage: ['Pas assez', 'Juste bien', 'Trop'],
};

export const TYPE_LABELS = {
  single: 'Choix unique',
  multi: 'Choix multiple',
  accord: "Échelle d'accord",
  dosage: 'Pas assez / juste bien / trop',
  split: 'Répartition',
  open: 'Réponse libre',
};

const DIRECTIVES = [
  { re: /^CHOIX MULTIPLE\s*:\s*/, type: 'multi' },
  { re: /^CHOIX\s*:\s*/, type: 'single' },
  { re: /^ACCORD\s*:\s*/, type: 'accord' },
  { re: /^DOSAGE\s*:\s*/, type: 'dosage' },
  { re: /^REPARTITION\s*(\d+)?\s*:\s*/, type: 'split' },
  { re: /^OUVERTE\s*:\s*/, type: 'open' },
];

/** majuscules sans accents, pour reconnaitre les mots-clés tapés à la main */
function plain(text) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}

/** « A3. La méthode… » → « A3 » ; sinon null */
export function codeOf(text) {
  const m = /^([A-Z]{1,2}\d{1,2}[a-z]?)[.)]\s/.exec(text || '');
  return m ? m[1] : null;
}

/** « autre : … » → { label: 'autre', other: true } */
function parseOption(text) {
  const m = /^(.*?)\s*:\s*(\.\.\.|…|_+)?\s*$/.exec(text);
  if (m && m[1]) return { label: m[1].trim(), other: true };
  return { label: text.trim(), other: false };
}

/**
 * Analyse le texte d'un questionnaire.
 * Renvoie { definition, errors } ; errors = [{ line, message }].
 */
export function parseSurvey(source) {
  const lines = String(source || '').replace(/\r/g, '').split('\n');
  const definition = { title: '', subtitle: '', steps: [] };
  const errors = [];
  const usedIds = new Set();
  let step = null;
  let question = null;
  let paragraph = null;
  let counter = 0;

  const currentStep = () => {
    if (!step) {
      step = { title: '', subtitle: '', items: [] };
      definition.steps.push(step);
    }
    return step;
  };

  const uniqueId = (wanted) => {
    let id = wanted || `Q${++counter}`;
    while (usedIds.has(id)) id = wanted ? `${wanted}_${++counter}` : `Q${++counter}`;
    usedIds.add(id);
    return id;
  };

  const closeQuestion = () => {
    if (!question) return;
    const q = question.item;
    const needsList = ['single', 'multi', 'accord', 'dosage', 'split'].includes(q.type);
    const list = q.type === 'accord' || q.type === 'dosage' ? q.rows : q.type === 'split' ? q.parts : q.options;
    if (needsList && !list.length) {
      errors.push({ line: question.line, message: `« ${TYPE_LABELS[q.type]} » sans aucune ligne « - … » en dessous.` });
    }
    if ((q.type === 'single' || q.type === 'multi') && list.length === 1) {
      errors.push({ line: question.line, message: 'Une question à choix a besoin d\'au moins deux options.' });
    }
    question = null;
  };

  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const line = raw.trim();
    const key = plain(line);

    if (line.startsWith('//')) return;

    if (!line) {
      closeQuestion();
      paragraph = null;
      return;
    }

    if (/^TITRE\s*:/.test(key)) {
      closeQuestion();
      paragraph = null;
      definition.title = line.replace(/^[^:]*:\s*/, '');
      return;
    }
    if (/^SOUS-TITRE\s*:/.test(key)) {
      closeQuestion();
      paragraph = null;
      definition.subtitle = line.replace(/^[^:]*:\s*/, '');
      return;
    }

    if (line.startsWith('==')) {
      closeQuestion();
      paragraph = null;
      const [title, subtitle = ''] = line.replace(/^=+\s*/, '').split('|').map((s) => s.trim());
      step = { title, subtitle, items: [] };
      definition.steps.push(step);
      return;
    }

    const directive = DIRECTIVES.find((d) => d.re.test(key));
    if (directive) {
      closeQuestion();
      paragraph = null;
      const match = directive.re.exec(key);
      const text = line.slice(match[0].length).trim();
      const item = { type: directive.type, text };
      if (directive.type === 'single' || directive.type === 'multi') item.options = [];
      if (directive.type === 'accord' || directive.type === 'dosage') item.rows = [];
      if (directive.type === 'split') {
        item.parts = [];
        item.total = Number(match[1]) || 10;
      }
      // Identifiant = le code en tête de question (« A1 »), sinon Q1, Q2…
      // Pour une grille, ce sont les lignes qui portent les réponses.
      item.id = uniqueId(codeOf(text));
      currentStep().items.push(item);
      question = { item, line: lineNo };
      return;
    }

    if (/^[-•]\s*/.test(line) && line.length > 1) {
      const text = line.replace(/^[-•]\s*/, '');
      if (!question) {
        errors.push({ line: lineNo, message: 'Ligne « - … » qui ne suit aucune question.' });
        return;
      }
      const q = question.item;
      if (q.options) q.options.push(parseOption(text));
      else if (q.rows) q.rows.push({ id: uniqueId(codeOf(text)), text });
      else if (q.parts) q.parts.push(text);
      else errors.push({ line: lineNo, message: 'Une question ouverte ne prend pas de ligne « - … ».' });
      return;
    }

    // Texte libre : paragraphe (les lignes qui se suivent forment un seul paragraphe).
    closeQuestion();
    if (paragraph) {
      paragraph.text += ` ${line}`;
    } else {
      paragraph = { type: 'text', text: line };
      currentStep().items.push(paragraph);
    }
  });
  closeQuestion();

  if (!definition.title) errors.push({ line: 1, message: 'Il manque la ligne « TITRE : … ».' });
  if (!questionsOf(definition).length) errors.push({ line: 1, message: 'Aucune question trouvée.' });

  return { definition, errors };
}

/** toutes les questions, dans l'ordre (sans les paragraphes de texte) */
export function questionsOf(definition) {
  return (definition?.steps || []).flatMap((s) => s.items.filter((i) => i.type !== 'text'));
}

// ------------------------------------------------------------- vérification

/**
 * Ce qui manque ou ne va pas dans les réponses d'une étape.
 * Renvoie [{ id, message }] (id = question ou ligne de grille concernée).
 */
export function checkItems(items, answers) {
  const problems = [];
  const a = answers || {};

  items.forEach((q) => {
    switch (q.type) {
      case 'single': {
        const value = a[q.id];
        if (!value) problems.push({ id: q.id, message: 'Choisis une réponse.' });
        else if (needsOther(q, [value]) && !String(a[`${q.id}:autre`] || '').trim()) {
          problems.push({ id: q.id, message: 'Précise ta réponse dans la case.' });
        }
        break;
      }
      case 'multi': {
        const values = Array.isArray(a[q.id]) ? a[q.id] : [];
        if (!values.length) problems.push({ id: q.id, message: 'Coche au moins une réponse.' });
        else if (needsOther(q, values) && !String(a[`${q.id}:autre`] || '').trim()) {
          problems.push({ id: q.id, message: 'Précise ta réponse dans la case.' });
        }
        break;
      }
      case 'accord':
      case 'dosage':
        q.rows.forEach((row) => {
          if (!a[row.id]) problems.push({ id: row.id, message: 'Choisis une réponse.' });
        });
        break;
      case 'split': {
        const values = a[q.id] || {};
        const numbers = q.parts.map((p) => values[p]);
        if (numbers.some((n) => n === undefined || n === null || n === '')) {
          problems.push({ id: q.id, message: 'Remplis toutes les cases (0 si tu n\'en veux pas).' });
        } else if (numbers.some((n) => !Number.isInteger(Number(n)) || Number(n) < 0)) {
          problems.push({ id: q.id, message: 'Écris des nombres entiers.' });
        } else {
          const sum = numbers.reduce((s, n) => s + Number(n), 0);
          if (sum !== q.total) problems.push({ id: q.id, message: `Le total doit faire ${q.total} (pour l'instant : ${sum}).` });
        }
        break;
      }
      case 'open':
        if (!String(a[q.id] || '').trim()) problems.push({ id: q.id, message: 'Écris ta réponse.' });
        break;
      default:
        break;
    }
  });
  return problems;
}

function needsOther(q, values) {
  return q.options.some((o) => o.other && values.includes(o.label));
}

/** total d'une répartition (pour l'afficher en direct) */
export function splitSum(q, answers) {
  const values = answers?.[q.id] || {};
  return q.parts.reduce((s, p) => s + (Number(values[p]) || 0), 0);
}

/** ne garde que les réponses aux questions existantes (brouillon d'une ancienne version) */
export function cleanAnswers(definition, answers) {
  const out = {};
  const a = answers || {};
  questionsOf(definition).forEach((q) => {
    if (q.rows) q.rows.forEach((r) => a[r.id] !== undefined && (out[r.id] = a[r.id]));
    else if (a[q.id] !== undefined) out[q.id] = a[q.id];
    if (a[`${q.id}:autre`] !== undefined) out[`${q.id}:autre`] = a[`${q.id}:autre`];
  });
  return out;
}

// ------------------------------------------------------------- statistiques

/**
 * Résumé question par question. `responses` = [{ answers, first_name, last_name, class_name }]
 * (seulement ceux qui ont répondu).
 */
export function summarize(definition, responses) {
  const done = responses.filter((r) => r.answers);
  return questionsOf(definition).map((q) => {
    const base = { question: q, count: done.length };
    if (q.type === 'single' || q.type === 'multi') {
      const counts = q.options.map((o) => ({
        label: o.label,
        n: done.filter((r) => {
          const v = r.answers[q.id];
          return Array.isArray(v) ? v.includes(o.label) : v === o.label;
        }).length,
      }));
      const others = q.options.some((o) => o.other)
        ? done
            .filter((r) => String(r.answers[`${q.id}:autre`] || '').trim())
            .map((r) => ({ who: who(r), text: r.answers[`${q.id}:autre`] }))
        : [];
      return { ...base, counts, others };
    }
    if (q.type === 'accord' || q.type === 'dosage') {
      const levels = SCALES[q.type];
      return {
        ...base,
        levels,
        rows: q.rows.map((row) => ({
          row,
          counts: levels.map((level) => done.filter((r) => r.answers[row.id] === level).length),
        })),
      };
    }
    if (q.type === 'split') {
      return {
        ...base,
        parts: q.parts.map((part) => {
          const values = done.map((r) => Number(r.answers[q.id]?.[part])).filter((n) => Number.isFinite(n));
          const mean = values.length ? values.reduce((s, n) => s + n, 0) / values.length : null;
          return {
            part,
            mean,
            min: values.length ? Math.min(...values) : null,
            max: values.length ? Math.max(...values) : null,
          };
        }),
      };
    }
    if (q.type === 'open') {
      return {
        ...base,
        answers: done
          .filter((r) => String(r.answers[q.id] || '').trim())
          .map((r) => ({ who: who(r), text: r.answers[q.id] })),
      };
    }
    return base;
  });
}

function who(r) {
  return `${r.first_name} ${r.last_name}${r.class_name ? ` (${r.class_name})` : ''}`;
}

// ------------------------------------------------------------------- export

/** colonnes de l'export : [{ header, value(answers) }] */
export function exportColumns(definition) {
  const columns = [];
  questionsOf(definition).forEach((q) => {
    const name = codeOf(q.text) || shortText(q.text, 0) || q.id;
    if (q.type === 'single') {
      columns.push({ header: name, value: (a) => a[q.id] || '' });
    } else if (q.type === 'multi') {
      columns.push({ header: name, value: (a) => (Array.isArray(a[q.id]) ? a[q.id].join(' + ') : '') });
    } else if (q.type === 'accord' || q.type === 'dosage') {
      q.rows.forEach((row, i) => {
        columns.push({
          header: codeOf(row.text) || `${name} ${shortText(row.text, i)}`,
          value: (a) => a[row.id] || '',
        });
      });
      return;
    } else if (q.type === 'split') {
      q.parts.forEach((part) => {
        columns.push({ header: `${name} ${shortText(part)}`, value: (a) => a[q.id]?.[part] ?? '' });
      });
      return;
    } else if (q.type === 'open') {
      columns.push({ header: name, value: (a) => a[q.id] || '' });
    }
    if (q.options?.some((o) => o.other)) {
      columns.push({ header: `${name} (précision)`, value: (a) => a[`${q.id}:autre`] || '' });
    }
  });
  return columns;
}

function shortText(text, index) {
  const clean = String(text).replace(/\*\*/g, '').split(/[:(]/)[0].trim();
  return clean.length > 40 ? `${clean.slice(0, 38)}…` : clean || `ligne ${index + 1}`;
}

/**
 * CSV pour Excel (séparateur « ; », BOM UTF-8 ajouté par l'appelant).
 * Une ligne par élève visé ; ceux qui n'ont pas répondu ont des cases vides.
 */
export function toCsv(definition, rows) {
  const columns = exportColumns(definition);
  const head = ['Nom', 'Prénom', 'Classe', 'Cours', 'Envoyé le', ...columns.map((c) => c.header)];
  const lines = [head];
  rows.forEach((r) => {
    const a = r.answers || {};
    lines.push([
      r.last_name,
      r.first_name,
      r.class_name || '',
      r.course_name || '',
      r.submitted_at ? new Date(r.submitted_at).toLocaleString('fr-BE') : 'pas encore répondu',
      ...columns.map((c) => (r.answers ? c.value(a) : '')),
    ]);
  });
  return lines.map((cells) => cells.map(csvCell).join(';')).join('\r\n');
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
