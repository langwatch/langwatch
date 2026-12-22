import { StaffAccessAuditUnavailableError } from "@langwatch/api";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { StaffAccessScope } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import {
  isStaffAccessFunctionName,
  STAFF_ACCESS_FUNCTION_NAMES,
  STAFF_ACCESS_FUNCTIONS,
  STAFF_ACCESS_PRINCIPAL,
  StaffAccessNotFoundError,
  StaffFunctionBadInputError,
  StaffFunctionNotApprovedError,
  StaffFunctionScopeMismatchError,
  StaffFunctionUnknownError,
  type StaffAccessDoorSession,
  type StaffAccessFunctionAnswer,
  type StaffAccessFunctionList,
  type StaffAccessFunctionName,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { customerAuditAddress } from "../rules/staff-access-audit-address.rules.ts";
import { functionFitsScopes } from "../rules/staff-access-function.rules.ts";
import type { StaffAccessFunctionReadsService } from "./staff-access-function-reads.service.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";

type FunctionDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: StaffAccessEventRepository;
  /** The organization's audit log, which each write function's call is recorded in first. */
  auditLog: Pick<AuditLogApi, "record">;
  reads: StaffAccessFunctionReadsService;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

/**
 * The ops functions (ADR-202, amendment 2026-11-25): lists the registry, and runs one function
 * a live session's approval named. The input is parsed by the function's schema, the trail row
 * is written first, and the output is parsed by its declared schema, so nothing undeclared leaves.
 */
export class StaffAccessFunctionService {
  private constructor(private readonly deps: FunctionDeps) {}

  static create(deps: FunctionDeps): StaffAccessFunctionService {
    return new StaffAccessFunctionService(deps);
  }

  listFunctions(): StaffAccessFunctionList {
    const items = STAFF_ACCESS_FUNCTION_NAMES.map((name) => {
      const declared = STAFF_ACCESS_FUNCTIONS[name];
      return {
        name,
        title: declared.title,
        scope: declared.scope,
        answers: declared.answers,
        personal: "personal" in declared && declared.personal === true,
        inputSchema: z.toJSONSchema(declared.input, { io: "input" }) as Record<string, unknown>,
      };
    });
    return { items, total: items.length, truncated: false, nextCursor: null };
  }

  /**
   * @throws {StaffFunctionUnknownError} for a name the registry does not hold
   * @throws {StaffFunctionNotApprovedError} for a function the approval did not name
   * @throws {StaffFunctionBadInputError} for an input its schema refuses, after its trail row
   * @throws {StaffAccessAuditUnavailableError} when the trail row could not be written
   */
  async callFunction({
    session,
    name,
    input,
    signal,
  }: {
    session: StaffAccessDoorSession;
    name: string;
    input: unknown;
    signal?: AbortSignal | undefined;
  }): Promise<StaffAccessFunctionAnswer> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    if (!isStaffAccessFunctionName(name)) {
      throw new StaffFunctionUnknownError({ names: STAFF_ACCESS_FUNCTION_NAMES });
    }
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (!row) throw new StaffAccessNotFoundError();
    if (!row.functions.includes(name)) throw new StaffFunctionNotApprovedError();
    const { organizationId } = callScopeOf({ name, row });
    const parsed = STAFF_ACCESS_FUNCTIONS[name].input.safeParse(input ?? {});
    const trailed = parsed.success
      ? JSON.stringify(this.deps.reads.trailInputOf({ name, input: parsed.data }))
      : null;
    const eventId = await this.trail({ session, row, name, input: trailed, organizationId });
    const startedAt = this.deps.now();
    const finish = (
      status: number,
      errorCode: string | null,
      answered: { rowCount?: number; projectId?: string } = {},
    ) =>
      this.deps.events
        .finish({
          id: eventId,
          status,
          errorCode,
          durationMs: this.deps.now().epochMilliseconds - startedAt.epochMilliseconds,
          ...answered,
        })
        .catch(() => undefined);
    if (!parsed.success) {
      const refused = new StaffFunctionBadInputError({
        issues: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      });
      await finish(refused.httpStatus, refused.code);
      this.deps.refusals.markWritten(refused);
      throw refused;
    }
    try {
      if (organizationId) await this.auditWrite({ session, row, name, organizationId });
      const raw = await this.deps.reads.run({
        name,
        input: parsed.data,
        organizationId,
        at: startedAt,
        call: {
          requestId: row.id,
          approverUserId: row.ownerUserId,
          eventId,
          signal,
          scopes: row.scopes as StaffAccessScope[],
          spendApproved: row.spendApproved,
          accessExpiresAt: row.accessExpiresAt,
          isSessionLive: () => this.isSessionLive({ requestId: row.id }),
        },
      });
      const output = STAFF_ACCESS_FUNCTIONS[name].output.parse(raw) as unknown;
      const rows = rowCountOf(output);
      // Only a call that answered for an organization named a project of it.
      const projectId = organizationId ? projectIdOf(parsed.data) : undefined;
      await finish(200, null, {
        rowCount: rows,
        ...(projectId === undefined ? {} : { projectId }),
      });
      return { name, rows, output };
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish(handled?.httpStatus ?? 500, handled?.code ?? null);
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  private async isSessionLive({ requestId }: { requestId: string }): Promise<boolean> {
    const [current] = await this.deps.requests.findById({ id: requestId });
    return current?.status === "redeemed" && current.revokedAt === null;
  }

  /** A write function's call in the organization's own audit log, before it runs (ADR-202). */
  private async auditWrite({
    session,
    row,
    name,
    organizationId,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow;
    name: StaffAccessFunctionName;
    organizationId: string;
  }): Promise<void> {
    if (!("writes" in STAFF_ACCESS_FUNCTIONS[name])) return;
    try {
      await this.deps.auditLog.record({
        organizationId,
        userId: row.ownerUserId,
        actorUserId: row.ownerUserId,
        action: "staffAccess.write",
        targetKind: "staffAccess",
        targetId: row.id,
        ...customerAuditAddress({ address: session.ipAddress }),
        ...(session.userAgent ? { userAgent: session.userAgent } : {}),
        metadata: {
          principal: STAFF_ACCESS_PRINCIPAL,
          approvedBy: { id: row.ownerUserId },
          reason: row.reason,
          operation: "staffAccess.callFunction",
          functionName: name,
        },
      });
    } catch {
      throw new StaffAccessAuditUnavailableError();
    }
  }

  private async trail({
    session,
    row,
    name,
    input,
    organizationId,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow;
    name: StaffAccessFunctionName;
    /** Null for an input its schema refused: the row then names the function alone. */
    input: string | null;
    organizationId: string | null;
  }): Promise<string> {
    const id = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id,
        requestId: row.id,
        at: this.deps.now(),
        method: "POST",
        path: `/api/staff-access/functions/${name}`,
        operation: "staffAccess.callFunction",
        functionName: name,
        functionInput: input,
        rowCount: null,
        permissions: [],
        organizationId,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch {
      throw new StaffAccessAuditUnavailableError();
    }
    return id;
  }
}

function projectIdOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null || !("projectId" in input)) return undefined;
  return typeof input.projectId === "string" ? input.projectId : undefined;
}

/** A page answers its items; any other answer is one row. */
function rowCountOf(output: unknown): number {
  if (typeof output === "object" && output !== null && "items" in output) {
    const { items } = output as { items: unknown };
    if (Array.isArray(items)) return items.length;
  }
  return 1;
}

/**
 * Where an approved call answers: its organization, or null for a platform or lookup function.
 * @throws {StaffFunctionScopeMismatchError} when the approval's scopes do not reach the function
 */
function callScopeOf({
  name,
  row,
}: {
  name: StaffAccessFunctionName;
  row: StaffAccessRequestRow;
}): { organizationId: string | null } {
  const isOrg = STAFF_ACCESS_FUNCTIONS[name].scope === "org";
  const organizationId = isOrg ? row.organizationId : null;
  const scopes = row.scopes as StaffAccessScope[];
  if (!functionFitsScopes({ name, scopes }) || (isOrg && !organizationId)) {
    throw new StaffFunctionScopeMismatchError({ name });
  }
  return { organizationId };
}
