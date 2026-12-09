// Vérifie l'installation des questionnaires (sql/questionnaires.sql) SANS rien
// écrire : tables présentes, illisibles avec la clé publique, fonctions en place.
// `node tools/check-surveys.mjs`
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../js/config.js';

const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let service = null;
try {
  const { SUPABASE_SERVICE_KEY } = await import('../js/config.local.js');
  if (SUPABASE_SERVICE_KEY) service = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
} catch {
  /* pas de clé locale : vérifications partielles */
}

const TEST_STUDENT = 'ad1cd925-4f25-4e2b-8748-1e148a3c79e2'; // fiche de test de Laureline
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '  ok ' : '  ✗  '} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

// 1. Tables présentes (clé privée) et colonne student_ids
if (service) {
  const s = await service.from('suivi_surveys').select('id, student_ids, status').limit(5);
  check(!s.error, 'table suivi_surveys présente (avec student_ids)', s.error?.message || `${s.data.length} questionnaire(s)`);
  const r = await service.from('suivi_survey_responses').select('id', { count: 'exact', head: true });
  check(!r.error, 'table suivi_survey_responses présente', r.error?.message || `${r.count} réponse(s)`);
} else {
  console.log('  (pas de clé privée : présence des tables non vérifiée)');
}

// 2. Clé publique : ni lecture ni écriture directes
const readS = await anon.from('suivi_surveys').select('id').limit(1);
check(Boolean(readS.error) || readS.data.length === 0, 'clé publique : questionnaires illisibles', readS.error?.message || 'aucune ligne visible');
const readR = await anon.from('suivi_survey_responses').select('id').limit(1);
check(Boolean(readR.error) || readR.data.length === 0, 'clé publique : réponses illisibles', readR.error?.message || 'aucune ligne visible');
const ins = await anon.from('suivi_survey_responses').insert({ survey_id: -1, student_id: TEST_STUDENT, answers: {} });
check(Boolean(ins.error), 'clé publique : écriture directe refusée', ins.error?.message);

// 3. Fonctions
const mine = await anon.rpc('suivi_my_surveys', { p_student_id: TEST_STUDENT });
check(!mine.error, 'suivi_my_surveys répond', mine.error?.message || `${mine.data.length} questionnaire(s) ouvert(s) pour la fiche de test`);

const bad = await anon.rpc('suivi_survey_list', { p_password: 'mauvais-mot-de-passe-de-test' });
check(/incorrect/i.test(bad.error?.message || ''), 'suivi_survey_list refuse un mauvais mot de passe', bad.error?.message);

const submit = await anon.rpc('suivi_survey_submit', { p_survey_id: -1, p_student_id: TEST_STUDENT, p_answers: {} });
check(/pas \(ou plus\) ouvert/.test(submit.error?.message || ''), 'suivi_survey_submit refuse un questionnaire inexistant', submit.error?.message);

const internal = await anon.rpc('suivi_survey_targets', { p_survey_id: 1 });
check(Boolean(internal.error), 'fonction interne suivi_survey_targets inaccessible', internal.error?.message);

console.log(failures ? `\n${failures} problème(s).` : '\nTout est en place.');
process.exitCode = failures ? 1 : 0;
