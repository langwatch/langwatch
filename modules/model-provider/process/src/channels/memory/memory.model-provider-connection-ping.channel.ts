import {
  ModelProviderConnectionPing,
  type ModelProviderPingReply,
  type ModelProviderPingRequest,
} from "../model-provider-connection-ping.channel.ts";

type ScriptedReply =
  | ModelProviderPingReply
  | ((request: ModelProviderPingRequest) => ModelProviderPingReply);

/** A scripted reply to every ping, keeping what it was sent, for suites with no vendor. */
export class MemoryModelProviderConnectionPingChannel extends ModelProviderConnectionPing {
  readonly sent: ModelProviderPingRequest[] = [];

  private constructor(private readonly reply: ScriptedReply) {
    super();
  }

  static create(
    reply: ScriptedReply = { outcome: "generated" },
  ): MemoryModelProviderConnectionPingChannel {
    return new MemoryModelProviderConnectionPingChannel(reply);
  }

  async ping(request: ModelProviderPingRequest): Promise<ModelProviderPingReply> {
    this.sent.push(request);
    return typeof this.reply === "function" ? this.reply(request) : this.reply;
  }
}
