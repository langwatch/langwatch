/**
 * The rows a CLI login leaves in each organization's audit log (ADR-210): the approval when the
 * person approves, a started row per key the exchange or a refresh issues, an ended row at logout.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type { CliLoginReach } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";

import type { CliLoginPart, CliLoginPlannedPart } from "../rules/cli-login.rules.ts";
import type { CliDeviceFlowCollaborators, CliLoginAuditEntry } from "./cli-device-flow.service.ts";

const logger = createLogger("langwatch:auth-cli");

/** Writes a login's audit rows; a row that cannot be written never fails the login. */
export class CliDeviceLoginAuditService {
  static create({ flow }: { flow: CliDeviceFlowCollaborators }): CliDeviceLoginAuditService {
    return new CliDeviceLoginAuditService(flow);
  }

  private constructor(private readonly flow: CliDeviceFlowCollaborators) {}

  /** The approval, in each organization it reaches, the moment the person approves it. */
  async approval({
    userId,
    plan,
    reach,
    management,
  }: {
    userId: string;
    plan: readonly CliLoginPlannedPart[];
    reach: CliLoginReach;
    management: boolean;
  }): Promise<void> {
    for (const part of plan) {
      await this.write({
        organizationId: part.organization_id,
        userId,
        action: "auth.cli_login.approved",
        details: { reach: reach.kind, management },
      });
    }
  }

  /** A row about one part's key: issued at the exchange or a refresh, or ended at logout. */
  async keyRow({
    userId,
    part,
    action,
    deviceLabel,
  }: {
    userId: string;
    part: CliLoginPart;
    action: "auth.cli_login.started" | "auth.cli_login.ended";
    deviceLabel: string;
  }): Promise<void> {
    await this.write({
      organizationId: part.organization_id,
      userId,
      action,
      details: { deviceLabel },
      apiKeyId: part.api_key_id,
    });
  }

  private async write(entry: CliLoginAuditEntry): Promise<void> {
    try {
      await this.flow.audit(entry);
    } catch (error) {
      logger.warn(
        { error, organizationId: entry.organizationId, userId: entry.userId, action: entry.action },
        "[auth-cli] could not write a login's audit row",
      );
    }
  }
}
