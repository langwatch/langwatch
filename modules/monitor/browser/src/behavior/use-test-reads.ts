/**
 * What the Test it column reads: the range the member picked, how many examples of it, and the
 * window and limit a request sends for them.
 */
import { useState } from "react";

import {
  type TestCount,
  type TestRange,
  testRangeInEffect,
  testRangeIssueOf,
  testWindowOf,
} from "../model/online-evaluation-test-range.ts";
import type { TestReads } from "./use-online-evaluation-test.ts";

const DEFAULT_COUNT: TestCount = 5;

export function useTestReads({
  isBatch,
  initialCount = DEFAULT_COUNT,
}: {
  isBatch: boolean;
  initialCount?: TestCount;
}) {
  const [picked, setRange] = useState<TestRange | undefined>(undefined);
  const [count, setCount] = useState<TestCount>(initialCount);
  const range = testRangeInEffect({ picked, isBatch });
  const reads: TestReads = { window: testWindowOf(range), limit: count };
  return { range, setRange, count, setCount, reads, issue: testRangeIssueOf(range) };
}
