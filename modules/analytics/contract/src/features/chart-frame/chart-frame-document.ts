/**
 * The sandboxed frame's document: the import map first, then CDN UMD tags, the
 * shim, the author runtime. No author code, and only strings, so the process
 * that serves it calls it too.
 * @see specs/analytics/custom-chart-sandbox-imports.feature
 */

import { buildChartsLibScript } from "../../chart-frame-charts-lib-source.ts";
import { buildAuthorRuntimeScript } from "./chart-frame-author-runtime.ts";
import { buildChartFrameImportMap } from "./chart-frame-import-map.ts";
import { buildShimScript } from "./chart-frame-shim-source.ts";

/**
 * Pinned exactly, so UNPKG never resolves a newer release under a saved widget.
 * React 19 dropped the UMD build, so the sandbox stays on 18 and Recharts 2.
 * A new pin means re-recording the export names in chart-frame-import-map.ts.
 */
const CDN_SCRIPTS_BEFORE_CHARTS_LIB = [
  "https://unpkg.com/react@18.3.1/umd/react.production.min.js",
  "https://unpkg.com/prop-types@15.8.1/prop-types.min.js",
  "https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js",
  "https://unpkg.com/recharts@2.15.4/umd/Recharts.js",
];
const CDN_SCRIPTS_AFTER_CHARTS_LIB = ["https://unpkg.com/@babel/standalone@7.29.8/babel.min.js"];

/**
 * A nonce becomes an HTML attribute value, so it must not be able to close the
 * `nonce="…"` attribute or inject markup: only the base64/URL-safe alphabet a
 * generated nonce is drawn from.
 */
const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

export function assertChartFrameNonce(nonce: string): void {
  if (!NONCE_PATTERN.test(nonce)) {
    throw new Error(`invalid chart frame nonce: ${JSON.stringify(nonce)}`);
  }
}

const EDGE_SHADOW = "rgb(0 0 0 / 0.16)";
const CARD = "var(--chakra-colors-bg-card)";

/** A frame this narrow is a card on a phone; wider frames lay tables out as before. */
const NARROW_FRAME_MAX_PX = 400;

/**
 * The body is the frame's scroll container, so a widget bigger than its card scrolls inside it.
 * Its scrollbar is styled so systems that hide scrollbars until a scroll still draw one, and
 * the scroll-shadow backgrounds mark each edge with content past it (the `local` covers hide them).
 */
export const CHART_FRAME_BASE_STYLE = [
  `  html { height: 100%; overflow: hidden; background: ${CARD}; }`,
  "  body {",
  "    height: 100%; margin: 0; padding: 8px; box-sizing: border-box; overflow: auto;",
  "    font-family: system-ui, sans-serif; font-size: 13px; color: var(--chakra-colors-fg);",
  "    background:",
  `      linear-gradient(${CARD} 30%, transparent) top / 100% 24px no-repeat local,`,
  `      linear-gradient(transparent, ${CARD} 70%) bottom / 100% 24px no-repeat local,`,
  `      linear-gradient(to right, ${CARD} 30%, transparent) left / 24px 100% no-repeat local,`,
  `      linear-gradient(to left, ${CARD} 30%, transparent) right / 24px 100% no-repeat local,`,
  `      radial-gradient(farthest-side at 50% 0, ${EDGE_SHADOW}, transparent) top / 100% 10px no-repeat scroll,`,
  `      radial-gradient(farthest-side at 50% 100%, ${EDGE_SHADOW}, transparent) bottom / 100% 10px no-repeat scroll,`,
  `      radial-gradient(farthest-side at 0 50%, ${EDGE_SHADOW}, transparent) left / 10px 100% no-repeat scroll,`,
  `      radial-gradient(farthest-side at 100% 50%, ${EDGE_SHADOW}, transparent) right / 10px 100% no-repeat scroll,`,
  `      ${CARD};`,
  "  }",
  "  body::-webkit-scrollbar { width: 8px; height: 8px; }",
  "  body::-webkit-scrollbar-track { background: transparent; }",
  "  body::-webkit-scrollbar-thumb {",
  "    background: var(--chakra-colors-border-emphasized, rgb(0 0 0 / 0.3)); border-radius: 4px;",
  "  }",
  "  body::-webkit-scrollbar-corner { background: transparent; }",
  // A phone-width card keeps each table column on one line and scrolls sideways instead.
  `  @media (max-width: ${NARROW_FRAME_MAX_PX}px) { th, td { white-space: nowrap; } }`,
].join("\n");

/**
 * The document, every inline script carrying the caller's nonce. An edge proxy
 * appending its own `'nonce-…'` makes `'unsafe-inline'` ignored, so a served
 * response passes one; a `srcdoc` frame inherits the app policy and passes none.
 */
export function buildChartFrameDocument(options: { nonce?: string } = {}): string {
  const { nonce } = options;
  if (nonce !== void 0) {
    assertChartFrameNonce(nonce);
  }
  const inline = nonce === void 0 ? "<script>" : `<script nonce="${nonce}">`;
  const importMap =
    nonce === void 0 ? '<script type="importmap">' : `<script type="importmap" nonce="${nonce}">`;

  return [
    "<!doctype html>",
    // First in the head, as markup: an engine that has started loading any
    // module ignores a later import map, and a proxy may inject a module script.
    `<html><head>${importMap}${JSON.stringify(buildChartFrameImportMap())}</script>`,
    '<meta charset="utf-8">',
    "<style>",
    CHART_FRAME_BASE_STYLE,
    // The widget's root fills whatever height the parent gave the iframe —
    // a widget wraps its own layout in height: 100% (and, for a chart,
    // ResponsiveContainer height="100%") to actually fill it rather than
    // being sized to a fixed pixel guess.
    "  #lw-root { height: 100%; }",
    "  #lw-compile-error {",
    "    display: none; white-space: pre-wrap; font-family: ui-monospace, monospace;",
    "    font-size: 12px; color: var(--chakra-colors-fg-error); background: var(--chakra-colors-bg-error);",
    "    border: 1px solid var(--chakra-colors-border-error); border-radius: 6px; padding: 8px; margin: 0;",
    "  }",
    "</style>",
    ...CDN_SCRIPTS_BEFORE_CHARTS_LIB.map((src) => `<script src="${src}" crossorigin></script>`),
    `${inline}${buildChartsLibScript()}</script>`,
    ...CDN_SCRIPTS_AFTER_CHARTS_LIB.map((src) => `<script src="${src}" crossorigin></script>`),
    "</head><body>",
    '<div id="lw-root"></div>',
    '<pre id="lw-compile-error"></pre>',
    `${inline}${buildShimScript()}</script>`,
    `${inline}${buildAuthorRuntimeScript()}</script>`,
    "</body></html>",
  ].join("\n");
}
