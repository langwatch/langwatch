/** A Models screen opened on `?org=<slug>`, and the shell's switch, which the test lands by hand. */
import type { ReactElement } from "react";

import { useGatewayHost } from "../../../../model/gateway-host.ts";

/** What the shell does once it has selected the organization: it drops the parameter. */
export function SwitchingOrganization({ children }: { children: ReactElement }) {
  const host = useGatewayHost();
  return (
    <>
      {children}
      <button type="button" onClick={() => host.setQuery({}, { replace: true })}>
        switch lands
      </button>
    </>
  );
}
