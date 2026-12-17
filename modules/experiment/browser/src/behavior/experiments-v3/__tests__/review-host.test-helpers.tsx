/**
 * The host services a review test mounts: a signed-in reader and the feedback that toasts go to.
 */
import {
  UiHostServicesContextProvider,
  UiSession,
  type UiActor,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import type { UiSessionSnapshot } from "@langwatch/browser-host/session";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import type { ReactNode } from "react";

class SignedInSession extends UiSession {
  currentUser(): UiActor {
    return { id: "me", name: "Me", email: null, image: null };
  }

  hasPermission(): boolean {
    return true;
  }

  isSettled(): boolean {
    return true;
  }

  override snapshot(): UiSessionSnapshot {
    return {
      session: { status: "authenticated", user: this.currentUser() },
      scope: {
        status: "ready",
        organization: { id: "org" },
        team: { id: "team" },
        project: { id: "p", slug: "p", name: "P" },
      },
      permissions: {
        status: "ready",
        isLoading: false,
        can: () => true,
        canInOrganization: () => true,
      },
    };
  }
}

const services: UiHostServices = createUiHostServicesFromHost(
  { route: () => ({ params: {}, query: {} }), navigate: () => undefined },
  new SignedInSession(),
);

export function ReviewHost({ children }: { children: ReactNode }) {
  return <UiHostServicesContextProvider value={services}>{children}</UiHostServicesContextProvider>;
}
