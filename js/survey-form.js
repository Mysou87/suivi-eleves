// Affichage d'une étape de questionnaire (navigateur seulement). Utilisé par
// l'écran élève (app.js) et par l'aperçu du professeur (questionnaires.js).
import { SCALES, splitSum } from './survey.js';

/** texte sûr, avec **gras** */
export function richText(text) {
  const escaped = String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // espace insécable avant ? ! : ; (le signe ne part jamais seul à la ligne)
    .replace(/ ([?!:;])/g, ' $1');
}

function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

let uid = 0;

/**
 * Dessine une étape dans `container`.
 * options : { answers (modifié sur place), onChange(), problems [{id, message}] }
 */
export function renderStep(container, step, { answers, onChange = () => {}, problems = [] }) {
  container.innerHTML = '';
  const problemFor = (id) => problems.find((p) => p.id === id);
  const changed = () => onChange(answers);

  // Dès que l'élève corrige une question signalée, le message disparait.
  const clearProblem = (event) => {
    const block = event.target.closest('.survey-q.missing');
    if (!block || event.target.closest('.survey-row')) return; // lignes de grille : gérées à part
    block.classList.remove('missing');
    block.querySelector(':scope > .survey-problem')?.remove();
  };
  container.oninput = clearProblem;
  container.onchange = clearProblem;

  if (step.title) {
    const head = el('div', 'survey-step-head');
    head.append(el('h2', '', richText(step.title)));
    if (step.subtitle) head.append(el('p', 'muted small', richText(step.subtitle)));
    container.append(head);
  }

  step.items.forEach((item) => {
    if (item.type === 'text') {
      container.append(el('p', 'survey-text', richText(item.text)));
      return;
    }

    const block = el('div', `survey-q survey-${item.type}`);
    block.dataset.qid = item.id;
    if (item.text) block.append(el('p', 'survey-question', richText(item.text)));

    if (item.type === 'single' || item.type === 'multi') {
      renderChoices(block, item, answers, changed);
    } else if (item.type === 'accord' || item.type === 'dosage') {
      item.rows.forEach((row) => {
        const line = el('div', 'survey-row');
        line.dataset.qid = row.id;
        line.append(el('p', 'survey-row-text', richText(row.text)));
        line.append(
          scaleButtons(row.id, SCALES[item.type], answers[row.id], (value) => {
            answers[row.id] = value;
            line.classList.remove('missing');
            line.querySelector('.survey-problem')?.remove();
            changed();
          }, item.type)
        );
        const problem = problemFor(row.id);
        if (problem) {
          line.classList.add('missing');
          line.append(el('p', 'survey-problem', problem.message));
        }
        block.append(line);
      });
    } else if (item.type === 'split') {
      renderSplit(block, item, answers, changed);
    } else if (item.type === 'open') {
      const area = document.createElement('textarea');
      area.rows = 3;
      area.value = answers[item.id] || '';
      area.addEventListener('input', () => {
        answers[item.id] = area.value;
        changed();
      });
      block.append(area);
    }

    const problem = problemFor(item.id);
    if (problem) {
      block.classList.add('missing');
      block.append(el('p', 'survey-problem', problem.message));
    }
    container.append(block);
  });
}

function renderChoices(block, item, answers, changed) {
  const multi = item.type === 'multi';
  const name = `q${++uid}`;
  const list = el('div', 'survey-choices');
  const otherBox = document.createElement('input');
  otherBox.type = 'text';
  otherBox.className = 'survey-other';
  otherBox.placeholder = 'Précise…';
  otherBox.value = answers[`${item.id}:autre`] || '';
  otherBox.addEventListener('input', () => {
    answers[`${item.id}:autre`] = otherBox.value;
    changed();
  });

  const selected = () => (multi ? (Array.isArray(answers[item.id]) ? answers[item.id] : []) : [answers[item.id]]);
  const refreshOther = () => {
    const show = item.options.some((o) => o.other && selected().includes(o.label));
    otherBox.hidden = !show;
  };

  item.options.forEach((option) => {
    const label = el('label', 'survey-choice');
    const input = document.createElement('input');
    input.type = multi ? 'checkbox' : 'radio';
    input.name = name;
    input.value = option.label;
    input.checked = selected().includes(option.label);
    input.addEventListener('change', () => {
      if (multi) {
        const set = new Set(selected());
        if (input.checked) set.add(option.label);
        else set.delete(option.label);
        // garder l'ordre des options
        answers[item.id] = item.options.map((o) => o.label).filter((l) => set.has(l));
      } else {
        answers[item.id] = option.label;
      }
      refreshOther();
      changed();
    });
    label.append(input, el('span', '', richText(option.label)));
    list.append(label);
    if (option.other) list.append(otherBox);
  });
  refreshOther();
  block.append(list);
}

function scaleButtons(id, levels, current, onPick, kind) {
  const group = el('div', `survey-scale survey-scale-${kind}`);
  const name = `s${++uid}`;
  levels.forEach((level, index) => {
    const label = el('label', `survey-level${kind === 'accord' && index === levels.length - 1 ? ' unused' : ''}`);
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = level;
    input.checked = current === level;
    input.addEventListener('change', () => onPick(level));
    label.append(input, el('span', '', richText(level)));
    group.append(label);
  });
  return group;
}

function renderSplit(block, item, answers, changed) {
  if (!answers[item.id] || typeof answers[item.id] !== 'object') answers[item.id] = {};
  const values = answers[item.id];
  const total = el('p', 'survey-split-total');
  const refresh = () => {
    const sum = splitSum(item, answers);
    total.textContent = `Total : ${sum} h sur ${item.total}`;
    total.classList.toggle('ok', sum === item.total);
  };

  const grid = el('div', 'survey-split');
  item.parts.forEach((part) => {
    const label = el('label', 'survey-split-part');
    label.append(el('span', '', richText(part)));
    const wrap = el('span', 'survey-split-input');
    const input = document.createElement('input');
    input.type = 'number';
    input.inputMode = 'numeric';
    input.min = '0';
    input.max = String(item.total);
    input.step = '1';
    input.value = values[part] ?? '';
    input.addEventListener('input', () => {
      values[part] = input.value === '' ? '' : Number(input.value);
      refresh();
      changed();
    });
    wrap.append(input, document.createTextNode(' h'));
    label.append(wrap);
    grid.append(label);
  });
  block.append(grid, total);
  refresh();
}
