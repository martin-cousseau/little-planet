// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { mount } from '@/features/shared/__tests__/dom';
import { DEFAULT_OUTFIT, useWorldStore, type CoupleSession } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';

const ROOT = process.cwd();
const MIN = 60_000;
const HOUR = 60 * MIN;
const BASE_NOW = Date.parse('2026-12-28T18:00:00.000Z');
const SPACE_ID = '33333333-3333-4333-8333-333333333333';
const WORLD_ID = '44444444-4444-4444-8444-444444444444';
const ME_ID = '11111111-1111-4111-8111-111111111111';
const PARTNER_ID = '22222222-2222-4222-8222-222222222222';

function makeSession(overrides: Partial<CoupleSession> = {}): CoupleSession {
  return {
    spaceId: SPACE_ID,
    worldId: WORLD_ID,
    userId: ME_ID,
    partnerUserId: PARTNER_ID,
    partnerNickname: 'Star',
    partnerLastSeenAt: BASE_NOW - (3 * HOUR + 34 * MIN),
    spawnIndex: 0,
    worlds: [],
    localOutfit: { ...DEFAULT_OUTFIT },
    partnerOutfit: { ...DEFAULT_OUTFIT },
    wardrobes: {},
    ...overrides,
  };
}

/**
 * Parses a stylesheet and returns every single-class selector whose rule sets
 * `display: none` outside conditional queries (`@container`, `@media`,
 * `@supports`, `@keyframes`). Rules inside unconditional `@layer` blocks are
 * included because they apply by default on narrow / phone viewports.
 */
function collectHiddenClassesOutsideQueries(css: string): Set<string> {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const hidden = new Set<string>();
  const stack: Array<'layer' | 'conditional' | 'rule'> = [];

  let i = 0;
  let tokenStart = 0;

  while (i < withoutComments.length) {
    const ch = withoutComments[i];

    // Skip quoted strings so braces inside url(...) or content: "..." never confuse nesting.
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < withoutComments.length) {
        if (withoutComments[i] === '\\') {
          i += 2;
          continue;
        }
        if (withoutComments[i] === quote) break;
        i += 1;
      }
      i += 1;
      continue;
    }

    if (ch === '{') {
      const prelude = withoutComments.slice(tokenStart, i).trim();
      if (prelude.startsWith('@')) {
        const atName = prelude.slice(1).split(/[\s(]/)[0]?.toLowerCase() ?? '';
        stack.push(atName === 'layer' ? 'layer' : 'conditional');
        i += 1;
        tokenStart = i;
        continue;
      }

      // Find matching closing brace for a regular declaration block.
      const inConditional = stack.includes('conditional');
      let depth = 1;
      let j = i + 1;
      while (j < withoutComments.length && depth > 0) {
        const c = withoutComments[j];
        if (c === '"' || c === "'") {
          const q = c;
          j += 1;
          while (j < withoutComments.length) {
            if (withoutComments[j] === '\\') {
              j += 2;
              continue;
            }
            if (withoutComments[j] === q) break;
            j += 1;
          }
        } else if (c === '{') {
          depth += 1;
        } else if (c === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }

      const body = withoutComments.slice(i + 1, j);
      if (!inConditional && /\bdisplay\s*:\s*none\b/i.test(body)) {
        for (const rawSelector of prelude.split(',')) {
          const match = rawSelector.trim().match(/^\.([A-Za-z0-9_-]+)$/);
          if (match?.[1]) hidden.add(match[1]);
        }
      }

      i = j + 1;
      tokenStart = i;
      continue;
    }

    if (ch === '}') {
      stack.pop();
      i += 1;
      tokenStart = i;
      continue;
    }

    if (ch === ';') {
      i += 1;
      tokenStart = i;
      continue;
    }

    i += 1;
  }

  return hidden;
}

function phoneVisibleText(root: Element, hiddenClasses: ReadonlySet<string>): string {
  const clone = root.cloneNode(true) as Element;
  for (const name of hiddenClasses) {
    clone.querySelectorAll(`.${name}`).forEach((node) => node.remove());
  }
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function phoneVisibleStatusText(
  partnerButton: Element,
  hiddenClasses: ReadonlySet<string>,
): string {
  const clone = partnerButton.cloneNode(true) as Element;
  for (const name of hiddenClasses) {
    clone.querySelectorAll(`.${name}`).forEach((node) => node.remove());
  }
  clone.querySelectorAll('.lp-hud-nickname').forEach((node) => node.remove());
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const NAMED_TAILWIND_FONT_PX: Record<string, number> = {
  'text-xs': 12,
  'text-sm': 14,
  'text-base': 16,
  'text-lg': 18,
  'text-xl': 20,
};

function parseTailwindFontSizePx(className: string): number | null {
  let sizePx: number | null = null;
  for (const token of className.split(/\s+/)) {
    const named = NAMED_TAILWIND_FONT_PX[token];
    if (named !== undefined) {
      sizePx = named;
      continue;
    }
    const pxMatch = token.match(/^text-\[([0-9.]+)px\]$/);
    if (pxMatch) {
      sizePx = Number(pxMatch[1]);
      continue;
    }
    const remMatch = token.match(/^text-\[([0-9.]+)rem\]$/);
    if (remMatch) {
      sizePx = Number(remMatch[1]) * 16;
    }
  }
  return sizePx;
}

// ---------------------------------------------------------------------------
// Static TSX guardrail scanner (TypeScript AST — handles multi-line JSX,
// template literals, conditional branches, and imported/local class constants)
// ---------------------------------------------------------------------------

type GuardrailRuleId =
  | 'truncate-with-after-inset'
  | 'small-button-without-hit-area'
  | 'flex-wrap-zero-basis-title-beside-shrink-0';

interface StaticViolation {
  rule: GuardrailRuleId;
  file: string;
  line: number;
  detail: string;
}

interface AllowlistEntry {
  rule: GuardrailRuleId;
  file: string;
  count: number;
  note: string;
}

/**
 * Known baseline violations from the 2026-12-28 responsive audit, keyed by
 * audit defect ID. Delete or shrink entries as each follow-up sub-issue lands.
 */
const KNOWN_VIOLATIONS: Record<string, readonly AllowlistEntry[]> = {
  'QA-14': [
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/Phase23Layer.tsx',
      count: 3,
      note: '40px station pill and world tools dock buttons',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/pins/PinPlacementUi.tsx',
      count: 1,
      note: '28px pin composer close button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/hud/EspressoHud.tsx',
      count: 4,
      note: '40px emote button and 36px chat bar buttons',
    },
  ],
  'QA-15': [
    {
      rule: 'truncate-with-after-inset',
      file: 'src/features/tasks/TaskRow.tsx',
      count: 1,
      note: 'goal pill button puts truncate on same element as after:-inset-y-2.5',
    },
  ],
  'QA-26': [
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/feedback/FeedbackModal.tsx',
      count: 1,
      note: '32px feedback dialog close button',
    },
  ],
  'QA-27': [
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/life/CheckInPanel.tsx',
      count: 1,
      note: '40px energy rating button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/life/CyclePanel.tsx',
      count: 1,
      note: '36px cycle chip button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/life/JournalCalendar.tsx',
      count: 1,
      note: '36px compact calendar day button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/shared/ui.tsx',
      count: 3,
      note: '36px TabRow, SegmentedControl, and ConfirmRow buttons',
    },
  ],
  'QA-28': [
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/build/BuildModeDrawer.tsx',
      count: 1,
      note: '40px build color swatch button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/features/pets/PetsDrawer.tsx',
      count: 1,
      note: '40px pet coat swatch button',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/hud/PartnerRename.tsx',
      count: 2,
      note: '32px rename Save and Cancel buttons',
    },
    {
      rule: 'small-button-without-hit-area',
      file: 'src/hud/WardrobeSheet.tsx',
      count: 4,
      note: '28-40px wardrobe member chips, tabs, options, and style buttons',
    },
  ],
};

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(full));
    } else if (entry.isFile() && full.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results.sort();
}

const RELEVANT_CLASS_TOKEN =
  /^(?:truncate|after:-inset.*|(?:sm:|md:)?(?:min-)?h-.*|flex-wrap|flex-1|shrink-0|min-w-.*)$/;

function relevantSignature(cls: string): string {
  return cls
    .split(/\s+/)
    .filter((token) => RELEVANT_CLASS_TOKEN.test(token))
    .sort()
    .join(' ');
}

function dedupeVariants(variants: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const variant of variants) {
    const sig = relevantSignature(variant);
    if (!seen.has(sig)) {
      seen.add(sig);
      out.push(variant);
    }
  }
  return out.length > 0 ? out : [''];
}

function combineVariants(left: string[], right: string[]): string[] {
  const combined: string[] = [];
  for (const a of left) {
    for (const b of right) {
      combined.push(a && b ? `${a} ${b}` : a || b);
    }
  }
  return dedupeVariants(combined);
}

function extractClassVariants(
  expr: ts.Expression,
  consts: ReadonlyMap<string, string[]>,
): string[] {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [expr.text];
  }
  if (ts.isIdentifier(expr)) {
    return consts.get(expr.text) ?? [''];
  }
  if (ts.isParenthesizedExpression(expr)) {
    return extractClassVariants(expr.expression, consts);
  }
  if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
    return extractClassVariants(expr.expression, consts);
  }
  if (ts.isTemplateExpression(expr)) {
    let variants = [expr.head.text];
    for (const span of expr.templateSpans) {
      variants = combineVariants(variants, extractClassVariants(span.expression, consts));
      if (span.literal.text) {
        variants = combineVariants(variants, [span.literal.text]);
      }
    }
    return dedupeVariants(variants);
  }
  if (ts.isConditionalExpression(expr)) {
    return dedupeVariants([
      ...extractClassVariants(expr.whenTrue, consts),
      ...extractClassVariants(expr.whenFalse, consts),
    ]);
  }
  if (ts.isBinaryExpression(expr)) {
    if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return dedupeVariants(['', ...extractClassVariants(expr.right, consts)]);
    }
    if (
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return dedupeVariants([
        ...extractClassVariants(expr.left, consts),
        ...extractClassVariants(expr.right, consts),
      ]);
    }
    if (expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return combineVariants(
        extractClassVariants(expr.left, consts),
        extractClassVariants(expr.right, consts),
      );
    }
  }
  if (ts.isArrayLiteralExpression(expr)) {
    let variants = [''];
    for (const element of expr.elements) {
      if (ts.isSpreadElement(element)) continue;
      variants = combineVariants(variants, extractClassVariants(element, consts));
    }
    return dedupeVariants(variants);
  }
  if (ts.isCallExpression(expr)) {
    // Handle ['a', cond && 'b'].filter(Boolean).join(' ') and clsx/cn(...).
    if (ts.isPropertyAccessExpression(expr.expression)) {
      const method = expr.expression.name.text;
      if (method === 'join' || method === 'filter') {
        return extractClassVariants(expr.expression.expression, consts);
      }
    }
    let variants = [''];
    for (const arg of expr.arguments) {
      variants = combineVariants(variants, extractClassVariants(arg, consts));
    }
    return dedupeVariants(variants);
  }
  return [''];
}

function collectFileConsts(sf: ts.SourceFile): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const variants = extractClassVariants(node.initializer, map);
      if (variants.some((v) => v.trim().length > 0)) {
        map.set(node.name.text, variants);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return map;
}

function resolveImportedConsts(
  sf: ts.SourceFile,
  relFile: string,
  allFileConsts: ReadonlyMap<string, ReadonlyMap<string, string[]>>,
): Map<string, string[]> {
  const combined = new Map<string, string[]>(allFileConsts.get(relFile) ?? []);

  for (const stmt of sf.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      !stmt.importClause?.namedBindings ||
      !ts.isNamedImports(stmt.importClause.namedBindings)
    ) {
      continue;
    }

    const spec = stmt.moduleSpecifier.text;
    let baseRel: string | null = null;
    if (spec.startsWith('.')) {
      baseRel = path.relative(ROOT, path.resolve(ROOT, path.dirname(relFile), spec));
    } else if (spec.startsWith('@/')) {
      baseRel = path.join('src', spec.slice(2));
    }
    if (!baseRel) continue;

    let targetConsts: ReadonlyMap<string, string[]> | undefined;
    for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts']) {
      const candidate = (baseRel + ext).replaceAll('\\', '/');
      if (allFileConsts.has(candidate)) {
        targetConsts = allFileConsts.get(candidate);
        break;
      }
    }
    if (!targetConsts) continue;

    for (const el of stmt.importClause.namedBindings.elements) {
      const importedName = (el.propertyName ?? el.name).text;
      const value = targetConsts.get(importedName);
      if (value) combined.set(el.name.text, value);
    }
  }

  return combined;
}

function getOpeningElement(
  node: ts.JsxElement | ts.JsxSelfClosingElement,
): ts.JsxOpeningLikeElement {
  return ts.isJsxElement(node) ? node.openingElement : node;
}

function getClassVariantsFromAttributes(
  attrs: ts.JsxAttributes,
  consts: ReadonlyMap<string, string[]>,
): string[] {
  for (const prop of attrs.properties) {
    if (
      ts.isJsxAttribute(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === 'className' &&
      prop.initializer
    ) {
      if (ts.isStringLiteral(prop.initializer)) return [prop.initializer.text];
      if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
        return extractClassVariants(prop.initializer.expression, consts);
      }
    }
  }
  return [''];
}

function getDirectJsxChildren(
  node: ts.JsxElement,
): Array<ts.JsxElement | ts.JsxSelfClosingElement> {
  const kids: Array<ts.JsxElement | ts.JsxSelfClosingElement> = [];

  const collectFromExpr = (expr: ts.Expression) => {
    if (ts.isJsxElement(expr) || ts.isJsxSelfClosingElement(expr)) {
      kids.push(expr);
    } else if (ts.isJsxFragment(expr)) {
      expr.children.forEach(collectFromChild);
    } else if (ts.isParenthesizedExpression(expr)) {
      collectFromExpr(expr.expression);
    } else if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      collectFromExpr(expr.right);
    } else if (ts.isConditionalExpression(expr)) {
      collectFromExpr(expr.whenTrue);
      collectFromExpr(expr.whenFalse);
    }
  };

  const collectFromChild = (child: ts.JsxChild) => {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      kids.push(child);
    } else if (ts.isJsxFragment(child)) {
      child.children.forEach(collectFromChild);
    } else if (ts.isJsxExpression(child) && child.expression) {
      collectFromExpr(child.expression);
    }
  };

  node.children.forEach(collectFromChild);
  return kids;
}

function hasPositiveMinWidth(tokens: readonly string[]): boolean {
  return tokens.some((token) => {
    if (token === 'min-w-0' || token === 'min-w-none') return false;
    if (/^min-w-\[(?:0|0px|0rem|0%)\]$/.test(token)) return false;
    return /^min-w-(?:[1-9]\d*|\[.+\]|full|fit|max|min|px)$/.test(token);
  });
}

function scanSourceFile(
  sf: ts.SourceFile,
  relFile: string,
  consts: ReadonlyMap<string, string[]>,
): StaticViolation[] {
  const violations: StaticViolation[] = [];

  const lineOf = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = getOpeningElement(node);
      const tag = opening.tagName.getText(sf);
      const variants = getClassVariantsFromAttributes(opening.attributes, consts);
      const line = lineOf(opening);

      // (i) QA-15: truncate and after:-inset-* on the same element clips the hit area.
      const truncateInsetHit = variants.find((variant) => {
        const toks = variant.split(/\s+/).filter(Boolean);
        return toks.includes('truncate') && toks.some((t) => /^after:-inset/.test(t));
      });
      if (truncateInsetHit) {
        violations.push({
          rule: 'truncate-with-after-inset',
          file: relFile,
          line,
          detail: `<${tag}> combines truncate with after:-inset-*`,
        });
      }

      // (ii) Small buttons (h-7..h-10) without enlarged hit area or sm:/md: split.
      if (tag === 'button') {
        const smallButtonHit = variants.find((variant) => {
          const toks = variant.split(/\s+/).filter(Boolean);
          const hasSmallHeight = toks.some((t) => /^h-(?:7|8|9|10)$/.test(t));
          if (!hasSmallHeight) return false;
          const hasEnlargedHitArea = toks.some((t) => /^after:-inset/.test(t));
          const hasResponsiveSplit = toks.some((t) => /^(?:sm|md):(?:min-)?h-/.test(t));
          const hasLargeMinHeight = toks.some((t) => /^min-h-(?:11|12|full)$/.test(t));
          return !hasEnlargedHitArea && !hasResponsiveSplit && !hasLargeMinHeight;
        });
        if (smallButtonHit) {
          const smallToken =
            smallButtonHit.split(/\s+/).find((t) => /^h-(?:7|8|9|10)$/.test(t)) ?? 'h-?';
          violations.push({
            rule: 'small-button-without-hit-area',
            file: relFile,
            line,
            detail: `<button> uses ${smallToken} without after:-inset-* or sm:/md: height split`,
          });
        }
      }

      // (iii) QA-20: flex-1 title (without positive min-w) beside shrink-0 inside flex-wrap.
      if (
        ts.isJsxElement(node) &&
        variants.some((v) => v.split(/\s+/).includes('flex-wrap'))
      ) {
        const kids = getDirectJsxChildren(node);
        const zeroBasisFlex1Kids = new Set<ts.JsxElement | ts.JsxSelfClosingElement>();
        const shrink0Kids = new Set<ts.JsxElement | ts.JsxSelfClosingElement>();

        for (const kid of kids) {
          const kidVariants = getClassVariantsFromAttributes(
            getOpeningElement(kid).attributes,
            consts,
          );
          for (const kv of kidVariants) {
            const toks = kv.split(/\s+/).filter(Boolean);
            if (toks.includes('flex-1') && !hasPositiveMinWidth(toks)) {
              zeroBasisFlex1Kids.add(kid);
            }
            if (toks.includes('shrink-0')) {
              shrink0Kids.add(kid);
            }
          }
        }

        const hasDistinctPair = [...zeroBasisFlex1Kids].some((a) =>
          [...shrink0Kids].some((b) => a !== b),
        );
        if (hasDistinctPair) {
          violations.push({
            rule: 'flex-wrap-zero-basis-title-beside-shrink-0',
            file: relFile,
            line,
            detail: `<${tag}> has flex-wrap with a zero-basis flex-1 child beside a shrink-0 sibling`,
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function scanSnippet(source: string): StaticViolation[] {
  const sf = ts.createSourceFile(
    'fixture.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return scanSourceFile(sf, 'fixture.tsx', collectFileConsts(sf));
}

function scanAllTsxInSrc(): StaticViolation[] {
  const absFiles = walkTsxFiles(path.join(ROOT, 'src'));
  const parsed = absFiles.map((absFile) => {
    const relFile = path.relative(ROOT, absFile).replaceAll('\\', '/');
    const source = readFileSync(absFile, 'utf8');
    const sf = ts.createSourceFile(relFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return { relFile, sf };
  });

  const allFileConsts = new Map<string, ReadonlyMap<string, string[]>>();
  for (const { relFile, sf } of parsed) {
    allFileConsts.set(relFile, collectFileConsts(sf));
  }

  const violations: StaticViolation[] = [];
  for (const { relFile, sf } of parsed) {
    const consts = resolveImportedConsts(sf, relFile, allFileConsts);
    violations.push(...scanSourceFile(sf, relFile, consts));
  }
  return violations;
}

type AnalyticsGuardrailRuleId =
  | 'analytics-flex-wrap-zero-basis-beside-sibling'
  | 'analytics-small-mobile-button';

interface AnalyticsStaticViolation {
  rule: AnalyticsGuardrailRuleId;
  file: string;
  line: number;
  detail: string;
}

function scanAnalyticsSourceFile(
  sf: ts.SourceFile,
  relFile: string,
  consts: ReadonlyMap<string, string[]>,
): AnalyticsStaticViolation[] {
  const violations: AnalyticsStaticViolation[] = [];
  const lineOf = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = getOpeningElement(node);
      const tag = opening.tagName.getText(sf);
      const variants = getClassVariantsFromAttributes(opening.attributes, consts);
      const line = lineOf(opening);

      // QA-22: every mobile analytics button must be >= 44px tall (no bare h-7..10 or min-h-7..10).
      if (tag === 'button') {
        const smallHit = variants.find((variant) => {
          const toks = variant.split(/\s+/).filter(Boolean);
          const hasSmallMobileHeight = toks.some((t) => /^(?:min-)?h-(?:7|8|9|10)$/.test(t));
          if (!hasSmallMobileHeight) return false;
          const hasEnlargedHitArea = toks.some((t) => /^after:-inset/.test(t));
          const hasMobile44Floor = toks.some((t) => /^(?:min-)?h-(?:11|12|full)$/.test(t));
          return !hasEnlargedHitArea && !hasMobile44Floor;
        });
        if (smallHit) {
          const token =
            smallHit.split(/\s+/).find((t) => /^(?:min-)?h-(?:7|8|9|10)$/.test(t)) ?? 'min-h-?';
          violations.push({
            rule: 'analytics-small-mobile-button',
            file: relFile,
            line,
            detail: `<button> uses ${token} on mobile without a >=44px floor (min-h-11/h-11) or after:-inset-*`,
          });
        }
      }

      // QA-20 & QA-21: flex-wrap with a zero-basis flex-1 child beside ANY sibling (even without shrink-0).
      if (
        ts.isJsxElement(node) &&
        variants.some((v) => v.split(/\s+/).includes('flex-wrap'))
      ) {
        const kids = getDirectJsxChildren(node);
        if (kids.length > 1) {
          const hasZeroBasisFlex1 = kids.some((kid) => {
            const kidVariants = getClassVariantsFromAttributes(
              getOpeningElement(kid).attributes,
              consts,
            );
            return kidVariants.some((kv) => {
              const toks = kv.split(/\s+/).filter(Boolean);
              return toks.includes('flex-1') && !hasPositiveMinWidth(toks);
            });
          });
          if (hasZeroBasisFlex1) {
            violations.push({
              rule: 'analytics-flex-wrap-zero-basis-beside-sibling',
              file: relFile,
              line,
              detail: `<${tag}> uses flex-wrap with a zero-basis flex-1 child beside a sibling; give it a positive basis (e.g. flex-[1_1_12rem])`,
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function scanAnalyticsSnippet(source: string): AnalyticsStaticViolation[] {
  const sf = ts.createSourceFile(
    'analytics-fixture.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return scanAnalyticsSourceFile(sf, 'analytics-fixture.tsx', collectFileConsts(sf));
}

function scanAllAnalyticsTsx(): AnalyticsStaticViolation[] {
  const absFiles = walkTsxFiles(path.join(ROOT, 'src', 'features', 'analytics'));
  const parsed = absFiles.map((absFile) => {
    const relFile = path.relative(ROOT, absFile).replaceAll('\\', '/');
    const source = readFileSync(absFile, 'utf8');
    const sf = ts.createSourceFile(relFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return { relFile, sf };
  });

  const allFileConsts = new Map<string, ReadonlyMap<string, string[]>>();
  for (const { relFile, sf } of parsed) {
    allFileConsts.set(relFile, collectFileConsts(sf));
  }

  const violations: AnalyticsStaticViolation[] = [];
  for (const { relFile, sf } of parsed) {
    const consts = resolveImportedConsts(sf, relFile, allFileConsts);
    violations.push(...scanAnalyticsSourceFile(sf, relFile, consts));
  }
  return violations;
}

function extractMediaBlock(css: string, mediaQueryPattern: RegExp): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const match = withoutComments.match(mediaQueryPattern);
  if (!match || match.index === undefined) return '';
  const openBrace = withoutComments.indexOf('{', match.index);
  if (openBrace === -1) return '';
  let depth = 1;
  let i = openBrace + 1;
  while (i < withoutComments.length && depth > 0) {
    if (withoutComments[i] === '{') depth += 1;
    else if (withoutComments[i] === '}') depth -= 1;
    i += 1;
  }
  return withoutComments.slice(openBrace + 1, i - 1);
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('responsive mobile HUD guardrails (LIT-130)', () => {
  const cssSource = readFileSync(path.resolve(ROOT, 'app/globals.css'), 'utf8');
  const hiddenOnPhone = collectHiddenClassesOutsideQueries(cssSource);

  it('parses globals.css and finds classes hidden by default outside container queries', () => {
    expect(hiddenOnPhone.has('lp-hud-partner-cue')).toBe(true);
    expect(hiddenOnPhone.has('lp-hud-hub-full')).toBe(true);
    expect(hiddenOnPhone.has('lp-hud-hub-chevron')).toBe(true);
    expect(hiddenOnPhone.has('lp-hud-partner-subcue')).toBe(false);
  });

  it('keeps non-empty labelled partner status visible on phone widths across all five states', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    const states: Array<{
      name: string;
      setup: () => void;
      expected: RegExp | string;
    }> = [
      {
        name: 'offline with timestamp',
        setup: () => {
          useWorldStore.getState().hydrateSession(makeSession());
          useWorldStore.getState().setConnectionStatus('connected');
        },
        expected: /Seen .+ ago/,
      },
      {
        name: 'offline without timestamp',
        setup: () => {
          useWorldStore
            .getState()
            .hydrateSession(makeSession({ partnerLastSeenAt: null }));
          useWorldStore.getState().setConnectionStatus('connected');
        },
        expected: 'Offline',
      },
      {
        name: 'solo signed-in without partner',
        setup: () => {
          useWorldStore
            .getState()
            .hydrateSession(makeSession({ partnerUserId: null, partnerLastSeenAt: null }));
          useWorldStore.getState().setConnectionStatus('connected');
        },
        expected: 'Offline',
      },
      {
        name: 'connecting',
        setup: () => {
          useWorldStore.getState().hydrateSession(makeSession());
          useWorldStore.getState().setConnectionStatus('connecting');
        },
        expected: 'Connecting',
      },
      {
        name: 'local demo',
        setup: () => {
          useWorldStore.getState().resetStore();
        },
        expected: 'Local demo',
      },
      {
        name: 'online (activity label)',
        setup: () => {
          useWorldStore.getState().hydrateSession(makeSession());
          useWorldStore.getState().setConnectionStatus('connected');
          useWorldStore.getState().setPartnerPresence({ online: true, activity: 'journal' });
        },
        expected: 'Journaling',
      },
    ];

    for (const scenario of states) {
      useWorldStore.getState().resetStore();
      scenario.setup();

      const view = await mount(
        createElement(EspressoHud, {
          onFocusPartner: vi.fn(),
          onInspectPartner: vi.fn(),
        }),
      );
      try {
        const partnerButton = document.querySelector<HTMLButtonElement>(
          '.lp-hud-partner-slot button',
        );
        expect(partnerButton, `${scenario.name}: partner button missing`).not.toBeNull();

        const visibleButtonText = phoneVisibleText(partnerButton!, hiddenOnPhone);
        const visibleStatusText = phoneVisibleStatusText(partnerButton!, hiddenOnPhone);

        expect(visibleStatusText.length, `${scenario.name}: status text empty on phone`).toBeGreaterThan(0);
        if (typeof scenario.expected === 'string') {
          expect(visibleButtonText, scenario.name).toContain(scenario.expected);
          expect(visibleStatusText, scenario.name).toContain(scenario.expected);
        } else {
          expect(visibleButtonText, scenario.name).toMatch(scenario.expected);
          expect(visibleStatusText, scenario.name).toMatch(scenario.expected);
        }
      } finally {
        await view.unmount();
      }
    }
  });

  it('enforces readability on the compact status line and inspector last-connected text (>= 11px, labelled, no /75 opacity)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_NOW);

    useWorldStore.getState().hydrateSession(makeSession());
    useWorldStore.getState().setConnectionStatus('connected');

    const hudView = await mount(
      createElement(EspressoHud, {
        onFocusPartner: vi.fn(),
        onInspectPartner: vi.fn(),
      }),
    );
    try {
      const compactEl = document.querySelector<HTMLElement>('.lp-hud-partner-subcue');
      expect(compactEl).not.toBeNull();

      const text = compactEl!.textContent?.trim() ?? '';
      // Must include both a status word ("Seen") and the relative time.
      expect(text).toMatch(/\bSeen\b/);
      expect(text).toMatch(/\d+[hm]\d*\s+ago|just now/);

      const fontSizePx = parseTailwindFontSizePx(compactEl!.className);
      expect(fontSizePx).not.toBeNull();
      expect(fontSizePx!).toBeGreaterThanOrEqual(11);
      expect(compactEl!.className).not.toContain('/75');
      expect(compactEl!.className).not.toMatch(/text-[^\s]*\/(?:[0-7]\d|\d)\b/);
      expect(compactEl!.getAttribute('aria-hidden')).toBe('true');
    } finally {
      await hudView.unmount();
    }

    const inspectorVm = buildCharacterInspectorViewModel({
      target: 'partner',
      displayName: 'W'.repeat(40),
      online: false,
      lastSeenAt: BASE_NOW - (3 * HOUR + 34 * MIN),
      outfit: { ...DEFAULT_OUTFIT },
      viewerUserId: ME_ID,
      partnerUserId: PARTNER_ID,
      today: '2026-12-28',
      data: { checkins: [], goals: [], gymSessions: [] },
    });
    const inspectorView = await mount(
      createElement(CharacterInspectorCard, { viewModel: inspectorVm, onClose: vi.fn() }),
    );
    try {
      const lastConnectedEl = document.querySelector<HTMLElement>(
        '[data-testid="inspector-last-connected"]',
      );
      expect(lastConnectedEl).not.toBeNull();
      const fontSizePx = parseTailwindFontSizePx(lastConnectedEl!.className);
      expect(fontSizePx).not.toBeNull();
      expect(fontSizePx!).toBeGreaterThanOrEqual(11);
      expect(lastConnectedEl!.className).not.toContain('/75');

      const heading = document.querySelector<HTMLElement>('[role="dialog"] h2');
      expect(heading?.textContent).toBe('W'.repeat(40));
      expect(heading?.classList.contains('truncate')).toBe(false);
    } finally {
      await inspectorView.unmount();
    }
  });

  it('catches multi-line JSX regressions in static guardrail rules and allows fixed patterns', () => {
    const badFixture = `
      const SMALL = 'flex h-9 w-9 items-center';
      export function Bad() {
        return (
          <div
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <div
              className="min-w-0 flex-1"
            >
              <h2>Title</h2>
            </div>
            <div className="shrink-0">
              <button
                type="button"
                className="relative truncate rounded-full after:absolute after:-inset-y-2.5"
              >
                Clipped hit area
              </button>
              <button
                type="button"
                className={SMALL}
              >
                Too small
              </button>
            </div>
          </div>
        );
      }
    `;
    const badHits = scanSnippet(badFixture).map((v) => v.rule);
    expect(badHits).toContain('truncate-with-after-inset');
    expect(badHits).toContain('small-button-without-hit-area');
    expect(badHits).toContain('flex-wrap-zero-basis-title-beside-shrink-0');

    const goodFixture = `
      export function Good() {
        return (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-[1_1_12rem]">
              <h2>Title</h2>
            </div>
            <div className="shrink-0">
              <button
                type="button"
                className="relative h-9 rounded-full after:absolute after:-inset-y-2.5"
              >
                <span className="min-w-0 truncate">Safe label</span>
              </button>
              <button
                type="button"
                className="flex h-11 w-11 items-center sm:h-8 sm:w-8"
              >
                Responsive button
              </button>
            </div>
          </div>
        );
      }
    `;
    expect(scanSnippet(goodFixture)).toEqual([]);
  });

  it('blocks new static responsive violations across src/**/*.tsx outside the audited allowlist', () => {
    const actualViolations = scanAllTsxInSrc();

    const actualByKey = new Map<string, StaticViolation[]>();
    for (const v of actualViolations) {
      const key = `${v.rule}::${v.file}`;
      const list = actualByKey.get(key) ?? [];
      list.push(v);
      actualByKey.set(key, list);
    }

    const allowedByKey = new Map<string, { defectId: string; entry: AllowlistEntry }>();
    for (const [defectId, entries] of Object.entries(KNOWN_VIOLATIONS)) {
      for (const entry of entries) {
        const key = `${entry.rule}::${entry.file}`;
        expect(allowedByKey.has(key), `Duplicate allowlist key ${key}`).toBe(false);
        allowedByKey.set(key, { defectId, entry });
      }
    }

    const failures: string[] = [];

    // 1. Fail on any new or increased violations.
    for (const [key, list] of actualByKey) {
      const allowed = allowedByKey.get(key);
      const maxAllowed = allowed?.entry.count ?? 0;
      const first = list[0];
      if (list.length > maxAllowed && first) {
        const lines = list.map((v) => `L${v.line}`).join(', ');
        failures.push(
          `NEW ${first.rule} violation in ${first.file} (${list.length} found, ${maxAllowed} allowlisted; lines: ${lines})`,
        );
      }
    }

    // 2. Flag stale allowlist entries so they are removed once defects are fixed.
    for (const [key, { defectId, entry }] of allowedByKey) {
      const actualCount = actualByKey.get(key)?.length ?? 0;
      if (actualCount < entry.count) {
        failures.push(
          `STALE allowlist entry ${defectId} (${entry.rule}) in ${entry.file}: allowlisted ${entry.count}, found ${actualCount} — update or delete entry`,
        );
      }
    }

    expect(failures, failures.join('\n')).toEqual([]);
  });
});

describe('analytics responsive guardrails (LIT-131)', () => {
  it('catches zero-basis flex-1 beside non-shrink-0 siblings (QA-21) and small min-h chips (QA-22)', () => {
    const badFixture = `
      export function BadAnalytics() {
        return (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <span>Exercise</span>
              <select className="min-h-11 min-w-0 flex-1" />
            </label>
            <span className="rounded-full px-2.5 py-1">Best 100 kg</span>
            <button type="button" className="lp-analytics-chip min-h-9 px-2.5">
              Chip
            </button>
            <button type="button" className="flex h-8 w-8 items-center">
              +
            </button>
          </div>
        );
      }
    `;
    const badRules = scanAnalyticsSnippet(badFixture).map((v) => v.rule);
    expect(badRules).toContain('analytics-flex-wrap-zero-basis-beside-sibling');
    expect(badRules.filter((r) => r === 'analytics-small-mobile-button')).toHaveLength(2);

    const goodFixture = `
      export function GoodAnalytics() {
        return (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-w-0 flex-[1_1_14rem] items-center gap-2">
              <span>Exercise</span>
              <select className="min-h-11 min-w-0 flex-1" />
            </label>
            <span className="max-w-full shrink-0 rounded-full px-2.5 py-1">Best 100 kg</span>
            <button type="button" className="lp-analytics-chip min-h-11 px-3 sm:min-h-9 sm:px-2.5">
              Chip
            </button>
            <button type="button" className="flex h-11 w-11 items-center sm:h-8 sm:w-8">
              +
            </button>
          </div>
        );
      }
    `;
    expect(scanAnalyticsSnippet(goodFixture)).toEqual([]);
  });

  it('enforces zero flex-wrap zero-basis and mobile touch-target violations across src/features/analytics', () => {
    const violations = scanAllAnalyticsTsx();
    const formatted = violations.map((v) => `${v.rule} in ${v.file}:L${v.line} — ${v.detail}`);
    expect(formatted, formatted.join('\n')).toEqual([]);
  });

  it('lets section tabs scroll away while keeping horizon chips sticky at max-height: 700px (QA-23)', () => {
    const analyticsCss = readFileSync(
      path.resolve(ROOT, 'src/features/analytics/analytics.css'),
      'utf8',
    );
    const compactBlock = extractMediaBlock(analyticsCss, /@media\s*\(\s*max-height\s*:\s*700px\s*\)/i);
    expect(compactBlock.length).toBeGreaterThan(0);

    // Main region becomes the scroll container so tabs can scroll away while horizon stays sticky.
    expect(compactBlock).toMatch(/\.lp-analytics-main\s*\{[^}]*overflow-y\s*:\s*auto/i);
    expect(compactBlock).toMatch(/\.lp-analytics-nav-horizon\s*\{[^}]*position\s*:\s*sticky/i);
    expect(compactBlock).toMatch(/\.lp-analytics-scroll\s*\{[^}]*overflow-y\s*:\s*visible/i);

    // Section tabs must NOT be sticky or fixed inside the compact-height media block.
    const tabsRule = compactBlock.match(/\.lp-analytics-nav-tabs\s*\{([^}]*)\}/i)?.[1] ?? '';
    expect(tabsRule).not.toMatch(/position\s*:\s*(?:sticky|fixed)/i);
  });
});
