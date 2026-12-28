import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The public MIT repo must never carry personal or couple-specific data.
 * User profiles, genders, wardrobes, nicknames and memberships live in Supabase.
 * The known personal account ids are stored here only as SHA-256 digests so
 * this test does not reintroduce them.
 */
const ROOT = process.cwd();
const SCAN_DIRS = ['src', 'app', 'supabase/migrations'];
const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|json|sql|md|css|txt|ya?ml)$/;

// SHA-256 of the known personal account ids (lower-case).
const PERSONAL_UUID_HASHES = new Set([
  'c4f8ee743d5028827aa62a0606e5c66470bf9153ca910116768165fad03e7ed1',
  '0b143af7fa2efb140b6af981ecc71efbb2a04fa25344d2a2255a6e6305a8703a',
  '3e7454f78a4800c86e95a371cae1f72d048bb91ccd2ade74a619b0c52f449e2a',
]);

// Personal mail domains, assembled so the literal never appears in the repo.
const PERSONAL_EMAIL_DOMAINS = [['ik', 'me'].join('.'), ['gmail', 'com'].join('.'), ['mail', 'grokbot', 'com'].join('.')];

// Names of hardcoded per-account or couple default maps.
const COUPLE_DEFAULT_MARKERS = [
  ['ACCOUNT', 'DEFAULT', 'GENDERS'].join('_'),
  ['user', 'gender', 'defaults'].join('_'),
  ['defaultOutfit', 'ForMember'].join(''),
  ['DEFAULT', 'MALE', 'OUTFIT'].join('_'),
  ['DEFAULT', 'FEMALE', 'OUTFIT'].join('_'),
  ['DEFAULT', 'PARTNER', 'OUTFIT'].join('_'),
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/gi;

function sha256(value: string) {
  return createHash('sha256').update(value.toLowerCase()).digest('hex');
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return TEXT_FILE.test(entry.name) ? [full] : [];
  });
}

function scan(rel: string, text: string): string[] {
  const hits: string[] = [];
  for (const marker of COUPLE_DEFAULT_MARKERS) {
    if (rel.includes(marker) || text.includes(marker)) hits.push(`${rel}: couple default "${marker}"`);
  }
  for (const [uuid] of text.matchAll(UUID)) {
    if (PERSONAL_UUID_HASHES.has(sha256(uuid))) hits.push(`${rel}: personal user id`);
  }
  for (const [, domain] of text.matchAll(EMAIL)) {
    if (PERSONAL_EMAIL_DOMAINS.includes(domain!.toLowerCase())) hits.push(`${rel}: personal email @${domain}`);
  }
  return hits;
}

describe('public repo hygiene', () => {
  it('has no personal emails, personal user ids or hardcoded couple defaults', () => {
    const hits = SCAN_DIRS.flatMap((dir) =>
      walk(path.join(ROOT, dir)).flatMap((file) => scan(path.relative(ROOT, file), readFileSync(file, 'utf8'))),
    );
    expect(hits).toEqual([]);
  });

  it('flags personal mail domains and couple default maps', () => {
    expect(scan('x.ts', `const e = 'someone@${PERSONAL_EMAIL_DOMAINS[1]}';`)).toHaveLength(1);
    expect(scan('x.ts', `export const ${COUPLE_DEFAULT_MARKERS[0]} = {};`)).toHaveLength(1);
    expect(scan('x.ts', "const e = 'player@example.com';")).toEqual([]);
  });
});
