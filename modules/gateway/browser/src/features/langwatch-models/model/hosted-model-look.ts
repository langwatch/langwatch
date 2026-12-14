import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";

/** Teal, orange, purple, blue: far apart in hue, so neighbouring bars never blur together. */
const CATALOGUE_COLOURS = ["chart.6", "chart.1", "chart.5", "chart.2"] as const;
const OTHER_COLOUR = "chart.8";

/** The chart colour of a model: its place in the catalogue, so a card, a bar and a legend agree. */
export function hostedModelColourToken({ id }: { id: string }): string {
  const place = LANGWATCH_HOSTED_MODELS.findIndex((model) => model.id === id);
  return CATALOGUE_COLOURS[place] ?? OTHER_COLOUR;
}

/** The same colour as a CSS variable, for a chart library that takes a string. */
export function hostedModelColourVar({ id }: { id: string }): string {
  return `var(--chakra-colors-${hostedModelColourToken({ id }).replace(".", "-")})`;
}

/** What a model is called in a table or legend; an id the catalogue lacks keeps its own text. */
export function hostedModelLabel({ id }: { id: string }): string {
  return LANGWATCH_HOSTED_MODELS.find((model) => model.id === id)?.label ?? id;
}
