import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import assembliesJson from '@/data/sunlitHubAssemblies.json';
import levelJson from '@/data/sunlitHubLevel.json';
import { ATRIUM_HUB_ID, createAtriumWorld } from '@/engine/atriumWorld';
import { CATALOG } from '@/features/build/catalog';
import { assembliesSchema, assemblyOfMember, findAssembly, SUNLIT_LAYOUT } from '../definitions';

type LevelObject = { id: string; parentId?: string | null };
const objects: LevelObject[] = [
  ...levelJson.segments,
  ...levelJson.props,
  ...levelJson.levels.flatMap((level): LevelObject[] => level.platformEdges),
];

describe('assemblies of the Sunlit Hub', () => {
  it('describe the hub that everybody starts in', () => {
    expect(SUNLIT_LAYOUT.layoutId).toBe(ATRIUM_HUB_ID);
  });

  it('own every segment, prop and platform edge exactly once', () => {
    const members = SUNLIT_LAYOUT.assemblies.flatMap((assembly) => assembly.members);
    expect([...members].sort()).toEqual(objects.map(({ id }) => id).sort());
  });

  it('keep parts that belong together in one assembly, or name the host', () => {
    for (const { id, parentId } of objects) {
      const parent = parentId && assemblyOfMember(parentId);
      const own = assemblyOfMember(id)!;
      // What hangs on a wall of the room has no host, because the wall never moves.
      if (!parent || parent === own || parent.placement === 'shell' || own.placement === 'mounted') continue;
      expect([id, own.host]).toEqual([id, parent.id]);
    }
  });

  it('own every station and every perch exactly once', () => {
    const stations = SUNLIT_LAYOUT.assemblies.flatMap(({ station }) => station ?? []);
    expect(stations.sort()).toEqual(levelJson.stations.map(({ id }) => id).sort());
    const perches = SUNLIT_LAYOUT.assemblies.flatMap((assembly) => assembly.perches);
    expect(perches.sort()).toEqual(
      createAtriumWorld().petAnchors.filter(({ kind }) => kind === 'perch').map(({ id }) => id).sort());
  });

  it('fix the room and the way between its floors, and nothing decorative', () => {
    const fixed = SUNLIT_LAYOUT.assemblies.filter(({ movable }) => !movable).map(({ id }) => id);
    expect(fixed.sort()).toEqual(['entrance_arch', 'floor_edges', 'loft_fascia', 'shell_walls']);
    const permanent = SUNLIT_LAYOUT.assemblies.filter(({ deletable }) => !deletable).map(({ id }) => id);
    expect(permanent.sort()).toEqual([...fixed, 'lounge_platform', 'lounge_steps', 'main_staircase'].sort());
    const props = new Set(levelJson.props.map(({ id }) => id));
    for (const id of props) expect(assemblyOfMember(id)).toMatchObject({ movable: true, deletable: true });
  });

  it('share no id with furniture, neither from the catalog nor from the first migration', () => {
    const { furniture } = JSON.parse(readFileSync(path.resolve('tools/art-pipeline/manifest.json'), 'utf8')) as {
      furniture: { id: string }[];
    };
    for (const { id } of [...CATALOG, ...furniture]) expect(findAssembly(id)).toBeUndefined();
  });
});

describe('the schema', () => {
  type Raw = { assemblies: Record<string, unknown>[]; retired: string[] };
  const problems = (change: (raw: Raw) => void) => {
    const raw = structuredClone(assembliesJson) as unknown as Raw;
    change(raw);
    const result = assembliesSchema.safeParse(raw);
    return result.success ? [] : result.error.issues.map(({ message }) => message);
  };
  const edit = (id: string, patch: object) => (raw: Raw) => {
    Object.assign(raw.assemblies.find((assembly) => assembly.id === id)!, patch);
  };

  it.each<[string, (raw: Raw) => void, string]>([
    ['a second owner', edit('sofa', { members: ['sofa', 'armchair'] }), 'The member "armchair" belongs to both'],
    ['a second host of a station', edit('armchair', { station: 'living_nook' }), 'The station "living_nook"'],
    ['an unknown host', edit('desk_lamp', { host: 'moon' }), 'unknown host "moon"'],
    ['a host on a host', edit('study_desk', { host: 'sofa' }), 'may not have a host itself'],
    ['tableware without a table', edit('desk_lamp', { host: undefined }), 'stands on nothing'],
    ['rotations without the authored one', edit('sofa', { rotations: [1] }), 'include the authored one'],
    ['a deletable wall', edit('shell_walls', { deletable: true }), 'cannot be deletable'],
    ['a movable wall', edit('shell_walls', { movable: true }), 'cannot be movable'],
    ['an id used twice', (raw) => raw.assemblies.push(raw.assemblies[0]!), 'Duplicate assembly'],
    ['an id that comes back', (raw) => raw.retired.push('sofa'), 'is retired and cannot be used again'],
    ['a replacement for something that is still there', edit('sofa', { replaces: 'armchair' }), 'is not retired'],
  ])('refuses %s', (_name, change, message) => {
    expect(problems(change).join('\n')).toContain(message);
  });

  it('takes a redesign that names what it replaces', () => {
    expect(problems((raw) => {
      raw.retired.push('sofa');
      edit('sofa', { id: 'sofa_v2', replaces: 'sofa' })(raw);
    })).toEqual([]);
  });
});
