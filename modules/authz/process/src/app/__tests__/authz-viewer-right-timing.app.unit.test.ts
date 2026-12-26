/**
 * How soon the right to look inside personal projects stops once it is taken away, on a process
 * that keeps its answers. No change signal ever reaches it, so only an answer's age can end it.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuthzEpochRepository } from "../../repositories/authz-epoch.repository.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { memoryRows, viewerRightWorld } from "./authz-viewer-right-world.fixture.ts";

const BOUND_MS = 30_000;
const OLIVES = { projectId: "olives_project", teamId: "olives_team" };

type World = Awaited<ReturnType<typeof viewerRightWorld>>;
type Take = (held: { world: World; grantId: string }) => Promise<unknown>;

/** Never seen to move, as when a process cannot hear of a change made elsewhere. */
class StillEpoch extends AuthzEpochRepository {
  async findEpoch(): Promise<number> {
    return 1;
  }

  async bump(): Promise<void> {}
}

const TAKINGS: Record<string, Take> = {
  "Adam revokes it": ({ world, grantId }) =>
    world.as(world.ids.adam).revokeGrant({ organizationId: world.ids.organizationId, grantId }),
  "an organisation key revokes it": ({ world, grantId }) =>
    world.app.revokeGrant({
      organizationId: world.ids.organizationId,
      grantId,
      ...world.byKey,
    }),
  "the directory sync removes her": ({ world, grantId }) =>
    world.app.offboardMember({
      organizationId: world.ids.organizationId,
      userId: world.ids.vera,
      revokedGrantIds: [grantId],
      actor: { type: "system", id: SYSTEM_ACTORS.scim },
    }),
  "Adam removes her from the organisation": ({ world, grantId }) =>
    world.app.offboardMember({
      organizationId: world.ids.organizationId,
      userId: world.ids.vera,
      revokedGrantIds: [grantId],
      actor: { type: "user", id: world.ids.adam },
    }),
};

/** Acme opened, with Olive's personal project in it and the right given to Vera. */
async function acmeWithVera() {
  const memory = AuthzMemoryStore.create();
  const rows = memoryRows(memory);
  const world = await viewerRightWorld(
    { ...rows, repositories: { ...rows.repositories, epoch: new StillEpoch() } },
    { epochCacheEnabled: true },
  );
  const { adam, organizationId, overseer, vera } = world.ids;
  const owned = { isPersonal: true, ownerUserId: "olive" };
  memory.teams.push({ id: OLIVES.teamId, organizationId, name: "Olive", ...owned });
  memory.projects.push({
    id: OLIVES.projectId,
    teamId: OLIVES.teamId,
    name: "Olive",
    apiKey: "",
    createdAt: nowInstant(),
    ...owned,
  });
  world.open();
  const { id: grantId } = await world.as(adam).createGrant({
    organizationId,
    grant: world.grantOf({ type: "user", id: vera }, overseer),
  });

  /** Vera's request for the traces in Olive's project. */
  const isLetIn = async () => {
    const { allowed } = await world.app.checkByIds({
      principal: { type: "user", id: vera },
      permission: "traces:view",
      projectId: OLIVES.projectId,
    });
    return allowed;
  };
  return { world, grantId, isLetIn };
}

describe("given Vera holds the right and has just looked inside Olive's project", () => {
  let world: World | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    await world?.stop();
    world = undefined;
  });

  /** @scenario PP29b Once the right is taken away, it stops within 30 seconds */
  it.each(Object.entries(TAKINGS))("refuses her 30 seconds after %s", async (_how, take) => {
    const held = await acmeWithVera();
    world = held.world;
    const lookedAt = Date.now();
    expect(await held.isLetIn()).toBe(true);
    await take(held);
    const takenAt = Date.now();

    // Only the clock is faked, and only now: the write above settles on real timers.
    vi.useFakeTimers({ toFake: ["Date"], now: lookedAt + BOUND_MS - 1 });
    const isLetInOnKeptAnswer = await held.isLetIn();
    vi.setSystemTime(takenAt + BOUND_MS);

    // The kept answer shows it is the 30-second bound that refuses her, not the write itself.
    expect(isLetInOnKeptAnswer).toBe(true);
    expect(await held.isLetIn()).toBe(false);
  });
});
