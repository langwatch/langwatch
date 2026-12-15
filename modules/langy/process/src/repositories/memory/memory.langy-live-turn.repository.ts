import {
  type LangyFrameDedupRepository,
  type LangyResourceLinkLookup,
  type LangyResourceLinksRepository,
  type LangyTurnAccess,
  LangyTurnAccessRepository,
  type LangyTurnHandoff,
  type LangyTurnHandoffLookup,
  LangyTurnHandoffRepository,
  langyTurnAccessSchema,
  langyTurnHandoffSchema,
} from "../langy-live-turn.repository.ts";
import type { LangyMemoryStore } from "./langy-memory.store.ts";

/** Who may watch a turn, held for the life of the process. */
export class LangyTurnAccessMemoryRepository extends LangyTurnAccessRepository {
  private constructor(private readonly store: LangyMemoryStore) {
    super();
  }

  static create(store: LangyMemoryStore): LangyTurnAccessMemoryRepository {
    return new LangyTurnAccessMemoryRepository(store);
  }

  async grant(access: LangyTurnAccess): Promise<void> {
    const parsed = langyTurnAccessSchema.parse(access);
    this.store.turnAccess.set(this.store.turnKey(parsed), parsed);
    this.store.turnSenders.set(this.store.turnKey(parsed), parsed);
  }

  async isTurnActor(access: LangyTurnAccess): Promise<boolean> {
    const stored = this.store.turnAccess.get(this.store.turnKey(access));
    if (!stored) return false;
    return stored.projectId === access.projectId && stored.userId === access.userId;
  }

  async findTurnSender(turn: Omit<LangyTurnAccess, "userId">): Promise<string | null> {
    const stored = this.store.turnSenders.get(this.store.turnKey(turn));
    return stored?.projectId === turn.projectId ? stored.userId : null;
  }

  async refreshTurnSender(turn: Omit<LangyTurnAccess, "userId">): Promise<void> {
    const handoff = this.store.handoffs.get(this.store.turnKey(turn));
    if (handoff?.projectId !== turn.projectId) return;
    this.store.turnSenders.set(this.store.turnKey(turn), { ...turn, userId: handoff.actorUserId });
  }
}

/** The parked handoff a worker picks a turn up from. */
export class LangyTurnHandoffMemoryRepository extends LangyTurnHandoffRepository {
  private constructor(private readonly store: LangyMemoryStore) {
    super();
  }

  static create(store: LangyMemoryStore): LangyTurnHandoffMemoryRepository {
    return new LangyTurnHandoffMemoryRepository(store);
  }

  async stash(handoff: LangyTurnHandoff): Promise<void> {
    const parsed = langyTurnHandoffSchema.parse(handoff);
    this.store.handoffs.set(this.store.turnKey(parsed), parsed);
  }

  async read(input: { conversationId: string; turnId: string }): Promise<LangyTurnHandoffLookup> {
    const handoff = this.store.handoffs.get(this.store.turnKey(input));
    return handoff === undefined ? { kind: "miss" } : { kind: "hit", handoff };
  }

  async refresh(input: { conversationId: string; turnId: string }): Promise<boolean> {
    return this.store.handoffs.has(this.store.turnKey(input));
  }

  async markStopped(input: { conversationId: string; turnId: string }): Promise<void> {
    this.store.stoppedTurns.add(this.store.turnKey(input));
  }

  async isStopped(input: { conversationId: string; turnId: string }): Promise<boolean> {
    return this.store.stoppedTurns.has(this.store.turnKey(input));
  }
}

/** Frame nonces already seen for a turn. */
export class LangyFrameDedupMemoryRepository implements LangyFrameDedupRepository {
  private constructor(private readonly store: LangyMemoryStore) {}

  static create(store: LangyMemoryStore): LangyFrameDedupMemoryRepository {
    return new LangyFrameDedupMemoryRepository(store);
  }

  async reserveFrameNonce(input: {
    conversationId: string;
    turnId: string;
    frameNonce: string;
  }): Promise<boolean> {
    const key = `${this.store.turnKey(input)}:${input.frameNonce}`;
    if (this.store.seenFrames.has(key)) return false;
    this.store.seenFrames.add(key);
    return true;
  }
}

/** The links a navigate command resolves an id against. */
export class LangyResourceLinksMemoryRepository implements LangyResourceLinksRepository {
  private constructor(private readonly store: LangyMemoryStore) {}

  static create(store: LangyMemoryStore): LangyResourceLinksMemoryRepository {
    return new LangyResourceLinksMemoryRepository(store);
  }

  async remember(input: {
    conversationId: string;
    links: { id: string; href: string }[];
  }): Promise<void> {
    const links = this.store.resourceLinks.get(input.conversationId) ?? new Map<string, string>();
    for (const link of input.links) links.set(link.id, link.href);
    this.store.resourceLinks.set(input.conversationId, links);
  }

  async resolve(input: { conversationId: string; id: string }): Promise<LangyResourceLinkLookup> {
    const href = this.store.resourceLinks.get(input.conversationId)?.get(input.id);
    return href === undefined ? { kind: "miss" } : { kind: "hit", href };
  }
}
