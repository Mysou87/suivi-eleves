// Bilans : lecture des blocs « Bilan 1 / 2 » et bonus d'une validation.
//   node tools/test-bilans.mjs            (feuille fictive + classeur réel, lecture seule)
//   node tools/test-bilans.mjs --fictif   (sans le classeur)

import { existsSync } from 'node:fs';
import XLSX from 'xlsx';
import { parseCourseSheet, parseWorkbook, parseBilanTotal } from '../js/parser.js';
import { bilanBonus, bilanPassed, countersAt } from '../js/rules.js';
import { studentFromCounters } from '../js/data.js';
import { WORKBOOK_PATH, SCHOOL_YEAR_START } from '../js/config.js';

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? 'ok ' : 'ÉCHEC'}  ${label}${ok ? '' : ` → ${JSON.stringify(actual)} au lieu de ${JSON.stringify(expected)}`}`);
}

// ------------------------------------------------------------ feuille fictive
const rows = [
  ['', '', '', '', 'DEVOIRS LIBRES'],
  ['', '', '', '', '07/09', '14/09'],
  ['A', 'Dupont', 'Jean', '', 'x', ''],
  ['B', 'Martin', 'Léa *', '', 'x', 'x'],
  ['C', 'Absent', 'Paul', '', '', ''],
  ['D', 'Erreur', 'Zoé', '', 'x', ''],
  [],
  ['', '', '', '', 'Bilan 1', '', '', '', '', '', '', 'Bilan 2'],
  ['', '', '', '', 'S', 'BX1', 'BX2', 'D+', 'Tot', '', '', 'S5', 'BEX2'],
  // ordre différent du bloc DL : retrouvé par nom + prénom
  ['B', 'Martin', 'Léa', '', 'A', 'A', 'ECA', '1', 'TI', '', '', 'A', ''],
  ['A', 'Dupont', 'Jean', '', '', 'ECA', 'ECA', '', 'JS', '', '', '0', '0'],
  ['D', 'Erreur', 'Zoé', '', '', 'AE', 'A', '', 'S'],
  ['C', 'Absent', 'Paul', '', '', '', '', '', 'abs'],
  [],
  ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'bilan n°1'],
];

const parsed = parseCourseSheet('5e Chimie A', rows, { startYear: SCHOOL_YEAR_START });
const by = (last) => parsed.students.find((s) => s.lastName === last);

check('blocs repérés par en-têtes (S, S5, D+ ignorés)', parsed.layout.bilans, [
  { number: 1, hasTotal: true, details: ['BX1', 'BX2'] },
  { number: 2, hasTotal: false, details: ['BEX2'] },
]);
check('Dupont : bilan 1 JS, détails lus', by('Dupont').bilans, [
  { number: 1, tot: 'JS', details: [{ label: 'BX1', value: 'ECA' }, { label: 'BX2', value: 'ECA' }] },
]);
check('Martin : « TI » ramené à « I »', by('Martin').bilans[0].tot, 'I');
check('aucun « TI » nulle part', JSON.stringify(parsed.students).includes('"TI"'), false);
check('« AE » (analyse d\'erreur) : case laissée vide', by('Erreur').bilans[0].details, [{ label: 'BX2', value: 'A' }]);
check('Absent : noté « abs »', by('Absent').bilans, [{ number: 1, tot: 'abs', details: [] }]);
check('bilan 2 vide (0) : pas de bilan 2', by('Dupont').bilans.some((b) => b.number === 2), false);

check('parseBilanTotal « Très insuffisant »', parseBilanTotal('Très insuffisant'), 'I');
check('parseBilanTotal « TB »', parseBilanTotal('TB'), 'TB');
check('« AB » = Assez bien, pas absent', parseBilanTotal('AB'), 'AB');
check('« abs » = absent', parseBilanTotal('abs'), 'abs');
check('Assez bien : réussi', bilanPassed({ tot: 'AB' }), true);
check('parseBilanTotal « non rendu »', parseBilanTotal('non rendu'), 'nr');
check('non rendu : pas réussi', bilanPassed({ tot: 'nr' }), false);
check('réussi dès JS', bilanPassed({ tot: 'JS' }), true);
check('raté : I', bilanPassed({ tot: 'I' }), false);
check('absent : pas réussi', bilanPassed({ tot: 'abs' }), false);

// ------------------------------------------------------------------- bonus
const dupont = by('Dupont');
check('bilan 1 ne compte pas en P1', bilanBonus(dupont, 1), 0);
check('bilan 1 compte en P2', bilanBonus(dupont, 2), 1);
check('bilan 1 compte encore en P3', bilanBonus(dupont, 3), 1);
check('bilan raté : aucun bonus', bilanBonus(by('Martin'), 3), 0);

const base = countersAt(dupont, null, 1);
const p2 = countersAt(dupont, null, 2);
check('+1 validation en P2', p2.validations - base.validations, 1);
check('BEX différentes inchangées (jamais recomptées)', p2.bexDiff, base.bexDiff);
check('compteur « bilans » exposé', p2.bilans, 1);

const bilan2 = { ...dupont, bilans: [...dupont.bilans, { number: 2, tot: 'TB', details: [] }] };
check('bilan 2 ne compte pas en P2', bilanBonus(bilan2, 2), 1);
check('bilans 1 et 2 en P3 : +2', bilanBonus(bilan2, 3), 2);

// Aller-retour par la base (suivi_counters.bilans)
const fromDb = studentFromCounters({ bex: [], missions: 0, depassements: 0, bilans: dupont.bilans });
check('relu depuis la base : même bonus', bilanBonus(fromDb, 2), 1);
check('base sans colonne bilans : aucun bonus', bilanBonus(studentFromCounters({}), 3), 0);

// ------------------------------------------------------------ classeur réel
if (!process.argv.includes('--fictif') && existsSync(WORKBOOK_PATH)) {
  const wb = XLSX.readFile(WORKBOOK_PATH, { cellDates: false });
  const sheets = wb.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true }),
  }));
  const result = parseWorkbook(sheets, { startYear: SCHOOL_YEAR_START });
  console.log('\nClasseur réel (lecture seule) :');
  const allowed = new Set(['I', 'JS', 'S', 'AB', 'B', 'TB', 'abs', 'nr', null]);
  result.groups.forEach((g) => {
    const graded = g.students.filter((s) => s.bilans.length);
    const passed = g.students.filter((s) => s.bilans.some(bilanPassed)).length;
    const blocks = g.layout.bilans.map((b) => `B${b.number}[${b.details.join(',')}${b.hasTotal ? ',Tot' : ''}]`).join(' ');
    console.log(`  ${g.sheetName.padEnd(15)} ${blocks || 'aucun bloc'} · ${graded.length} élève(s) avec un bilan, ${passed} réussi(s)`);
    g.students.forEach((s) =>
      s.bilans.forEach((b) => {
        if (!allowed.has(b.tot)) check(`${g.sheetName} ${s.lastName} : note de bilan inconnue`, b.tot, 'I/JS/S/B/TB/abs');
      })
    );
  });
  check('classeur réel : aucun « TI »', JSON.stringify(result.groups.map((g) => g.students)).includes('"TI"'), false);
}

console.log(`\n${failures === 0 ? 'Tous les contrôles passent.' : `${failures} contrôle(s) en échec.`}`);
process.exit(failures === 0 ? 0 : 1);
