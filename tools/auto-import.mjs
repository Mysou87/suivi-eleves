// Import AUTOMATIQUE, lancé par la tâche planifiée Windows « Suivi élèves -
// mise à jour » (à l'ouverture de session + toutes les 2 heures).
//   node tools/auto-import.mjs
//
// Deux sécurités par rapport à l'import manuel :
//  1. fichier INCHANGÉ depuis le dernier import → rien n'est envoyé ;
//  2. fichier PLUS ANCIEN que le dernier importé (OneDrive pas encore
//     synchronisé au démarrage, copie ancienne…) → rien n'est envoyé : l'import
//     écrit des valeurs absolues et ferait redescendre des compteurs. Le passage
//     suivant réessaiera.
//
// Chaque passage ajoute une ligne à logs/auto-import.log (ignoré par git).

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  workbookInfo,
  readWorkbook,
  syncParsed,
  writeClient,
  lastImportedFileTime,
  countInscriptions,
} from './run-import.mjs';
import { SUPABASE_URL } from '../js/config.js';

// Au réveil du PC (sortie de veille), le réseau met parfois une ou deux minutes
// à revenir : on attend qu'il réponde avant d'importer (« fetch failed » sinon).
const NETWORK_WAIT_MS = 5 * 60 * 1000;
const NETWORK_RETRY_MS = 20 * 1000;

const LOG = join(dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'auto-import.log');
const KEEP_LINES = 1000;

async function log(message) {
  const stamp = new Date().toLocaleString('fr-BE', { dateStyle: 'short', timeStyle: 'short' });
  const line = `${stamp}  ${message}\n`;
  process.stdout.write(line);
  await mkdir(dirname(LOG), { recursive: true });
  await appendFile(LOG, line, 'utf8');
}

/** Le journal ne grossit pas indéfiniment : on garde les dernières lignes. */
async function trimLog() {
  try {
    const lines = (await readFile(LOG, 'utf8')).split('\n');
    if (lines.length > KEEP_LINES + 100) {
      await writeFile(LOG, lines.slice(-KEEP_LINES).join('\n'), 'utf8');
    }
  } catch {
    /* pas encore de journal */
  }
}

/** Attend que Supabase réponde (n'importe quel statut HTTP = réseau OK). */
async function waitForNetwork() {
  const deadline = Date.now() + NETWORK_WAIT_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/`, { signal: AbortSignal.timeout(10000) });
      return attempt;
    } catch {
      if (Date.now() + NETWORK_RETRY_MS > deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, NETWORK_RETRY_MS));
    }
  }
}

async function main() {
  const attempts = await waitForNetwork();
  if (attempts === null) {
    await log('ÉCHEC  pas de connexion internet après 5 minutes d\'attente, prochain essai au passage suivant');
    return 1;
  }
  if (attempts > 1) {
    await log(`ATTENTE  réseau revenu après ${attempts} essais`);
  }

  const info = await workbookInfo();
  if (!info.exists) {
    await log(`ÉCHEC  classeur introuvable : ${info.path}`);
    return 1;
  }

  const fileTime = new Date(info.modifiedAt).getTime();
  const lastTime = await lastImportedFileTime(await writeClient());

  if (process.argv.includes('--force')) {
    // envoi quoi qu'il arrive (équivalent du bouton de l'admin)
  } else if (lastTime !== null && fileTime === lastTime) {
    await log('—      classeur inchangé depuis le dernier import, rien à envoyer');
    return 0;
  } else if (lastTime !== null && fileTime < lastTime) {
    await log(
      `ATTENTE  le classeur trouvé (enregistré le ${new Date(fileTime).toLocaleString('fr-BE')}) ` +
        `est plus ancien que le dernier importé (${new Date(lastTime).toLocaleString('fr-BE')}) : ` +
        'rien envoyé, OneDrive n\'a sans doute pas fini de synchroniser'
    );
    return 0;
  }

  const started = Date.now();
  const parsed = await readWorkbook(info.path);
  const report = await syncParsed(parsed, info.name, info.modifiedAt);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  if (report.errors.length) {
    await log(`ÉCHEC  ${report.errors.length} erreur(s) : ${report.errors.join(' | ')}`);
    return 1;
  }
  await log(
    `OK     ${countInscriptions(parsed)} inscriptions, ` +
      `${report.steps.historyAdded ?? 0} élève(s) avec du nouveau (${seconds} s)`
  );
  return 0;
}

let code;
try {
  code = await main();
} catch (error) {
  await log(`ÉCHEC  ${error.message}`);
  code = 1;
}
await trimLog();
// Pas de process.exit() : sous Windows, quitter de force pendant que les
// connexions réseau se ferment fait planter Node (assertion libuv).
process.exitCode = code;
