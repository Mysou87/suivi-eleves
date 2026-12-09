// Tests des questionnaires (js/survey.js) : lecture du texte, vérification des
// réponses, statistiques, export. `node tools/test-survey.mjs`
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseSurvey, questionsOf, checkItems, summarize, toCsv, cleanAnswers, SCALES } from '../js/survey.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`✗ ${name}\n  ${error.message}`);
    process.exitCode = 1;
  }
}

const source = readFileSync(new URL('../questionnaires/maths-bex-series-validation-v2.txt', import.meta.url), 'utf8');
const { definition, errors } = parseSurvey(source);
const questions = questionsOf(definition);
const byId = Object.fromEntries(questions.map((q) => [q.id, q]));

test('le questionnaire de Nico se lit sans erreur', () => {
  assert.deepEqual(errors, []);
  assert.equal(definition.title, 'Ton avis sur le cours de maths');
  assert.equal(definition.steps.length, 6); // intro + A à E
  assert.deepEqual(definition.steps.map((s) => s.title.slice(0, 2)), ['', 'A.', 'B.', 'C.', 'D.', 'E.']);
});

test('intro : 3 paragraphes puis la question « je me sens »', () => {
  const items = definition.steps[0].items;
  assert.deepEqual(items.map((i) => i.type), ['text', 'text', 'text', 'single']);
  assert.match(items[0].text, /^Cette année.*\*\*séries d'exercices\*\*/);
  assert.equal(items[3].options.length, 3);
});

test('types et identifiants', () => {
  assert.equal(byId.A1.type, 'single');
  assert.equal(byId.C9.type, 'multi');
  assert.equal(byId.E2.type, 'multi');
  assert.equal(byId.D2.type, 'dosage');
  assert.equal(byId.D2.rows.length, 3);
  assert.equal(byId.D3.type, 'split');
  assert.equal(byId.D3.total, 10);
  assert.deepEqual(byId.D3.parts, ['Construire le savoir', 'Exercices ensemble', "M'exercer seul(e)"]);
  assert.equal(byId.E7.type, 'open');
  const accordRows = questions.filter((q) => q.type === 'accord').flatMap((q) => q.rows.map((r) => r.id));
  assert.deepEqual(accordRows.slice(0, 5), ['A3', 'A4', 'A5', 'A6', 'A7']);
  assert.equal(accordRows.length, 5 + 8 + 7 + 7);
  assert.equal(new Set(accordRows).size, accordRows.length);
});

test('« autre : » devient une option avec précision', () => {
  const last = byId.E2.options.at(-1);
  assert.deepEqual(last, { label: 'autre', other: true });
  assert.equal(byId.E2.options.filter((o) => o.other).length, 1);
});

test('erreurs signalées avec leur ligne', () => {
  const { errors: e } = parseSurvey('CHOIX : sans options\n\n- orpheline');
  const messages = e.map((x) => `${x.line}:${x.message}`).join('\n');
  assert.match(messages, /^1:.*sans aucune ligne/m);
  assert.match(messages, /^3:.*ne suit aucune question/m);
  assert.match(messages, /TITRE/);
});

test('mots-clés sans accent ni majuscule', () => {
  const { definition: d, errors: e } = parseSurvey('titre : T\nrepartition 5 : Q\n- a\n- b\nouverte : Libre');
  assert.deepEqual(e, []);
  assert.equal(questionsOf(d)[0].total, 5);
  assert.equal(questionsOf(d)[1].type, 'open');
});

// -------------------------------------------------------------- vérification

function fullAnswers() {
  const a = {};
  questions.forEach((q) => {
    if (q.type === 'single') a[q.id] = q.options[0].label;
    if (q.type === 'multi') a[q.id] = [q.options[1].label];
    if (q.type === 'accord' || q.type === 'dosage') q.rows.forEach((r) => (a[r.id] = SCALES[q.type][1]));
    if (q.type === 'split') a[q.id] = { 'Construire le savoir': 3, 'Exercices ensemble': 3, "M'exercer seul(e)": 4 };
    if (q.type === 'open') a[q.id] = 'ok';
  });
  return a;
}

test('tout rempli = aucun problème', () => {
  assert.deepEqual(checkItems(questions, fullAnswers()), []);
});

test('tout est obligatoire', () => {
  const ids = checkItems(questions, {}).map((p) => p.id);
  assert.ok(ids.includes('A1') && ids.includes('A3') && ids.includes('C9') && ids.includes('D3') && ids.includes('E7'));
});

test('répartition : bloquée si le total ne fait pas 10', () => {
  const a = fullAnswers();
  a.D3 = { 'Construire le savoir': 3, 'Exercices ensemble': 3, "M'exercer seul(e)": 3 };
  assert.match(checkItems([byId.D3], a)[0].message, /10.*9/);
  a.D3["M'exercer seul(e)"] = 4;
  assert.deepEqual(checkItems([byId.D3], a), []);
  a.D3["M'exercer seul(e)"] = '';
  assert.match(checkItems([byId.D3], a)[0].message, /toutes les cases/);
  a.D3 = { 'Construire le savoir': 2.5, 'Exercices ensemble': 3.5, "M'exercer seul(e)": 4 };
  assert.match(checkItems([byId.D3], a)[0].message, /entiers/);
});

test('« autre » coché exige une précision', () => {
  const a = fullAnswers();
  a.E2 = ['autre'];
  assert.match(checkItems([byId.E2], a)[0].message, /Précise/);
  a['E2:autre'] = 'un jeu';
  assert.deepEqual(checkItems([byId.E2], a), []);
});

test('cleanAnswers retire les réponses à des questions disparues', () => {
  const a = { ...fullAnswers(), ZZ9: 'vieux', 'E2:autre': 'x' };
  const clean = cleanAnswers(definition, a);
  assert.equal(clean.ZZ9, undefined);
  assert.equal(clean['E2:autre'], 'x');
  assert.equal(clean.A3, SCALES.accord[1]);
});

// ----------------------------------------------------- statistiques, export

const rows = [
  { first_name: 'Ana', last_name: 'Zed', class_name: '4A', course_name: '4A Maths', answers: fullAnswers(), submitted_at: '2026-12-10T09:00:00Z' },
  { first_name: 'Bob', last_name: 'Yo', class_name: '4A', course_name: '4A Maths', answers: { ...fullAnswers(), A1: 'presque tout', C9: ['rien', 'refait une série'], E3: 'les "BEX"; vraiment' }, submitted_at: '2026-12-10T10:00:00Z' },
  { first_name: 'Cyd', last_name: 'Xu', class_name: '4A', course_name: '4A Maths', answers: null, submitted_at: null },
];

test('statistiques', () => {
  const stats = summarize(definition, rows);
  const a1 = stats.find((s) => s.question.id === 'A1');
  assert.equal(a1.count, 2);
  assert.deepEqual(a1.counts.map((c) => c.n), [1, 0, 0, 1]);
  const c9 = stats.find((s) => s.question.id === 'C9');
  assert.deepEqual(c9.counts.map((c) => c.n), [1, 1, 0, 1, 0]);
  const d3 = stats.find((s) => s.question.id === 'D3');
  assert.deepEqual(d3.parts.map((p) => p.mean), [3, 3, 4]);
  const grid = stats.find((s) => s.question.type === 'accord');
  assert.deepEqual(grid.rows[0].counts, [0, 2, 0, 0, 0]);
  const e3 = stats.find((s) => s.question.id === 'E3');
  assert.equal(e3.answers.length, 2);
  assert.equal(e3.answers[1].who, 'Bob Yo (4A)');
});

test('export CSV', () => {
  const csv = toCsv(definition, rows).split('\r\n');
  assert.equal(csv.length, 4);
  const head = csv[0].split(';');
  assert.deepEqual(head.slice(0, 5), ['Nom', 'Prénom', 'Classe', 'Cours', 'Envoyé le']);
  assert.ok(head.includes('A3') && head.includes('D10') && head.includes('E2 (précision)'));
  assert.ok(head.some((h) => h.startsWith('D3 Construire')));
  assert.ok(head.some((h) => h.startsWith('En maths')));
  assert.match(csv[2], /rien \+ refait une série/);
  assert.match(csv[2], /"les ""BEX""; vraiment"/);
  assert.match(csv[3], /pas encore répondu/);
});

console.log(`${passed} tests réussis${process.exitCode ? ', avec des échecs (voir ci-dessus)' : ''}.`);
