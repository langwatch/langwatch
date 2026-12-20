/**
 * How long a peer's synchronous Studio event waits for the project's engine when its caller
 * names no deadline: as long as the evaluator service is given, so a hung engine ends the run.
 */
export const STUDIO_SYNC_TIMEOUT_DEFAULT_MS = 5 * 60 * 1000;
