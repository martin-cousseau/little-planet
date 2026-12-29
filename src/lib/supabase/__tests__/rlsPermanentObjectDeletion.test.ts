import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Behavior is covered by supabase/tests/world_layouts.sql. This guards the text of the migrations. */
const FOLDER = path.resolve('supabase/migrations');
const FILE = '023_permanent_object_deletion.sql';
const read = (file: string) => readFileSync(path.join(FOLDER, file), 'utf8');
const plain = (sql: string) => sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase().trim();
const raw = read(FILE);
const sql = plain(raw);
const SIGNATURE = 'public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)';

describe(FILE, () => {
  it('opens deletion to players only, and as the very last thing', () => {
    expect([...sql.matchAll(/\bgrant\b[^;]*;/g)].map(([text]) => text))
      .toEqual([`grant execute on function ${SIGNATURE} to authenticated;`]);
    expect(sql.endsWith(`from public, anon, authenticated, service_role; grant execute on function ${SIGNATURE} to authenticated;`)).toBe(true);
  });

  it('replaces the function of 020 and nothing else', () => {
    expect(sql.match(/\b(create|alter|drop|truncate)\b[^;(]*/g)).toEqual(['create or replace function public.delete_layout_object_permanently']);
    // A migration runner has a transaction of its own.
    expect(sql).not.toMatch(/(^|; )(begin|commit);/);
    const head = (text: string) => /create or replace function public\.delete_layout_object_permanently.*? as \$\$/.exec(text)![0];
    expect(head(sql)).toBe(head(plain(read('020_world_layouts.sql'))));
    expect(head(sql)).toContain("security definer set search_path = ''");
  });

  it('checks who is asking first, and takes that from the session', () => {
    const body = sql.slice(sql.lastIndexOf(' begin select'));
    expect(body.startsWith(' begin select l.space_id, l.layout_id into v_space_id, v_layout_id from public.lock_world_layout(p_world_id) l;')).toBe(true);
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
  });

  it('names no person, project or secret', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|[0-9a-f]{8}-[0-9a-f]{4}-4/);
  });
});

it('no migration has a way to take a tombstone back', () => {
  for (const file of readdirSync(FOLDER).filter((name) => name.endsWith('.sql'))) {
    expect(plain(read(file)), file).not.toMatch(/(delete from|update|truncate)( table)?( only)? public\.space_layout_tombstones/);
  }
});
