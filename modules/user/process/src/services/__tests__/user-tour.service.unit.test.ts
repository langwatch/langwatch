/** The page tours a person closed, kept with the account. Spec: modules/user/specs/user.feature */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { MemoryUserRepositories } from "../../repositories/memory/memory.user.repositories.ts";
import { UserTourService } from "../user-tour.service.ts";

const TOUR = "online_evaluation_editor" as const;

async function setUp() {
  const { users } = MemoryUserRepositories.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const personOf = (email: string) =>
    users.createPasskeyUser({ email, issuer: "local:passkey", emailVerified: true });
  return {
    users,
    tours: UserTourService.create({ repository: users }),
    sam: await personOf("sam@acme.com"),
    kim: await personOf("kim@acme.com"),
  };
}

describe("UserTourService", () => {
  /** @scenario "A page tour a person closed stays closed on every project and device" */
  it("stores a closed tour once, for that person alone", async () => {
    const { users, tours, sam, kim } = await setUp();
    await expect(tours.getDismissed({ id: sam.id })).resolves.toEqual({ tours: [] });

    await tours.dismiss({ id: sam.id, tour: TOUR });
    await expect(tours.dismiss({ id: sam.id, tour: TOUR })).resolves.toEqual({ tours: [TOUR] });

    await expect(users.findDismissedTours(sam.id)).resolves.toEqual([TOUR]);
    await expect(tours.getDismissed({ id: kim.id })).resolves.toEqual({ tours: [] });
  });

  it("leaves out a tour this release does not know", async () => {
    const { users, tours, sam } = await setUp();
    await users.addDismissedTour({ id: sam.id, tour: "from_another_release" });
    await expect(tours.getDismissed({ id: sam.id })).resolves.toEqual({ tours: [] });
  });
});
