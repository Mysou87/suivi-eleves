// Un import, dans un processus Node NEUF, lancé par tools/serve.mjs (bouton
// « Mettre à jour maintenant » de l'administration).
//
// Pourquoi pas directement dans le serveur ? Node garde en mémoire le code
// chargé au démarrage : un serveur ouvert le matin importerait encore avec
// l'ancien parser après une correction (le 10/12/2026, « AB » relu en
// « abs » trois fois de suite). Ici, chaque import relit le code du disque.
//
// Le résultat sort sur la dernière ligne, précédée d'un repère.

import { importWorkbook, countInscriptions } from './run-import.mjs';

const MARKER = '@@IMPORT-RESULT@@'; // même repère dans serve.mjs

try {
  const { info, parsed, report } = await importWorkbook();
  process.stdout.write(
    '\n' +
      MARKER +
      JSON.stringify({
        file: info,
        inscriptions: countInscriptions(parsed),
        sheets: parsed.groups.length,
        steps: report.steps,
        warnings: report.warnings,
        errors: report.errors,
        importId: report.importId ?? null,
      }) +
      '\n'
  );
} catch (error) {
  process.stdout.write('\n' + MARKER + JSON.stringify({ fatal: error.message }) + '\n');
  process.exitCode = 1;
}
