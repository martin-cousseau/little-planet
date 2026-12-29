import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BLOCK_BEGIN, BLOCK_END, expectedRegistry, registryProblems, renderBlock, replayRegistry,
} from '../../../../scripts/generate-layout-registry.mjs';

/** Behavior is covered by supabase/tests/world_layouts.sql. This guards the text of the migration. */
const raw = readFileSync(path.resolve('supabase/migrations/020_world_layouts.sql'), 'utf8');
const sql = raw.replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();

describe('020_world_layouts', () => {
  it('is one transaction, additive and repeatable', () => {
    expect(sql.trim().startsWith('begin;')).toBe(true);
    expect(sql.trim().endsWith('commit;')).toBe(true);
    expect(sql).not.toMatch(/create table (?!if not exists)|create (unique )?index (?!if not exists)|create function/);
    expect(sql).not.toMatch(/drop (table|column|function)|alter column|(delete from|truncate) public\.world_placements;/);
  });

  it('leaves the Realtime channels as they are and publishes the header only', () => {
    expect(sql).not.toContain('realtime.');
    expect([...sql.matchAll(/alter publication supabase_realtime add table ([\w.]+)/g)].map((match) => match[1]))
      .toEqual(['public.world_layouts']);
  });

  it('evaluates the caller once per statement and locks every search_path', () => {
    expect(sql.replaceAll('(select auth.uid())', '').replaceAll('(select auth.jwt())', '')).not.toMatch(/auth\.(uid|jwt)\(\)/);
    const functions = sql.match(/create or replace function/g)!.length;
    expect(sql.match(/set search_path = '' as \$\$/g)).toHaveLength(functions);
  });

  it('grants two functions, and permanent deletion to nobody', () => {
    const grants = [...sql.matchAll(/grant execute on function (.*?) to (\w+);/g)];
    expect(grants).toHaveLength(1);
    expect(grants[0]![1]).not.toContain('delete_layout_object_permanently');
    expect(grants[0]![1]!.match(/public\.\w+/g)).toEqual(['public.get_world_layout', 'public.apply_world_layout_ops']);
    expect(grants[0]![2]).toBe('authenticated');
    expect(sql).toMatch(
      /revoke all on function public\.delete_layout_object_permanently\([^)]*\) from public, anon, authenticated, service_role;/);
  });

  it('names no person, project or secret', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|[0-9a-f]{8}-[0-9a-f]{4}-4/);
  });
});

describe('the registry of map objects', () => {
  type Assemblies = Parameters<typeof expectedRegistry>[0]['assemblies'];
  const definitions = (assemblies: Assemblies, retired: string[] = [], version = 1) =>
    expectedRegistry({ layoutId: 'room', version, assemblies, retired });
  const sofa = { id: 'sofa', movable: true, deletable: true };
  const lamp = { id: 'lamp', host: 'sofa', movable: true, deletable: false };
  const migration = (file: string, block: string) => ({ file, sql: `begin;\n${block}\ncommit;` });
  const none = replayRegistry([], 'room');
  const first = migration('020_a.sql', renderBlock(definitions([sofa, lamp]), none));

  it('is in step with the assemblies in this repository', () => {
    const output = execFileSync(
      process.execPath, [path.resolve('scripts/generate-layout-registry.mjs'), '--check'], { encoding: 'utf8' });
    expect(output).toContain('[layout-registry] OK');
  });

  it('reads back what it has written', () => {
    expect(first.sql).toContain(BLOCK_BEGIN);
    expect(first.sql).toContain(BLOCK_END);
    expect(registryProblems(definitions([sofa, lamp]), replayRegistry([first], 'room'))).toEqual([]);
  });

  it('notices a change, a new id and an id that has vanished', () => {
    const known = replayRegistry([first], 'room');
    expect(registryProblems(definitions([{ ...sofa, deletable: false }, lamp]), known)).toEqual(['"sofa" differs from its migration']);
    expect(registryProblems(definitions([sofa, lamp, { ...sofa, id: 'rug' }]), known)).toEqual(['"rug" is not in a migration']);
    expect(registryProblems(definitions([sofa]), known)[0]).toContain('"lamp" has shipped but is gone');
    expect(registryProblems(definitions([sofa], ['lamp']), known)).toEqual([]);
    expect(registryProblems(definitions([sofa, lamp], ['rug']), known)[0]).toContain('never shipped');
  });

  it('puts only the difference in a later migration', () => {
    const next = definitions([lamp, { ...sofa, id: 'sofa_v2', replaces: 'sofa' }], ['sofa'], 2);
    const block = renderBlock(next, replayRegistry([first], 'room'));
    expect(block.match(/^ {2}\('.*$/gm)).toEqual([
      "  ('room', 2, true)", "  ('room', 'sofa_v2', null, 'sofa', true, true)"]);
    expect(registryProblems(next, replayRegistry([first, migration('021_b.sql', block)], 'room'))).toEqual([]);
  });

  it('refuses a block that was edited by hand', () => {
    const broken = migration('020_a.sql', first.sql.replace("('room', 'lamp'", "('room',  'lamp'"));
    expect(() => replayRegistry([broken], 'room')).toThrow('Unexpected line');
  });
});
