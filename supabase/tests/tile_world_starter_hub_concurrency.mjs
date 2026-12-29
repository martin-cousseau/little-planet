#!/usr/bin/env node
/**
 * Multi-session upgrade, concurrency, and transaction-atomicity tests for
 * migration 022 (LIT-170).
 *
 * Usage:
 *   TEST_DATABASE_URL=postgresql://postgres@localhost/postgres \
 *     node supabase/tests/tile_world_starter_hub_concurrency.mjs
 *
 * Needs psql and a superuser on a local PostgreSQL instance. Creates and drops
 * temporary scratch databases on that local server so it can apply real
 * migrations 001-021 before testing 022 under concurrent sessions.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const urlStr = process.env.TEST_DATABASE_URL;
if (!urlStr) throw new Error('Set TEST_DATABASE_URL to a disposable local database.');
const baseUrl = new URL(urlStr);
const host = baseUrl.searchParams.get('host') ?? baseUrl.hostname;
if (!['', 'localhost', '127.0.0.1', '[::1]'].includes(host) && !host.startsWith('/')) {
  throw new Error(`Refusing to run against ${host}: this suite creates temporary databases on localhost only.`);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migrationsDir = path.join(repoRoot, 'supabase/migrations');
const migration022Path = path.join(migrationsDir, '022_tile_world_starter_hub.sql');
const migration022Sql = readFileSync(migration022Path, 'utf8');

function dbUrlFor(dbName) {
  const u = new URL(baseUrl.toString());
  u.pathname = `/${dbName}`;
  return u.toString();
}

function psqlExec(dbUrl, args, input) {
  return execFileSync(
    'psql',
    [dbUrl, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args],
    {
      encoding: 'utf8',
      input,
      env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
}

/** One psql process, and with it one connection and one transaction at a time. */
class Session {
  #psql;
  #output = '';
  #waiting = null;

  constructor(dbUrl) {
    this.#psql = spawn(
      'psql',
      [dbUrl, '-X', '-q', '-A', '-t', '-v', 'VERBOSITY=terse'],
      {
        env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const onData = (chunk) => {
      this.#output += chunk;
      this.#settle();
    };
    this.#psql.stdout.setEncoding('utf8').on('data', onData);
    this.#psql.stderr.setEncoding('utf8').on('data', onData);
  }

  #settle() {
    const end = this.#waiting ? this.#output.indexOf(this.#waiting.marker) : -1;
    if (end < 0) return;
    const text = this.#output.slice(0, end).trim();
    this.#output = this.#output.slice(end + this.#waiting.marker.length);
    const { resolve } = this.#waiting;
    this.#waiting = null;
    const error = /ERROR:\s+(.*)/.exec(text)?.[1];
    resolve({ error, result: error ? undefined : text });
  }

  run(sql) {
    const marker = `--done-${randomUUID()}--`;
    const stmt = sql.trimEnd().endsWith(';') ? sql : `${sql};`;
    return new Promise((resolve) => {
      this.#waiting = { marker, resolve };
      this.#psql.stdin.write(`${stmt}\n\\echo ${marker}\n`);
    });
  }

  async ok(sql) {
    const { error, result } = await this.run(sql);
    assert.equal(error, undefined, `${error}\n${sql.slice(0, 300)}`);
    return result;
  }

  as(userId) {
    const claims = JSON.stringify({ sub: userId, role: 'authenticated', is_anonymous: false });
    return this.ok(`select set_config('request.jwt.claims', '${claims}', false); set role authenticated`);
  }

  resetRole() {
    return this.ok(`reset role; select set_config('request.jwt.claims', '', false)`);
  }

  close() {
    this.#psql.stdin.end('\\q\n');
  }
}

const STANDINS_SQL = `
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz default now(),
  is_anonymous boolean default false
);
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), auth.jwt() ->> 'sub'), '')::uuid;
$$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.jwt() to public, anon, authenticated, service_role;
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end;
$$;
`;

const migrationFilesUpTo21 = readdirSync(migrationsDir)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0, 3)) <= 21)
  .sort();

async function withScratchDb(fn) {
  const dbName = `lit170_conc_${randomBytes(6).toString('hex')}`;
  const dbUrl = dbUrlFor(dbName);
  psqlExec(baseUrl.toString(), ['-c', `create database ${dbName}`]);
  try {
    psqlExec(dbUrl, [], STANDINS_SQL);
    for (const file of migrationFilesUpTo21) {
      psqlExec(dbUrl, ['--single-transaction', '-f', path.join(migrationsDir, file)]);
    }
    await fn(dbUrl, dbName);
  } finally {
    try {
      psqlExec(baseUrl.toString(), [
        '-c',
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${dbName}' and pid <> pg_backend_pid()`,
      ]);
      psqlExec(baseUrl.toString(), ['-c', `drop database if exists ${dbName}`]);
    } catch {
      // Best-effort cleanup of scratch DB.
    }
  }
}

async function untilBlocked(admin, queryFilter = '') {
  for (let i = 0; i < 500; i += 1) {
    const n = Number(
      await admin.ok(
        `select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' ${queryFilter}`,
      ),
    );
    if (n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Expected a session to block on a lock, but none did.');
}

async function assertWorldIsTileWorld(admin, worldId, expectedSlug = 'university-coffee-atrium') {
  const ok = await admin.ok(`
    select exists (
      select 1
      from public.worlds w
      cross join public.starter_hub_world_spec() s
      where w.id = '${worldId}'
        and w.slug = '${expectedSlug}'
        and w.title = s.title
        and w.render_mode = 'modular_grid'
        and w.shell_asset_id is null
        and w.grid_width = 44
        and w.grid_height = 36
        and w.spawn_x = 20.50
        and w.spawn_y = 22.50
        and w.spawn_z = 0.00
        and w.floor_heightmap = s.floor_heightmap
        and w.wall_config = s.wall_config
        and w.is_default is true
    )
  `);
  assert.equal(ok, 't', `world ${worldId} did not match production tile world spec`);
}

const tests = {
  async 'in-flight old 001 bootstrap paused before worlds read/insert lands on tile world after 022 commits'() {
    await withScratchDb(async (dbUrl) => {
      const admin = new Session(dbUrl);
      const blocker = new Session(dbUrl);
      const oldBoot = new Session(dbUrl);
      const migrator = new Session(dbUrl);
      try {
        const warmUser = randomUUID();
        const raceUser = randomUUID();
        const spaceId = randomUUID();
        const inviteCode = 'RACE01234567';

        await admin.ok(`
          insert into auth.users (id) values ('${warmUser}'), ('${raceUser}');
          insert into public.spaces (id, invite_code) values ('${spaceId}', '${inviteCode}');
        `);

        // Warm PL/pgSQL cached plan for old 001 ensure_player_bootstrap in oldBoot session.
        await oldBoot.as(warmUser);
        await oldBoot.ok(`select public.ensure_player_bootstrap('Warm User')`);
        await oldBoot.resetRole();

        // Hold FOR UPDATE on the target unseeded space so old 001 ensure_player_bootstrap
        // enters the old function body and pauses deterministically right before reading/inserting worlds.
        await blocker.ok('begin');
        await blocker.ok(`select 1 from public.spaces where id = '${spaceId}' for update`);

        await oldBoot.as(raceUser);
        const pendingBoot = oldBoot.run(
          `select public.ensure_player_bootstrap('InFlight User', '${inviteCode}') ->> 'world_id'`,
        );
        await untilBlocked(admin, `and query like '%ensure_player_bootstrap%'`);

        // Apply and commit 022 while oldBoot is paused inside old 001 ensure_player_bootstrap.
        // 022 takes no lock on public.spaces, so it completes immediately without deadlocking.
        await migrator.ok(migration022Sql);

        // Release blocker so oldBoot resumes its already-executing old 001 INSERT INTO public.worlds.
        await blocker.ok('commit');
        const bootRes = await pendingBoot;
        assert.equal(bootRes.error, undefined, `in-flight bootstrap failed: ${bootRes.error}`);
        const raceWorldId = bootRes.result;
        assert.ok(raceWorldId, 'in-flight bootstrap did not return world_id');

        await assertWorldIsTileWorld(admin, raceWorldId);
        assert.equal(
          Number(await admin.ok(`select count(*) from public.world_placements where world_id = '${raceWorldId}'`)),
          16,
          'in-flight bootstrap should still seed 16 placements',
        );
      } finally {
        for (const s of [admin, blocker, oldBoot, migrator]) s.close();
      }
    });
  },

  async 'in-flight old 001 bootstrap already holding ROW EXCLUSIVE on worlds commits first and is migrated by 022 without deadlock'() {
    await withScratchDb(async (dbUrl) => {
      const admin = new Session(dbUrl);
      const oldBoot = new Session(dbUrl);
      const migrator = new Session(dbUrl);
      try {
        const userId = randomUUID();
        await admin.ok(`insert into auth.users (id) values ('${userId}')`);

        // Run old 001 ensure_player_bootstrap inside an open transaction so it inserts
        // a legacy shell_hybrid world and holds ROW EXCLUSIVE on public.worlds.
        await oldBoot.ok('begin');
        await oldBoot.as(userId);
        const bootJson = JSON.parse(await oldBoot.ok(`select public.ensure_player_bootstrap('Early InFlight')`));
        const worldId = bootJson.world_id;
        const spaceId = bootJson.space_id;

        // Start 022 in another session; CREATE OR REPLACE TRIGGER requests SHARE ROW EXCLUSIVE
        // on public.worlds and waits cleanly behind oldBoot's ROW EXCLUSIVE lock.
        const pendingMigration = migrator.run(migration022Sql);
        await untilBlocked(admin);

        // While 022 is queued for SHARE ROW EXCLUSIVE, oldBoot inserts another placement,
        // firing 020's bump_world_layout (FOR KEY SHARE / ROW SHARE on public.worlds).
        // Must NOT deadlock.
        await oldBoot.ok(`
          insert into public.world_placements
            (world_id, space_id, catalog_item_id, tile_x, tile_y, elevation, placed_by)
          values
            ('${worldId}', '${spaceId}', 'lp2_side_table', 12, 12, 0, '${userId}')
        `);
        await oldBoot.ok('commit');

        const migRes = await pendingMigration;
        assert.equal(migRes.error, undefined, `migration 022 failed: ${migRes.error}`);

        await assertWorldIsTileWorld(admin, worldId);
        assert.equal(
          Number(await admin.ok(`select count(*) from public.world_placements where world_id = '${worldId}'`)),
          17,
          'all 16 seeded + 1 extra placement must survive',
        );
      } finally {
        for (const s of [admin, oldBoot, migrator]) s.close();
      }
    });
  },

  async 'migration 022 does not block reads or concurrent 020 layout edits (no ACCESS EXCLUSIVE lock)'() {
    await withScratchDb(async (dbUrl) => {
      const admin = new Session(dbUrl);
      const migrator = new Session(dbUrl);
      const editor = new Session(dbUrl);
      try {
        const userId = randomUUID();
        const tableId = randomUUID();
        await admin.ok(`insert into auth.users (id) values ('${userId}')`);
        await editor.as(userId);
        const bootJson = JSON.parse(await editor.ok(`select public.ensure_player_bootstrap('Layout Editor')`));
        const worldId = bootJson.world_id;

        // Open an explicit transaction and run 022 without committing yet so all locks
        // acquired by 022 remain held during concurrent reads and 020 layout RPC writes.
        await migrator.ok('begin');
        await migrator.ok(migration022Sql);

        // Confirm 022 holds no ACCESS EXCLUSIVE lock on public.worlds.
        const accessExcl = Number(
          await admin.ok(`
            select count(*)
            from pg_locks
            where relation = 'public.worlds'::regclass
              and mode = 'AccessExclusiveLock'
              and granted
          `),
        );
        assert.equal(accessExcl, 0, '022 must not acquire AccessExclusiveLock on public.worlds');

        // Concurrent SELECT and 020 apply_world_layout_ops must succeed immediately without waiting.
        const ops = JSON.stringify([
          {
            op: 'furniture.insert',
            id: tableId,
            catalog_item_id: 'lp2_side_table',
            variant: 'oak',
            tile_x: 20,
            tile_y: 22,
            elevation: 0,
            rotation: 0,
            level_id: 'ground',
            host_key: null,
            host_x: null,
            host_y: null,
          },
        ]);
        const seenWorld = await editor.ok(`select id from public.worlds where id = '${worldId}'`);
        assert.equal(seenWorld, worldId);
        const rev = await editor.ok(`select revision from public.world_layouts where world_id = '${worldId}'`);
        // Since 026 only the server may write. The claims still say for whom.
        await editor.ok('reset role');
        const commitRes = await editor.ok(
          `select public.apply_world_layout_ops('${worldId}', ${rev}, '${randomUUID()}', 1, '${ops}') ->> 'committed_revision'`,
        );
        assert.equal(Number(commitRes), Number(rev) + 1);

        await migrator.ok('commit');
        await assertWorldIsTileWorld(admin, worldId);
        assert.equal(
          Number(await admin.ok(`select count(*) from public.world_placements where id = '${tableId}'`)),
          1,
        );

        // Also confirm rerunning 022 (replacing the existing trigger) never takes AccessExclusiveLock.
        await migrator.ok('begin');
        await migrator.ok(migration022Sql);
        const rerunAccessExcl = Number(
          await admin.ok(`
            select count(*)
            from pg_locks
            where relation = 'public.worlds'::regclass
              and mode = 'AccessExclusiveLock'
              and granted
          `),
        );
        assert.equal(rerunAccessExcl, 0, 'rerunning 022 must not acquire AccessExclusiveLock on public.worlds');
        await migrator.ok('commit');
      } finally {
        for (const s of [admin, migrator, editor]) s.close();
      }
    });
  },

  async 'in-flight old 001 bootstrap blocked behind 022 SHARE ROW EXCLUSIVE lands on tile world once 022 commits'() {
    await withScratchDb(async (dbUrl) => {
      const admin = new Session(dbUrl);
      const blocker = new Session(dbUrl);
      const oldBoot = new Session(dbUrl);
      const migrator = new Session(dbUrl);
      try {
        const raceUser = randomUUID();
        const spaceId = randomUUID();
        const inviteCode = 'RACE98765432';

        await admin.ok(`
          insert into auth.users (id) values ('${raceUser}');
          insert into public.spaces (id, invite_code) values ('${spaceId}', '${inviteCode}');
        `);

        // Pause old 001 ensure_player_bootstrap inside the old function body before reading/inserting worlds.
        await blocker.ok('begin');
        await blocker.ok(`select 1 from public.spaces where id = '${spaceId}' for update`);

        await oldBoot.as(raceUser);
        const pendingBoot = oldBoot.run(
          `select public.ensure_player_bootstrap('MidFlight User', '${inviteCode}') ->> 'world_id'`,
        );
        await untilBlocked(admin, `and query like '%ensure_player_bootstrap%'`);

        // Run 022 inside an open transaction so it holds SHARE ROW EXCLUSIVE on public.worlds.
        await migrator.ok('begin');
        await migrator.ok(migration022Sql);

        // Release spaces lock so oldBoot advances right into INSERT INTO public.worlds and waits on 022.
        await blocker.ok('commit');
        await untilBlocked(admin, `and query like '%ensure_player_bootstrap%'`);

        // Commit 022; oldBoot wakes up, reloads relcache, fires the BEFORE INSERT trigger, and inserts tile world.
        await migrator.ok('commit');
        const bootRes = await pendingBoot;
        assert.equal(bootRes.error, undefined, `mid-flight bootstrap failed: ${bootRes.error}`);
        await assertWorldIsTileWorld(admin, bootRes.result);
      } finally {
        for (const s of [admin, blocker, oldBoot, migrator]) s.close();
      }
    });
  },

  async 'outer runner transaction is preserved (no premature COMMIT) and standalone verification failures roll back atomically'() {
    await withScratchDb(async (dbUrl) => {
      const admin = new Session(dbUrl);
      const runner = new Session(dbUrl);
      try {
        const userId = randomUUID();
        const customTitleUser = randomUUID();
        await admin.ok(`insert into auth.users (id) values ('${userId}'), ('${customTitleUser}')`);
        await runner.as(userId);
        await runner.ok(`select public.ensure_player_bootstrap('Tx Test')`);
        await runner.resetRole();

        // Also seed a legacy starter hub with a customized title so we prove an
        // incomplete conversion that only clears shell_asset_id + switches render_mode
        // cannot slip past verification (even though it exits the stale-row predicate).
        await runner.as(customTitleUser);
        const customBoot = JSON.parse(await runner.ok(`select public.ensure_player_bootstrap('Custom Title')`));
        await runner.resetRole();
        await admin.ok(`update public.worlds set title = 'Our Cozy Cafe' where id = '${customBoot.world_id}'`);

        // Simulate MCP apply_migration / psql --single-transaction:
        // BEGIN -> run 022 -> txid_current() must remain identical -> ROLLBACK undoes everything.
        await runner.ok('begin');
        const txBefore = await runner.ok('select pg_current_xact_id()::text');
        await runner.ok(migration022Sql);
        const txAfter = await runner.ok('select pg_current_xact_id()::text');
        assert.equal(txAfter, txBefore, '022 must not prematurely commit the outer runner transaction');
        await runner.ok('rollback');

        assert.equal(
          await admin.ok(`select to_regprocedure('public.starter_hub_world_spec()') is null`),
          't',
          'rolling back outer transaction must undo 022 completely',
        );

        // Standalone (SQL Editor / autocommit) fault injections must raise our error and roll back atomically:
        const incompleteConversionSql = migration022Sql.replace(
          /update public\.worlds as w\s+set[\s\S]*?from public\.starter_hub_world_spec\(\) as spec/,
          `update public.worlds as w
  set
    render_mode = spec.render_mode,
    shell_asset_id = spec.shell_asset_id
  from public.starter_hub_world_spec() as spec`,
        );

        const faults = [
          [
            'skipped backfill row',
            migration022Sql.replace(
              "from public.starter_hub_world_spec() as spec\n  where (",
              "from public.starter_hub_world_spec() as spec\n  where false and (",
            ),
          ],
          [
            'incomplete conversion (only clears asset & switches render_mode, leaving legacy 24x20/spawn/empty jsonb)',
            incompleteConversionSql,
          ],
          [
            'missing JSON hub_id key in spec (NULL must not bypass IF)',
            migration022Sql.replace(
              '"hub_id": "sunlit-conservatory-coffee-loft",',
              '',
            ),
          ],
        ];

        for (const [label, brokenSql] of faults) {
          assert.notEqual(brokenSql, migration022Sql, `fault injection did not mutate SQL for: ${label}`);
          const res = await runner.run(brokenSql);
          assert.ok(
            res.error && res.error.includes('022_tile_world_starter_hub:'),
            `expected 022 verification failure for [${label}], got: ${JSON.stringify(res)}`,
          );
          assert.equal(
            await admin.ok(`select to_regprocedure('public.starter_hub_world_spec()') is null`),
            't',
            `standalone rollback failed to undo starter_hub_world_spec() for [${label}]`,
          );
          assert.equal(
            await admin.ok(`
              select exists (
                select 1 from public.worlds
                where slug = 'university-coffee-atrium'
                  and render_mode = 'shell_hybrid'
                  and shell_asset_id = 'university_coffee_atrium_v1'
                  and grid_width = 24 and grid_height = 20
              )
            `),
            't',
            `standalone rollback did not preserve legacy world for [${label}]`,
          );
        }

        // Also confirm 022 succeeds even when caller has an empty search_path.
        await runner.ok(`set search_path = ''`);
        await runner.ok(migration022Sql);
        await runner.ok(`reset search_path`);
      } finally {
        for (const s of [admin, runner]) s.close();
      }
    });
  },
};

let failed = 0;
for (const [name, testFn] of Object.entries(tests)) {
  try {
    await testFn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n${error.stack}`);
  }
}

if (failed > 0) process.exitCode = 1;
else console.log('ALL TILE_WORLD_STARTER_HUB_CONCURRENCY_TESTS_PASSED');
