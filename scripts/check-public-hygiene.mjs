#!/usr/bin/env node
/**
 * Public repository hygiene guard.
 *
 * Scans tracked files under src/, app/, supabase/migrations/, and scripts/
 * for personal email domains, known personal account UUIDs (matched only via
 * SHA-256 digests so no personal ID ever appears in plaintext), and banned
 * hardcoded per-account/couple default identifiers.
 *
 * Zero external dependencies — safe to run in CI and .githooks/pre-commit.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_ROOTS = ['src', 'app', 'supabase/migrations', 'scripts'];
const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|json|sql|md|css|txt|ya?ml)$/;

// SHA-256 digests of known personal account UUIDs (lower-case).
const PERSONAL_UUID_HASHES = new Set([
  'c4f8ee743d5028827aa62a0606e5c66470bf9153ca910116768165fad03e7ed1',
  '0b143af7fa2efb140b6af981ecc71efbb2a04fa25344d2a2255a6e6305a8703a',
  '3e7454f78a4800c86e95a371cae1f72d048bb91ccd2ade74a619b0c52f449e2a',
]);

// Assembled dynamically so literals never appear in the repo.
const PERSONAL_EMAIL_DOMAINS = new Set([
  ['ik', 'me'].join('.'),
  ['gmail', 'com'].join('.'),
  ['mail', 'grokbot', 'com'].join('.'),
]);

const BANNED_IDENTIFIERS = [
  ['ACCOUNT', 'DEFAULT', 'GENDERS'].join('_'),
  ['user', 'gender', 'defaults'].join('_'),
  ['defaultOutfit', 'ForMember'].join(''),
  ['DEFAULT', 'MALE', 'OUTFIT'].join('_'),
  ['DEFAULT', 'FEMALE', 'OUTFIT'].join('_'),
  ['DEFAULT', 'PARTNER', 'OUTFIT'].join('_'),
];

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/gi;

function sha256(value) {
  return createHash('sha256').update(value.toLowerCase()).digest('hex');
}

function getTrackedFiles() {
  const out = execFileSync('git', ['ls-files', '--', ...SCAN_ROOTS], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((rel) => rel.length > 0 && TEXT_FILE.test(rel));
}

function scanFile(rel, text) {
  const hits = [];
  for (const marker of BANNED_IDENTIFIERS) {
    if (rel.includes(marker) || text.includes(marker)) {
      hits.push(`${rel}: banned couple/account default identifier "${marker}"`);
    }
  }
  for (const [uuid] of text.matchAll(UUID_RE)) {
    if (PERSONAL_UUID_HASHES.has(sha256(uuid))) {
      hits.push(`${rel}: personal account UUID detected`);
    }
  }
  for (const [, domain] of text.matchAll(EMAIL_RE)) {
    if (domain && PERSONAL_EMAIL_DOMAINS.has(domain.toLowerCase())) {
      hits.push(`${rel}: personal email domain @${domain}`);
    }
  }
  return hits;
}

const files = getTrackedFiles();
const violations = [];
let scanned = 0;

for (const rel of files) {
  const full = path.join(ROOT, rel);
  if (!existsSync(full)) continue;
  scanned += 1;
  const text = readFileSync(full, 'utf8');
  violations.push(...scanFile(rel, text));
}

if (violations.length > 0) {
  console.error(`[hygiene] FAILED — ${violations.length} violation(s) across ${scanned} tracked files:`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`[hygiene] OK — 0 violations across ${scanned} tracked files.`);
