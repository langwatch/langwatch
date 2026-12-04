// Where a device-code request came from, shown before anything is approved, so a person can
// tell a code someone else started.
// Spec: specs/ai-governance/cli-onboarding/device-approval-requester.feature

import { Text } from "@langwatch/design-system/primitives";
import { nowInstant } from "@langwatch/time";
import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";

import type { CliDeviceClient } from "../../model/api-key-host.ts";
import { StatusCard } from "./status-card.tsx";

/** "Netherlands", or the bare code where the browser has no name for it. */
function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "just now", "3 minutes ago": how long ago the request was made. */
function requestedAgo(createdAt: number): string {
  const seconds = Math.max(0, Math.round((nowInstant().epochMilliseconds - createdAt) / 1000));
  if (seconds < 60) return "just now";
  const format = new Intl.RelativeTimeFormat("en", { numeric: "always" });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return format.format(-minutes, "minute");
  return format.format(-Math.round(minutes / 60), "hour");
}

/** How often the request's age is read again while the page stays open. */
const AGE_REFRESH_MS = 30_000;

/** One line: the address, the country beside it when known, and how long ago. */
export function requestedFromLine({
  address,
  country,
  createdAt,
}: {
  address: string | null;
  country: string | null;
  createdAt: number;
}): string {
  const where = address ?? "an unknown address";
  const place = country ? `${where}, ${countryName(country)}` : where;
  return `Requested from ${place}, ${requestedAgo(createdAt)}.`;
}

export function DeviceRequesterNotice({
  address,
  country,
  createdAt,
  client,
}: {
  address: string | null;
  country: string | null;
  createdAt: number;
  client: CliDeviceClient | null;
}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((tick) => tick + 1), AGE_REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  return (
    <StatusCard
      palette="orange"
      icon={ShieldAlert}
      title="Only continue if you started this yourself"
    >
      <Text data-testid="cli-auth-requested-from">
        {requestedFromLine({ address, country, createdAt })}
      </Text>
      {client === "laze" && (
        <Text data-testid="cli-auth-claimed-client">
          The request says it comes from Laze. LangWatch cannot confirm which app sent it.
        </Text>
      )}
      <Text>If someone sent you this link or code, deny it.</Text>
    </StatusCard>
  );
}
