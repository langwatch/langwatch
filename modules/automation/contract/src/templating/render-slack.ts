import type { SlackTemplateType } from "../providers/slack.ts";
import {
  dailyCeilingSlackBlock,
  dailyCeilingSlackText,
  deriveDailyCeilingNotice,
  testFireSlackBlock,
  testFireSlackText,
} from "./banner.ts";
import { filterBlockKit } from "./block-kit-allowlist.ts";
import { DEFAULT_SLACK_BLOCK_KIT_TEMPLATE, DEFAULT_SLACK_TEMPLATE } from "./defaults.ts";
import { renderLiquid } from "./engine.ts";
import { errorMessage, renderWithFallback } from "./render-with-fallback.ts";
import type {
  GraphAlertTemplateContext,
  ReportTemplateContext,
  TemplateContext,
} from "./template-context.ts";

/**
 * Default-template overrides for `renderTriggerSlack` (ADR-034 Phase
 * 8.1). Lets the graph-alert path render against `ALERT_TRIGGER_DEFAULTS`
 * without forking the engine; trace callers omit it and keep defaults.
 */
export interface SlackRenderDefaults {
  slackString: string;
  slackBlockKit: string;
}

/** The `templateType` a Slack send renders with: the author's pick when there is one, else
 *  Block Kit over a bot connection and plain text over a webhook (ADR-041). */
export function resolveSlackTemplateType({
  configured,
  deliveryMethod,
}: {
  configured: string | null | undefined;
  deliveryMethod: "bot" | "webhook";
}): SlackTemplateType {
  if (configured === "block_kit" || configured === "string") return configured;
  return deliveryMethod === "bot" ? "block_kit" : "string";
}

/** Slack refuses a message with more blocks than this (`invalid_blocks`), so nothing is posted. */
const SLACK_MAX_BLOCKS = 50;

export type SlackPayload = { text: string } | { blocks: Record<string, unknown>[] };

/** The text with the backend's banners ahead of it: test fire first, then the ceiling notice. */
function withBannerText({
  text,
  testFire,
  context,
}: {
  text: string;
  testFire: boolean;
  context: object;
}): string {
  const notice = deriveDailyCeilingNotice(context);
  const banners = [
    ...(testFire ? [testFireSlackText()] : []),
    ...(notice ? [dailyCeilingSlackText(notice)] : []),
  ];
  return [...banners, text].join("\n\n");
}

/** The blocks with the backend's banners ahead of them, as {@link withBannerText} orders them. */
function withBannerBlocks({
  blocks,
  testFire,
  context,
}: {
  blocks: Record<string, unknown>[];
  testFire: boolean;
  context: object;
}): Record<string, unknown>[] {
  const notice = deriveDailyCeilingNotice(context);
  const banners = [
    ...(testFire ? [testFireSlackBlock()] : []),
    ...(notice ? [dailyCeilingSlackBlock(notice)] : []),
  ];
  return [...banners, ...blocks.slice(0, SLACK_MAX_BLOCKS - banners.length)];
}

export interface RenderedSlack {
  payload: SlackPayload;
  /** True when the framework default was used (custom null, threw, or unparseable Block Kit). */
  usedDefault: boolean;
  missingVariables: string[];
  errors: string[];
}

async function fallbackToDefaultText({
  context,
  testFire,
  error,
  customMissing,
  defaultSlackString,
}: {
  context: object;
  testFire: boolean;
  error: string;
  customMissing: string[] | undefined;
  defaultSlackString: string;
}): Promise<RenderedSlack> {
  const fallback = await defaultSlackText({
    context,
    testFire,
    defaultSlackString,
  });
  return {
    payload: { text: fallback.text },
    usedDefault: true,
    missingVariables: customMissing ?? fallback.missingVariables,
    errors: [error],
  };
}

function defaultSlackText({
  context,
  testFire,
  defaultSlackString,
}: {
  context: object;
  testFire: boolean;
  defaultSlackString: string;
}): Promise<{ text: string; missingVariables: string[] }> {
  return renderLiquid({ template: defaultSlackString, context }).then((rendered) => ({
    text: withBannerText({ text: rendered.output, testFire, context }),
    missingVariables: rendered.missingVariables,
  }));
}

/**
 * Renders Slack message; `templateType` selects renderer (not template presence);
 * Block Kit templates are parsed, filtered, and fall back to plain text on failure.
 */
export async function renderTriggerSlack({
  templateType,
  template,
  context,
  defaults,
  testFire = false,
  allowGatedBlocks = false,
}: {
  templateType: SlackTemplateType | null;
  template: string | null;
  context: TemplateContext | GraphAlertTemplateContext | ReportTemplateContext;
  /**
   * Per-context default overrides (ADR-034 Phase 8.1). When omitted, the trace defaults apply —
   * same behaviour as before.
   */
  defaults?: SlackRenderDefaults;
  testFire?: boolean;
  /**
   * Keep the gated Block Kit blocks (chart/table/alert) that only render on the Web API surface.
   * Set only for bot-token delivery; a webhook drops them (they'd be rejected as `invalid_blocks`).
   */
  allowGatedBlocks?: boolean;
}): Promise<RenderedSlack> {
  const slackString = defaults?.slackString ?? DEFAULT_SLACK_TEMPLATE;
  const slackBlockKit = defaults?.slackBlockKit ?? DEFAULT_SLACK_BLOCK_KIT_TEMPLATE;

  if (templateType !== "block_kit") {
    const rendered = await renderWithFallback({
      template,
      fallback: slackString,
      context,
    });
    const text = withBannerText({ text: rendered.output, testFire, context });
    return {
      payload: { text },
      usedDefault: rendered.usedDefault,
      missingVariables: rendered.missingVariables,
      errors: rendered.error ? [rendered.error] : [],
    };
  }

  const effectiveTemplate = template ?? slackBlockKit;
  const usedDefaultTemplate = template == null;
  // `customMissing` captures the customer template's missing-variable
  // diagnostics, so a later JSON.parse/allowlist throw still surfaces
  // THOSE typos instead of the framework default's -- otherwise the
  // preview UI loses the signal the author needs to fix their template.
  let customMissing: string[] | undefined;
  try {
    const rendered = await renderLiquid({
      template: effectiveTemplate,
      context,
    });
    customMissing = rendered.missingVariables;
    const parsed: unknown = JSON.parse(rendered.output);
    const blocksInput = Array.isArray(parsed) ? parsed : (parsed as { blocks?: unknown })?.blocks;
    const blocks = filterBlockKit(blocksInput, { allowGatedBlocks });
    if (blocks.length === 0) {
      // Expected outcome (e.g. every block was filtered by the allowlist),
      // not a render failure — fall back to the plain-text default directly.
      return await fallbackToDefaultText({
        context,
        testFire,
        error: "Block Kit template produced no allowed blocks",
        customMissing,
        defaultSlackString: slackString,
      });
    }
    return {
      payload: {
        blocks: withBannerBlocks({ blocks, testFire, context }),
      },
      usedDefault: usedDefaultTemplate,
      missingVariables: rendered.missingVariables,
      errors: [],
    };
  } catch (err) {
    return fallbackToDefaultText({
      context,
      testFire,
      error: errorMessage(err),
      customMissing,
      defaultSlackString: slackString,
    });
  }
}
