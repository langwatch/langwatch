import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

const EDITOR_FLAG = "release_online_evaluations_editor" as const;

/** A project a topic step leaves as it is; a later pass looks at it again. */
export type MoveHold = {
  status: "migrated";
  heldReason: "person" | "pending";
  report: Record<string, unknown>;
};

type TopicMoveHoldDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
}>;

type ProjectScope = Readonly<{ projectId: string; organizationId: string }>;

/** Which projects the topic steps wait for: those whose online evaluations editor is not on. */
export class TopicMoveHoldService {
  static create(deps: TopicMoveHoldDeps): TopicMoveHoldService {
    return new TopicMoveHoldService(deps);
  }

  private constructor(private readonly deps: TopicMoveHoldDeps) {}

  /** Whether the editor flag is off for the project, which stops its batch windows (ADR-261). */
  async isEditorOff(project: ProjectScope): Promise<boolean> {
    return (await this.editorState(project)) === "off";
  }

  /** One hold while the editor flag is off (a person turns it on) or unreadable; none when on. */
  async holdsOf(project: ProjectScope): Promise<MoveHold[]> {
    const state = await this.editorState(project);
    if (state === "on") return [];
    return [
      state === "off"
        ? {
            status: "migrated",
            heldReason: "person",
            report: { reason: "online_evaluations_editor_off" },
          }
        : {
            status: "migrated",
            heldReason: "pending",
            report: { reason: "flag_unreadable", flag: EDITOR_FLAG },
          },
    ];
  }

  private editorState({ projectId, organizationId }: ProjectScope) {
    const scope = { kind: "project", projectId, organizationId } as const;
    return this.deps.flags.resolveEnabledState(EDITOR_FLAG, scope);
  }
}
