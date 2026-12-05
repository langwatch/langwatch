export interface ShareCacheRepository {
  isNewViewing: (input: { shareId: string; viewerKey: string }) => Promise<boolean>;

  findPayload: (key: string) => Promise<unknown>;
  setPayload: (key: string, payload: unknown) => Promise<void>;

  /** Keeps these links' payloads uncached for longer than a cached one lives. */
  holdPayloads: (tokens: readonly string[]) => Promise<void>;
  isPayloadHeld: (token: string) => Promise<boolean>;
}
