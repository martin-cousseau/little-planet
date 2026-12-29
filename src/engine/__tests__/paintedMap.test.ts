import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const TEXT = /\.(tsx?|json|css|mjs|py|md)$/;

function filesIn(directory: string): string[] {
  return readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : filesIn(name);
    return TEXT.test(entry.name) ? [name] : [];
  });
}

describe('The painted map that the tile room replaced', () => {
  const files = ['app', 'src', 'docs', 'tools'].flatMap(filesIn);

  it.each([
    ['its images or the tool that made them', /sunlit-hub(-rails|-depth)?\.(webp|png)|sunlit-hub-greybox/],
    ['its flag and query parameter', /MODULAR_SUNLIT_HUB|[?&]modular=/],
  ])('leaves nothing that refers to %s', (_, trace) => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter(file => trace.test(readFileSync(path.join(ROOT, file), 'utf8')))).toEqual([]);
  });

  it('leaves none of its images', () => {
    for (const name of ['sunlit-hub.webp', 'sunlit-hub-rails.webp', 'sunlit-hub-depth.png']) {
      expect(existsSync(path.join(ROOT, 'public/assets/hubs', name)), name).toBe(false);
    }
  });
});
