import { readHintGap } from "@langwatch/browser-host/cache-tiers";

/**
 * A live run hints its whole read on every result, and a large run is over 1 MB. Spec:
 * modules/experiment/specs/experiment-results-large-runs.feature
 */
export const LIVE_RUN_READ_META = readHintGap({ gapMs: 3_000 });
