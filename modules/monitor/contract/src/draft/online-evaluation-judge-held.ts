/**
 * What a judge sent in the API's shape names that the form does not hold for it. Langy is told, so
 * it never says a setting is in when the form left it out. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { JudgeDraft } from "./online-evaluation-judge.ts";
import { PII_ENTITY_CHOICES } from "./online-evaluation-pii.ts";

type Named = Readonly<Record<string, unknown>>;

const isNamed = (value: unknown): value is Named =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The names in `sent` that are not in `held`; `sent` itself when it holds no names. */
function unheldNamesOf({
  sent,
  held,
  under,
}: {
  sent: unknown;
  held: readonly string[];
  under: string;
}): string[] {
  if (sent === undefined) return [];
  if (!isNamed(sent)) return [under];
  return Object.keys(sent)
    .filter((name) => !held.includes(name))
    .map((name) => `${under}.${name}`);
}

const isPrompted = ({ engine }: JudgeDraft) => engine === "llm_judge" || engine === "decision";

function heldSettingsOf(judge: JudgeDraft): readonly string[] {
  if (judge.engine === "query") return Object.keys(judge.query);
  if (judge.engine === "pii") return ["entities", "min_threshold"];
  if (!isPrompted(judge)) return [];
  return [
    "model",
    "prompt",
    ...(judge.engine === "llm_judge" ? ["messages"] : []),
    ...(judge.resultType === "category" ? ["categories"] : []),
    ...(judge.resultType === "score" ? ["min", "max"] : []),
  ];
}

/** The settings of the judge the change leads to that the form has no place for. */
function unheldSettingsOf({ judge, config }: { judge: JudgeDraft; config: Named }): string[] {
  const under = "judge.config.settings";
  const unheld = unheldNamesOf({ sent: config.settings, held: heldSettingsOf(judge), under });
  if (judge.engine !== "pii" || !isNamed(config.settings)) return unheld;
  const kinds = unheldNamesOf({
    sent: config.settings.entities,
    held: PII_ENTITY_CHOICES.map(({ key }) => key),
    under: `${under}.entities`,
  });
  return [...unheld, ...kinds];
}

/** What the change names that the form does not hold, such as "judge.config.prompt". */
export function findUnheldNames({
  judge,
  update: { config, failOn, decisionAsks },
}: {
  /** The judge the change leads to. */
  judge: JudgeDraft;
  update: Readonly<{
    config: Named;
    failOn?: readonly string[] | undefined;
    decisionAsks?: object | undefined;
  }>;
}): string[] {
  const isCode = judge.engine === "code";
  const held = isCode ? ["code"] : ["evaluatorType", "settings"];
  const marksAnswers = isPrompted(judge) && judge.resultType !== "score";
  return [
    ...unheldNamesOf({ sent: config, held, under: "judge.config" }),
    ...(isCode ? [] : unheldSettingsOf({ judge, config })),
    ...(failOn?.length && !marksAnswers ? ["judge.failOn"] : []),
    ...(decisionAsks && judge.engine !== "decision" ? ["judge.decisionAsks"] : []),
  ];
}
