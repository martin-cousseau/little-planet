#!/usr/bin/env node
/**
 * Extracts the single authored pet adoption pricing constants from the latest
 * numbered SQL migrations defining `public.pet_adoption_cost()` and
 * `public.pet_adoption_death_surcharge()` and writes (or checks)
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

function makeIntegerFnRegex(fnName) {
  return new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${fnName}\\s*\\(\\s*\\)\\s+returns\\s+integer[\\s\\S]*?as\\s+\\$\\$([\\s\\S]*?)\\$\\$`,
    'gi',
  );
}

function extractLatestIntegerFunction(fnName, rootDir = ROOT) {
  const migrationsDir = path.join(rootDir, 'supabase', 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .sort((a, b) => Number(a.slice(0, 3)) - Number(b.slice(0, 3)) || a.localeCompare(b));

  const fnRe = makeIntegerFnRegex(fnName);
  let latest = null;
  for (const file of files) {
    const raw = readFileSync(path.join(migrationsDir, file), 'utf8');
    const stripped = raw.replace(/--.*$/gm, '');
    const matches = [...stripped.matchAll(fnRe)];
    if (matches.length === 0) continue;
    const body = matches[matches.length - 1][1].trim();
    const literalMatch = /^select\s+(\d+)\s*;?$/i.exec(body);
    if (!literalMatch) {
      throw new Error(
        `Expected public.${fnName}() in ${file} to contain a single positive integer literal (SELECT <n>), got: ${body}`,
      );
    }
    const value = Number(literalMatch[1]);
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Invalid integer constant "${literalMatch[1]}" for public.${fnName}() in ${file}`);
    }
    latest = { file, value };
  }

  if (!latest) {
    throw new Error(`Could not find public.${fnName}() in supabase/migrations/`);
  }
  return latest;
}

export function extractLatestPetAdoptionCost(rootDir = ROOT) {
  const { file, value } = extractLatestIntegerFunction('pet_adoption_cost', rootDir);
  return { file, cost: value };
}

export function extractLatestPetAdoptionDeathSurcharge(rootDir = ROOT) {
  const { file, value } = extractLatestIntegerFunction('pet_adoption_death_surcharge', rootDir);
  return { file, surcharge: value };
}

export function extractLatestPetPricing(rootDir = ROOT) {
  const base = extractLatestPetAdoptionCost(rootDir);
  const surcharge = extractLatestPetAdoptionDeathSurcharge(rootDir);
  return {
    baseFile: base.file,
    cost: base.cost,
    surchargeFile: surcharge.file,
    surcharge: surcharge.surcharge,
  };
}

export function renderPetAdoptionCostModule({ baseFile, cost, surchargeFile, surcharge }) {
  const sources =
    baseFile === surchargeFile
      ? `supabase/migrations/${baseFile}`
      : `supabase/migrations/${baseFile} and supabase/migrations/${surchargeFile}`;
  return [
    `// Generated from ${sources} by scripts/generate-pet-price.mjs.`,
    '// Do not edit by hand; update public.pet_adoption_cost() or public.pet_adoption_death_surcharge() in a new migration and re-run the generator.',
    '',
    `export const PET_ADOPTION_COST = ${cost} as const;`,
    `export const PET_ADOPTION_DEATH_SURCHARGE = ${surcharge} as const;`,
    '',
  ].join('\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const pricing = extractLatestPetPricing(ROOT);
  const expected = renderPetAdoptionCostModule(pricing);

  if (checkOnly) {
    let actual = '';
    try {
      actual = readFileSync(OUTPUT_PATH, 'utf8');
    } catch {
      console.error(
        `[pet-price] Missing ${path.relative(ROOT, OUTPUT_PATH)}. Run node scripts/generate-pet-price.mjs.`,
      );
      process.exit(1);
    }
    if (actual !== expected) {
      console.error(
        `[pet-price] ${path.relative(ROOT, OUTPUT_PATH)} is out of sync with supabase/migrations/${pricing.baseFile} (cost=${pricing.cost}) and supabase/migrations/${pricing.surchargeFile} (surcharge=${pricing.surcharge}). Run node scripts/generate-pet-price.mjs.`,
      );
      process.exit(1);
    }
    console.log(
      `[pet-price] OK — PET_ADOPTION_COST=${pricing.cost} (${pricing.baseFile}), PET_ADOPTION_DEATH_SURCHARGE=${pricing.surcharge} (${pricing.surchargeFile}).`,
    );
    return;
  }

  writeFileSync(OUTPUT_PATH, expected, 'utf8');
  console.log(
    `[pet-price] Wrote ${path.relative(ROOT, OUTPUT_PATH)} (PET_ADOPTION_COST=${pricing.cost} from ${pricing.baseFile}, PET_ADOPTION_DEATH_SURCHARGE=${pricing.surcharge} from ${pricing.surchargeFile}).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
