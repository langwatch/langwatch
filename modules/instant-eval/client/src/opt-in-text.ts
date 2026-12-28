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

/**
 * Under this estimate the search bar starts a run on its own; at or over it, it asks first. In
 * United States dollars. The cost note below quotes it, so the consent says what the bar does.
 */
export const INSTANT_EVAL_AUTO_RUN_USD = 0.5;

/** The switch costs nothing by itself; a run is billed, and asks first only over the threshold. */
export const INSTANT_EVALS_COST_NOTE = `Turning them on costs nothing. In the search bar, a run estimated under $${INSTANT_EVAL_AUTO_RUN_USD.toFixed(2)} starts right away; a larger one shows its estimated cost and waits for you to confirm.`;

/** Where an organization admin throws the switch outside the search bar. */
export const INSTANT_EVALS_SETTINGS_HREF = "/settings/model-providers#instant-evals";
