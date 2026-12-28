export interface ShareCacheRepository {
  /** Whether this viewer's counted viewing is still inside its window. */
  hasViewing: (input: { shareId: string; viewerKey: string }) => Promise<boolean>;
  /** Remembers a viewing the link has counted; a refused open is never recorded. */
  recordViewing: (input: { shareId: string; viewerKey: string }) => Promise<void>;

  findPayload: (key: string) => Promise<unknown>;
  setPayload: (key: string, payload: unknown) => Promise<void>;

  /** Keeps these links' payloads uncached for longer than a cached one lives. */
  holdPayloads: (tokens: readonly string[]) => Promise<void>;
  isPayloadHeld: (token: string) => Promise<boolean>;
}
