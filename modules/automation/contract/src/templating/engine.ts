import { Drop, type Liquid, type Template, toValue } from "liquidjs";

import { createSandboxedLiquid } from "./sandboxed-liquid.ts";

/**
 * Per-template wall-clock budget. A render that exceeds it is abandoned and the caller falls
 * back to the framework default.
 * synchronous CPU-bound loop mid-iteration (see ADR-036).
 */
export const RENDER_TIMEOUT_MS = 500;

/**
 * Object-creation budget for a single render (LiquidJS `memoryLimit`, counted in units of new
 * objects/array-concats/strftime allocations, not bytes). Bounds a template that tries to
 * balloon memory (e.g. nested loops building huge arrays) regardless of the wall-clock budget.
 */
export const RENDER_MEMORY_LIMIT = 1_000_000;

type PathSegment = string | number;

let engine: Liquid | undefined;

/**
 * Shared Liquid engine for customer-authored notification templates. - `createSandboxedLiquid`
 * refuses file inclusion, so `{% render %}` cannot read a file under the process working
 * directory.
 */
function filterText(input: unknown): string {
  const value: unknown = toValue(input);
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function getLiquidEngine(): Liquid {
  if (!engine) {
    engine = createSandboxedLiquid({
      strictFilters: true,
      strictVariables: false,
      // Hide prototype chains from customer-authored templates so accesses like
      // `{{ name.constructor }}` resolve to empty rather than leaking internals.
      // Set explicitly rather than relying on LiquidJS's default, which could
      // change on a minor bump.
      ownPropertyOnly: true,
      // DoS guards: `renderLimit` bounds wall-clock time *inside* a synchronous render
      // (interrupting a CPU-bound loop the Promise.race backstop can't), and `memoryLimit` caps
      // object creation. Both are interruption-capable in liquidjs >=10.6, so a hostile
      // template no longer pins the worker.
      renderLimit: RENDER_TIMEOUT_MS,
      memoryLimit: RENDER_MEMORY_LIMIT,
    });
    // Slack mrkdwn escaping for user-controlled content (trace input/output, evaluation
    // labels). Mirrors `escapeMrkdwn` in the legacy Slack webhook host delivery adapter: Slack
    // treats only `&`, `<`, `>` as control characters in message text, so escaping them stops
    // user-authored content from forging mrkdwn links (`<https://evil|click>`) or broadcasts
    // (`<!channel>`).
    engine.registerFilter("mrkdwn_escape", (value: unknown): string =>
      filterText(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    );
    // The email body is Markdown, so text from a trace would become links, headings or lists.
    engine.registerFilter("markdown_escape", (value: unknown): string =>
      markdownLiteralOf(filterText(value)),
    );
  }
  return engine;
}

/** Text Markdown shows as written: every mark as its character reference, every line kept. */
function markdownLiteralOf(text: string): string {
  return text
    .trim()
    .replace(/[!-/:-@[-`{-~]/g, (mark) => `&#${mark.charCodeAt(0)};`)
    .replace(/[^\S\n]*\r?\n[^\S\n]*/g, "<br>");
}

/**
 * Process-local cache of parsed templates keyed by source string. `parseAndRender` doesn't go
 * through LiquidJS's internal file-path cache, so without this layer every digest re-parses the
 * same source — wasted CPU under any load.
 */
const PARSED_TEMPLATE_CACHE_LIMIT = 256;
const PARSED_TEMPLATE_CACHE = new Map<string, Template[]>();

function getParsedTemplate(source: string): Template[] {
  const cached = PARSED_TEMPLATE_CACHE.get(source);
  if (cached) {
    // Refresh LRU position — delete + set moves the entry to the end.
    PARSED_TEMPLATE_CACHE.delete(source);
    PARSED_TEMPLATE_CACHE.set(source, cached);
    return cached;
  }
  const parsed = getLiquidEngine().parse(source);
  if (PARSED_TEMPLATE_CACHE.size >= PARSED_TEMPLATE_CACHE_LIMIT) {
    const oldest = PARSED_TEMPLATE_CACHE.keys().next().value;
    if (oldest !== undefined) PARSED_TEMPLATE_CACHE.delete(oldest);
  }
  PARSED_TEMPLATE_CACHE.set(source, parsed);
  return parsed;
}

/**
 * Process-local cache of the referenced-variable segment paths for a template source.
 */
const REFERENCED_SEGMENTS_CACHE = new Map<string, PathSegment[][]>();

function getReferencedSegments(source: string): PathSegment[][] {
  const cached = REFERENCED_SEGMENTS_CACHE.get(source);
  if (cached) {
    REFERENCED_SEGMENTS_CACHE.delete(source);
    REFERENCED_SEGMENTS_CACHE.set(source, cached);
    return cached;
  }
  // `globalVariableSegmentsSync` returns each referenced variable as an array of property
  // segments (e.g. `project.nmae` → `["project", "nmae"]`), excluding locals (for-loop vars,
  // `{% assign %}`, `{% capture %}`).
  const referenced = getLiquidEngine().globalVariableSegmentsSync(source);
  const normalized: PathSegment[][] = [];
  for (const raw of referenced) {
    const segments: PathSegment[] = [];
    let exotic = false;
    for (const segment of raw) {
      if (typeof segment === "string" || typeof segment === "number") {
        segments.push(segment);
      } else {
        exotic = true;
        break;
      }
    }
    if (exotic || segments.length === 0) continue;
    normalized.push(segments);
  }
  if (REFERENCED_SEGMENTS_CACHE.size >= PARSED_TEMPLATE_CACHE_LIMIT) {
    const oldest = REFERENCED_SEGMENTS_CACHE.keys().next().value;
    if (oldest !== undefined) REFERENCED_SEGMENTS_CACHE.delete(oldest);
  }
  REFERENCED_SEGMENTS_CACHE.set(source, normalized);
  return normalized;
}

export interface LiquidRenderResult {
  output: string;
  /**
   * External variable names the template referenced but the context did not
   * provide. Surfaced to operators so authors learn about typos without the
   * dispatch failing. Loop/assign locals are excluded (scope-aware analysis).
   */
  missingVariables: string[];
}

export class RenderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Liquid render exceeded ${timeoutMs}ms budget`);
    this.name = "RenderTimeoutError";
  }
}

function hasSegment(current: unknown, segment: PathSegment): current is object {
  if (typeof segment === "number") {
    return Array.isArray(current) && !(segment < 0 || segment >= current.length);
  }
  return typeof current === "object" && current !== null && Object.hasOwn(current, segment);
}

function hasNestedPath(context: object, segments: PathSegment[]): boolean {
  let current: unknown = context;
  for (const segment of segments) {
    // A drop answers every name itself, so none below it is a typo.
    if (current instanceof Drop) return true;
    if (!hasSegment(current, segment)) return false;
    current = Object.getOwnPropertyDescriptor(current, segment)?.value;
  }
  return true;
}

function detectMissingVariables({
  template,
  context,
}: {
  template: string;
  context: object;
}): string[] {
  try {
    // The referenced segment paths are cached per source string (see
    // `getReferencedSegments`), so the full re-parse only happens on a cache
    // miss. Using full segment paths catches property-level typos that the
    // top-level-only form misses — e.g. `{{ project.nmae }}` correctly reports
    // `project.nmae` instead of silently accepting it because `project` exists.
    const referenced = getReferencedSegments(template);
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const segments of referenced) {
      const path = segments.join(".");
      if (seen.has(path)) continue;
      seen.add(path);
      if (!hasNestedPath(context, segments)) missing.push(path);
    }
    return missing;
  } catch {
    // Analysis is diagnostic-only; never let it break the render path.
    return [];
  }
}

/**
 * Renders a Liquid template against a context, bounded by a wall-clock timeout.
 * Throws on syntax errors, unknown filters, or timeout — callers catch and fall
 * back to the framework default.
 */
export async function renderLiquid({
  template,
  context,
  timeoutMs = RENDER_TIMEOUT_MS,
}: {
  template: string;
  context: object;
  timeoutMs?: number;
}): Promise<LiquidRenderResult> {
  const missingVariables = detectMissingVariables({ template, context });

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RenderTimeoutError(timeoutMs)), timeoutMs);
  });

  try {
    // Use the process-local parsed-template cache so repeated digest renders
    // of the same source string skip the parse pass entirely. `parseAndRender`
    // would otherwise re-parse on every call.
    const parsed = getParsedTemplate(template);
    // Pass the caller's budget as the per-render `renderLimit` so the
    // interruption-capable engine guard matches `timeoutMs` (the engine-level
    // default only covers callers that don't override the budget). The
    // Promise.race deadline remains the async backstop.
    const output = await Promise.race([
      getLiquidEngine().render(parsed, context, {
        renderLimit: timeoutMs,
        memoryLimit: RENDER_MEMORY_LIMIT,
      }),
      deadline,
    ]);
    return { output, missingVariables };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
