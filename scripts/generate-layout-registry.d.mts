export interface RegistryObject {
  objectId: string;
  host: string | null;
  replaces: string | null;
  movable: boolean;
  deletable: boolean;
}

export interface KnownRegistry {
  version: number;
  objects: Map<string, RegistryObject>;
}

export interface ExpectedRegistry extends KnownRegistry {
  layoutId: string;
  retired: string[];
}

export const BLOCK_BEGIN: string;
export const BLOCK_END: string;

export function expectedRegistry(definitions: {
  layoutId: string;
  version: number;
  assemblies: { id: string; host?: string; replaces?: string; movable: boolean; deletable: boolean }[];
  retired: string[];
}): ExpectedRegistry;
export function renderBlock(expected: ExpectedRegistry, known: KnownRegistry): string;
export function replayRegistry(migrations: { file: string; sql: string }[], layoutId: string): KnownRegistry;
export function registryProblems(expected: ExpectedRegistry, known: KnownRegistry): string[];
