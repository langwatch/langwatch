/**
 * The Postgres catalog's per-model override handling: the six formerly-hand-written views, topic
 * clustering internals, the columns the builder refuses and name-rule-dodging columns.
 */

import { describe, expect, it } from "vitest";

import {
  type DerivedPostgresView,
  defineCatalogModel,
} from "../../features/lwql-catalogue/rules/lwql-postgres-catalog-model.rules.ts";
import {
  LWQL_POSTGRES_ALL_OVERRIDES,
  LWQL_POSTGRES_CATALOG,
  LWQL_POSTGRES_CATALOGUE,
} from "../../features/lwql-catalogue/rules/lwql-postgres-view-catalog.rules.ts";
import { LangWatchQLPostgresViewsService } from "../../features/provisioning/services/langwatch-ql-postgres-views.service.ts";
import type { LwqlTableCatalogue } from "../lwql-catalogue.rules.ts";

const postgresViews = LangWatchQLPostgresViewsService.create();

const catalog = LWQL_POSTGRES_CATALOG as readonly DerivedPostgresView[];
const byModel = new Map(catalog.map((view) => [view.postgres!.baseRelation, view]));
const byName = new Map(catalog.map((view) => [view.name, view]));

describe("given the derived Postgres catalog's overrides", () => {
  describe("when the six formerly-hand-written views are derived", () => {
    /** @scenario "A hand-written view is an override on the derived default, not a second definition" */
    it("produces each one exactly once under its unchanged exposed names", () => {
      const legacy: Record<string, Record<string, string>> = {
        annotations: {
          TenantId: "projectId",
          AnnotationId: "id",
          TraceId: "traceId",
          IsThumbsUp: "isThumbsUp",
          CreatedAt: "createdAt",
          UpdatedAt: "updatedAt",
        },
        projects: {
          TenantId: "id",
          ProjectName: "name",
          ProjectSlug: "slug",
          CreatedAt: "createdAt",
        },
        prompts: {
          TenantId: "projectId",
          PromptId: "id",
          PromptName: "name",
          PromptHandle: "handle",
          CreatedAt: "createdAt",
          DeletedAt: "deletedAt",
        },
        prompt_versions: {
          TenantId: "projectId",
          PromptVersionId: "id",
          PromptId: "configId",
          VersionNumber: "version",
          CreatedAt: "createdAt",
        },
        experiments: {
          TenantId: "projectId",
          ExperimentId: "id",
          ExperimentName: "name",
          ExperimentSlug: "slug",
          ExperimentType: "type",
          CreatedAt: "createdAt",
          ArchivedAt: "archivedAt",
        },
        batch_evaluations: {
          TenantId: "projectId",
          BatchEvaluationId: "id",
          ExperimentId: "experimentId",
          DatasetId: "datasetId",
          Cost: "cost",
          CreatedAt: "createdAt",
        },
      };
      for (const [name, columns] of Object.entries(legacy)) {
        const view = byName.get(name);
        expect(view, `${name} should be derived`).toBeDefined();
        expect(catalog.filter((entry) => entry.name === name)).toHaveLength(1);
        for (const [exposed, source] of Object.entries(columns)) {
          const column = view!.columns.find((entry) => entry.name === exposed);
          expect(column?.sourceColumns, `${name}.${exposed} keeps reading ${source}`).toEqual([
            source,
          ]);
        }
      }
      // The legacy Cost column still carries its USD unit and cost gate.
      const cost = byName
        .get("batch_evaluations")!
        .columns.find((column) => column.name === "Cost")!;
      expect(cost.unit).toBe("USD");
      expect(cost.gates).toEqual(["cost:view"]);
    });
  });

  describe("when the topics view is derived", () => {
    /** @scenario "Topic clustering internals are not exposed" */
    it("exposes the name and hierarchy, not the clustering internals", () => {
      const columns = byName.get("topics")!.columns.map((column) => column.name);
      expect(columns).toContain("TopicId");
      expect(columns).toContain("TopicName");
      expect(columns).toContain("ParentTopicId");
      expect(columns).toContain("TenantId");
      expect(columns).not.toContain("Centroid");
      expect(columns).not.toContain("EmbeddingsModel");
      expect(columns).not.toContain("P95Distance");
    });
  });

  describe("when a catalogue entry exposes what the builder refuses", () => {
    const projects = LWQL_POSTGRES_CATALOGUE.projects;
    const build = (columns: LwqlTableCatalogue["columns"]) => () =>
      defineCatalogModel({
        name: "projects",
        table: { sourceTable: "Project", columns: { ...projects.columns, ...columns } },
        overrides: LWQL_POSTGRES_ALL_OVERRIDES,
      });

    /** @scenario "A catalogue entry exposing a stripped column fails the build" */
    it("refuses a secret-named field, even renamed", () => {
      expect(build({ apiKey: "inherit" })).toThrow(/exposes "apiKey": secret material/);
      expect(build({ Key: { source: "apiKey" } })).toThrow(/exposes "Key": secret material/);
    });

    it("refuses an entry naming a field the model does not have", () => {
      expect(build({ notARealColumn: "inherit" })).toThrow(/names "notARealColumn"/);
    });

    it("refuses a TenantId that reads anything but the tenant's own field", () => {
      expect(build({ TenantId: { source: "teamId" } })).toThrow(/must declare TenantId/);
    });

    it("refuses a column access of anyOf, which a gate list cannot carry", () => {
      const access = { anyOf: ["project:update", "cost:view"] } as const;
      expect(build({ S3Bucket: { source: "s3Bucket", access } })).toThrow(/declares anyOf/);
    });
  });

  describe("when a sensitive column dodges the name rules", () => {
    /** How the derived view treats `source`: recorded as stripped, and whether it is exposed. */
    const strippingOf = ({ baseRelation, source }: { baseRelation: string; source: string }) => {
      const view = byModel.get(baseRelation);
      return {
        column: `${baseRelation}.${source}`,
        derived: view !== undefined,
        recordedAsStripped: view?.skipColumns[source] !== undefined,
        exposed: view?.columns.some((column) => column.sourceColumns.includes(source)) ?? false,
      };
    };
    const stripped = (column: string) => ({
      column,
      derived: true,
      recordedAsStripped: true,
      exposed: false,
    });

    it("strips GithubPullRequest.authorLogin, a raw external-person handle", () => {
      expect(strippingOf({ baseRelation: "GithubPullRequest", source: "authorLogin" })).toEqual(
        stripped("GithubPullRequest.authorLogin"),
      );
    });

    it("strips ModelProvider.customKeys by the plural-key suffix rule", () => {
      const view = byModel.get("ModelProvider")!;
      expect(view.columns.some((column) => column.name === "CustomKeys")).toBe(false);
      expect(view.skipColumns.customKeys).toBeDefined();
    });

    it("strips DiscoveredPerson raw external identity", () => {
      expect(strippingOf({ baseRelation: "DiscoveredPerson", source: "rawActorId" })).toEqual(
        stripped("DiscoveredPerson.rawActorId"),
      );
      expect(strippingOf({ baseRelation: "DiscoveredPerson", source: "displayText" })).toEqual(
        stripped("DiscoveredPerson.displayText"),
      );
    });

    it("strips IngestionSource credential-bearing config", () => {
      expect(strippingOf({ baseRelation: "IngestionSource", source: "parserConfig" })).toEqual(
        stripped("IngestionSource.parserConfig"),
      );
      expect(strippingOf({ baseRelation: "IngestionSource", source: "pollerCursor" })).toEqual(
        stripped("IngestionSource.pollerCursor"),
      );
    });

    it("strips the credential- and identity-bearing bodies the catalogue omits", () => {
      for (const [baseRelation, source] of [
        ["Agent", "config"],
        ["Trigger", "actionParams"],
        ["AnomalyRule", "destinationConfig"],
        ["GithubInstallation", "accountLogin"],
      ] as const) {
        expect(strippingOf({ baseRelation, source })).toEqual(
          stripped(`${baseRelation}.${source}`),
        );
      }
    });

    it("strips ModelProvider.extraHeaders, raw provider auth headers", () => {
      expect(strippingOf({ baseRelation: "ModelProvider", source: "extraHeaders" })).toEqual(
        stripped("ModelProvider.extraHeaders"),
      );
    });
  });

  describe("when the ingestion templates view is derived", () => {
    /** @scenario "LWQL reads a template's OTTL rules only with aiTools:manage" */
    it("gates the OTTL rules column behind aiTools:manage", () => {
      const ottl = byModel
        .get("IngestionTemplate")!
        .columns.find((column) => column.name === "OttlRules")!;

      expect(ottl.gates).toContain("aiTools:manage");
    });
  });

  describe("when a model's own repository enforces per-user visibility", () => {
    const LANGY_MODELS = [
      "LangyConversationProjection",
      "LangyConversationTurnProjection",
      "LangyMessageProjection",
      "LangyTurnRequest",
      "LangyActiveTurn",
    ];

    /** @scenario "Per-user visibility is enforced at the approved view" */
    it("carries a rowFilter referencing the base alias on every Langy view", () => {
      for (const baseRelation of LANGY_MODELS) {
        const view = byModel.get(baseRelation)!;
        expect(view.postgres?.rowFilter, `${baseRelation} should carry a rowFilter`).toBeDefined();
        expect(view.postgres!.rowFilter).toContain('"m".');
      }
    });

    it("drops a team conversation from every Langy view, shared flag or not (ADR-232)", () => {
      for (const baseRelation of LANGY_MODELS) {
        expect(byModel.get(baseRelation)!.postgres!.rowFilter).toContain(
          `"visibility" IS DISTINCT FROM 'team'`,
        );
      }
    });

    /** @scenario "Per-user visibility is enforced at the approved view" */
    it("renders the rowFilter into the approved view's WHERE clause", () => {
      const statements = postgresViews.approvedViewStatements({
        schema: "public",
      });
      for (const baseRelation of LANGY_MODELS) {
        const view = byModel.get(baseRelation)!;
        const statement = statements.find((entry) =>
          entry.includes(`"${view.postgres!.approvedView}"`),
        );
        expect(statement, `${baseRelation}'s approved-view DO block`).toBeDefined();
        expect(statement).toContain("\nWHERE (");
      }
    });
  });

  describe("when a budget view could show usage tied to one person", () => {
    const statementOf = (baseRelation: string) => {
      const view = byModel.get(baseRelation)!;
      return postgresViews
        .approvedViewStatements({ schema: "public" })
        .find((entry) => entry.includes(`"${view.postgres!.approvedView}"`));
    };
    const personalKeyOf = (keyColumn: string) =>
      `EXISTS (\n` +
      `  SELECT 1 FROM "public"."VirtualKey" AS "vk"\n` +
      `  WHERE "vk"."id" = ${keyColumn}\n` +
      `    AND (\n` +
      `      "vk"."principalUserId" IS NOT NULL\n` +
      `      OR "vk"."mintedAsPersonal"\n` +
      `      OR (left("vk"."createdById", 4) <> 'svc_' AND left("vk"."createdById", 7) <> 'system:'\n` +
      `        AND NOT EXISTS (\n` +
      `        SELECT 1 FROM "public"."User" AS "u" WHERE "u"."id" = "vk"."createdById"\n` +
      `      ))\n` +
      `    )\n` +
      `)`;

    /** @scenario "The budget views return no rows for personal keys or person-scoped budgets, for any reader" */
    it("leaves a personal key's ledger rows and a person's budget's ledger rows out, for every caller", () => {
      const statement = statementOf("GatewayBudgetLedger");

      expect(statement).toContain(`\nWHERE ((NOT ${personalKeyOf(`"m"."virtualKeyId"`)}) AND (`);
      expect(statement).toContain(
        `NOT EXISTS (\n` +
          `  SELECT 1 FROM "public"."GatewayBudget" AS "b"\n` +
          `  WHERE "b"."id" = "m"."budgetId"\n` +
          `    AND "b"."scopeType" IN ('PRINCIPAL')\n` +
          `)`,
      );
    });

    /** The budget `alias` names is one member's or a personal key's, or caps its end users. */
    const personalBudgetOf = (alias: string) =>
      `${alias}."scopeType" IN ('PRINCIPAL') OR ` +
      `(${alias}."scopeType" IN ('VIRTUAL_KEY', 'ATTRIBUTED_USER') AND ` +
      `${personalKeyOf(`${alias}."scopeId"`)})`;

    /** @scenario "The budget views return no rows for personal keys or person-scoped budgets, for any reader" */
    it("leaves budgets scoped to one member or to a personal key, or over a personal key's end users, out for every caller", () => {
      expect(statementOf("GatewayBudget")).toContain(`\nWHERE (NOT (${personalBudgetOf(`"m"`)}))`);
    });

    /** @scenario "The budget views return no rows for personal keys or person-scoped budgets, for any reader" */
    it("keeps the spend of per-end-user budgets through shared keys, whose end users are not members", () => {
      expect(statementOf("GatewayBudgetLedger")).not.toContain("'ATTRIBUTED_USER'");
    });

    /** @scenario "The budget views return no rows for personal keys or person-scoped budgets, for any reader" */
    it("leaves out the bucket boundaries of every budget gateway_budgets leaves out", () => {
      expect(statementOf("GatewayBudgetBucketBoundary")).toContain(
        `\nWHERE (NOT EXISTS (\n` +
          `  SELECT 1 FROM "public"."GatewayBudget" AS "b"\n` +
          `  WHERE "b"."id" = "m"."budgetId"\n` +
          `    AND (${personalBudgetOf(`"b"`)})\n` +
          `))`,
      );
    });

    /** @scenario "A key with no owner whose creator's account is gone counts as personal, unless a machine created it" */
    it("counts a key whose creator's account is gone as personal, but never a machine-created one", () => {
      for (const baseRelation of ["GatewayBudgetLedger", "GatewayBudget"]) {
        const statement = statementOf(baseRelation);
        expect(statement, baseRelation).toContain(`left("vk"."createdById", 4) <> 'svc_'`);
        expect(statement, baseRelation).toContain(`left("vk"."createdById", 7) <> 'system:'`);
        expect(statement, baseRelation).toContain(
          `NOT EXISTS (\n        SELECT 1 FROM "public"."User" AS "u"`,
        );
      }
    });

    /** @scenario "The budget views return no rows for personal keys or person-scoped budgets, for any reader" */
    it("says so in each view's description", () => {
      expect(byName.get("gateway_budget_ledgers")?.description).toContain(
        "Spend through a personal key, or against a budget scoped to one member, is not queryable.",
      );
      expect(byName.get("gateway_budgets")?.description).toContain(
        "Budgets scoped to one member or to a personal key, or capping each end user of a personal key, are not queryable.",
      );
      expect(byName.get("gateway_budget_bucket_boundaries")?.description).toContain(
        "Boundaries of a budget that gateway_budgets leaves out are not queryable either.",
      );
      for (const view of ["gateway_budgets", "gateway_budget_ledgers"]) {
        expect(byName.get(view)?.description, view).toContain(
          "This holds for every reader, holders of virtualKeys:viewOtherPersonal included;",
        );
      }
    });

    describe("and a realtime session or a change ran through a personal key", () => {
      /** @scenario "The realtime-session and change views return no rows for personal keys, for any reader" */
      it("leaves a personal key's realtime sessions out, for every caller", () => {
        expect(statementOf("GatewayRealtimeSession")).toContain(
          `\nWHERE (NOT ${personalKeyOf(`"m"."virtualKeyId"`)});`,
        );
      });

      /** @scenario "The realtime-session and change views return no rows for personal keys, for any reader" */
      it("leaves out a personal key's changes and those of a budget gateway_budgets leaves out", () => {
        const statement = statementOf("GatewayChangeEvent");

        expect(statement).toContain(`\nWHERE ((NOT ${personalKeyOf(`"m"."virtualKeyId"`)}) AND (`);
        expect(statement).toContain(
          `NOT EXISTS (\n` +
            `  SELECT 1 FROM "public"."GatewayBudget" AS "b"\n` +
            `  WHERE "b"."id" = "m"."budgetId"\n` +
            `    AND (${personalBudgetOf(`"b"`)})\n` +
            `)`,
        );
      });

      /** @scenario "The realtime-session and change views return no rows for personal keys, for any reader" */
      it("says so in each view's description", () => {
        expect(byName.get("gateway_realtime_sessions")?.description).toContain(
          "Sessions through a personal key are not queryable.",
        );
        expect(byName.get("gateway_change_events")?.description).toContain(
          "Changes to a personal key, or to a budget that gateway_budgets leaves out, are not queryable.",
        );
      });
    });
  });

  describe("when a board's author set it to Only me", () => {
    const statementOf = (baseRelation: string) => {
      const view = byModel.get(baseRelation)!;
      return postgresViews
        .approvedViewStatements({ schema: "public" })
        .find((entry) => entry.includes(`"${view.postgres!.approvedView}"`));
    };

    /** @scenario "AC171 Scope: an Only me board exists for its author alone" */
    it("leaves the board out of both boards views, for every caller", () => {
      for (const baseRelation of ["Dashboard", "DashboardsV2"]) {
        expect(statementOf(baseRelation), baseRelation).toContain(`("m"."scope" <> 'PRIVATE')`);
      }
    });

    /** @scenario "AC171 Scope: an Only me board exists for its author alone" */
    it("leaves what is placed on it out of the charts and widgets views, and keeps what is on no board", () => {
      for (const [baseRelation, board] of [
        ["CustomGraph", "Dashboard"],
        ["DashboardWidget", "DashboardsV2"],
      ] as const) {
        expect(statementOf(baseRelation), baseRelation).toContain(
          `"m"."dashboardId" IS NULL OR NOT EXISTS (\n` +
            `  SELECT 1 FROM "public"."${board}" AS "d"\n` +
            `  WHERE "d"."id" = "m"."dashboardId"\n` +
            `    AND "d"."projectId" = "m"."projectId"\n` +
            `    AND "d"."scope" = 'PRIVATE'\n` +
            `)`,
        );
      }
    });

    /** @scenario "AC199h Split: the LangWatchQL views leave out the stale copies" */
    it("leaves every srcdoc row out of the custom graphs view", () => {
      expect(statementOf("CustomGraph")).toContain(
        `\nWHERE (("m"."kind" <> 'dashboard_srcdoc') AND (`,
      );
    });

    /** @scenario "AC199h Split: the LangWatchQL views leave out the stale copies" */
    it("leaves a board only DashboardsV2 holds out of the dashboards view, and keeps a mixed one", () => {
      expect(statementOf("Dashboard")).toContain(
        `AND (NOT EXISTS (\n` +
          `  SELECT 1 FROM "public"."DashboardsV2" AS "v"\n` +
          `  WHERE "v"."id" = "m"."id"\n` +
          `    AND "v"."projectId" = "m"."projectId"\n` +
          `) OR EXISTS (\n` +
          `  SELECT 1 FROM "public"."CustomGraph" AS "g"\n` +
          `  WHERE "g"."dashboardId" = "m"."id"\n` +
          `    AND "g"."projectId" = "m"."projectId"\n` +
          `    AND "g"."kind" <> 'dashboard_srcdoc'\n` +
          `))`,
      );
    });
  });
});
