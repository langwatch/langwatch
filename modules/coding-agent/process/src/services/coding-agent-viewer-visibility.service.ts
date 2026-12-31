import type { Authorization, PrincipalRef } from "@langwatch/authorization";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  type CodingAgentViewerVisibility,
  visibilityOf,
} from "../rules/coding-agent-viewer-visibility.rules.ts";

type ReadProof = {
  projectId: string;
  /** The read's proof: the policy is the strictest across it and `projectId` (ADR-177 d9). */
  authorization?: Authorization;
};

/** Resolves one viewer's protections over one project; throws when unresolvable. */
export interface CodingAgentViewerVisibilityReader {
  readVisibility(input: ReadProof & { userId: string }): Promise<CodingAgentViewerVisibility>;
  /** The same for a credential; `null` is a legacy project key. */
  readCredentialVisibility(
    input: ReadProof & { principal: PrincipalRef | null },
  ): Promise<CodingAgentViewerVisibility>;
}

type VisibilityTraces = Pick<TraceApi, "resolveViewerProtections" | "resolveApiKeyProtections">;

/** The same protections the trace surfaces read through, so a session list and its traces agree. */
export class CodingAgentViewerVisibilityService implements CodingAgentViewerVisibilityReader {
  static create(peers: { traces: VisibilityTraces }): CodingAgentViewerVisibilityService {
    return new CodingAgentViewerVisibilityService(peers.traces);
  }

  private constructor(private readonly traces: VisibilityTraces) {}

  async readVisibility(
    input: ReadProof & { userId: string },
  ): Promise<CodingAgentViewerVisibility> {
    return visibilityOf(await this.traces.resolveViewerProtections(input));
  }

  async readCredentialVisibility(
    input: ReadProof & { principal: PrincipalRef | null },
  ): Promise<CodingAgentViewerVisibility> {
    return visibilityOf(await this.traces.resolveApiKeyProtections(input));
  }
}
