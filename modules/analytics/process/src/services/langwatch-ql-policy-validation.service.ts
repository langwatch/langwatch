import type { LangWatchQLProtections, LangWatchQLViolation } from "@langwatch/analytics-contract";
import { createLogger } from "@langwatch/observability";

import { timeWindowReads } from "../rules/langwatch-ql-diagnostics-shape.rules.ts";
import { timeRangeRequiredViolations } from "../rules/langwatch-ql-time-window-hints.rules.ts";
import type {
  AcceptedLangWatchQL,
  LangWatchQLValidation,
} from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LwqlCatalogue } from "../rules/lwql-catalogue.rules.ts";
import type { LangWatchQLAccessRefusalService } from "./langwatch-ql-access-refusal.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "./langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLValidationErrorService } from "./langwatch-ql-validation-errors.service.ts";
import { LangWatchQLValidationService } from "./langwatch-ql-validation.service.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const lwqlValidationErrors = LangWatchQLValidationErrorService.create();
const logger = createLogger("langwatch:analytics:lwql");

type LangWatchQLPolicyValidationDependencies = Readonly<{
  views: readonly LangWatchQLViewDefinition[];
  catalog: LwqlCatalogue;
  /** Marks a refusal that is the caller's own access, for the failure report to skip. */
  accessRefusals: Pick<LangWatchQLAccessRefusalService, "markIfCallerAccess">;
}>;

/** The policy half of validation: what this caller may name, refused with the policy's error. */
export class LangWatchQLPolicyValidationService {
  private readonly validation = LangWatchQLValidationService.create();

  static create(
    dependencies: LangWatchQLPolicyValidationDependencies,
  ): LangWatchQLPolicyValidationService {
    return new LangWatchQLPolicyValidationService(dependencies);
  }

  private constructor(private readonly dependencies: LangWatchQLPolicyValidationDependencies) {}

  validate({
    projectId,
    database,
    protections,
    sql,
    isInstantEvalsEnabled,
  }: {
    readonly projectId: string;
    readonly database: string;
    readonly protections: LangWatchQLProtections;
    readonly sql: string;
    readonly isInstantEvalsEnabled: boolean;
  }): AcceptedLangWatchQL {
    const validation = this.judge({ database, protections, sql, isInstantEvalsEnabled });
    if (!validation.ok) {
      logger.info(
        {
          projectId,
          violations: validation.violations.map((violation) => violation.code),
        },
        "LangWatchQL refused by policy",
      );

      const error = lwqlValidationErrors.forRejection(validation);
      const { views, catalog, accessRefusals } = this.dependencies;
      accessRefusals.markIfCallerAccess({
        error,
        rejection: validation,
        database,
        protections,
        views,
        catalog,
      });
      throw error;
    }

    return validation;
  }

  /**
   * The `TIME_RANGE_REQUIRED` refusals a statement being saved would earn at its run: none when
   * the policy refuses it first, which the run reports on its own terms (analytics ADR-010).
   */
  savedTimeRangeViolations({
    sql,
    database,
    protections,
  }: {
    readonly sql: string;
    readonly database: string;
    readonly protections: LangWatchQLProtections;
  }): LangWatchQLViolation[] {
    // Only the read shape is used, so an eval function is no reason to skip the check.
    const validation = this.judge({ database, protections, sql, isInstantEvalsEnabled: true });
    if (!validation.ok) return [];
    return this.timeRangeViolations({ validation, database, protections });
  }

  /** The walk's verdict on `sql` for this caller, refused or not. */
  private judge({
    database,
    protections,
    sql,
    isInstantEvalsEnabled,
  }: {
    readonly database: string;
    readonly protections: LangWatchQLProtections;
    readonly sql: string;
    readonly isInstantEvalsEnabled: boolean;
  }): LangWatchQLValidation {
    const { views, catalog } = this.dependencies;
    return this.validation.validate({
      sql,
      // The datasets this caller can reach, not every dataset the catalog has. A dataset gated
      // as a whole is absent from the schema endpoint, and `allowedTables` is what makes it
      // *unnameable* rather than merely unlisted: derived from the full catalog, a caller could
      // name a hidden dataset and read its row-policed rows despite holding none of the
      // permissions that dataset requires.
      allowedTables: catalogShapes.allowedTables({
        database,
        views: catalogShapes.visibleViews({ protections, views, catalog }),
      }),
      // Derived from the *full* catalog on purpose: a column of a hidden
      // dataset must stay gated so that naming it unqualified — where no table
      // reference reveals which dataset it came from — is refused too.
      gatedColumns: catalogShapes.gatedColumns({ protections, views }),
      // What would lift each of those, so a refusal can say "you may not see this" apart from
      // "this query is broken". It names a permission, never a value.
      gatedColumnGates: catalogShapes.gatedColumnGates({ protections, views }),
      // An app function returning captured content is as restricted as a
      // column holding it, so the gate reads the same permissions.
      heldPermissions: [...catalogShapes.heldPermissions(protections)],
      isInstantEvalsEnabled,
      defaultDatabase: database,
    });
  }

  /**
   * The `TIME_RANGE_REQUIRED` refusals an accepted statement earns when
   * `release_lwql_require_time_bound` is on: read over the views this caller can see, so a view
   * they cannot see is never confirmed by one (it was refused as `TABLE_NOT_ALLOWED` already).
   */
  timeRangeViolations({
    validation,
    database,
    protections,
  }: {
    readonly validation: AcceptedLangWatchQL;
    readonly database: string;
    readonly protections: LangWatchQLProtections;
  }): LangWatchQLViolation[] {
    const { views, catalog } = this.dependencies;
    return timeRangeRequiredViolations({
      reads: timeWindowReads({
        validation,
        database,
        views: catalogShapes.visibleViews({ protections, views, catalog }),
        // Judges where the bound is written: a keyed floor its flag keeps shut refuses no bound
        // the rewrite would carry into the twin once open.
        keyedFloor: true,
      }),
      gatedColumns: catalogShapes.gatedColumns({ protections, views }),
    });
  }
}
