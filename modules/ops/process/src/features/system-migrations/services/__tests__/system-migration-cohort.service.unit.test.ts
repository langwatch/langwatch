import type { SystemMigration } from "@langwatch/system-migrations";
import { describe, expect, it } from "vitest";

import type {
  OrganizationDataplane,
  OrganizationDataplaneResolver,
} from "../../../../app/ops.app.ts";
import { SystemMigrationCohortService } from "../system-migration-cohort.service.ts";

/** The routing table as a fake: organizations it names are on their own instance. */
class FakeDataplane implements OrganizationDataplaneResolver {
  readonly asked: string[] = [];

  constructor(private readonly endpoints: Record<string, string>) {}

  dataplaneFor(organizationId: string): OrganizationDataplane {
    this.asked.push(organizationId);
    const endpoint = this.endpoints[organizationId];
    return endpoint === undefined ? { kind: "no-own-route" } : { kind: "private", endpoint };
  }
}

const migrationOf = (name: string, enrolledAutomatically: boolean): SystemMigration => ({
  name,
  title: name,
  description: "A migration under test.",
  requiresOperatorConfirmation: false,
  runsAutomaticallyOnSelfHosted: true,
  enrolledAutomatically,
  migrateTenant: () => Promise.resolve({ status: "finalized" } as never),
});

const cohortOf = ({
  automatic,
  enrolled = new Map<string, ReadonlySet<string>>(),
  dataplane,
}: {
  automatic: boolean;
  enrolled?: ReadonlyMap<string, ReadonlySet<string>>;
  dataplane: FakeDataplane;
}) =>
  SystemMigrationCohortService.create({
    isSaaS: true,
    enrolled,
    migrations: [migrationOf("identity-backfill", automatic)],
    dataplane,
  });

describe("given a cloud installation computing an organization cohort", () => {
  describe("when the migration is declared enrolled automatically", () => {
    /** @scenario "An automatic cohort includes a private-dataplane organization" */
    it("admits an organization on its own data plane, and names the endpoint", () => {
      const dataplane = new FakeDataplane({
        org_isolated_inc: "https://clickhouse.isolated.example:8443",
      });

      const admission = cohortOf({ automatic: true, dataplane }).admits({
        organizationId: "org_isolated_inc",
        migrationName: "identity-backfill",
      });

      expect(admission).toEqual({
        admitted: true,
        dataplane: { kind: "private", endpoint: "https://clickhouse.isolated.example:8443" },
      });
      expect(dataplane.asked).toEqual(["org_isolated_inc"]);
    });

    it("admits an organization without a route of its own, and never says it is on the shared server", () => {
      const admission = cohortOf({
        automatic: true,
        dataplane: new FakeDataplane({}),
      }).admits({ organizationId: "org_acme", migrationName: "identity-backfill" });

      expect(admission).toEqual({ admitted: true, dataplane: { kind: "no-own-route" } });
    });
  });

  describe("when the migration is paced by enrollment", () => {
    it("leaves out an organization nobody enrolled, whatever its data plane", () => {
      const dataplane = new FakeDataplane({ org_isolated_inc: "https://ch.example:8443" });

      const admission = cohortOf({ automatic: false, dataplane }).admits({
        organizationId: "org_isolated_inc",
        migrationName: "identity-backfill",
      });

      expect(admission.admitted).toBe(false);
    });

    it("admits an organization an operator enrolled, on its own data plane", () => {
      const dataplane = new FakeDataplane({ org_isolated_inc: "https://ch.example:8443" });

      const admission = cohortOf({
        automatic: false,
        enrolled: new Map([["identity-backfill", new Set(["org_isolated_inc"])]]),
        dataplane,
      }).admits({ organizationId: "org_isolated_inc", migrationName: "identity-backfill" });

      expect(admission.admitted).toBe(true);
      expect(admission.dataplane).toEqual({
        kind: "private",
        endpoint: "https://ch.example:8443",
      });
    });
  });
});
