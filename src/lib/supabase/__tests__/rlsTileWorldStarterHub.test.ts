import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import assembliesJson from '@/data/sunlitHubAssemblies.json';
import levelJson from '@/data/sunlitHubLevel.json';
import { ATRIUM_HUB_ID, ATRIUM_SPAWNS } from '@/engine/atriumWorld';
import { DEFAULT_HUBS } from '@/store/worldStore';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/022_tile_world_starter_hub.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();

const raw001 = read('supabase/migrations/001_core_spaces_worlds.sql');
const raw020 = read('supabase/migrations/020_world_layouts.sql');

function extractDollarQuotedJson(source: string, tag: string): Record<string, unknown> {
  const re = new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$::jsonb`);
  const match = re.exec(source);
  expect(match, `missing $${tag}$ jsonb block`).not.toBeNull();
  return JSON.parse(match![1]!) as Record<string, unknown>;
}

function extractFunction(source: string, name: string, tag: string) {
  const escapedTag = tag.replace(/\$/g, '\\$');
  const re = new RegExp(
    `create or replace function public\\.${name}\\s*\\(([\\s\\S]*?)\\)\\s*returns\\s+([\\s\\S]*?)\\s+as\\s+${escapedTag}([\\s\\S]*?)${escapedTag};`,
    'i',
  );
  const match = re.exec(source);
  expect(match, `missing function public.${name}`).not.toBeNull();
  return {
    args: match![1]!,
    header: match![2]!,
    body: match![3]!,
  };
}

describe('022_tile_world_starter_hub production level parity', () => {
  const specFn = extractFunction(raw, 'starter_hub_world_spec', '$spec$');
  const floorHeightmap = extractDollarQuotedJson(specFn.body, 'floor_heightmap');
  const wallConfig = extractDollarQuotedJson(specFn.body, 'wall_config');

  it('describes the exact production tile world from sunlitHubLevel.json and atriumWorld.ts', () => {
    const starterHub = DEFAULT_HUBS[0]!;
    const ownerSpawn = ATRIUM_SPAWNS[0];

    expect(specFn.body).toContain("'university-coffee-atrium'::text");
    expect(specFn.body).toContain(`'${starterHub.name}'::text`);
    expect(specFn.body).toContain("'modular_grid'::text");
    expect(specFn.body).toContain('null::text');
    expect(specFn.body).toContain(`${levelJson.grid.cols},`);
    expect(specFn.body).toContain(`${levelJson.grid.rows},`);
    expect(specFn.body).toContain("'cozy_day'::text");
    expect(specFn.body).toContain(`${ownerSpawn.x.toFixed(2)}::numeric(5,2)`);
    expect(specFn.body).toContain(`${ownerSpawn.y.toFixed(2)}::numeric(5,2)`);
    expect(specFn.body).toContain(`${ownerSpawn.z.toFixed(2)}::numeric(4,2)`);

    expect(floorHeightmap).toEqual({
      format: 'modular_levels_v1',
      hub_id: levelJson.hubId,
      level_version: levelJson.version,
      multi_level: levelJson.levels.length > 1,
      levels: levelJson.levels.map((level) => ({
        id: level.id,
        name: level.name,
        elevation_m: level.elevationM,
        elevation_steps: level.elevationSteps,
        floor_render_layer: level.floorRenderLayer,
      })),
      stairs: levelJson.stairs.map((stair) => ({
        id: stair.id,
        from_level: stair.fromLevel,
        to_level: stair.toLevel,
        axis: stair.axis,
      })),
    });

    expect(wallConfig).toEqual({
      format: 'modular_tile_world_v1',
      hub_id: levelJson.hubId,
      level_version: levelJson.version,
      tile_width: levelJson.grid.tileWidth,
      tile_height: levelJson.grid.tileHeight,
      backdrop_color: levelJson.backdropColor,
    });
  });

  it('stays aligned with ATRIUM_HUB_ID, assemblies registry, and migration 020 default layout', () => {
    expect(floorHeightmap.hub_id).toBe(ATRIUM_HUB_ID);
    expect(wallConfig.hub_id).toBe(ATRIUM_HUB_ID);
    expect(floorHeightmap.hub_id).toBe(assembliesJson.layoutId);
    expect(raw020).toContain(`('${ATRIUM_HUB_ID}', ${assembliesJson.version}, true)`);
    // Keeps the stable world slug referenced by both 001 and 020.
    expect(raw001).toContain("'university-coffee-atrium'");
    expect(raw020).toContain("w.slug = 'university-coffee-atrium'");
  });

  it('does not alter table-wide public.worlds defaults or take ACCESS EXCLUSIVE locks', () => {
    expect(sql).not.toMatch(/\balter table\b/);
    expect(sql).not.toMatch(/\bdrop trigger\b/);
    expect(sql).not.toMatch(/\bset default\b/);
  });
});

describe('022_tile_world_starter_hub migration safety, security & verification', () => {
  it('runs as a single atomic DO block without explicit BEGIN/COMMIT, and leaves child and layout tables untouched', () => {
    expect(sql.trim().startsWith('do $migration$')).toBe(true);
    expect(sql.trim().endsWith('end; $migration$;')).toBe(true);
    // Must not issue explicit transaction control so runners (MCP / psql --single-transaction)
    // keep transaction ownership while standalone execution stays atomic.
    expect(sql).not.toMatch(/(?:^|;)\s*(begin|commit|rollback)\s*;/);
    expect(sql).not.toMatch(/drop (table|column|function|trigger|policy|index)|truncate\b|delete from\b/);
    expect(sql).not.toContain('realtime.');
    expect(sql).not.toMatch(/update public\.(world_placements|world_layouts|world_object_overrides|space_layout_tombstones|world_layout_commits|pets)\b/);
  });

  it('includes renamed default legacy worlds while preserving slugs, custom fields, custom shells, and unrelated worlds', () => {
    const updateMatch = /update public\.worlds as w set([\s\S]*?)from public\.starter_hub_world_spec\(\) as spec where([\s\S]*?);/.exec(sql);
    expect(updateMatch).not.toBeNull();
    const [, setClause, whereClause] = updateMatch!;

    // Never rewrites w.slug.
    expect(setClause).not.toMatch(/\bslug\s*=/);
    // Candidate set includes default worlds carrying the retired legacy shell asset even after a slug rename.
    expect(whereClause).toContain("(w.is_default or w.slug = spec.slug) and w.shell_asset_id = 'university_coffee_atrium_v1'");
    expect(whereClause).toContain("w.slug = spec.slug and w.render_mode = 'shell_hybrid' and w.shell_asset_id is null");
    // Does not match arbitrary default worlds without the legacy asset.
    expect(whereClause).not.toMatch(/^\s*w\.is_default\s*$/);

    expect(setClause).toContain("when w.title = 'university coffee atrium' then spec.title else w.title");
    expect(setClause).toContain("when w.shell_asset_id = 'university_coffee_atrium_v1' then spec.shell_asset_id else w.shell_asset_id");
    expect(setClause).toContain('when w.grid_width = 24 and w.grid_height = 20 then spec.grid_width else w.grid_width');
    expect(setClause).toContain('when w.grid_width = 24 and w.grid_height = 20 then spec.grid_height else w.grid_height');
    expect(setClause).toContain("when w.floor_heightmap = '{}'::jsonb then spec.floor_heightmap else w.floor_heightmap");
    expect(setClause).toContain("when w.wall_config = '{}'::jsonb then spec.wall_config else w.wall_config");
  });

  it('installs a narrow BEFORE INSERT guard before backfilling to handle in-flight old bootstrap calls', () => {
    const guardFn = extractFunction(raw, 'upgrade_legacy_starter_hub_insert', '$guard$');
    expect(guardFn.header.trim().toLowerCase().startsWith('trigger')).toBe(true);
    expect(guardFn.header.toLowerCase()).toContain('volatile');
    expect(guardFn.header.toLowerCase()).toContain('security definer');
    expect(guardFn.header.toLowerCase()).toContain("set search_path = ''");
    expect(guardFn.body).toContain('public.starter_hub_world_spec()');

    expect(sql).toContain(
      'revoke all on function public.upgrade_legacy_starter_hub_insert() from public, anon, authenticated;',
    );
    expect(sql).not.toMatch(/grant execute on function public\.upgrade_legacy_starter_hub_insert/);

    const triggerPos = sql.indexOf('create or replace trigger worlds_upgrade_legacy_starter_hub_trg');
    const updatePos = sql.indexOf('update public.worlds as w set');
    expect(triggerPos).toBeGreaterThan(-1);
    expect(updatePos).toBeGreaterThan(triggerPos);
    expect(sql).toContain(
      "create or replace trigger worlds_upgrade_legacy_starter_hub_trg before insert on public.worlds for each row when ( new.is_default and new.slug = 'university-coffee-atrium' and new.title = 'university coffee atrium' and new.render_mode = 'shell_hybrid' and new.shell_asset_id = 'university_coffee_atrium_v1'",
    );
  });

  it('replaces ensure_player_bootstrap cleanly with locked search_path and preserved behavior & grants', () => {
    const specFn = extractFunction(raw, 'starter_hub_world_spec', '$spec$');
    const bootFn = extractFunction(raw, 'ensure_player_bootstrap', '$bootstrap$');

    expect(specFn.header.toLowerCase()).toContain('immutable');
    expect(specFn.header.toLowerCase()).toContain('security invoker');
    expect(specFn.header.toLowerCase()).toContain("set search_path = ''");

    expect(bootFn.header.toLowerCase()).toContain('volatile');
    expect(bootFn.header.toLowerCase()).toContain('security definer');
    expect(bootFn.header.toLowerCase()).toContain("set search_path = ''");

    // Uses the tile world spec instead of stale shell_hybrid / 24x20 / university_coffee_atrium_v1.
    expect(bootFn.body).toContain('from public.starter_hub_world_spec()');
    expect(bootFn.body).not.toContain('shell_hybrid');
    expect(bootFn.body).not.toContain('university_coffee_atrium_v1');

    // Preserves every bootstrap invariant from 001.
    for (const marker of [
      'AUTH_REQUIRED',
      'INVALID_INVITE_CODE',
      'pg_advisory_xact_lock',
      'starter_grant',
      'public.wardrobe_state',
      'for update',
      "w.slug = 'university-coffee-atrium'",
      'if not exists (select 1 from public.world_placements p where p.world_id = v_world)',
      "'user_id', v_user, 'space_id', v_space, 'world_id', v_world",
    ]) {
      expect(bootFn.body).toContain(marker);
    }

    // Scalar subqueries for every auth call.
    expect(sql.replaceAll('(select auth.uid())', '').replaceAll('(select auth.jwt())', '')).not.toMatch(
      /auth\.(uid|jwt)\(\)/,
    );

    // Strict function grants.
    expect(sql).toContain(
      'revoke all on function public.starter_hub_world_spec() from public, anon, authenticated;',
    );
    expect(sql).not.toMatch(/grant execute on function public\.starter_hub_world_spec/);
    expect(sql).toContain(
      'revoke all on function public.ensure_player_bootstrap(text, text) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.ensure_player_bootstrap(text, text) to authenticated;',
    );
    expect(sql).not.toMatch(/grant execute[^;]*\banon\b/);
  });

  it('captures expected conversions by world ID and verifies them with null-safe IS DISTINCT FROM checks', () => {
    expect(sql).toContain('into v_expected_count, v_expected');
    expect(sql).toContain('pg_catalog.jsonb_to_recordset(v_expected)');
    expect(sql).toContain('w.slug is distinct from e.slug');
    expect(sql).toContain('w.grid_width is distinct from e.grid_width');
    expect(sql).toContain('w.spawn_x is distinct from e.spawn_x');
    expect(sql).toContain('w.floor_heightmap is distinct from e.floor_heightmap');
    expect(sql).toContain('w.wall_config is distinct from e.wall_config');
    // Null-safe JSON spec assertions (no `<>` on nullable jsonb extractions).
    expect(sql).toContain("(v_spec.floor_heightmap ->> 'hub_id') is distinct from 'sunlit-conservatory-coffee-loft'");
    expect(sql).toContain("(v_spec.wall_config ->> 'hub_id') is distinct from 'sunlit-conservatory-coffee-loft'");
    expect(sql).not.toMatch(/v_spec\.(floor_heightmap|wall_config)\s*->>?\s*'[^']+'\s*<>/);
    // Must not fail on custom shells that retain hub metadata.
    expect(sql).not.toContain('have inconsistent render_mode or shell_asset_id');
    // Verifies layout_definitions, functions, and guard trigger.
    expect(sql).toContain('public.layout_definitions');
    expect(sql).toContain("public.ensure_player_bootstrap(text, text)");
    expect(sql).toContain("public.upgrade_legacy_starter_hub_insert()");
    expect(sql).toContain("worlds_upgrade_legacy_starter_hub_trg");
    expect(sql).toContain('raise exception');
  });

  it('contains no personal data, account UUIDs, emails, or project identifiers', () => {
    expect(raw).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
  });
});
