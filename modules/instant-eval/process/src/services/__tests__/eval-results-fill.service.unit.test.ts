/**
 * The fill behind instant-eval:fill-eval-results-by-question, over a recording store: partition
 * by partition, halving a partition that is too large, resuming from its saved progress.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import { describe, expect, it } from "vitest";

import type {
  EvalResultsFillCopy,
  EvalResultsFillRepository,
  EvalResultsFillTarget,
} from "../../repositories/eval-results-fill.repository.ts";
import {
  EvalResultsFillService,
  type EvalResultsFillProgress,
} from "../eval-results-fill.service.ts";

type Store = {
  partitions: readonly string[];
  filled?: boolean;
  unreadable?: boolean;
  /** Per partition, the slices below which its copy is too large. */
  fitsIn?: Readonly<Record<string, number>>;
  /** Per partition, how many copies fail for another reason before one passes. */
  flaky?: Readonly<Record<string, number>>;
};

/** Records every copy as `target partition slice/slices`, every mark, and each step in order. */
class RecordingCopies implements EvalResultsFillRepository {
  readonly copies: string[] = [];
  readonly marked: string[] = [];
  readonly steps: string[] = [];
  private readonly failures = new Map<string, number>();

  constructor(private readonly stores: Readonly<Record<string, Store>>) {}

  targets(): readonly EvalResultsFillTarget[] {
    return Object.keys(this.stores).map((key) =>
      key === "shared" ? { key } : { key, organizationId: key },
    );
  }

  partitions({ target }: { target: EvalResultsFillTarget }): Promise<string[]> {
    const store = this.storeOf(target);
    if (store.unreadable) return Promise.reject(new Error("connection refused"));
    return Promise.resolve([...store.partitions]);
  }

  copy({
    target,
    partition,
    slice,
    slices,
  }: {
    target: EvalResultsFillTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<EvalResultsFillCopy> {
    const store = this.storeOf(target);
    this.copies.push(`${target.key} ${partition} ${slice}/${slices}`);
    this.steps.push(`copy ${target.key} ${partition} ${slice}/${slices}`);
    if (slices < (store.fitsIn?.[partition] ?? 1)) {
      const error = new Error("MEMORY_LIMIT_EXCEEDED");
      return Promise.resolve({ ok: false, error, isTooLarge: true });
    }
    const failed = this.failures.get(partition) ?? 0;
    if (failed < (store.flaky?.[partition] ?? 0)) {
      this.failures.set(partition, failed + 1);
      return Promise.resolve({ ok: false, error: new Error("socket hang up"), isTooLarge: false });
    }
    return Promise.resolve({ ok: true });
  }

  isFilled({ target }: { target: EvalResultsFillTarget }): Promise<boolean> {
    const isFilled = this.storeOf(target).filled === true || this.marked.includes(target.key);
    return Promise.resolve(isFilled);
  }

  eraseDeletedTraces({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    this.steps.push(`erase ${target.key}`);
    return Promise.resolve();
  }

  realignRetention({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    this.steps.push(`realign ${target.key}`);
    return Promise.resolve();
  }

  markFilled({ target }: { target: EvalResultsFillTarget }): Promise<void> {
    this.marked.push(target.key);
    this.steps.push(`mark ${target.key}`);
    return Promise.resolve();
  }

  private storeOf(target: EvalResultsFillTarget): Store {
    const store = this.stores[target.key];
    if (!store) throw new Error(`no store ${target.key}`);
    return store;
  }
}

async function fill({
  stores,
  dryRun = false,
  resumeFrom = null,
}: {
  stores: Readonly<Record<string, Store>>;
  dryRun?: boolean;
  resumeFrom?: unknown;
}) {
  const copies = new RecordingCopies(stores);
  const saved: EvalResultsFillProgress[] = [];
  const sleeps: number[] = [];
  const service = EvalResultsFillService.create({
    copies,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  try {
    const result = await service.fill({
      dryRun,
      signal: new AbortController().signal,
      resumeFrom,
      onProgress: (progress) => {
        saved.push(structuredClone(progress));
        return Promise.resolve();
      },
    });
    return { copies, saved, sleeps, result, error: undefined };
  } catch (error) {
    return { copies, saved, sleeps, result: undefined, error };
  }
}

describe("given eval_results rows older than the copy's view", () => {
  /** @scenario "The results fill copies the older results and marks the server filled" */
  it("copies each partition, newest first, then marks the target", async () => {
    const { copies, saved, result } = await fill({
      stores: { shared: { partitions: ["202650", "202649"] } },
    });

    expect(copies.copies).toEqual(["shared 202650 0/1", "shared 202649 0/1"]);
    expect(copies.marked).toEqual(["shared"]);
    expect(saved.map(({ copied }) => copied)).toEqual([
      { shared: ["202650"] },
      { shared: ["202650", "202649"] },
      {},
    ]);
    expect(result).toEqual({ done: ["shared"], copied: {}, failed: [], wouldCopy: 0 });
  });

  /** @scenario "The results fill copies the older results and marks the server filled" */
  it("marks a target with no results without copying anything", async () => {
    const { copies } = await fill({ stores: { shared: { partitions: [] } } });

    expect(copies.copies).toEqual([]);
    expect(copies.marked).toEqual(["shared"]);
  });

  /** @scenario "A trace erased while the results fill copies is gone from the copy once marked" */
  it("erases the traces deleted meanwhile from the copy, then marks the target", async () => {
    const { copies } = await fill({ stores: { shared: { partitions: ["202650"] } } });

    expect(copies.steps).toEqual([
      "copy shared 202650 0/1",
      "erase shared",
      "realign shared",
      "mark shared",
    ]);
  });
});

describe("given a partition too large to copy at once", () => {
  /** @scenario "A results partition too large to copy at once is copied in halves" */
  it("copies it again in twice as many slices until each fits", async () => {
    const { copies } = await fill({
      stores: { shared: { partitions: ["202650"], fitsIn: { "202650": 4 } } },
    });

    expect(copies.copies).toEqual([
      "shared 202650 0/1",
      "shared 202650 0/2",
      "shared 202650 0/4",
      "shared 202650 1/4",
      "shared 202650 2/4",
      "shared 202650 3/4",
    ]);
    expect(copies.marked).toEqual(["shared"]);
  });

  /** @scenario "A results partition too large to copy at once is copied in halves" */
  it("retries another failure after a doubling back-off, then fails the target", async () => {
    const recovered = await fill({
      stores: { shared: { partitions: ["202650"], flaky: { "202650": 2 } } },
    });
    const failing = await fill({
      stores: { shared: { partitions: ["202650"], flaky: { "202650": 9 } } },
    });

    expect(recovered.sleeps).toEqual([1_000, 2_000]);
    expect(recovered.copies.marked).toEqual(["shared"]);
    expect(failing.copies.copies).toHaveLength(6);
    expect(failing.copies.marked).toEqual([]);
    expect(failing.error).toBeInstanceOf(Error);
  });
});

describe("given a fill that saved its progress", () => {
  /** @scenario "A resumed results fill skips the partitions it already copied" */
  it("copies only the partitions it had not copied, then marks the target", async () => {
    const { copies } = await fill({
      stores: { shared: { partitions: ["202650", "202649"] } },
      resumeFrom: { done: [], copied: { shared: ["202650"] } },
    });

    expect(copies.copies).toEqual(["shared 202649 0/1"]);
    expect(copies.marked).toEqual(["shared"]);
  });

  /** @scenario "A resumed results fill skips the partitions it already copied" */
  it("copies nothing on a target already marked or already done", async () => {
    const { copies, result } = await fill({
      stores: {
        shared: { partitions: ["202650"], filled: true },
        "org-a": { partitions: ["202650"] },
      },
      resumeFrom: { done: ["org-a"], copied: {} },
    });

    expect(copies.copies).toEqual([]);
    expect(copies.marked).toEqual([]);
    expect(result?.done).toEqual(["org-a", "shared"]);
  });

  /** @scenario "A trace erased while the results fill copies is gone from the copy once marked" */
  it("still sweeps erased traces from a target already marked, without copying or marking", async () => {
    const { copies } = await fill({ stores: { shared: { partitions: ["202650"], filled: true } } });

    expect(copies.steps).toEqual(["erase shared", "realign shared"]);
  });

  /** @scenario "A resumed results fill skips the partitions it already copied" */
  it("starts over from a progress it cannot read", async () => {
    const { copies } = await fill({
      stores: { shared: { partitions: ["202650"] } },
      resumeFrom: { done: "shared", copied: ["202650"] },
    });

    expect(copies.copies).toEqual(["shared 202650 0/1"]);
  });
});

describe("given two ClickHouse targets, the first of which fails", () => {
  /** @scenario "A server whose results fill fails is retried without holding back the others" */
  it("fills the second and fails the step, naming the first", async () => {
    const { copies, saved, error } = await fill({
      stores: {
        "org-a": { partitions: ["202650"], unreadable: true },
        "org-b": { partitions: ["202650"] },
      },
    });

    expect(copies.marked).toEqual(["org-b"]);
    expect(String(error)).toContain("org-a");
    expect(saved.at(-1)).toMatchObject({ done: ["org-b"], failed: ["org-a"] });
  });
});

describe("given a dry run", () => {
  /** @scenario "A dry run of the results fill copies nothing and counts the partitions left" */
  it("copies and marks nothing, and counts the partitions left on unmarked targets", async () => {
    const { copies, result } = await fill({
      dryRun: true,
      stores: {
        shared: { partitions: ["202650", "202649"] },
        "org-a": { partitions: ["202650"], filled: true },
      },
      resumeFrom: { done: [], copied: { shared: ["202650"] } },
    });

    expect(copies.copies).toEqual([]);
    expect(copies.marked).toEqual([]);
    expect(result?.wouldCopy).toBe(1);
  });
});
