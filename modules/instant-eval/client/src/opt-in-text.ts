/**
 * How a page words the organization's Instant Evals switch, the same in the search bar's popover
 * and in Settings, so the consent an admin gives reads alike wherever it is given.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

/** Where the judged text goes, and under what agreement: what the switch is the consent to. */
export const WHERE_THE_JUDGED_TEXT_GOES =
  "Instant Evals send the text of your traces and your question to the model that judges them, under a data processing agreement. It is never used to train the model.";

/** The docs paragraph that says the same at length. */
export const WHERE_THE_JUDGED_TEXT_GOES_HREF =
  "https://langwatch.ai/docs/features/instant-evals/limits-and-cost#where-the-judged-text-goes";

/** The switch costs nothing by itself: each run is priced and confirmed in the search bar. */
export const INSTANT_EVALS_COST_NOTE =
  "Turning them on costs nothing. Each Instant Eval shows its estimated cost first and runs only once you confirm it.";

/** Where an organization admin throws the switch outside the search bar. */
export const INSTANT_EVALS_SETTINGS_HREF = "/settings/model-providers#instant-evals";
