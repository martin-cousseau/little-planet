import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StickGhost } from '../../components/TouchStickOverlay';

const RESTING_ARROW = 'stroke="rgba(255, 248, 238, 0.22)"';
const LIT_ARROW = 'stroke="rgba(255, 248, 238, 0.45)"';

function render(offsetX: number, offsetY: number) {
  return renderToStaticMarkup(
    createElement(StickGhost, { stick: { originX: 100, originY: 200, offsetX, offsetY } }),
  );
}

function count(html: string, part: string) {
  return html.split(part).length - 1;
}

describe('touch stick', () => {
  it('is only a ghost over the pixel art', () => {
    const html = render(0, 0);
    expect(html).toContain('background:rgba(28, 21, 19, 0.10)');
    expect(html).toContain('border:1px solid rgba(255, 248, 238, 0.16)');
    expect(html).toContain('background:rgba(255, 248, 238, 0.18)');
    expect(html).toContain('border:1px solid rgba(255, 248, 238, 0.28)');
    expect(html).toContain('backdrop-filter:blur(4px)');
    expect(html).toContain('pointer-events:none');
    expect(html).not.toContain('box-shadow');
  });

  it('shows four faint arrows, and none of them lit at rest', () => {
    const html = render(0, 0);
    expect(count(html, RESTING_ARROW)).toBe(4);
    expect(count(html, LIT_ARROW)).toBe(0);
  });

  it('lights one arrow for a straight push and two for a diagonal one', () => {
    for (const [x, y] of [[0, -40], [40, 0], [0, 40], [-40, 0]] as const) {
      expect(count(render(x, y), LIT_ARROW)).toBe(1);
    }
    for (const [x, y] of [[30, -30], [30, 30], [-30, 30], [-30, -30]] as const) {
      expect(count(render(x, y), LIT_ARROW)).toBe(2);
    }
  });

  it('ignores a thumb that is only resting', () => {
    expect(count(render(4, 0), LIT_ARROW)).toBe(0);
  });
});
