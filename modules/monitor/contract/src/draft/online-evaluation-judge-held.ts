/**
 * What a judge sent in the API's shape names that the form does not hold for it. Langy is told, so
 * it never says a setting is in when the form left it out. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { exactCheckWriteOf, isExactCheck } from "./online-evaluation-exact-checks.ts";
import { isOwnModelJudge, type JudgeDraft } from "./online-evaluation-judge.ts";
import { PII_ENTITY_CHOICES } from "./online-evaluation-pii.ts";

type Named = Readonly<Record<string, unknown>>;

const isNamed = (value: unknown): value is Named =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function isSame(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => isSame(value, b[index]));
  }
  if (!isNamed(a) || !isNamed(b)) return Object.is(a, b);
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => isSame(a[name], b[name]));
}

/**
 * The names in `sent` that are neither in `held` nor sent back as they are in the draft; `sent`
 * itself when it holds no names.
 */
function unheldNamesOf({
  sent,
  held,
  now,
  under,
}: {
  sent: unknown;
  held: readonly string[];
  /** What the draft has there, as Langy reads it. */
  now: unknown;
  under: string;
}): string[] {
  if (sent === undefined) return [];
  if (!isNamed(sent)) return [under];
  const kept = isNamed(now) ? now : {};
  return Object.keys(sent)
    .filter((name) => !held.includes(name) && !isSame(sent[name], kept[name]))
    .map((name) => `${under}.${name}`);
}

const isPrompted = ({ engine }: JudgeDraft) => engine === "llm_judge" || engine === "decision";

function heldSettingsOf(judge: JudgeDraft): readonly string[] {
  if (judge.engine === "query") return Object.keys(judge.query);
  if (judge.engine === "pii") return ["entities", "min_threshold"];
  if (isExactCheck(judge.engine)) {
    const { settings } = exactCheckWriteOf({ check: judge.engine, checks: judge.exact });
    return Object.keys(settings);
  }
  if (!isPrompted(judge)) return [];
  return [
    "model",
    "prompt",
    ...(judge.engine === "llm_judge" && !isOwnModelJudge(judge) ? ["messages"] : []),
    ...(judge.resultType === "category" ? ["categories"] : []),
    ...(judge.resultType === "score" ? ["min", "max"] : []),
  ];
}

/** The settings of the judge the change leads to that the form has no place for. */
function unheldSettingsOf({
  judge,
  config,
  now,
}: {
  judge: JudgeDraft;
  config: Named;
  now: unknown;
}): string[] {
  const under = "judge.config.settings";
  const held = heldSettingsOf(judge);
  const unheld = unheldNamesOf({ sent: config.settings, held, now, under });
  if (judge.engine !== "pii" || !isNamed(config.settings)) return unheld;
  const kinds = unheldNamesOf({
    sent: config.settings.entities,
    held: PII_ENTITY_CHOICES.map(({ key }) => key),
    now: isNamed(now) ? now.entities : undefined,
    under: `${under}.entities`,
  });
  return [...unheld, ...kinds];
}

/** What the change names that the form does not hold, such as "judge.config.prompt". */
export function findUnheldNames({
  judge,
  now,
  update: { config, failOn, decisionAsks },
}: {
  /** The judge the change leads to. */
  judge: JudgeDraft;
  /** The config of the judge before the change, as Langy reads it. */
  now: Named;
  update: Readonly<{
    config: Named;
    failOn?: readonly string[] | null | undefined;
    decisionAsks?: object | null | undefined;
  }>;
}): string[] {
  const isCode = judge.engine === "code";
  const held = isCode ? ["code"] : ["evaluatorType", "settings"];
  const marksAnswers = isPrompted(judge) && judge.resultType !== "score";
  return [
    ...unheldNamesOf({ sent: config, held, now, under: "judge.config" }),
    ...(isCode ? [] : unheldSettingsOf({ judge, config, now: now.settings })),
    ...(failOn?.length && !marksAnswers ? ["judge.failOn"] : []),
    ...(decisionAsks && judge.engine !== "decision" ? ["judge.decisionAsks"] : []),
  ];
}
