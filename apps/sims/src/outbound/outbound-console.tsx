import { SimConsole, useSimPoll } from "@langwatch/sim-console";

import { DeliveriesView } from "./deliveries-view.tsx";
import { FaultsView } from "./faults-view.tsx";
import { fetchStatus } from "./outbound-api.ts";
import { RecordsView } from "./records-view.tsx";
import { useRoute, viewIds, type ViewId } from "./route.ts";
import { SetupView } from "./setup-view.tsx";
import { SlackView } from "./slack-view.tsx";

const labels = {
  records: "Records",
  deliveries: "Deliveries",
  faults: "Faults",
  slack: "Slack",
  setup: "Setup",
} as const satisfies Record<ViewId, string>;

/** The outbound simulator's console: records, deliveries, faults, Slack channels, setup. */
export const OutboundConsole = () => {
  const status = useSimPoll({ fetch: fetchStatus });
  const { route, go } = useRoute();
  const active = route.view;

  return (
    <SimConsole
      sim="outbound"
      title="Outbound"
      stackSlug={status.data?.stack ?? ""}
      tabs={viewIds.map((id) => ({
        id,
        label: labels[id],
        count: id === "records" ? status.data?.records : undefined,
      }))}
      activeTab={active}
      onTab={(id) =>
        go({ view: viewIds.find((known) => known === id) ?? "records", channel: "", thread: "" })
      }
      status={
        status.error
          ? { tone: "error", text: status.error.message }
          : { tone: "ok", text: `Slack, webhooks and SQS at ${status.data?.baseUrl ?? "…"}` }
      }
    >
      {active === "records" ? <RecordsView /> : null}
      {active === "deliveries" ? <DeliveriesView /> : null}
      {active === "faults" ? <FaultsView /> : null}
      {active === "setup" ? <SetupView /> : null}
      {active === "slack" ? (
        <SlackView
          channel={route.channel}
          thread={route.thread}
          onOpen={({ channel, thread }) => go({ view: "slack", channel, thread })}
        />
      ) : null}
    </SimConsole>
  );
};
