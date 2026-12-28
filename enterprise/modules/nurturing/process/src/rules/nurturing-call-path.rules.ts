// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";

/** Names a set of calls by shape only, so a log line carries no personal data. */
export function pathOf(calls: readonly CioBatchCall[]): string {
  const names = calls.map((call) =>
    call.type === "track"
      ? `track ${call.event}`
      : `${call.type} ${Object.keys(call.traits ?? {})
          .toSorted()
          .join(",")}`.trim(),
  );
  return [...new Set(names)].join("; ");
}
