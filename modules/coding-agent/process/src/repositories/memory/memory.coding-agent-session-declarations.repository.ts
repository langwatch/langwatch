import type {
  CodingAgentSessionDeclarationsRepository,
  SessionDeclarationsCopy,
} from "../coding-agent-session-declarations.repository.ts";

/** No copy in memory: LangWatchQL reads ClickHouse only, so there is no store to fill. */
export class MemoryCodingAgentSessionDeclarationsRepository implements CodingAgentSessionDeclarationsRepository {
  private constructor() {}

  static create(): MemoryCodingAgentSessionDeclarationsRepository {
    return new MemoryCodingAgentSessionDeclarationsRepository();
  }

  targets(): readonly [] {
    return [];
  }

  partitions(): Promise<string[]> {
    return Promise.resolve([]);
  }

  copy(): Promise<SessionDeclarationsCopy> {
    return Promise.resolve({ ok: true });
  }

  isFilled(): Promise<boolean> {
    return Promise.resolve(true);
  }

  eraseDeletedTraces(): Promise<void> {
    return Promise.resolve();
  }

  markFilled(): Promise<void> {
    return Promise.resolve();
  }
}
