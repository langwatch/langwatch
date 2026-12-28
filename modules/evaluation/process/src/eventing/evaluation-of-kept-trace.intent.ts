import type { Command, CommandHandler, Event } from "@langwatch/eventing";

import type { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";

/**
 * A command that records an evaluation, in front of its own handler: one of a trace deleted
 * forever appends no event, so nothing of it is stored or projected (ADR-217 §9).
 */
export class EvaluationOfKeptTraceCommand<
  Data extends { traceId?: string | undefined },
  Recorded extends Event,
> implements CommandHandler<Command<Data>, Recorded> {
  private constructor(
    private readonly handler: CommandHandler<Command<Data>, Recorded>,
    private readonly erasedTraces: Pick<EvaluationErasedTraceService, "isErased">,
  ) {}

  static create<Data extends { traceId?: string | undefined }, Recorded extends Event>({
    handler,
    erasedTraces,
  }: {
    handler: CommandHandler<Command<Data>, Recorded>;
    erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
  }): EvaluationOfKeptTraceCommand<Data, Recorded> {
    return new EvaluationOfKeptTraceCommand(handler, erasedTraces);
  }

  async handle(command: Command<Data>): Promise<Recorded[]> {
    const { tenantId, data } = command;
    if (await this.erasedTraces.isErased({ tenantId, traceId: data.traceId })) return [];
    return this.handler.handle(command);
  }
}
