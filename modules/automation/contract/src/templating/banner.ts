import { z } from "zod";

/**
 * Test-fire banner: the backend injects a non-suppressible marker on a
 * "Test fire" dispatch so recipients can't mistake it for a real alert.
 * Backend-injected, NOT template-controllable (ADR-036).
 */

export const TEST_FIRE_NOTICE = "TEST FIRE — sent by the trigger test button, not by a real match.";

export const TEST_FIRE_EMAIL_SUBJECT_PREFIX = "[TEST] ";

export function testFireEmailCalloutHtml(): string {
  return `<div style="background-color:#FFF8E1;border:1px solid #FFE082;border-radius:6px;padding:12px 16px;margin:16px 0;color:#7A5B00;font-weight:bold;">${TEST_FIRE_NOTICE}</div>`;
}

export function testFireSlackText(): string {
  return `*${TEST_FIRE_NOTICE}*`;
}

export function testFireSlackBlock(): Record<string, unknown> {
  return {
    type: "section",
    text: {
      type: "mrkdwn",
      text: `*${TEST_FIRE_NOTICE}*`,
    },
  };
}

/** What a digest past its daily ceiling carries: how many more matched, and where to see them. */
const ceilingDigestSchema = z.object({
  digest: z
    .object({ unlisted: z.number().optional(), tracesUrl: z.string().nullable().optional() })
    .optional(),
});

/**
 * The notice ahead of a digest that passed its automation's daily ceiling, or null when nothing
 * is unlisted. Backend-injected like the test-fire banner, so no template can drop it.
 */
export function deriveDailyCeilingNotice(context: object): string | null {
  const parsed = ceilingDigestSchema.safeParse(context);
  const digest = parsed.success ? parsed.data.digest : undefined;
  const unlisted = digest?.unlisted ?? 0;
  if (unlisted <= 0) return null;
  const matches = unlisted === 1 ? "1 more match" : `${unlisted} more matches`;
  const tracesUrl = digest?.tracesUrl;
  const link = tracesUrl ? ` See them in ${tracesUrl}` : "";
  return `This automation reached its daily limit of listed matches. ${matches} today are counted but not listed.${link}`;
}

export function dailyCeilingSlackBlock(notice: string): Record<string, unknown> {
  return { type: "section", text: { type: "mrkdwn", text: `*${notice}*` } };
}

export function dailyCeilingEmailCalloutHtml(notice: string): string {
  const escaped = notice.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<div style="background-color:#F5F5F5;border:1px solid #DDDDDD;border-radius:6px;padding:12px 16px;margin:16px 0;color:#333333;">${escaped}</div>`;
}
