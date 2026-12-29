import { z } from 'zod';
import assembliesJson from '@/data/sunlitHubAssemblies.json';

/**
 * What the default map of the Sunlit Hub is made of, from a player's point of view.
 *
 * `sunlitHubLevel.json` lists sprites. A player moves things: a planter with its
 * tree, or a counter that is drawn in two halves. Each of those is an assembly,
 * and every sprite of the level belongs to exactly one.
 *
 * Assembly ids are stored in Supabase and are permanent. Never rename or reuse
 * one: list it under `retired` instead, and let whatever takes its place declare
 * `replaces`, or something that was deleted forever would come back. Run
 * `node scripts/generate-layout-registry.mjs` after a change.
 */

/**
 * floor: stands or lies on the tiles. surface: stands on top of its host.
 * mounted: hangs on a wall, a beam or the edge of the loft. edge: runs along the
 * border of a floor. structure: carries or connects floors. shell: the room itself.
 */
export const ASSEMBLY_PLACEMENTS = ['floor', 'surface', 'mounted', 'edge', 'structure', 'shell'] as const;
export type AssemblyPlacement = (typeof ASSEMBLY_PLACEMENTS)[number];

/** Mirrors the checks in `020_world_layouts.sql`. */
const assemblyId = z.string().regex(/^[a-z0-9_]{1,80}$/);
const rotation = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const assemblySchema = z.strictObject({
  id: assemblyId,
  label: z.string().min(1).max(60),
  placement: z.enum(ASSEMBLY_PLACEMENTS),
  /** Ids of the segments, props and platform edges in the level. */
  members: z.array(z.string().min(1)).min(1),
  /** Quarter turns from the authored view that have art of their own. */
  rotations: z.array(rotation).min(1),
  movable: z.boolean(),
  /** Whether it can leave the map at all, to Stored or forever. Never true for the only way to a floor. */
  deletable: z.boolean(),
  /** The assembly that it stands or hangs on by default. */
  host: assemblyId.optional(),
  /** How high above the floor its top is, in elevation steps, if small things can stand on it. */
  surface: z.number().positive().optional(),
  /** The station that moves with it. */
  station: z.string().min(1).optional(),
  /** The perches that move with it. */
  perches: z.array(z.string().min(1)).default([]),
  /** The spots on the floor next to it that pets like because of it. */
  spots: z.array(z.string().min(1)).default([]),
  /** The retired assembly whose place it takes. */
  replaces: assemblyId.optional(),
});

export const assembliesSchema = z.strictObject({
  layoutId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  /** Goes up whenever the default map changes in a way that older clients would misread. */
  version: z.int().positive(),
  assemblies: z.array(assemblySchema).min(1),
  /** Ids that shipped once and are gone from the map. */
  retired: z.array(assemblyId),
}).superRefine(({ assemblies, retired }, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  const byId = new Map<string, (typeof assemblies)[number]>();
  for (const assembly of assemblies) {
    if (byId.has(assembly.id)) fail(`Duplicate assembly "${assembly.id}"`);
    byId.set(assembly.id, assembly);
  }
  const gone = new Set(retired);
  if (gone.size !== retired.length) fail('An id is retired twice');
  const owners = {
    member: new Map<string, string>(), station: new Map<string, string>(), perch: new Map<string, string>(),
    spot: new Map<string, string>(),
  };
  const own = (kind: keyof typeof owners, id: string, assembly: string) => {
    const owner = owners[kind].get(id);
    if (owner) fail(`The ${kind} "${id}" belongs to both "${owner}" and "${assembly}"`);
    owners[kind].set(id, assembly);
  };
  for (const assembly of assemblies) {
    const { id, members, station, perches, spots, rotations, host, surface, replaces, placement, movable, deletable } = assembly;
    if (gone.has(id)) fail(`"${id}" is retired and cannot be used again`);
    for (const member of members) own('member', member, id);
    if (station) own('station', station, id);
    for (const perch of perches) own('perch', perch, id);
    for (const spot of spots) own('spot', spot, id);
    if (new Set(rotations).size !== rotations.length || !rotations.includes(0)) {
      fail(`"${id}" needs distinct rotations that include the authored one`);
    }
    if (host !== undefined) {
      const found = byId.get(host);
      if (!found) fail(`"${id}" has unknown host "${host}"`);
      else if (found.host !== undefined) fail(`The host of "${id}" may not have a host itself`);
      else if (placement === 'surface' && found.surface === undefined) fail(`The host of "${id}" has no surface`);
    }
    if (surface !== undefined && placement !== 'floor') fail(`"${id}" has a surface, but does not stand on the floor`);
    if (placement === 'surface' && host === undefined) fail(`"${id}" stands on nothing`);
    if (replaces !== undefined && !gone.has(replaces)) fail(`"${id}" replaces "${replaces}", which is not retired`);
    if (deletable && !movable) fail(`"${id}" is fixed, so it cannot be deletable`);
    if (placement === 'shell' && movable) fail(`"${id}" belongs to the shell, so it cannot be movable`);
  }
});

export type LayoutDefinitions = z.infer<typeof assembliesSchema>;
export type Assembly = LayoutDefinitions['assemblies'][number];

export const SUNLIT_LAYOUT: LayoutDefinitions = assembliesSchema.parse(assembliesJson);

const byId = new Map(SUNLIT_LAYOUT.assemblies.map((assembly) => [assembly.id, assembly]));
const byMember = new Map(
  SUNLIT_LAYOUT.assemblies.flatMap((assembly) => assembly.members.map((member) => [member, assembly] as const)),
);

export function findAssembly(id: string): Assembly | undefined {
  return byId.get(id);
}

/** The assembly that a segment, prop or platform edge of the level is part of. */
export function assemblyOfMember(memberId: string): Assembly | undefined {
  return byMember.get(memberId);
}
