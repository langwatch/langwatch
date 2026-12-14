import { PrivateModelEndpointNotFoundError } from "@langwatch/model-provider-contract";
import { isUniqueConstraintError, uniqueConstraintTargets } from "@langwatch/prisma-client/errors";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  PrivateModelEndpointBindingRecord,
  PrivateModelEndpointRecord,
  PrivateModelEndpointRepository,
} from "../private-model-endpoint.repository.ts";

type Database = Pick<
  PrismaClient,
  "privateModelEndpoint" | "privateModelEndpointBinding" | "$transaction"
>;

const ENDPOINT_COLUMNS = {
  id: true,
  organizationId: true,
  name: true,
  region: true,
  addresses: true,
  port: true,
  createdById: true,
} as const;

const BINDING_COLUMNS = {
  id: true,
  organizationId: true,
  endpointId: true,
  hostname: true,
  createdById: true,
} as const;

/** Postgres rows for private endpoints and their bindings; every query names the organization. */
export class PrismaPrivateModelEndpointRepository implements PrivateModelEndpointRepository {
  private constructor(private readonly database: Database) {}

  static create(database: Database): PrismaPrivateModelEndpointRepository {
    return new PrismaPrivateModelEndpointRepository(database);
  }

  findEndpoints({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PrivateModelEndpointRecord[]> {
    return this.database.privateModelEndpoint.findMany({
      where: { organizationId },
      select: ENDPOINT_COLUMNS,
      orderBy: { createdAt: "asc" },
    });
  }

  findEndpoint({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<PrivateModelEndpointRecord | null> {
    return this.database.privateModelEndpoint.findFirst({
      where: { organizationId, id },
      select: ENDPOINT_COLUMNS,
    });
  }

  createEndpoint(input: PrivateModelEndpointRecord): Promise<PrivateModelEndpointRecord> {
    return this.database.privateModelEndpoint.create({ data: input, select: ENDPOINT_COLUMNS });
  }

  async updateEndpoint(input: PrivateModelEndpointRecord): Promise<PrivateModelEndpointRecord> {
    const { id, organizationId, createdById: _createdById, ...fields } = input;
    const { count } = await this.database.privateModelEndpoint.updateMany({
      where: { organizationId, id },
      data: fields,
    });
    if (count === 0) throw new PrivateModelEndpointNotFoundError();
    return input;
  }

  async removeEndpoint({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<void> {
    await this.database.$transaction(async (tx) => {
      if (!(await lockEndpoint({ tx, organizationId, id }))) return;
      await tx.privateModelEndpointBinding.deleteMany({
        where: { organizationId, endpointId: id },
      });
      await tx.privateModelEndpoint.deleteMany({ where: { organizationId, id } });
    });
  }

  findBindings({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PrivateModelEndpointBindingRecord[]> {
    return this.database.privateModelEndpointBinding.findMany({
      where: { organizationId },
      select: BINDING_COLUMNS,
      orderBy: { hostname: "asc" },
    });
  }

  findBinding({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<PrivateModelEndpointBindingRecord | null> {
    return this.database.privateModelEndpointBinding.findFirst({
      where: { organizationId, id },
      select: BINDING_COLUMNS,
    });
  }

  findBindingByHostname({
    organizationId,
    hostname,
  }: {
    organizationId: string;
    hostname: string;
  }): Promise<PrivateModelEndpointBindingRecord | null> {
    return this.database.privateModelEndpointBinding.findFirst({
      where: { organizationId, hostname },
      select: BINDING_COLUMNS,
    });
  }

  createBinding(
    input: PrivateModelEndpointBindingRecord,
  ): Promise<PrivateModelEndpointBindingRecord> {
    const { organizationId, endpointId } = input;
    return this.database.$transaction(async (tx) => {
      if (!(await lockEndpoint({ tx, organizationId, id: endpointId }))) {
        throw new PrivateModelEndpointNotFoundError();
      }
      return tx.privateModelEndpointBinding.create({ data: input, select: BINDING_COLUMNS });
    });
  }

  updateBinding(
    input: PrivateModelEndpointBindingRecord,
  ): Promise<PrivateModelEndpointBindingRecord> {
    const { id, organizationId, endpointId, hostname } = input;
    return this.database.$transaction(async (tx) => {
      if (!(await lockEndpoint({ tx, organizationId, id: endpointId }))) {
        throw new PrivateModelEndpointNotFoundError();
      }
      const { count } = await tx.privateModelEndpointBinding.updateMany({
        where: { organizationId, id },
        data: { endpointId, hostname },
      });
      if (count === 0) throw new PrivateModelEndpointNotFoundError();
      return input;
    });
  }

  isHostnameTaken(error: unknown): boolean {
    if (!isUniqueConstraintError(error)) return false;
    const targets = uniqueConstraintTargets(error);
    // An unnamed P2002 on this table can only be the (organizationId, hostname) index.
    return targets.length === 0 || targets.some((target) => target.includes("hostname"));
  }

  async removeBinding({
    organizationId,
    id,
  }: {
    organizationId: string;
    id: string;
  }): Promise<void> {
    await this.database.privateModelEndpointBinding.deleteMany({ where: { organizationId, id } });
  }
}

/** Takes the endpoint's row lock for the transaction; false when the organization has none. */
async function lockEndpoint({
  tx,
  organizationId,
  id,
}: {
  tx: Prisma.TransactionClient;
  organizationId: string;
  id: string;
}): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "PrivateModelEndpoint"
     WHERE "id" = ${id} AND "organizationId" = ${organizationId}
       FOR UPDATE`;
  return rows.length > 0;
}
