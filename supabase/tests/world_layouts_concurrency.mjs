#!/usr/bin/env node
/**
 * Two and more real connections against migrations 020, 023, 024, 025 and 026 (LIT-157, LIT-161, LIT-162, LIT-163, LIT-164):
 * conflicting commits, commits against direct writes, moving against deleting, and structure/platform edits.
 *
 * Usage:
 *   TEST_DATABASE_URL=postgresql://postgres@localhost/postgres \
 *     node supabase/tests/world_layouts_concurrency.mjs
 *
 * Needs psql and a superuser. Unlike the .sql suites this has to commit, so it
 * only talks to a database on this machine, and removes what it has created.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable local database.');
const { hostname, searchParams } = new URL(url);
const host = searchParams.get('host') ?? hostname;
if (!['', 'localhost', '127.0.0.1', '[::1]'].includes(host) && !host.startsWith('/')) {
  throw new Error(`Refusing to run against ${host}: this suite commits, so it is for local databases only.`);
}

/** One psql process, and with it one connection and one transaction at a time. */
class Session {
  #psql = spawn('sh', ['-c', 'exec psql "$0" -X -q -A -t -v VERBOSITY=terse 2>&1', url]);
  #output = '';
  #waiting = null;

  constructor() {
    this.#psql.stdout.setEncoding('utf8').on('data', (chunk) => {
      this.#output += chunk;
      this.#settle();
    });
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

  /** Resolves with the last value or the error message. Never rejects. */
  run(sql) {
    const marker = `--done-${randomUUID()}--`;
    return new Promise((resolve) => {
      this.#waiting = { marker, resolve };
      this.#psql.stdin.write(`${sql};\n\\echo ${marker}\n`);
    });
  }

  async ok(sql) {
    const { error, result } = await this.run(sql);
    assert.equal(error, undefined, `${error}\n${sql}`);
    return result;
  }

  as(userId) {
    const claims = JSON.stringify({ sub: userId, role: 'authenticated' });
    return this.ok(`select set_config('request.jwt.claims', '${claims}', false)`);
  }

  close() {
    this.#psql.stdin.end('\\q\n');
  }
}

const owner = randomUUID();
const member = randomUUID();
const space = randomUUID();
const world = randomUUID();
const admin = new Session();
const a = new Session();
const b = new Session();

const insert = (id, x) => ({
  op: 'furniture.insert', id, catalog_item_id: 'lp2_side_table', variant: 'oak', tile_x: x, tile_y: 20,
  elevation: 0, rotation: 0, level_id: 'ground', host_key: null, host_x: null, host_y: null,
});
const recolor = (id, variant) => ({ op: 'furniture.update', id, variant });
const move = (object_id, pos_x) => ({
  op: 'object.set', object_id, level_id: 'ground', pos_x, pos_y: 20, rotation: 0, host_key: null,
});
/** Only the number of the revision, so that results stay short. */
const commit = (revision, ops, mutation = randomUUID()) =>
  `select public.apply_world_layout_ops('${world}', ${revision}, '${mutation}', 1, '${JSON.stringify(ops)}') ->> 'committed_revision'`;
const destroy = (object, revision, children = []) =>
  `select public.delete_layout_object_permanently('${world}', '${object}', ${revision}, '{${children}}', '${randomUUID()}') ->> 'revision'`;
const reset = (id = randomUUID()) =>
  `select public.reset_world_layout('${world}', '${id}') ->> 'committed_revision'`;
/** The server asks for a preview, and has exactly that saved. Both are transactions of their own. */
const write = (action, request, approved = null, actor = member) =>
  `begin; set local role service_role; select public.write_world_layout('${actor}', '${action}', ` +
  `'${JSON.stringify({ p_world_id: world, ...request })}', ${approved ? `'${approved}'` : 'null'}); commit`;
const edit = (at, ops, mutation = randomUUID()) => ({
  p_expected_revision: at, p_mutation_id: mutation, p_base_version: 1, p_ops: ops,
});
const revision = async () =>
  Number(await admin.ok(`select revision from public.world_layouts where world_id = '${world}'`));
const count = async (query) => Number(await admin.ok(`select count(*) from ${query}`));

/** Resolves once somebody waits for a lock, so that no test depends on timing. */
async function untilBlocked() {
  for (let i = 0; i < 500; i++) {
    if (await count(`pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Nobody is waiting for a lock.');
}

/** Runs `first` in an open transaction, lets `second` run into it, then commits. */
async function overlap(first, second) {
  await a.ok('begin');
  const before = await a.run(first);
  const pending = b.run(second);
  await untilBlocked();
  await a.ok('commit');
  return [before, await pending];
}

const tests = {
  async 'commits on the same revision: one wins, and both edits survive a retry'() {
    const [x, y] = [randomUUID(), randomUUID()];
    const at = await revision();
    const [first, second] = await overlap(commit(at, [insert(x, 1)]), commit(at, [insert(y, 2)]));
    assert.equal(first.result, String(at + 1));
    assert.equal(second.error, 'LAYOUT_REVISION_CHANGED');
    await b.ok(commit(at + 1, [insert(y, 2)]));
    assert.equal(await count(`public.world_placements where id in ('${x}', '${y}')`), 2);
  },

  async 'the same mutation at the same time applies once'() {
    const sql = commit(await revision(), [insert(randomUUID(), 3)], randomUUID());
    const [first, second] = await overlap(sql, sql);
    assert.deepEqual(second, first);
    assert.equal(first.result, String(await revision()));
  },

  async 'a commit that is rolled back leaves the way free'() {
    const at = await revision();
    await a.ok('begin');
    await a.ok(commit(at, [insert(randomUUID(), 4)]));
    const pending = b.run(commit(at, [insert(randomUUID(), 5)]));
    await untilBlocked();
    await a.ok('rollback');
    assert.equal((await pending).result, String(at + 1));
  },

  async 'a direct write that comes first is noticed by the commit'() {
    const id = randomUUID();
    const at = await revision();
    await a.ok(commit(at, [insert(id, 6)]));
    const [, second] = await overlap(
      `update public.world_placements set tile_x = 7 where id = '${id}'`, commit(at + 1, [recolor(id, 'white')]));
    assert.equal(second.error, 'LAYOUT_REVISION_CHANGED');
  },

  async 'a direct write that comes second goes on top'() {
    const id = randomUUID();
    const at = await revision();
    await a.ok(commit(at, [insert(id, 8)]));
    const [first, second] = await overlap(
      commit(at + 1, [recolor(id, 'white')]), `update public.world_placements set tile_x = 9 where id = '${id}'`);
    assert.equal(first.error ?? second.error, undefined);
    assert.equal(
      await admin.ok(`select variant || tile_x || '@' || layout_revision from public.world_placements where id = '${id}'`),
      `white9@${at + 3}`);
  },

  async 'a commit never waits for a row, which would be a deadlock with direct writes'() {
    const id = randomUUID();
    const at = await revision();
    await a.ok(commit(at, [insert(id, 10)]));
    // As far as a direct write gets before it asks for the header.
    await a.ok('begin');
    await a.ok(`select 1 from public.world_placements where id = '${id}' for update`);
    assert.equal((await b.run(commit(at + 1, [recolor(id, 'white')]))).error, 'LAYOUT_REVISION_CHANGED');
    await a.ok('rollback');
  },

  async 'a host that is deleted directly cannot get a new guest'() {
    const [table, lamp] = [randomUUID(), randomUUID()];
    const at = await revision();
    await a.ok(commit(at, [insert(table, 11)]));
    const guest = { ...insert(lamp, 11), host_key: `u:${table}`, host_x: 0, host_y: 0 };
    const [, second] = await overlap(
      commit(at + 1, [guest]), `delete from public.world_placements where id = '${table}'`);
    assert.equal(second.error, undefined);
    assert.equal(await count(`public.world_placements where id = '${lamp}' and host_key is null`), 1);
  },

  async 'moving first: the deletion asks again, and then wins'() {
    const [first, second] = await overlap(commit(await revision(), [move('armchair', 12)]), destroy('armchair', 0));
    assert.equal(first.error, undefined);
    assert.equal(second.error, 'LAYOUT_CONFLICT');
    await b.ok(destroy('armchair', first.result));
    assert.equal(await count(`public.world_object_overrides where world_id = '${world}' and object_id = 'armchair'`), 0);
  },

  async 'deleting first: the move is refused for good'() {
    const at = await revision();
    const [first, second] = await overlap(destroy('floor_lamp', 0), commit(at, [move('floor_lamp', 13)]));
    assert.equal(first.error, undefined);
    assert.equal(second.error, 'LAYOUT_REVISION_CHANGED');
    assert.equal((await b.run(commit(at + 1, [move('floor_lamp', 13)]))).error, 'LAYOUT_OBJECT_DELETED');
  },

  async 'both delete the same object: one tombstone, two successes'() {
    const [first, second] = await overlap(destroy('sofa', 0), destroy('sofa', 0));
    assert.equal(first.error ?? second.error, undefined);
    assert.equal(first.result, second.result);
    assert.equal(await count(`public.space_layout_tombstones where space_id = '${space}' and object_id = 'sofa'`), 1);
  },

  async 'both members delete the same object: one tombstone, two successes'() {
    await b.as(member);
    try {
      const [first, second] = await overlap(destroy('square_chair_a', 0), destroy('square_chair_a', 0));
      assert.equal(first.error ?? second.error, undefined);
      assert.equal(first.result, second.result);
      assert.equal(await admin.ok(`select string_agg(deleted_by::text, ',') from public.space_layout_tombstones
        where space_id = '${space}' and object_id = 'square_chair_a'`), owner);
    } finally {
      await b.as(owner);
    }
  },

  async 'a deletion that is rolled back leaves everything as it was'() {
    const at = await revision();
    await a.ok('begin');
    await a.ok(destroy('coffee_table', 0, ['a:coffee_table_tea']));
    const pending = b.run(commit(at, [move('coffee_table', 14)]));
    await untilBlocked();
    await a.ok('rollback');
    assert.equal((await pending).result, String(at + 1));
    assert.equal(await count(`public.space_layout_tombstones where space_id = '${space}' and object_id = 'coffee_table'`), 0);
    assert.equal(await count(`public.world_object_overrides where world_id = '${world}' and object_id = 'coffee_table_tea'`), 0);
  },

  async 'something put on a table first: the deletion asks again, and then keeps it'() {
    const lamp = randomUUID();
    const on = { ...insert(lamp, 15), host_key: 'a:study_desk', host_x: 0, host_y: 0 };
    const came = ['a:desk_lamp', 'a:desk_papers'];
    const [first, second] = await overlap(commit(await revision(), [on]), destroy('study_desk', 0, came));
    assert.equal(first.error, undefined);
    assert.equal(second.error, 'LAYOUT_CONFLICT');
    await b.ok(destroy('study_desk', 0, [...came, `u:${lamp}`]));
    assert.equal(await count(`public.world_placements where id = '${lamp}' and stored and host_key is null`), 1);
  },

  async 'deleting the table first: nothing can be put on it any more'() {
    const on = { ...insert(randomUUID(), 16), host_key: 'a:round_table', host_x: 0, host_y: 0 };
    const at = await revision();
    const [first, second] = await overlap(destroy('round_table', 0, ['a:round_table_tea']), commit(at, [on]));
    assert.equal(first.error, undefined);
    assert.equal(second.error, 'LAYOUT_REVISION_CHANGED');
    assert.equal((await b.run(commit(at + 1, [on]))).error, 'LAYOUT_HOST_UNAVAILABLE');
  },

  async 'a deletion never waits for a row that an old tab is writing'() {
    const id = randomUUID();
    const at = await revision();
    await a.ok(commit(at, [{ ...insert(id, 17), host_key: 'a:backbar_sideboard', host_x: 0, host_y: 0 }]));
    await a.ok('begin');
    await a.ok(`select 1 from public.world_placements where id = '${id}' for update`);
    const sql = destroy('backbar_sideboard', 0, ['a:sideboard_canisters', `u:${id}`]);
    assert.equal((await b.run(sql)).error, 'LAYOUT_REVISION_CHANGED');
    assert.equal(await revision(), at + 1);
    await a.ok('rollback');
    await b.ok(sql);
  },

  async 'an override written around the functions cannot outlive a deletion'() {
    const [first, second] = await overlap(
      `insert into public.world_object_overrides (world_id, space_id, layout_id, object_id, state, revision)
       select world_id, space_id, layout_id, 'side_chair', 'stored', 1 from public.world_layouts where world_id = '${world}'`,
      destroy('side_chair', 0));
    assert.equal(first.error, undefined);
    assert.equal(second.error, 'LAYOUT_CONFLICT');
  },

  async 'eight connections move and delete the same things: every one ends up deleted, and no edit is half applied'() {
    const objects = ['bar_stool_0', 'bar_stool_1', 'bar_stool_2', 'bar_stool_3'];
    const lamps = objects.map(() => randomUUID());
    await a.ok(commit(await revision(), lamps.map((id, i) => insert(id, 30 + i))));
    const allowed = new Set(['LAYOUT_REVISION_CHANGED', 'LAYOUT_CONFLICT', 'LAYOUT_OBJECT_DELETED']);
    let moved = 0;
    await Promise.all(Array.from({ length: 8 }, async (_, worker) => {
      const session = new Session();
      await session.as(worker % 2 ? owner : member);
      for (let i = 0; i < 200; i++) {
        const n = (worker + i) % objects.length;
        const object = objects[n];
        const [at, seen, gone] = (await session.ok(`select l.revision || ',' || coalesce(o.revision, 0) || ',' ||
            (select count(*) from public.space_layout_tombstones t where t.space_id = l.space_id and t.object_id = any ('{${objects}}'))
          from public.world_layouts l
          left join public.world_object_overrides o on o.world_id = l.world_id and o.object_id = '${object}'
          where l.world_id = '${world}'`)).split(',').map(Number);
        if (gone === objects.length) break;
        const deletes = i > 5 && worker < 3;
        // A move and a new color in one commit, so that half of it would be noticed.
        const { error } = await session.run(deletes ? destroy(object, seen)
          : commit(at, [move(object, i % 40), recolor(lamps[n], `v${worker}-${i}`)]));
        if (error !== undefined) assert.ok(allowed.has(error), error);
        else if (!deletes) moved += 1;
      }
      session.close();
    }));
    assert.equal(await count(`public.space_layout_tombstones where space_id = '${space}' and object_id = any ('{${objects}}')`), 4);
    assert.equal(await count(`public.world_object_overrides where world_id = '${world}' and object_id = any ('{${objects}}')`), 0);
    // Every furniture row carries the color of a commit that is in the log as a whole.
    assert.equal(await count(`public.world_placements p where p.id = any ('{${lamps}}') and p.variant like 'v%' and not exists (
      select 1 from public.world_layout_commits c, jsonb_array_elements(c.ops) op
      where c.world_id = p.world_id and c.revision = p.layout_revision and op ->> 'variant' = p.variant)`), 0);
    console.log(`     ${moved} moves went through before everything was gone`);
  },

  async 'eight connections at once: every write counts, and nobody deadlocks'() {
    const ids = Array.from({ length: 6 }, () => randomUUID());
    let at = await revision();
    await a.ok(commit(at, ids.map((id, i) => insert(id, 20 + i))));
    at += 1;
    let committed = 0;
    let refused = 0;
    const workers = Array.from({ length: 8 }, async (_, worker) => {
      const session = new Session();
      await session.as(worker % 2 ? owner : member);
      for (let i = 0; i < 40; i++) {
        const id = ids[(worker * 7 + i * 5) % ids.length];
        const variant = i % 2 ? 'oak' : 'white';
        let sql = `update public.world_placements set variant = '${variant}' where id = '${id}'`;
        if (worker % 4 !== 0) {
          const seen = await session.ok(`select revision from public.world_layouts where world_id = '${world}'`);
          sql = commit(seen, [recolor(id, variant), recolor(ids[i % ids.length], variant)]);
        }
        const { error } = await session.run(sql);
        if (error === undefined) committed += 1;
        else {
          assert.equal(error, 'LAYOUT_REVISION_CHANGED');
          refused += 1;
        }
      }
      session.close();
    });
    await Promise.all(workers);
    assert.equal(committed + refused, 320);
    assert.equal(await revision(), at + committed);
    console.log(`     ${committed} writes went through, ${refused} were asked to look again`);
  },

  async 'platform + steps commit serializes with stair moves, column deletion, and reset'() {
    const at = await revision();
    const platformAndSteps = [
      { op: 'platform.set', changes: Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`p:16:${25 + i}`, 'lounge']),
      ) },
      { op: 'object.set', object_id: 'lounge_steps', level_id: 'lounge', pos_x: 17, pos_y: 25, rotation: 0, host_key: null },
    ];
    const moveStairs = [
      { op: 'object.set', object_id: 'main_staircase', level_id: 'ground', pos_x: 16, pos_y: 4, rotation: 1, host_key: null },
    ];
    await b.as(member);
    try {
      const [first, stale] = await overlap(commit(at, platformAndSteps), commit(at, moveStairs));
      assert.equal(first.result, String(at + 1));
      assert.equal(stale.error, 'LAYOUT_REVISION_CHANGED');
      await b.ok(commit(at + 1, moveStairs));
      await b.as(owner);
      const [deletedCol, resetAfter] = await overlap(destroy('column_0', 0), reset());
      assert.equal(deletedCol.result, String(at + 3));
      assert.equal(resetAfter.result, String(at + 4));
      assert.equal(await count(`public.world_platform_overrides where world_id='${world}'`), 0);
      assert.equal(await count(`public.space_layout_tombstones where space_id='${space}' and object_id='column_0'`), 1);
      assert.equal(await count(`public.world_object_overrides where world_id='${world}' and object_id='column_0'`), 0);
    } finally {
      await b.as(owner);
    }
  },

  async 'a preview saves nothing, holds no lock, and is good for exactly one result'() {
    const at = await revision();
    const id = randomUUID();
    const request = edit(at, [insert(id, 21)]);
    const preview = await a.ok(write('apply_world_layout_ops', request));
    assert.equal(JSON.parse(preview)[0].revision, at + 1);
    assert.equal(await revision(), at);
    assert.equal(await count(`public.world_placements where id = '${id}'`), 0);
    assert.equal(await count(`pg_locks where locktype in ('advisory', 'tuple')`), 0);

    // The time has moved on, but nothing else has.
    const saved = await a.ok(write('apply_world_layout_ops', request, preview));
    assert.equal(JSON.parse(saved)[0].committed_revision, at + 1);
    assert.equal(await count(`public.world_placements where id = '${id}'`), 1);
    // The answer was lost, and the server asks again.
    const again = await a.ok(write('apply_world_layout_ops', request));
    assert.equal(JSON.parse(again)[0].committed_revision, at + 1);
    assert.equal(await revision(), at + 1);
  },

  async 'an approval is void once somebody else has changed the room, or an old tab has'() {
    const at = await revision();
    const chair = randomUUID();
    const first = edit(at, [insert(chair, 23)]);
    const second = edit(at, [insert(randomUUID(), 25)]);
    const [mine, theirs] = [await a.ok(write('apply_world_layout_ops', first)), await b.ok(write('apply_world_layout_ops', second))];
    const [won, lost] = await Promise.all([
      a.run(write('apply_world_layout_ops', first, mine)), b.run(write('apply_world_layout_ops', second, theirs)),
    ]);
    const errors = [won.error, lost.error].filter(Boolean);
    assert.deepEqual(errors, ['LAYOUT_REVISION_CHANGED']);
    await a.run('rollback');
    await b.run('rollback');
    assert.equal(await revision(), at + 1);

    const wipe = { p_mutation_id: randomUUID() };
    const cleared = await a.ok(write('reset_world_layout', wipe, null, owner));
    await admin.ok(`update public.world_placements set tile_x = 27 where world_id = '${world}' and not stored`);
    assert.equal((await a.run(write('reset_world_layout', wipe, cleared, owner))).error, 'LAYOUT_REVISION_CHANGED');
    await a.run('rollback');
    await a.ok(write('reset_world_layout', wipe, await a.ok(write('reset_world_layout', wipe, null, owner)), owner));
    assert.equal(await count(`public.world_placements where world_id = '${world}' and not stored`), 0);
  },

  async 'a stroke and reset serialize with partner edge changes'() {
    const at = await revision();
    const edge = [{ op: 'object.store', object_id: 'railing_south_0' }];
    const floor = [{ op: 'surfaces.set', changes: { 'f:ground:2:2': 'oak' } }];
    await b.as(member);
    try {
      const [painted, stale] = await overlap(commit(at, floor), commit(at, edge));
      assert.equal(painted.result, String(at + 1));
      assert.equal(stale.error, 'LAYOUT_REVISION_CHANGED');
      const [cleared, retry] = await overlap(reset(), commit(at + 1, edge));
      assert.equal(cleared.result, String(at + 2));
      assert.equal(retry.error, 'LAYOUT_REVISION_CHANGED');
      assert.equal(await count(`public.world_surface_overrides where world_id='${world}'`), 0);
    } finally {
      await b.as(owner);
    }
  },

  async 'reset invalidates a concurrent partner edit and a stale deletion'() {
    const at = await revision();
    await b.as(member);
    try {
      const [first, edit] = await overlap(reset(), commit(at, [move('square_chair_b', 4)]));
      assert.equal(first.result, String(at + 1));
      assert.equal(edit.error, 'LAYOUT_REVISION_CHANGED');
      const [again, deletion] = await overlap(reset(), destroy('square_chair_b', at + 1));
      assert.equal(again.result, String(at + 2));
      assert.equal(deletion.error, 'LAYOUT_CONFLICT');
    } finally {
      await b.as(owner);
    }
  },

  async 'deletion before reset preserves the tombstone'() {
    const at = await revision();
    const [gone, restored] = await overlap(destroy('square_chair_b', at), reset());
    assert.equal(gone.result, String(at + 1));
    assert.equal(restored.result, String(at + 2));
    assert.equal(await count(`public.world_object_overrides where world_id='${world}' and object_id='square_chair_b'`), 0);
    assert.equal(await count(`public.space_layout_tombstones where space_id='${space}' and object_id='square_chair_b'`), 1);
  },

  async 'duplicate resets share a single receipt'() {
    const at = await revision();
    const sql = reset();
    const [first, retry] = await overlap(sql, sql);
    assert.equal(first.result, String(at + 1));
    assert.deepEqual(retry, first);
    assert.equal(await revision(), at + 1);
  },

  async 'reset serializes with apply and legacy writes without waiting on locked furniture'() {
    const id = randomUUID();
    const at = await revision();
    const [inserted, stored] = await overlap(commit(at, [insert(id, 8)]), reset());
    assert.equal(inserted.result, String(at + 1));
    assert.equal(stored.result, String(at + 2));
    await a.ok('begin');
    await a.ok(`select 1 from public.world_placements where id='${id}' for update`);
    const sql = reset();
    assert.equal((await b.run(sql)).error, 'LAYOUT_REVISION_CHANGED');
    await a.ok('rollback');
    const [resetDone, legacy] = await overlap(sql,
      `update public.world_placements set variant='white' where id='${id}'`);
    assert.equal(resetDone.result, String(at + 3));
    assert.equal(legacy.error, undefined);
    assert.equal(await revision(), at + 4);
    assert.equal(await count(`public.world_placements where id='${id}' and stored and variant='white'`), 1);
  },
};

let failed = 0;
try {
  await admin.ok(`begin;
    insert into auth.users (id) values ('${owner}'), ('${member}');
    insert into public.profiles (id) values ('${owner}'), ('${member}');
    insert into public.spaces (id) values ('${space}');
    insert into public.space_members (space_id, user_id, role)
      values ('${space}', '${owner}', 'owner'), ('${space}', '${member}', 'member');
    insert into public.worlds (id, space_id, slug, title, is_default)
      values ('${world}', '${space}', 'home', 'Home', true);
    commit`);
  await a.as(owner);
  await b.as(member);
  await a.ok(commit(0, [insert(randomUUID(), 0)]));
  // Every mutation belongs to the one who sends it. Here both are the same player.
  await b.as(owner);
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}\n${error.stack}`);
      await a.run('rollback');
      await b.run('rollback');
    }
  }
} finally {
  await admin.run(`delete from public.spaces where id = '${space}'`);
  await admin.run(`delete from auth.users where id in ('${owner}', '${member}')`);
  for (const session of [admin, a, b]) session.close();
}
if (failed > 0) process.exitCode = 1;
else console.log('ALL WORLD_LAYOUTS_CONCURRENCY_TESTS_PASSED');
