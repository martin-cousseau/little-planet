#!/usr/bin/env node
/**
 * Keeps the registry of map objects in the database (`public.layout_objects`) in
 * step with `src/data/sunlitHubAssemblies.json`.
 *
 * Every migration that changes the registry carries a generated block. Replaying
 * the blocks of all migrations in order has to give exactly the assemblies in
 * the file, plus the ids listed there as retired. An applied migration is never
 * edited: a later change goes into a new one, which only holds the difference.
 *
 * Usage:
 *   node scripts/generate-layout-registry.mjs --check           # exit 1 if out of sync
 *   node scripts/generate-layout-registry.mjs --write <file>    # fill in the block of a migration
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const ASSEMBLIES = path.join('src', 'data', 'sunlitHubAssemblies.json');
const MIGRATIONS = path.join('supabase', 'migrations');
const MIGRATION_FILE_RE = /^(\d{3})_.*\.sql$/;

export const BLOCK_BEGIN = '-- BEGIN GENERATED LAYOUT REGISTRY (scripts/generate-layout-registry.mjs)';
export const BLOCK_END = '-- END GENERATED LAYOUT REGISTRY';

const LAYOUT_ROW_RE = /^ {2}\('([a-z0-9-]+)', (\d+), (true|false)\)$/;
const OBJECT_ROW_RE =
  /^ {2}\('([a-z0-9-]+)', '([a-z0-9_]+)', (null|'[a-z0-9_]+'), (null|'[a-z0-9_]+'), (true|false), (true|false)\),?$/;

const quote = (value) => (value === null ? 'null' : `'${value}'`);
const unquote = (value) => (value === 'null' ? null : value.slice(1, -1));

function objectRow(layoutId, { objectId, host, replaces, movable, deletable }) {
  return `  ('${layoutId}', '${objectId}', ${quote(host)}, ${quote(replaces)}, ${movable}, ${deletable})`;
}

/** The registry that the assemblies file asks for. */
export function expectedRegistry(definitions) {
  return {
    layoutId: definitions.layoutId,
    version: definitions.version,
    retired: definitions.retired,
    objects: new Map(definitions.assemblies.map((assembly) => [assembly.id, {
      objectId: assembly.id,
      host: assembly.host ?? null,
      replaces: assembly.replaces ?? null,
      movable: assembly.movable,
      deletable: assembly.deletable,
    }])),
  };
}

export function renderBlock(expected, known) {
  const changed = [...expected.objects.values()].filter((object) => {
    const old = known.objects.get(object.objectId);
    return !old || objectRow('', old) !== objectRow('', object);
  });
  const lines = [BLOCK_BEGIN];
  if (known.version !== expected.version) {
    lines.push(
      'insert into public.layout_definitions (layout_id, base_version, for_default_world) values',
      `  ('${expected.layoutId}', ${expected.version}, true)`,
      'on conflict (layout_id) do update',
      '  set base_version = excluded.base_version, for_default_world = excluded.for_default_world;',
    );
  }
  if (changed.length > 0) {
    lines.push(
      'insert into public.layout_objects',
      '  (layout_id, object_id, default_host_id, replaces_id, movable, deletable) values',
      changed.map((object) => objectRow(expected.layoutId, object)).join(',\n'),
      'on conflict (layout_id, object_id) do update',
      '  set default_host_id = excluded.default_host_id, replaces_id = excluded.replaces_id,',
      '    movable = excluded.movable, deletable = excluded.deletable;',
    );
  }
  lines.push(BLOCK_END);
  return lines.join('\n');
}

/** Replays the generated blocks of a list of migrations, oldest first. */
export function replayRegistry(migrations, layoutId) {
  const known = { version: 0, objects: new Map() };
  for (const { file, sql } of migrations) {
    let inside = false;
    for (const line of sql.split('\n')) {
      if (line === BLOCK_BEGIN) inside = true;
      else if (line === BLOCK_END) inside = false;
      else if (inside && line.startsWith("  ('")) {
        const layout = LAYOUT_ROW_RE.exec(line);
        const object = OBJECT_ROW_RE.exec(line);
        if (layout) {
          if (layout[1] === layoutId) known.version = Number(layout[2]);
        } else if (object) {
          if (object[1] !== layoutId) continue;
          known.objects.set(object[2], {
            objectId: object[2],
            host: unquote(object[3]),
            replaces: unquote(object[4]),
            movable: object[5] === 'true',
            deletable: object[6] === 'true',
          });
        } else {
          throw new Error(`Unexpected line in the generated block of ${file}: ${line.trim()}`);
        }
      }
    }
    if (inside) throw new Error(`The generated block of ${file} is not closed`);
  }
  return known;
}

/** Everything that keeps the file and the migrations from telling the same story. */
export function registryProblems(expected, known) {
  const problems = [];
  if (known.version !== expected.version) {
    problems.push(`version ${expected.version} is not in a migration (found ${known.version})`);
  }
  const retired = new Set(expected.retired);
  for (const object of expected.objects.values()) {
    const old = known.objects.get(object.objectId);
    if (!old) problems.push(`"${object.objectId}" is not in a migration`);
    else if (objectRow('', old) !== objectRow('', object)) {
      problems.push(`"${object.objectId}" differs from its migration`);
    }
  }
  for (const id of known.objects.keys()) {
    if (!expected.objects.has(id) && !retired.has(id)) {
      problems.push(`"${id}" has shipped but is gone from the assemblies. List it under "retired"`);
    }
  }
  for (const id of retired) {
    if (!known.objects.has(id)) problems.push(`"${id}" is retired but never shipped`);
  }
  return problems;
}

function readMigrations(rootDir) {
  const dir = path.join(rootDir, MIGRATIONS);
  return readdirSync(dir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .sort()
    .map((file) => ({ file, sql: readFileSync(path.join(dir, file), 'utf8') }));
}

function fail(message) {
  console.error(`[layout-registry] ${message}`);
  process.exit(1);
}

function main() {
  const expected = expectedRegistry(JSON.parse(readFileSync(path.join(ROOT, ASSEMBLIES), 'utf8')));
  const migrations = readMigrations(ROOT);
  const [mode, target] = process.argv.slice(2);

  if (mode === '--write' && target) {
    const name = path.basename(target);
    const migration = migrations.find(({ file }) => file === name);
    if (!migration) fail(`No migration ${name} in ${MIGRATIONS}`);
    const begin = migration.sql.indexOf(BLOCK_BEGIN);
    const end = migration.sql.indexOf(BLOCK_END);
    if (begin < 0 || end < begin) fail(`${name} needs a line "${BLOCK_BEGIN}" and a line "${BLOCK_END}"`);
    const known = replayRegistry(migrations.filter(({ file }) => file < name), expected.layoutId);
    writeFileSync(
      path.join(ROOT, MIGRATIONS, name),
      migration.sql.slice(0, begin) + renderBlock(expected, known) + migration.sql.slice(end + BLOCK_END.length),
      'utf8',
    );
    console.log(`[layout-registry] Wrote the registry block of ${name}.`);
    return;
  }

  if (mode !== '--check') fail('Use --check, or --write <migration file>.');
  const problems = registryProblems(expected, replayRegistry(migrations, expected.layoutId));
  if (problems.length > 0) {
    fail(`${ASSEMBLIES} and ${MIGRATIONS} are out of sync:\n  - ${problems.join('\n  - ')}`);
  }
  console.log(`[layout-registry] OK. ${expected.objects.size} objects in ${expected.layoutId} v${expected.version}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
