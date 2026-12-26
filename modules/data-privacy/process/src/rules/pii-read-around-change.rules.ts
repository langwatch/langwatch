import { changesPiiSettings, type DataPrivacyConfig } from "@langwatch/data-privacy-contract";

/** Whether a write holds other patterns for the PII model than the stored rule does (ADR-278). */
export function changesReadAround({
  stored,
  next,
}: {
  stored: DataPrivacyConfig | undefined;
  next: DataPrivacyConfig;
}): boolean {
  return changesPiiSettings({
    before: { level: "strict", readAround: stored?.pii?.readAround },
    after: { level: "strict", readAround: next.pii?.readAround },
  });
}
