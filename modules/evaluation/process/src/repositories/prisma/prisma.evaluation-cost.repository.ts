import type { EvaluationCostRecord } from "@langwatch/evaluation-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import { isUniqueConstraintError } from "@langwatch/prisma-client/errors";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { toDate, Temporal } from "@langwatch/time";
import { z } from "zod";

import {
  EvaluationCostAlreadyRecordedError,
  type EvaluationCostReference,
  type EvaluationCostRepository,
  type EvaluationCostRow,
  type EvaluationMonitorSpend,
} from "../evaluation-cost.repository.ts";

const costIdSelect = { id: true } as const;

type MonitorSpendWindow = Readonly<{
  projectId: string;
  monitorId: string;
  capDay: string;
  from: number;
  to: number;
}>;

/** A monitor's online runs that spent and count toward `capDay`, written in `[from, to)`. */
function monitorSpendWhere(input: MonitorSpendWindow) {
  return {
    projectId: input.projectId,
    costType: "TRACE_CHECK" as const,
    referenceType: "CHECK" as const,
    referenceId: input.monitorId,
    amount: { gt: 0 },
    extraInfo: { path: ["daily_cap_day"], equals: input.capDay },
    createdAt: {
      gte: toDate(Temporal.Instant.fromEpochMilliseconds(input.from)),
      lt: toDate(Temporal.Instant.fromEpochMilliseconds(input.to)),
    },
  };
}

const prismaJsonInputSchema = z.custom<Prisma.InputJsonValue>((value) => value !== null);

/** An absent field (`trace_id` outside a trace) is dropped, as the JSON column stores it. */
function jsonInput(value: Record<string, unknown>): Prisma.InputJsonValue {
  return prismaJsonInputSchema.parse(z.json().parse(JSON.parse(JSON.stringify(value))));
}

export class PrismaEvaluationCostRepository
  extends PrismaRepository.for("Cost")
  implements EvaluationCostRepository
{
  static readonly create = this.factory((prisma) => new PrismaEvaluationCostRepository(prisma));

  async create(input: EvaluationCostRow): Promise<void> {
    try {
      await this.prisma.cost.create({
        data: {
          id: input.id,
          projectId: input.projectId,
          // Spelled rather than imported: a value import of the generated enum
          // puts the Prisma client's own module on this package's graph.
          costType: input.isGuardrail ? "GUARDRAIL" : "TRACE_CHECK",
          costName: input.evaluatorName,
          referenceType: "CHECK",
          referenceId: input.evaluatorId,
          amount: input.amount,
          currency: input.currency,
          extraInfo: {
            trace_id: input.traceId,
            ...(input.capDay === undefined ? {} : { daily_cap_day: input.capDay }),
          },
        },
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;

      throw new EvaluationCostAlreadyRecordedError(input.id);
    }
  }

  async createEntry(input: EvaluationCostRecord): Promise<void> {
    await this.prisma.cost.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        costType: input.costType,
        costName: input.costName,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        amount: input.amount,
        currency: input.currency,
        extraInfo: input.extraInfo === undefined ? undefined : jsonInput(input.extraInfo),
      },
    });
  }

  async findById(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluationCostReference | undefined> {
    const row = await this.prisma.cost.findFirst({
      where: { id: input.id, projectId: input.projectId },
      select: costIdSelect,
    });

    return row ?? undefined;
  }

  async sumMonitorSpend(input: {
    projectId: string;
    monitorId: string;
    capDay: string;
    from: number;
    to: number;
  }): Promise<EvaluationMonitorSpend> {
    const result = await this.prisma.cost.aggregate({
      where: monitorSpendWhere(input),
      _sum: { amount: true },
      _count: { _all: true },
    });

    return { amount: result._sum.amount ?? 0, calls: result._count._all };
  }

  async findMonitorSpendIds(input: MonitorSpendWindow): Promise<string[]> {
    const rows = await this.prisma.cost.findMany({
      where: monitorSpendWhere(input),
      select: costIdSelect,
    });
    return rows.map((row) => row.id);
  }
}
