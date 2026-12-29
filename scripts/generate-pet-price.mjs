#!/usr/bin/env node
/**
 * Extracts the single authored pet adoption price from the latest numbered SQL
 * migration defining `public.pet_adoption_cost()` and writes (or checks)
 * `src/lib/petAdoptionCost.ts`.
 *
 * Usage:
 *   node scripts/generate-pet-price.mjs          # regenerate src/lib/petAdoptionCost.ts
 *   node scripts/generate-pet-price.mjs --check  # exit 1 if out of sync
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const OUTPUT_PATH = path.join(ROOT, 'src', 'lib', 'petAdoptionCost.ts');

const MIGRATION_FILE_RE = /^(\d{3})_.*\.sql$/;
const FN_RE =
  /create\s+(?:or\s+replace\s+)?function\s+public\.pet_adoption_cost\s*\(\s*\)\s+returns\s+integer[\s\S]*?as\s+\$\$([\s\S]*?)\$\$/gi;

export function extractLatestPetAdoptionCost(rootDir = ROOT) {
  const migrationsDir = path.join(rootDir, 'supabase', 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .sort((a, b) => Number(a.slice(0, 3)) - Number(b.slice(0, 3)) || a.localeCompare(b));

  let latest = null;
  for (const file of files) {
    const raw = readFileSync(path.join(migrationsDir, file), 'utf8');
    const stripped = raw.replace(/--.*$/gm, '');
    const matches = [...stripped.matchAll(FN_RE)];
    if (matches.length === 0) continue;
    const body = matches[matches.length - 1][1].trim();
    const literalMatch = /^select\s+(\d+)\s*;?$/i.exec(body);
    if (!literalMatch) {
      throw new Error(
        `Expected public.pet_adoption_cost() in ${file} to contain a single positive integer literal (SELECT <n>), got: ${body}`,
      );
    }
    const cost = Number(literalMatch[1]);
    if (!Number.isSafeInteger(cost) || cost <= 0) {
      throw new Error(`Invalid pet adoption cost "${literalMatch[1]}" in ${file}`);
    }
    latest = { file, cost };
  }

  if (!latest) {
    throw new Error('Could not find public.pet_adoption_cost() in supabase/migrations/');
  }
  return latest;
}

export function renderPetAdoptionCostModule({ file, cost }) {
  return [
    `// Generated from supabase/migrations/${file} by scripts/generate-pet-price.mjs.`,
    '// Do not edit by hand; update public.pet_adoption_cost() in a new migration and re-run the generator.',
    '',
    `export const PET_ADOPTION_COST = ${cost} as const;`,
    '',
  ].join('\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const latest = extractLatestPetAdoptionCost(ROOT);
  const expected = renderPetAdoptionCostModule(latest);

  if (checkOnly) {
    let actual = '';
    try {
      actual = readFileSync(OUTPUT_PATH, 'utf8');
    } catch {
      console.error(`[pet-price] Missing ${path.relative(ROOT, OUTPUT_PATH)}. Run node scripts/generate-pet-price.mjs.`);
      process.exit(1);
    }
    if (actual !== expected) {
      console.error(
        `[pet-price] ${path.relative(ROOT, OUTPUT_PATH)} is out of sync with supabase/migrations/${latest.file} (cost=${latest.cost}). Run node scripts/generate-pet-price.mjs.`,
      );
      process.exit(1);
    }
    console.log(
      `[pet-price] OK — PET_ADOPTION_COST=${latest.cost} matches supabase/migrations/${latest.file}.`,
    );
    return;
  }

  writeFileSync(OUTPUT_PATH, expected, 'utf8');
  console.log(
    `[pet-price] Wrote ${path.relative(ROOT, OUTPUT_PATH)} (PET_ADOPTION_COST=${latest.cost} from ${latest.file}).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
