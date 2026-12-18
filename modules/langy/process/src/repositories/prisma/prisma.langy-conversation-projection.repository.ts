import type {
  ProjectionStoreContext,
  StateProjectionStore,
  StoredProjection,
  StoredProjectionRead,
} from "@langwatch/eventing";
import {
  LANGY_CONVERSATION_VISIBILITY,
  type LangyConversationStateData,
} from "@langwatch/langy-contract";
import type { Prisma } from "@langwatch/prisma-client/generated";

import { stripNulCharacters } from "../../rules/langy-projection-nul.rules.ts";
import type { LangyDatabase } from "./langy-database.mapper.ts";

type Row = Prisma.LangyConversationProjectionGetPayload<object>;

function fromRow(row: Row): StoredProjection<LangyConversationStateData> {
  const {
    id: _id,
    projectId: _projectId,
    OccurredAt,
    AcceptedAt,
    LastEventId,
    ProjectionVersion,
    Visibility,
    ...state
  } = row;
  return {
    state: {
      ...state,
      // A row folded before the column carries none, and every such conversation is private.
      Visibility: Visibility ?? LANGY_CONVERSATION_VISIBILITY.PRIVATE,
      LastEventOccurredAt: OccurredAt,
    },
    cursor: { acceptedAt: AcceptedAt, eventId: LastEventId },
    occurredAt: OccurredAt,
    createdAt: state.CreatedAt,
    updatedAt: state.UpdatedAt,
    version: ProjectionVersion,
  };
}

/** Postgres row I/O for the type-aware conversation projection. */
export class PrismaLangyConversationProjectionRepository implements StateProjectionStore<LangyConversationStateData> {
  constructor(private readonly prisma: LangyDatabase) {}

  static create(database: LangyDatabase): PrismaLangyConversationProjectionRepository {
    return new PrismaLangyConversationProjectionRepository(database);
  }

  async get(
    ConversationId: string,
    context: ProjectionStoreContext,
  ): Promise<StoredProjectionRead<LangyConversationStateData>> {
    const projectId = String(context.tenantId);
    const row = await this.prisma.langyConversationProjection.findUnique({
      where: {
        // Keep the tenant predicate explicit for the Prisma tenancy guard;
        // the compound unique remains the database lookup key.
        projectId,
        projectId_ConversationId: { projectId, ConversationId },
      },
    });
    return row ? { kind: "folded", projection: fromRow(row) } : { kind: "empty" };
  }

  async store(
    projection: StoredProjection<LangyConversationStateData>,
    context: ProjectionStoreContext,
  ): Promise<void> {
    const projectId = String(context.tenantId);
    const ConversationId = context.aggregateId;
    const { LastEventOccurredAt: _checkpoint, ...state } = projection.state;
    // Title and LastError can quote user or model text: Postgres refuses a NUL in text.
    const data = stripNulCharacters({
      ...state,
      ConversationId,
      CreatedAt: projection.createdAt,
      UpdatedAt: projection.updatedAt,
      OccurredAt: projection.occurredAt,
      AcceptedAt: projection.cursor.acceptedAt,
      LastEventId: projection.cursor.eventId,
      ProjectionVersion: projection.version,
    } satisfies Omit<Prisma.LangyConversationProjectionUncheckedCreateInput, "id" | "projectId">);

    await this.prisma.langyConversationProjection.upsert({
      where: {
        projectId,
        projectId_ConversationId: { projectId, ConversationId },
      },
      create: { projectId, ...data },
      update: data,
    });
  }
}
