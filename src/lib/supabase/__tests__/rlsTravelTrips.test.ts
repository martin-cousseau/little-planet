import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES } from '@/features/travel/countries';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'supabase/migrations');
const MIGRATION_PATH = path.join(MIGRATIONS_DIR, '016_travel_trips.sql');
const GENERIC_PROXY_PATH = path.resolve(process.cwd(), 'app/api/supabase/route.ts');

const raw = readFileSync(MIGRATION_PATH, 'utf8');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();

function extractBlock(startPattern: RegExp, endPattern: RegExp): string {
  const startMatch = startPattern.exec(sql);
  expect(startMatch).not.toBeNull();
  const rest = sql.slice(startMatch!.index);
  const endMatch = endPattern.exec(rest);
  expect(endMatch).not.toBeNull();
  return rest.slice(0, endMatch!.index + endMatch![0].length);
}

describe('016_travel_trips.sql — migration hygiene, schema, RLS, triggers, Realtime & RPC', () => {
  it('has a unique migration number and leaves existing migrations 001–015 untouched', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const prefixes = files.map((name) => name.slice(0, 3));
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(prefixes.filter((prefix) => prefix === '016')).toHaveLength(1);
    for (let num = 1; num <= 15; num++) {
      const prefix = String(num).padStart(3, '0');
      expect(prefixes).toContain(prefix);
    }

    // Must never alter, drop, or touch the existing collaborative public.trips planner table.
    expect(sql).not.toMatch(/\bpublic\.trips\b/);
    // Must never add travel_trips or travel_sync_versions to the generic /api/supabase REST allowlist.
    const genericProxy = readFileSync(GENERIC_PROXY_PATH, 'utf8');
    expect(genericProxy).not.toContain('travel_trips');
    expect(genericProxy).not.toContain('travel_sync_versions');
  });

  it('uses fully rerunnable DDL for tables, indexes, functions, triggers, and policies', () => {
    expect([...sql.matchAll(/create table (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create (?:unique )?index (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create function /g)]).toEqual([]);

    for (const policy of [
      'travel_trips_identified_user',
      'travel_trips_select',
      'travel_trips_insert',
      'travel_trips_update',
      'travel_trips_delete',
      'travel_sync_versions_identified_user',
      'travel_sync_versions_select',
    ]) {
      expect(sql).toContain(`drop policy if exists ${policy} on`);
      expect(sql).toContain(`create policy ${policy} on`);
    }

    for (const trigger of [
      'travel_trips_before_write_trg',
      'travel_trips_touch',
      'travel_sync_insert_trg',
      'travel_sync_update_trg',
      'travel_sync_delete_trg',
    ]) {
      expect(sql).toContain(`drop trigger if exists ${trigger} on public.travel_trips;`);
      expect(sql).toContain(`create trigger ${trigger}`);
    }
  });

  it('always wraps auth.uid() and auth.jwt() inside scalar subqueries', () => {
    expect(sql).toContain('(select auth.uid())');
    expect(sql).toContain('(select auth.jwt())');
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });

  it('enables RLS on both tables and grants zero privileges to public or anon', () => {
    expect(sql).toContain('alter table public.travel_trips enable row level security;');
    expect(sql).toContain('alter table public.travel_sync_versions enable row level security;');
    expect(sql).toContain('revoke all on public.travel_trips from public, anon, authenticated;');
    expect(sql).toContain(
      'revoke all on public.travel_sync_versions from public, anon, authenticated;',
    );
    expect(sql).toContain('grant all on public.travel_trips to service_role;');
    expect(sql).toContain('grant all on public.travel_sync_versions to service_role;');

    // No grant statement may target anon or public.
    const grants = [...sql.matchAll(/grant\b[^;]+;/g)].map((m) => m[0]);
    expect(grants.length).toBeGreaterThan(0);
    for (const stmt of grants) {
      expect(stmt).not.toMatch(/\bto\b[^;]*\b(anon|public)\b/);
    }
  });

  it('requires identified (non-anonymous) authenticated users who are both owner and current space member', () => {
    const identifiedTrips = extractBlock(
      /create policy travel_trips_identified_user\b/,
      /;/,
    );
    expect(identifiedTrips).toContain('as restrictive');
    expect(identifiedTrips).toContain('for all to authenticated');
    expect(identifiedTrips).toContain("(select auth.jwt()) ->> 'is_anonymous'");
    expect(identifiedTrips).toContain("<> 'true'");

    const identifiedVersions = extractBlock(
      /create policy travel_sync_versions_identified_user\b/,
      /;/,
    );
    expect(identifiedVersions).toContain('as restrictive');
    expect(identifiedVersions).toContain("(select auth.jwt()) ->> 'is_anonymous'");

    for (const policyName of [
      'travel_trips_select',
      'travel_trips_insert',
      'travel_trips_update',
      'travel_trips_delete',
      'travel_sync_versions_select',
    ]) {
      const policy = extractBlock(new RegExp(`create policy ${policyName}\\b`), /;/);
      expect(policy).toContain('owner_id = (select auth.uid())');
      expect(policy).toContain('public.is_space_member(space_id)');
    }

    const insertPolicy = extractBlock(/create policy travel_trips_insert\b/, /;/);
    expect(insertPolicy).toContain("source = 'manual'");
    expect(insertPolicy).toContain('archived_at is null');
  });

  it('excludes source_fields and external_ref from all authenticated column grants', () => {
    const selectGrant = extractBlock(/grant select \([^;]+on public\.travel_trips to authenticated;/, /;/);
    const insertGrant = extractBlock(/grant insert \([^;]+on public\.travel_trips to authenticated;/, /;/);
    const updateGrant = extractBlock(/grant update \([^;]+on public\.travel_trips to authenticated;/, /;/);

    for (const grantStmt of [selectGrant, insertGrant, updateGrant]) {
      expect(grantStmt).not.toContain('source_fields');
      expect(grantStmt).not.toContain('external_ref');
    }

    // Client insert/update grants must also exclude server-controlled identity & metadata columns.
    for (const col of ['source', 'journey_ref', 'revision', 'created_at', 'updated_at']) {
      expect(insertGrant).not.toMatch(new RegExp(`\\b${col}\\b`));
      expect(updateGrant).not.toMatch(new RegExp(`\\b${col}\\b`));
    }
    expect(insertGrant).not.toMatch(/\barchived_at\b/);
    for (const col of ['id', 'space_id', 'owner_id']) {
      expect(updateGrant).not.toMatch(new RegExp(`\\b${col}\\b`));
    }
  });

  it('enforces identity immutability, server-controlled timestamps, and monotonic revision increment in triggers', () => {
    const fnMatch = raw.match(
      /create or replace function public\.travel_trips_before_write\(\)(.*?)\$\$(.*?)\$\$;/s,
    );
    expect(fnMatch).not.toBeNull();
    const header = fnMatch![1]!;
    const body = fnMatch![2]!;
    expect(header.toLowerCase()).toContain("set search_path = ''");

    // Server-controlled insert defaults
    expect(body).toContain('new.created_at := now();');
    expect(body).toContain('new.updated_at := new.created_at;');
    expect(body).toContain('new.revision := 1;');

    // Immutability check across all identity and provenance columns
    for (const col of [
      'new.id',
      'new.space_id',
      'new.owner_id',
      'new.created_at',
      'new.source',
      'new.external_ref',
      'new.journey_ref',
    ]) {
      expect(body).toContain(col);
    }
    expect(body).toContain("raise exception 'TRAVEL_IDENTITY_IMMUTABLE'");

    // Monotonic revision increment & server-controlled updated_at on update
    expect(body).toContain('new.revision := old.revision + 1;');
    expect(body).toContain('new.updated_at := now();');
    expect(sql).toContain('execute function public.touch_updated_at();');
    expect(sql).toContain(
      'revoke all on function public.travel_trips_before_write() from public, anon, authenticated;',
    );
  });

  it('enforces archive, paired coordinates, date range, and unique import provenance constraints', () => {
    // Archive rejects incomplete stays
    expect(sql).toContain(
      "constraint travel_trips_completed_ck check ( status <> 'completed' or end_date is not null )",
    );
    expect(sql).toContain(
      "constraint travel_trips_archive_ck check ( archived_at is null or (status = 'completed' and end_date is not null) )",
    );

    // Paired & bounded coordinates
    expect(sql).toContain(
      'constraint travel_trips_coordinates_ck check ( (lat is null and lng is null) or ( lat is not null and lng is not null and lat between -90 and 90 and lng between -180 and 180 ) )',
    );

    // Finite & ordered dates
    expect(sql).toContain(
      'constraint travel_trips_dates_ck check ( isfinite(start_date) and (end_date is null or isfinite(end_date)) and (end_date is null or end_date >= start_date) )',
    );

    // Manual trips have null refs (allowing multiple manual rows to coexist), while imports require unique 64-hex external_ref
    expect(sql).toContain(
      "constraint travel_trips_external_ref_ck check ( ( source = 'manual' and external_ref is null and journey_ref is null ) or ( source = 'nomads_import' and external_ref is not null and external_ref ~ '^[a-f0-9]{64}$' ) )",
    );
    expect(sql).toContain(
      'constraint travel_trips_import_key unique (space_id, source, external_ref)',
    );
    expect(sql).toContain(
      "constraint travel_trips_source_fields_ck check ( jsonb_typeof(source_fields) = 'object' and (source <> 'manual' or source_fields = '{}'::jsonb) )",
    );
    expect(sql).toContain('constraint travel_trips_revision_ck check ( revision > 0 )');
  });

  it('publishes ONLY public.travel_sync_versions to supabase_realtime (never travel_trips)', () => {
    expect(sql).toContain('alter table public.travel_sync_versions replica identity full;');
    expect(sql).toContain(
      "alter publication supabase_realtime add table public.travel_sync_versions",
    );
    expect(sql).toContain("and tablename = 'travel_sync_versions'");
    expect(sql).not.toMatch(/alter publication supabase_realtime add table public\.travel_trips\b/);

    // Sync bump trigger function has fixed empty search_path and restricted execute permissions.
    const syncFnMatch = raw.match(
      /create or replace function public\.bump_travel_sync_versions\(\)(.*?)\$\$(.*?)\$\$;/s,
    );
    expect(syncFnMatch).not.toBeNull();
    const syncHeader = syncFnMatch![1]!;
    expect(syncHeader.toLowerCase()).toContain('security definer');
    expect(syncHeader.toLowerCase()).toContain("set search_path = ''");
    expect(sql).toContain(
      'revoke all on function public.bump_travel_sync_versions() from public, anon, authenticated;',
    );
  });

  it('defines atomic archive_completed_travel_trips RPC with fixed search_path and stale/duplicate rejection', () => {
    const rpcMatch = raw.match(
      /create or replace function public\.archive_completed_travel_trips\((.*?)\$\$(.*?)\$\$;/s,
    );
    expect(rpcMatch).not.toBeNull();
    const header = rpcMatch![1]!;
    const body = rpcMatch![2]!;
    expect(header.toLowerCase()).toContain('returns integer');
    expect(header.toLowerCase()).toContain('security invoker');
    expect(header.toLowerCase()).toContain("set search_path = ''");

    expect(body).toContain('(select auth.uid())');
    expect(body).toContain("(select auth.jwt()) ->> 'is_anonymous'");
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('count(distinct target.id)');
    expect(body).toContain('if v_distinct <> v_expected then');
    expect(body).toContain("raise exception 'INVALID_TRAVEL_TARGETS'");
    expect(body).toContain('and t.revision = target.revision');
    expect(body).toContain("and t.status = 'completed'");
    expect(body).toContain('and t.archived_at is null');
    expect(body).toContain('if v_updated <> v_expected then');
    expect(body).toContain("raise exception 'TRAVEL_ARCHIVE_CONFLICT'");

    expect(sql).toContain(
      'revoke all on function public.archive_completed_travel_trips(uuid, jsonb) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.archive_completed_travel_trips(uuid, jsonb) to authenticated;',
    );
  });

  it('matches the exact 249 ISO 3166-1 alpha-2 codes in src/features/travel/countryCodes.json', () => {
    const arrayMatch = raw.match(/string_to_array\(\s*([\s\S]*?),\s*' '\s*\)/);
    expect(arrayMatch).not.toBeNull();
    const literals = [...arrayMatch![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    const sqlCodes = literals
      .join('')
      .trim()
      .split(/\s+/)
      .sort();

    expect(sqlCodes).toEqual([...COUNTRY_CODES].sort());
  });

  it('contains no personal identifiers, emails, or project secrets', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}/);
    expect(raw).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
  });
});
