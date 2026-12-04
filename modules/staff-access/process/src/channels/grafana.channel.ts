/** One Grafana-managed alert rule, by the fields platform.alert_rules answers and no others. */
export type GrafanaAlertRule = Readonly<{
  uid: string;
  title: string;
  folder: string;
  ruleGroup: string;
  isPaused: boolean;
  /** When the rule last changed, as Grafana wrote it; null when it wrote none. */
  updatedAt: string | null;
}>;

/**
 * The deployment's Grafana, read only, with a Viewer token. Every operation throws
 * `StaffObservabilityStoreUnavailableError` with a reason code, never Grafana's own words.
 */
export interface GrafanaChannel {
  findAlertRules(): Promise<readonly GrafanaAlertRule[]>;
}
