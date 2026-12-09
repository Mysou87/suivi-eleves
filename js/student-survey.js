// Questionnaires côté élève : invitation sur le tableau de bord, puis
// remplissage étape par étape. Le brouillon reste sur l'appareil (localStorage)
// jusqu'à l'envoi ; l'envoi est définitif (la base refuse une 2e réponse).
import { checkItems, cleanAnswers, questionsOf } from './survey.js';
import { renderStep, richText } from './survey-form.js';

const $ = (id) => document.getElementById(id);

const draftKey = (surveyId, studentId) => `suivi-questionnaire-${surveyId}-${studentId}`;

function readDraft(surveyId, studentId) {
  try {
    return JSON.parse(localStorage.getItem(draftKey(surveyId, studentId))) || null;
  } catch {
    return null;
  }
}

function writeDraft(surveyId, studentId, draft) {
  try {
    if (draft) localStorage.setItem(draftKey(surveyId, studentId), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(surveyId, studentId));
  } catch {
    /* navigation privée : pas de brouillon, tant pis */
  }
}

/**
 * Cherche les questionnaires à remplir et affiche l'invitation.
 * Silencieux si la base n'est pas encore prête (fonction absente, hors ligne).
 */
export async function initSurveys(db, student) {
  const box = $('survey-invites');
  if (!box) return;
  let surveys = [];
  try {
    const { data, error } = await db.rpc('suivi_my_surveys', { p_student_id: student.id });
    if (error) return;
    surveys = data || [];
  } catch {
    return;
  }

  const render = () => {
    box.innerHTML = '';
    box.hidden = !surveys.length;
    surveys.forEach((survey) => {
      const card = document.createElement('section');
      card.className = 'card survey-invite';
      const started = readDraft(survey.id, student.id);
      card.innerHTML =
        `<h2>📝 Questionnaire à remplir</h2>` +
        `<p><strong>${richText(survey.title)}</strong></p>`;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = started ? 'Continuer' : 'Répondre';
      button.addEventListener('click', () =>
        openSurvey(db, student, survey, () => {
          surveys = surveys.filter((s) => s.id !== survey.id);
          render();
        })
      );
      card.append(button);
      box.append(card);
    });
  };
  render();
}

function openSurvey(db, student, survey, onSent) {
  const definition = survey.definition;
  const steps = definition.steps || [];
  const draft = readDraft(survey.id, student.id) || {};
  const state = {
    step: Math.min(Math.max(0, draft.step || 0), steps.length - 1),
    answers: cleanAnswers(definition, draft.answers),
    problems: [],
  };

  const save = () => writeDraft(survey.id, student.id, { step: state.step, answers: state.answers });

  $('app').hidden = true;
  $('survey').hidden = false;
  $('survey-title').innerHTML = richText(definition.title || survey.title);
  $('survey-subtitle').innerHTML = richText(definition.subtitle || '');
  $('survey-subtitle').hidden = !definition.subtitle;
  $('survey-error').hidden = true;
  $('survey-body').hidden = false;
  $('survey-nav').hidden = false;
  $('survey-done').hidden = true;
  $('survey-note').hidden = false;
  $('survey-later').hidden = false;

  const back = () => {
    $('survey').hidden = true;
    $('app').hidden = false;
    window.scrollTo(0, 0);
  };

  const show = () => {
    const last = state.step === steps.length - 1;
    $('survey-step').textContent = `Étape ${state.step + 1} sur ${steps.length}`;
    $('survey-progress-bar').style.width = `${Math.round(((state.step + 1) / steps.length) * 100)}%`;
    renderStep($('survey-body'), steps[state.step], {
      answers: state.answers,
      problems: state.problems,
      onChange: save,
    });
    $('survey-prev').hidden = state.step === 0;
    $('survey-next').textContent = last ? 'Envoyer mes réponses' : 'Suivant';
  };

  const scrollToProblem = () => {
    const first = $('survey-body').querySelector('.missing');
    (first || $('survey')).scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  $('survey-prev').onclick = () => {
    state.problems = [];
    state.step -= 1;
    save();
    show();
    window.scrollTo(0, 0);
  };

  $('survey-next').onclick = async () => {
    state.problems = checkItems(steps[state.step].items, state.answers);
    if (state.problems.length) {
      show();
      scrollToProblem();
      return;
    }

    if (state.step < steps.length - 1) {
      state.step += 1;
      save();
      show();
      window.scrollTo(0, 0);
      return;
    }

    // Dernière étape : on revérifie tout (un brouillon ancien peut être incomplet).
    const all = checkItems(questionsOf(definition), state.answers);
    if (all.length) {
      const stepIndex = steps.findIndex((s) =>
        checkItems(s.items, state.answers).length > 0
      );
      state.step = Math.max(0, stepIndex);
      state.problems = checkItems(steps[state.step].items, state.answers);
      show();
      scrollToProblem();
      return;
    }

    if (!confirm("Après l'envoi, tu ne pourras plus modifier tes réponses. On envoie ?")) return;

    const button = $('survey-next');
    button.disabled = true;
    button.textContent = 'Envoi…';
    const { error } = await db.rpc('suivi_survey_submit', {
      p_survey_id: survey.id,
      p_student_id: student.id,
      p_answers: state.answers,
    });
    button.disabled = false;

    if (error && !/déjà répondu/.test(error.message)) {
      $('survey-error').textContent = `L'envoi n'a pas fonctionné : ${error.message} Tes réponses sont gardées sur cet appareil, réessaie dans un moment.`;
      $('survey-error').hidden = false;
      show();
      return;
    }

    writeDraft(survey.id, student.id, null);
    $('survey-body').hidden = true;
    $('survey-nav').hidden = true;
    $('survey-error').hidden = true;
    $('survey-step').textContent = '';
    $('survey-progress-bar').style.width = '100%';
    $('survey-done').hidden = false;
    $('survey-note').hidden = true;
    $('survey-later').hidden = true;
    onSent();
    window.scrollTo(0, 0);
  };

  $('survey-later').onclick = back;
  $('survey-return').onclick = back;

  show();
  window.scrollTo(0, 0);
}
