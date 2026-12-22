import type { LangyLocalWorkspaceChannel } from "./langy-local-workspace.channel.ts";
import type { LangyTurnHolder, LangyWorker } from "./langy-worker.channel.ts";

/** Every channel langy holds, as the container hands them to the module class. */
export interface LangyChannels {
  readonly worker: LangyWorker;
  /** The same manager, asked whether a worker still holds a silent turn. */
  readonly turnHolder: LangyTurnHolder;
  /** What one pod tells the pod holding a conversation's folder. */
  readonly workspace: LangyLocalWorkspaceChannel;
}
