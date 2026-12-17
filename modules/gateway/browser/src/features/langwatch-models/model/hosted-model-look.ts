import {
  LANGWATCH_HOSTED_MODELS,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { Gavel, ShieldCheck, SquareCheckBig, Zap } from "lucide-react";

/**
 * The look of each job: its icon and chart colour. Teal, orange, purple, blue are far apart in
 * hue, so neighbouring bars never blur together.
 */
export const HOSTED_JOB_LOOK = {
  instant: { icon: Zap, colour: "chart.6" },
  evals: { icon: SquareCheckBig, colour: "chart.1" },
  judge: { icon: Gavel, colour: "chart.5" },
  pii: { icon: ShieldCheck, colour: "chart.2" },
} as const satisfies Record<LangWatchHostedModel["job"], { icon: unknown; colour: string }>;

/** Spare colours for names the catalogue lacks; one name always gets the same one. */
const OTHER_COLOURS = ["chart.8", "chart.3", "chart.4", "chart.7"] as const;

function otherColourOf({ id }: { id: string }): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
  return OTHER_COLOURS[hash % OTHER_COLOURS.length] ?? OTHER_COLOURS[0];
}

/** The chart colour of a model: that of its job, so a card, a bar and a legend agree. */
export function hostedModelColourToken({ id }: { id: string }): string {
  const job = LANGWATCH_HOSTED_MODELS.find((model) => model.id === id)?.job;
  return job ? HOSTED_JOB_LOOK[job].colour : otherColourOf({ id });
}

/** The same colour as a CSS variable, for a chart library that takes a string. */
export function hostedModelColourVar({ id }: { id: string }): string {
  return `var(--chakra-colors-${hostedModelColourToken({ id }).replace(".", "-")})`;
}

/** What a model is called in a table or legend; an id the catalogue lacks keeps its own text. */
export function hostedModelLabel({ id }: { id: string }): string {
  return LANGWATCH_HOSTED_MODELS.find((model) => model.id === id)?.label ?? id;
}
