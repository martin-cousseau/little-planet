// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement, createRef } from 'react';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackModal } from '@/features/feedback/FeedbackModal';
import { MoodBoostToast } from '@/features/interactions/MoodBoostToast';
import { PartnerActionMenu } from '@/features/interactions/PartnerActionMenu';
import { EphemeralMoodPicker } from '@/features/mood/EphemeralMoodPicker';
import { Phase23Layer } from '@/features/Phase23Layer';
import { RewardsPopover } from '@/features/rewards/RewardsPopover';
import { mockProxy } from '@/features/shared/__tests__/server';
import { DrawerBody, GlassDrawer } from '@/features/shared/ui';
import type { WorldView } from '@/features/shared/worldView';
import { buildWalkGrid } from '@/engine/pathfinding';
import { loadSunlitHub } from '@/engine/sunlitHubLevel';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { GoalCard } from '@/features/tasks/GoalCard';
import { GoalsTasksDashboard } from '@/features/tasks/GoalsTasksDashboard';
import { QuickTasksSheet } from '@/features/tasks/QuickTasksSheet';
import { TaskRow } from '@/features/tasks/TaskRow';
import type { DailyTask, ProjectGoal } from '@/lib/supabase/client';
import { DEFAULT_OUTFIT, useWorldStore, type CoupleSession } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { EspressoHud } from '../EspressoHud';
import {
  KEYBOARD_INSET_CSS_VAR,
  KEYBOARD_OPEN_ATTR,
  readSafeAreaInsets,
  VisualViewportInsetSync,
} from '../useVisualViewportInset';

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
  /^(?:truncate|overflow-(?:hidden|clip|x-auto|x-scroll)|\[scrollbar-width:none\]|scrollbar-none|after:-inset.*|(?:sm:|md:)?(?:min-)?h-.*|flex-wrap|flex-1|shrink-0|min-w-.*)$/;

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

type TasksGuardrailRuleId =
  | 'clipped-after-inset'
  | 'hidden-scrollbar-horizontal-scroller';

interface TasksStaticViolation {
  rule: TasksGuardrailRuleId;
  file: string;
  line: number;
  detail: string;
}

function scanTasksSourceFile(
  sf: ts.SourceFile,
  relFile: string,
  consts: ReadonlyMap<string, string[]>,
): TasksStaticViolation[] {
  const violations: TasksStaticViolation[] = [];
  const lineOf = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = getOpeningElement(node);
      const tag = opening.tagName.getText(sf);
      const variants = getClassVariantsFromAttributes(opening.attributes, consts);
      const line = lineOf(opening);

      // QA-15 class: overflow-clipping classes on the same element as an enlarged after:-inset-* hit area.
      const clippedHit = variants.find((variant) => {
        const toks = variant.split(/\s+/).filter(Boolean);
        const clips = toks.some((t) =>
          t === 'truncate' || t === 'overflow-hidden' || t === 'overflow-clip',
        );
        return clips && toks.some((t) => /^after:-inset/.test(t));
      });
      if (clippedHit) {
        violations.push({
          rule: 'clipped-after-inset',
          file: relFile,
          line,
          detail: `<${tag}> combines overflow-clipping utility with after:-inset-*`,
        });
      }

      // QA-19 class: horizontal scroller with hidden scrollbar and no visible cue.
      const hiddenScrollerHit = variants.find((variant) => {
        const toks = variant.split(/\s+/).filter(Boolean);
        const horizontalScroll = toks.some((t) => t === 'overflow-x-auto' || t === 'overflow-x-scroll');
        const hidesScrollbar = toks.some(
          (t) => t === '[scrollbar-width:none]' || t === 'scrollbar-none',
        );
        return horizontalScroll && hidesScrollbar;
      });
      if (hiddenScrollerHit) {
        violations.push({
          rule: 'hidden-scrollbar-horizontal-scroller',
          file: relFile,
          line,
          detail: `<${tag}> hides the scrollbar on a horizontal overflow container`,
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function scanTasksSnippet(source: string): TasksStaticViolation[] {
  const sf = ts.createSourceFile(
    'tasks-fixture.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return scanTasksSourceFile(sf, 'tasks-fixture.tsx', collectFileConsts(sf));
}

function scanAllTsxInTasks(): TasksStaticViolation[] {
  const absFiles = walkTsxFiles(path.join(ROOT, 'src/features/tasks'));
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

  const violations: TasksStaticViolation[] = [];
  for (const { relFile, sf } of parsed) {
    const consts = resolveImportedConsts(sf, relFile, allFileConsts);
    violations.push(...scanTasksSourceFile(sf, relFile, consts));
  }
  return violations;
}

function parseTailwindSpacingPx(valueToken: string): number | null {
  const pxMatch = valueToken.match(/^\[([0-9.]+)px\]$/);
  if (pxMatch) return Number(pxMatch[1]);
  const remMatch = valueToken.match(/^\[([0-9.]+)rem\]$/);
  if (remMatch) return Number(remMatch[1]) * 16;
  if (/^\d+(?:\.\d+)?$/.test(valueToken)) {
    return Number(valueToken) * 4;
  }
  return null;
}

/**
 * Computes mobile (<sm) vertical tap-target height from unprefixed Tailwind
 * height (`h-*` / `min-h-*`) plus `after:-inset-y-*` / `after:-inset-*`.
 */
function parseMobileTapHeightPx(className: string): {
  baseHeightPx: number;
  afterInsetYPx: number;
  totalHeightPx: number;
} {
  let baseHeightPx = 0;
  let afterInsetYPx = 0;

  for (const token of className.split(/\s+/).filter(Boolean)) {
    const heightMatch = token.match(/^(?:min-)?h-(.+)$/);
    if (heightMatch?.[1]) {
      const px = parseTailwindSpacingPx(heightMatch[1]);
      if (px !== null) baseHeightPx = Math.max(baseHeightPx, px);
      continue;
    }
    const insetMatch = token.match(/^after:-inset(?:-y)?-(.+)$/);
    if (insetMatch?.[1]) {
      const px = parseTailwindSpacingPx(insetMatch[1]);
      if (px !== null) afterInsetYPx = Math.max(afterInsetYPx, px);
    }
  }

  return {
    baseHeightPx,
    afterInsetYPx,
    totalHeightPx: baseHeightPx + afterInsetYPx * 2,
  };
}

function parseMobileGapYPx(className: string): number {
  let gapYPx = 0;
  for (const token of className.split(/\s+/).filter(Boolean)) {
    const match = token.match(/^gap(?:-y)?-(.+)$/);
    if (match?.[1]) {
      const px = parseTailwindSpacingPx(match[1]);
      if (px !== null) gapYPx = px;
    }
  }
  return gapYPx;
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  useTasksStore.getState().reset();
});

afterEach(() => {
  useTasksStore.getState().reset();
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

describe('responsive Goals & Daily Tasks guardrails (LIT-134)', () => {
  const TODAY = '2026-06-15';
  const YESTERDAY = '2026-06-14';
  const OWNER = 'owner-guardrail';

  function makeGoal(overrides: Partial<ProjectGoal> = {}): ProjectGoal {
    return {
      id: 'goal-guardrail',
      space_id: 'space-guardrail',
      user_id: OWNER,
      title: 'Very long goal title that must fit cleanly inside narrow mobile trays without overflow',
      category: 'life',
      status: 'active',
      progress_pct: 25,
      target_date: null,
      shared_with_partner: true,
      emoji: '🎯',
      color_token: 'sage',
      completed_at: null,
      completed_by: null,
      created_at: '2026-06-10T08:00:00.000Z',
      updated_at: '2026-06-15T08:00:00.000Z',
      ...overrides,
    };
  }

  function makeTask(overrides: Partial<DailyTask> = {}): DailyTask {
    return {
      id: 'task-guardrail',
      space_id: 'space-guardrail',
      user_id: OWNER,
      goal_id: 'goal-guardrail',
      title: 'A'.repeat(160),
      emoji: '🌱',
      color_token: 'sage',
      scheduled_date: YESTERDAY,
      is_completed: false,
      completed_at: null,
      completed_by: null,
      shared_with_partner: true,
      sort_order: 0,
      created_at: '2026-06-14T08:00:00.000Z',
      updated_at: '2026-06-14T08:00:00.000Z',
      ...overrides,
    };
  }

  it('catches clipped enlarged hit areas and hidden-scrollbar horizontal scrollers in tasks TSX', () => {
    const badTasksFixture = `
      export function BadTasks() {
        return (
          <div className="flex overflow-x-auto [scrollbar-width:none]">
            <button type="button" className="relative overflow-hidden after:absolute after:-inset-y-2">
              Clipped by overflow-hidden
            </button>
          </div>
        );
      }
    `;
    const badRules = scanTasksSnippet(badTasksFixture).map((v) => v.rule);
    expect(badRules).toContain('clipped-after-inset');
    expect(badRules).toContain('hidden-scrollbar-horizontal-scroller');

    const goodTasksFixture = `
      export function GoodTasks() {
        return (
          <div className="flex max-h-40 flex-wrap overflow-y-auto">
            <button type="button" className="relative min-h-7 after:absolute after:-inset-y-2">
              <span className="min-w-0 truncate">Safe label</span>
            </button>
          </div>
        );
      }
    `;
    expect(scanTasksSnippet(goodTasksFixture)).toEqual([]);

    const actual = scanAllTsxInTasks();
    expect(
      actual,
      actual.map((v) => `${v.rule} in ${v.file}:L${v.line} — ${v.detail}`).join('\n'),
    ).toEqual([]);
  });

  it('enforces >=44px unclipped tap targets and non-overlapping wrapped hit areas in TaskRow (QA-15, QA-18)', async () => {
    const goal = makeGoal();
    const task = makeTask();

    const view = await mount(
      createElement(
        'ul',
        null,
        createElement(TaskRow, {
          task,
          localToday: TODAY,
          ownerId: OWNER,
          partnerNickname: 'Partner',
          parentGoal: goal,
          variant: 'today',
          onToggle: vi.fn(),
          onGoalClick: vi.fn(),
          onDismissCarryover: vi.fn(),
          onDelete: vi.fn(),
        }),
      ),
    );

    try {
      const goalBtn = byLabel(`View goal ${goal.title}`);
      expect(goalBtn).not.toBeNull();
      const goalClasses = goalBtn!.className.split(/\s+/);
      expect(goalClasses).not.toContain('truncate');
      expect(goalClasses).not.toContain('overflow-hidden');

      const goalTitleSpan = [...goalBtn!.querySelectorAll('span')].find(
        (el) => el.textContent === goal.title,
      );
      expect(goalTitleSpan).toBeDefined();
      expect(goalTitleSpan!.className.split(/\s+/)).toContain('min-w-0');
      expect(goalTitleSpan!.className.split(/\s+/)).toContain('truncate');

      const goalMetrics = parseMobileTapHeightPx(goalBtn!.className);
      expect(goalMetrics.totalHeightPx).toBeGreaterThanOrEqual(44);

      const carryoverBtn = document.querySelector<HTMLButtonElement>(
        `[data-testid="dismiss-carryover-${task.id}"]`,
      );
      expect(carryoverBtn).not.toBeNull();
      expect(carryoverBtn!.className.split(/\s+/)).not.toContain('truncate');
      expect(carryoverBtn!.className.split(/\s+/)).not.toContain('overflow-hidden');

      const carryoverMetrics = parseMobileTapHeightPx(carryoverBtn!.className);
      expect(carryoverMetrics.totalHeightPx).toBeGreaterThanOrEqual(44);

      // Meta row row-gap must clear both wrapped hit areas without overlap.
      const metaRow = document.querySelector<HTMLElement>(`[data-testid="task-meta-row-${task.id}"]`);
      expect(metaRow).not.toBeNull();
      expect(metaRow!.className.split(/\s+/)).toContain('flex-wrap');
      const mobileGapYPx = parseMobileGapYPx(metaRow!.className);
      expect(mobileGapYPx).toBeGreaterThanOrEqual(
        goalMetrics.afterInsetYPx + carryoverMetrics.afterInsetYPx,
      );
    } finally {
      await view.unmount();
    }
  });

  it('keeps full 160-character task titles readable and breakable in QuickTasksSheet and TaskRow (QA-16)', async () => {
    const unbrokenTitle = 'X'.repeat(160);
    const task = makeTask({ id: 'task-long', title: unbrokenTitle, scheduled_date: TODAY });

    useTasksStore.setState({
      ownerId: OWNER,
      tasksById: { [task.id]: task },
      goalsById: { 'goal-guardrail': makeGoal() },
    });

    const sheetView = await mount(createElement(QuickTasksSheet, { localToday: TODAY }));
    try {
      const titleEl = document.querySelector<HTMLElement>('[data-testid="quick-task-title-task-long"]');
      expect(titleEl).not.toBeNull();
      expect(titleEl!.textContent).toBe(unbrokenTitle);
      const tokens = titleEl!.className.split(/\s+/);
      expect(tokens).not.toContain('truncate');
      expect(tokens.some((t) => /^line-clamp-/.test(t))).toBe(false);
      expect(tokens).toContain('break-words');
      expect(tokens.some((t) => t === '[overflow-wrap:anywhere]' || t === 'wrap-anywhere')).toBe(true);
    } finally {
      await sheetView.unmount();
    }
  });

  it('keeps GoalCard inline add-task placeholder concise, links shortcut hint via aria-describedby, and avoids mobile button cramping (QA-17, QA-18)', async () => {
    const goal = makeGoal();
    const pinnedTask = makeTask({ id: 'task-goal-pinned', scheduled_date: TODAY });

    const view = await mount(
      createElement(
        'ul',
        null,
        createElement(GoalCard, {
          goal,
          linkedTasks: [pinnedTask],
          attachableTasks: [],
          ownerId: OWNER,
          partnerNickname: 'Partner',
          localToday: TODAY,
          activeCoinFloat: null,
          onEdit: vi.fn(),
          onDelete: vi.fn(),
          onToggleTask: vi.fn(),
          onAddTask: vi.fn(async () => true),
          onAttachTask: vi.fn(async () => {}),
          onDetachTask: vi.fn(async () => {}),
          onTogglePinToday: vi.fn(async () => {}),
          onManualProgress: vi.fn(async () => {}),
        }),
      ),
    );

    try {
      // QA-18: Goal task row collapses mobile trailing actions to a single 44px overflow trigger while keeping pinned status visible.
      const mobileMenuBtn = document.querySelector<HTMLButtonElement>(
        `[data-testid="task-actions-menu-btn-${pinnedTask.id}"]`,
      );
      const desktopPinBtn = document.querySelector<HTMLButtonElement>(
        `[data-testid="pin-today-${pinnedTask.id}"]`,
      );
      const desktopDetachBtn = document.querySelector<HTMLButtonElement>(
        `[data-testid="detach-task-${pinnedTask.id}"]`,
      );
      const mobilePinnedBadge = document.querySelector<HTMLElement>(
        `[data-testid="task-pinned-badge-${pinnedTask.id}"]`,
      );

      expect(mobileMenuBtn).not.toBeNull();
      expect(mobileMenuBtn!.className.split(/\s+/)).toContain('sm:hidden');
      expect(parseMobileTapHeightPx(mobileMenuBtn!.className).totalHeightPx).toBeGreaterThanOrEqual(44);
      expect(desktopPinBtn!.className.split(/\s+/)).toContain('hidden');
      expect(desktopPinBtn!.className.split(/\s+/)).toContain('sm:flex');
      expect(desktopDetachBtn!.className.split(/\s+/)).toContain('hidden');
      expect(desktopDetachBtn!.className.split(/\s+/)).toContain('sm:flex');
      expect(mobilePinnedBadge).not.toBeNull();
      expect(mobilePinnedBadge!.className.split(/\s+/)).toContain('sm:hidden');

      // QA-17: Inline add-task form uses short placeholder + accessible desktop-only shortcut hint + >=44px controls.
      await click(document.querySelector(`[data-testid="goal-add-task-btn-${goal.id}"]`));
      const input = byLabel(`Add task to ${goal.title}`) as HTMLInputElement | null;
      expect(input).not.toBeNull();
      expect(input!.placeholder).toBe('Add a step…');
      expect(input!.placeholder.length).toBeLessThanOrEqual(24);
      expect(input!.placeholder).not.toContain('Shift+Enter');

      const describedBy = input!.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      const hint = document.getElementById(describedBy!);
      expect(hint).not.toBeNull();
      expect(hint!.textContent).toContain('Shift+Enter');
      const hintTokens = hint!.className.split(/\s+/);
      expect(hintTokens).toContain('hidden');
      expect(hintTokens).toContain('sm:block');
      expect(
        hintTokens.some((t) => t === 'pointer-coarse:hidden' || t.includes('pointer:coarse')),
      ).toBe(true);

      const form = document.querySelector(`[data-testid="goal-add-task-form-${goal.id}"]`)!;
      for (const btn of form.querySelectorAll('button')) {
        expect(parseMobileTapHeightPx(btn.className).totalHeightPx).toBeGreaterThanOrEqual(44);
      }
    } finally {
      await view.unmount();
    }
  });

  it('uses flex-wrap bounded trays without hidden scrollbars in QuickTasksSheet and GoalsTasksDashboard (QA-19)', async () => {
    const longGoal = makeGoal({
      id: 'goal-long',
      title: 'Long goal title '.repeat(7).trim(),
    });
    useTasksStore.setState({
      ownerId: OWNER,
      goalsById: { [longGoal.id]: longGoal },
      tasksById: {},
    });

    const surfaces = [
      {
        name: 'QuickTasksSheet',
        element: createElement(QuickTasksSheet, { localToday: TODAY }),
        goalPill: 'quick-add-goal-pill',
        emojiPill: 'quick-add-emoji-pill',
        goalTray: 'quick-add-goal-tray',
        emojiTray: 'quick-add-emoji-tray',
      },
      {
        name: 'GoalsTasksDashboard',
        element: createElement(GoalsTasksDashboard, { localToday: TODAY }),
        goalPill: 'dashboard-quick-goal-pill',
        emojiPill: 'dashboard-quick-emoji-pill',
        goalTray: 'dashboard-quick-goal-tray',
        emojiTray: 'dashboard-quick-emoji-tray',
      },
    ];

    for (const surface of surfaces) {
      const view = await mount(surface.element);
      try {
        await click(document.querySelector(`[data-testid="${surface.goalPill}"]`));
        const goalTray = document.querySelector<HTMLElement>(`[data-testid="${surface.goalTray}"]`);
        expect(goalTray, `${surface.name}: goal tray`).not.toBeNull();
        const goalTrayTokens = goalTray!.className.split(/\s+/);
        expect(goalTrayTokens).toContain('flex-wrap');
        expect(goalTrayTokens).toContain('overflow-y-auto');
        expect(goalTrayTokens.some((t) => /^max-h-/.test(t))).toBe(true);
        expect(goalTrayTokens).not.toContain('overflow-x-auto');
        expect(goalTrayTokens).not.toContain('[scrollbar-width:none]');

        const goalChip = goalTray!.querySelector<HTMLButtonElement>('button');
        expect(goalChip).not.toBeNull();
        expect(goalChip!.className.split(/\s+/)).toContain('max-w-full');
        const chipTitleSpan = [...goalChip!.querySelectorAll('span')].find(
          (el) => el.textContent === longGoal.title,
        );
        expect(chipTitleSpan).toBeDefined();
        expect(chipTitleSpan!.className.split(/\s+/)).toContain('min-w-0');
        expect(chipTitleSpan!.className.split(/\s+/)).toContain('truncate');

        await click(document.querySelector(`[data-testid="${surface.emojiPill}"]`));
        const emojiTray = document.querySelector<HTMLElement>(`[data-testid="${surface.emojiTray}"]`);
        expect(emojiTray, `${surface.name}: emoji tray`).not.toBeNull();
        const emojiTrayTokens = emojiTray!.className.split(/\s+/);
        expect(emojiTrayTokens).toContain('flex-wrap');
        expect(emojiTrayTokens).not.toContain('overflow-x-auto');
        expect(emojiTrayTokens).not.toContain('[scrollbar-width:none]');
      } finally {
        await view.unmount();
      }
    }
  });
});

type FakeVisualViewport = EventTarget & { height: number; offsetTop: number; scale: number };

function installFakeVisualViewport(height: number, layoutHeight = 844): FakeVisualViewport {
  const vv = new EventTarget() as FakeVisualViewport;
  vv.height = height;
  vv.offsetTop = 0;
  vv.scale = 1;
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: layoutHeight, configurable: true });
  return vv;
}

describe('HUD overlays, shared keyboard inset, and tap-target guardrails (LIT-132 / LIT-133)', () => {
  afterEach(() => {
    document.documentElement.style.removeProperty(KEYBOARD_INSET_CSS_VAR);
    document.documentElement.style.removeProperty('--safe-top');
    document.documentElement.removeAttribute(KEYBOARD_OPEN_ATTR);
    vi.unstubAllGlobals();
  });

  it('positions floating overlays clear of the Daily Tasks button with a short-landscape fallback while keeping RewardsPopover anchored to the coin pill (QA-10)', async () => {
    const css = readFileSync(path.resolve(ROOT, 'app/globals.css'), 'utf8');
    expect(css).toContain('--vv-inset-bottom: 0px;');
    expect(css).toContain('--lp-hud-overlay-top: calc(var(--safe-top) + 64px);');
    expect(css).toContain('--lp-hud-floating-top: calc(var(--safe-top) + 110px);');
    expect(css).toMatch(
      /@media \(max-height: 520px\)\s*\{\s*:root\s*\{\s*--lp-hud-floating-top:\s*var\(--lp-hud-overlay-top\);\s*\}\s*\}/,
    );
    expect(css).toMatch(/\.lp-reward-toast-wrap\s*\{[^}]*top:\s*var\(--lp-hud-floating-top\);/);

    // MoodBoostToast shares the lower floating lane beneath Daily Tasks.
    const moodView = await mount(
      createElement(MoodBoostToast, {
        toast: { id: 'toast-1', title: 'Mood boosted', subtitle: 'Happy +1', createdAt: BASE_NOW },
        onDismiss: vi.fn(),
      }),
    );
    try {
      const toastEl = document.querySelector<HTMLElement>('[data-testid="mood-boost-toast"]');
      expect(toastEl).not.toBeNull();
      expect(toastEl!.style.top).toBe('var(--lp-hud-floating-top)');
    } finally {
      await moodView.unmount();
    }

    // RewardsPopover stays anchored directly beneath CoinHudPill (modal backdrop dropdown).
    const triggerRef = createRef<HTMLButtonElement | null>();
    const rewardsView = await mount(
      createElement(RewardsPopover, {
        id: 'rewards-test',
        triggerRef,
        onClose: vi.fn(),
        onOpenCheckIn: vi.fn(),
      }),
    );
    try {
      const popover = document.querySelector<HTMLElement>('[data-testid="rewards-popover"]');
      expect(popover).not.toBeNull();
      expect(popover!.style.top).toBe('var(--lp-hud-overlay-top)');
    } finally {
      await rewardsView.unmount();
    }
  });

  it('keeps bottom status notices clear of the right-hand HUD button stack (QA-13)', () => {
    const stageSource = readFileSync(path.resolve(ROOT, 'src/components/WorldStage.tsx'), 'utf8');
    const pinUiSource = readFileSync(
      path.resolve(ROOT, 'src/features/pins/PinPlacementUi.tsx'),
      'utf8',
    );
    expect(stageSource).not.toContain('max-w-[calc(100vw-28px)]');
    expect(stageSource).toContain('max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-90px)]');
    expect(pinUiSource).not.toContain('max-w-[calc(100vw-28px)]');
    expect(pinUiSource).toContain('max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-152px)]');
  });

  it('mounts VisualViewportInsetSync at root layout and publishes --vv-inset-bottom & data-keyboard-open cleanly (QA-25)', async () => {
    const layoutSource = readFileSync(path.resolve(ROOT, 'app/layout.tsx'), 'utf8');
    expect(layoutSource).toContain('VisualViewportInsetSync');

    const vv = installFakeVisualViewport(844, 844);
    const syncView = await mount(createElement(VisualViewportInsetSync));
    try {
      expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe('0px');
      expect(document.documentElement.hasAttribute(KEYBOARD_OPEN_ATTR)).toBe(false);

      // Soft keyboard opens (336px covered).
      vv.height = 508;
      await act(async () => {
        vv.dispatchEvent(new Event('resize'));
      });
      expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe('336px');
      expect(document.documentElement.getAttribute(KEYBOARD_OPEN_ATTR)).toBe('true');

      // Soft keyboard closes.
      vv.height = 844;
      await act(async () => {
        vv.dispatchEvent(new Event('resize'));
      });
      expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe('0px');
      expect(document.documentElement.hasAttribute(KEYBOARD_OPEN_ATTR)).toBe(false);
    } finally {
      await syncView.unmount();
    }

    // Last subscriber unmounting cleans up inline root styles.
    expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe('');
    expect(document.documentElement.hasAttribute(KEYBOARD_OPEN_ATTR)).toBe(false);
  });

  it('reads resolved safe-area insets from root CSS custom properties via readSafeAreaInsets', () => {
    document.documentElement.style.setProperty('--safe-top', '59px');
    expect(readSafeAreaInsets().top).toBe(59);
  });

  it('makes GlassDrawer and FeedbackModal iOS keyboard-aware using --vv-inset-bottom without double-counting (QA-25, QA-26)', async () => {
    const vv = installFakeVisualViewport(844, 844);

    // 1. GlassDrawer (side default, side wide, bottom) consumes --vv-inset-bottom and tracks keyboard state.
    for (const cfg of [
      { placement: 'side' as const, width: 'default' as const },
      { placement: 'side' as const, width: 'wide' as const },
      { placement: 'bottom' as const, width: undefined },
    ]) {
      const drawerProps = {
        title: 'Test drawer',
        placement: cfg.placement,
        width: cfg.width,
        onClose: vi.fn(),
      } as unknown as Parameters<typeof GlassDrawer>[0];
      const drawerView = await mount(
        createElement(
          GlassDrawer,
          drawerProps,
          createElement(DrawerBody, null, createElement('p', null, 'Drawer body')),
        ),
      );
      try {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(dialog.className).toContain('bottom-[var(--vv-inset-bottom,0px)]');
        expect(dialog.className).toContain(
          'max-h-[calc(100dvh-var(--safe-top)-var(--vv-inset-bottom,0px)-16px)]',
        );
        expect(dialog.hasAttribute('data-keyboard-inset')).toBe(false);

        vv.height = 508;
        await act(async () => {
          vv.dispatchEvent(new Event('resize'));
        });
        expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe(
          '336px',
        );
        expect(dialog.getAttribute('data-keyboard-inset')).toBe('336');

        vv.height = 844;
        await act(async () => {
          vv.dispatchEvent(new Event('resize'));
        });
        expect(dialog.hasAttribute('data-keyboard-inset')).toBe(false);
      } finally {
        await drawerView.unmount();
      }
    }

    // 2. FeedbackModal applies --vv-inset-bottom to bottom padding & maxHeight and enforces >=44px mobile controls.
    const feedbackView = await mount(
      createElement(FeedbackModal, {
        open: true,
        onClose: vi.fn(),
        onSubmitFeedback: async () => ({
          ok: true as const,
          identifier: 'LIT-999',
          url: 'https://linear.app/little-planet/issue/LIT-999',
        }),
      }),
    );
    try {
      const root = document.querySelector<HTMLElement>('[role="presentation"]')!;
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(root.style.paddingBottom).toContain('var(--vv-inset-bottom, 0px)');
      expect(dialog.style.maxHeight).toContain('var(--vv-inset-bottom, 0px)');

      vv.height = 524;
      await act(async () => {
        vv.dispatchEvent(new Event('resize'));
      });
      expect(root.getAttribute('data-keyboard-inset')).toBe('320');
      expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_CSS_VAR)).toBe('320px');

      // QA-26: Close button uses shared ICON_BUTTON (36px + after:-inset-1 = 44px);
      // category radios, Cancel, and Submit all use min-h-11 on phones.
      const closeBtn = byLabel('Close feedback dialog')!;
      expect(closeBtn.className).toContain('after:-inset-1');
      expect(closeBtn.className).toContain('h-9');

      const radios = [...dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(radios).toHaveLength(3);
      for (const radio of radios) {
        expect(radio.className).toContain('min-h-11');
      }

      const cancelBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Cancel',
      )!;
      const submitBtn = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      expect(cancelBtn.className).toContain('min-h-11');
      expect(submitBtn.className).toContain('min-h-11');

      // Submit valid feedback and verify success-view Linear link, Send another, Done are also >=44px.
      const titleInput = dialog.querySelector<HTMLInputElement>('input[type="text"]')!;
      const detailsInput = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          titleInput,
          'Valid title here',
        );
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          detailsInput,
          'Detailed description of the feedback item.',
        );
        detailsInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(submitBtn);

      const linearLink = dialog.querySelector<HTMLAnchorElement>('a[href*="LIT-999"]')!;
      expect(linearLink).not.toBeNull();
      expect(linearLink.className).toContain('min-h-11');
      const sendAnotherBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Send another',
      )!;
      const doneBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Done',
      )!;
      expect(sendAnotherBtn.className).toContain('min-h-11');
      expect(doneBtn.className).toContain('min-h-11');
    } finally {
      await feedbackView.unmount();
    }
  });

  it('enforces >=44px mobile touch targets across HUD, dock, partner menu, inspector mood, mood picker, and rewards retry (QA-14)', async () => {
    // 1. EspressoHud chat bar buttons & emotes
    const hudView = await mount(createElement(EspressoHud));
    try {
      await click(byLabel('Open chat'));
      for (const label of ['Close chat', 'Send an emote', 'Send']) {
        const btn = byLabel(label)!;
        expect(btn.className, label).toContain('h-10');
        expect(btn.className, label).toContain('after:-inset-[2px]');
      }
      await click(byLabel('Send an emote'));
      const emotes = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
      expect(emotes.length).toBeGreaterThan(0);
      for (const emote of emotes) {
        expect(emote.className).toContain('h-11');
        expect(emote.className).toContain('w-11');
      }
    } finally {
      await hudView.unmount();
    }

    // 2. Phase23Layer world tools dock buttons & StationPill
    const { stations } = loadSunlitHub();
    const firstStation = stations[0]!;
    useWorldStore.getState().setLocalPosition({
      x: firstStation.x,
      y: firstStation.y,
      z: firstStation.z,
    });
    const grid = buildWalkGrid(24, 24, Array.from({ length: 24 }, () => Array(24).fill(0)));
    const phaseView = await mount(
      createElement(Phase23Layer, { rendererRef: createRef<WorldView | null>(), grid, stations }),
    );
    try {
      const dockButtons = [
        ...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="World tools"] button'),
      ];
      expect(dockButtons).toHaveLength(4);
      for (const btn of dockButtons) {
        expect(btn.className).toContain('h-11');
        expect(btn.className).toContain('w-11');
      }
      const stationBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.className.includes('-translate-x-1/2'),
      )!;
      expect(stationBtn).not.toBeUndefined();
      expect(stationBtn.className).toContain('h-11');
    } finally {
      await phaseView.unmount();
    }

    // 3. PartnerActionMenu Kiss & Profile buttons
    const menuView = await mount(
      createElement(PartnerActionMenu, {
        partnerName: 'Star',
        anchor: { x: 200, y: 300 },
        onKiss: vi.fn(),
        onOpenProfile: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    try {
      for (const label of ['Kiss Star', 'View Star profile']) {
        expect(byLabel(label)!.className, label).toContain('min-h-11');
      }
    } finally {
      await menuView.unmount();
    }

    // 4. CharacterInspectorCard mood Change & Clear buttons
    const selfVm = {
      ...buildCharacterInspectorViewModel({
        target: 'self',
        displayName: 'Me',
        outfit: { ...DEFAULT_OUTFIT },
        viewerUserId: ME_ID,
        partnerUserId: PARTNER_ID,
        today: '2026-12-28',
        data: { checkins: [], goals: [], gymSessions: [] },
      }),
      ephemeralMood: {
        emoji: '☕',
        source: 'manual' as const,
        kissStreak: 0,
        streakExpiresAtMs: null,
        petCount: 0,
      },
    };
    const inspectorView = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: selfVm,
        onClose: vi.fn(),
        onChangeMood: vi.fn(),
        onClearMood: vi.fn(),
      }),
    );
    try {
      const moodRow = document.querySelector('[data-testid="inspector-ephemeral-mood"]')!;
      for (const btn of moodRow.querySelectorAll<HTMLButtonElement>('button')) {
        expect(btn.className).toContain('min-h-11');
      }
    } finally {
      await inspectorView.unmount();
    }

    // 5. EphemeralMoodPicker Clear button
    const pickerView = await mount(createElement(EphemeralMoodPicker, { onClose: vi.fn() }));
    try {
      const clearBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Clear',
      )!;
      expect(clearBtn.className).toContain('min-h-11');
    } finally {
      await pickerView.unmount();
    }

    // 6. RewardsPopover Retry buttons (balance unavailable + daily check-in status unavailable)
    mockProxy(() => {
      throw 503;
    });
    usePlanetRewardsStore.getState().setScope({ spaceId: SPACE_ID, userId: ME_ID });
    const rewardsView = await mount(
      createElement(RewardsPopover, {
        id: 'rewards-retry-test',
        triggerRef: createRef<HTMLButtonElement | null>(),
        onClose: vi.fn(),
        onOpenCheckIn: vi.fn(),
      }),
    );
    try {
      const retryButtons = [...document.querySelectorAll<HTMLButtonElement>('button')].filter(
        (b) => b.textContent?.trim() === 'Retry',
      );
      expect(retryButtons).toHaveLength(2);
      for (const btn of retryButtons) {
        expect(btn.className).toContain('min-h-11');
      }
    } finally {
      await rewardsView.unmount();
    }
  });
});
