import "../../model/ambient.d.ts";
import { Alert, Badge, Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { looksLikeSsoConnectionId, type SignInMethod } from "@langwatch/identity-contract";
import type { ReactNode } from "react";
import { useState } from "react";

import { useProviderSignInChallenge } from "../../behavior/provider-sign-in-challenge.ts";
import { watchHandOff } from "../../behavior/watch-hand-off.ts";
import { signInMethodActionLabel } from "../../model/method-labels.ts";
import { methodsWorthOffering, rankMethodsForBrowser } from "../../model/method-ranking.ts";
import { readPasskeyOnThisDevice } from "../../model/passkey-on-this-device.ts";

import "../elements/auth-front-door.css";
import { signInRoutingReasonCopy } from "../../model/routing-reason-copy.ts";
import { ClaudeMethodButton } from "../elements/claude-method-button.tsx";
import { HandledErrorAlert } from "../elements/handled-error-alert.tsx";
import { HumanCheckWidget } from "../elements/human-check-widget.tsx";
import { MethodButton } from "../elements/method-button.tsx";
import { SignInMethodIcon } from "../elements/sign-in-method-icon.tsx";
import { PasskeySignInButton } from "./passkey-sign-in-button.tsx";

/**
 * The method picker: exactly the methods the decision named, in that order
 * (ADR-117 §2, §6). Holds no routing logic; the "Last used" badge is this
 * BROWSER's own memory. Sign-in and sign-up both render it.
 */
export function SignInMethodPicker({
  methodSet,
  reasonCode,
  showGuidance = true,
  lastUsedMethodId,
  onFederatedMethodChosen,
  renderLocalMethod,
  callbackUrl,
  onPasskeyError,
  autoStartPasskey,
  onPasskeyAutoStarted,
  onPasskeyDeclined,
}: {
  methodSet: readonly SignInMethod[];
  reasonCode: string;
  /** False where the screen's heading already says why the picker is shown. */
  showGuidance?: boolean;
  /** The method this browser last got in with, badged where it appears. */
  lastUsedMethodId?: string | null;
  onFederatedMethodChosen: FederatedMethodChosen;
  renderLocalMethod?: (method: SignInMethod) => ReactNode;
  /** Where a completed ceremony lands. The passkey seat dials for itself. */
  callbackUrl?: string;
  /** A refused ceremony, sent to the card's one alert at the top. */
  onPasskeyError: (error: unknown) => void;
  /** Start the ceremony on arrival; see `shouldStartPasskeyOnArrival`. */
  autoStartPasskey?: boolean;
  /** Told to the screen, which outlives a remount of the button. */
  onPasskeyAutoStarted?: () => void;
  /** The ceremony ended without a session. */
  onPasskeyDeclined?: () => void;
}) {
  const guidance = showGuidance ? signInRoutingReasonCopy(reasonCode) : null;
  // The server's ranking with this browser's last-used method promoted: one
  // promotion, never a re-sort.
  const [passkeyOnThisDevice] = useState(readPasskeyOnThisDevice);
  const offered = methodsWorthOffering({ methodSet, reasonCode, passkeyOnThisDevice });
  // A passkey-only installation still shows its one way in rather than "no way to sign in".
  const ordered = rankMethodsForBrowser({
    methodSet: offered.length > 0 ? offered : methodSet,
    lastUsedMethodId,
  });
  // A WebAuthn ceremony hands the screen to the browser and the operating
  // system: while one is in flight, a second click on another method would
  // open a competing prompt on top of it. Scoped to this picker rather than a
  // shared store — sign-in and sign-up never render two pickers at once, so
  // there is nothing for a wider scope to buy.
  const [passkeyIsBusy, setPasskeyIsBusy] = useState(false);
  const federated = useFederatedChoice({ methods: ordered, onChosen: onFederatedMethodChosen });

  return (
    <VStack width="full" align="stretch" gap={3} data-testid="method-picker">
      {federated.notice}
      {guidance ? (
        <Alert.Root status="info" size="sm">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{guidance.title}</Alert.Title>
            <Alert.Description>{guidance.describe}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      ) : null}

      {ordered.length === 0 ? (
        <Text>
          There is no way to sign in to this installation yet. Ask whoever runs it to set one up.
        </Text>
      ) : null}

      {ordered.map((method) => (
        <MethodEntry
          key={`${method.kind}:${method.id}:${method.connectionId ?? ""}`}
          method={method}
          isLastUsed={lastUsedMethodId === method.id}
          onFederatedMethodChosen={federated.choose}
          renderLocalMethod={renderLocalMethod}
          callbackUrl={callbackUrl}
          onPasskeyError={onPasskeyError}
          passkeyIsBusy={passkeyIsBusy}
          onPasskeyBusyChange={setPasskeyIsBusy}
          autoStartPasskey={autoStartPasskey}
          onPasskeyAutoStarted={onPasskeyAutoStarted}
          onPasskeyDeclined={onPasskeyDeclined}
        />
      ))}
    </VStack>
  );
}

/**
 * Whether the address step has anything to offer under its "or" at all. Ask
 * this before passing `alternatives`; pass nothing when the answer is no.
 */
export function hasAlternativeMethods({
  methodSet,
}: {
  methodSet: readonly SignInMethod[];
}): boolean {
  return methodsWorthOffering({
    methodSet,
    reasonCode: null,
    passkeyOnThisDevice: readPasskeyOnThisDevice(),
  }).some((method) => method.kind === "federated" || method.kind === "passkey");
}

/**
 * The methods a person can take instead of typing an address, in the order
 * the decision named them. Every button is live — a method appears here
 * because it can be dialed, or not at all.
 */
export function AlternativeMethods({
  methodSet,
  lastUsedMethodId,
  onFederatedMethodChosen,
  callbackUrl,
  onPasskeyError,
}: {
  methodSet: readonly SignInMethod[];
  lastUsedMethodId?: string | null;
  onFederatedMethodChosen: FederatedMethodChosen;
  callbackUrl?: string;
  /** A refused ceremony, sent to the card's one alert at the top. */
  onPasskeyError: (error: unknown) => void;
}) {
  const methods = methodSet.filter((method) => method.kind === "federated");
  const federated = useFederatedChoice({ methods, onChosen: onFederatedMethodChosen });
  // See `SignInMethodPicker`: the same local flag, so a second click here
  // cannot start a competing WebAuthn prompt while one is already running.
  const [passkeyIsBusy, setPasskeyIsBusy] = useState(false);
  const [passkeyOnThisDevice] = useState(readPasskeyOnThisDevice);

  return (
    <VStack width="full" align="stretch" gap={3} data-testid="alternative-methods">
      {federated.notice}
      {/* First in the rail, and above the providers, because it is the only
          way in that asks for NOTHING — no address here, none at the step
          this rail sits under, and no second screen at the provider's end.
          A passkey names the account by itself, so ordering it under three
          hand-offs would be putting the longest routes in front of the
          shortest. It stays under the address field rather than over it: the
          address is what most people came to type. */}
      {passkeyOnThisDevice && methodSet.some((method) => method.kind === "passkey") ? (
        <PasskeySignInButton
          callbackUrl={callbackUrl}
          badge={lastUsedMethodId === "passkey" ? <LastUsedBadge /> : null}
          onError={onPasskeyError}
          onBusyChange={setPasskeyIsBusy}
        />
      ) : null}
      <StandsBackWhileBusy isBusy={passkeyIsBusy}>
        <VStack width="full" align="stretch" gap={3}>
          {methods.map((method) => (
            <FederatedMethodButton
              key={method.id}
              method={method}
              isLastUsed={lastUsedMethodId === method.id}
              onChosen={federated.choose}
            />
          ))}
        </VStack>
      </StandsBackWhileBusy>
    </VStack>
  );
}

/** A federated button's press; a hand-off answers whether its start was refused. */
type FederatedMethodChosen = (
  method: SignInMethod,
) => Promise<{ ok?: boolean; code?: string; status?: number } | undefined> | void;

/**
 * The picker's provider presses: each start's refusal said above the buttons, and the invisible
 * human check every social or OAuth start takes a fresh token from (ADR-211 v5). Organization
 * SSO connections take none, so a rail of only those mounts no check.
 */
function useFederatedChoice({
  methods,
  onChosen,
}: {
  methods: readonly SignInMethod[];
  onChosen: FederatedMethodChosen;
}): { choose: (method: SignInMethod) => void; notice: ReactNode } {
  const [refusal, setRefusal] = useState<string | null>(null);
  const startsProviderSignIn = methods.some(
    (method) => method.kind === "federated" && !looksLikeSsoConnectionId(method.id),
  );
  return {
    choose: (method) => watchHandOff({ handOff: onChosen(method), setRefusal }),
    notice: (
      <>
        <HandledErrorAlert
          description={refusal ?? undefined}
          fallbackTitle="Could not start log-in"
          testId="federated-sign-in-refused"
        />
        {startsProviderSignIn ? <ProviderSignInChallenge /> : null}
      </>
    ),
  };
}

/** The invisible check provider buttons take their tokens from, while it is on the page. */
export function ProviderSignInChallenge() {
  return <HumanCheckWidget widget={useProviderSignInChallenge()} />;
}

/**
 * The seat any other way in sits in while a passkey ceremony runs. A system
 * sheet is already over the page, so `inert` makes it fully unavailable (no
 * pointer, no focus, out of tab order), restored the moment it ends.
 */
function StandsBackWhileBusy({ isBusy, children }: { isBusy: boolean; children: ReactNode }) {
  return (
    <Box
      inert={isBusy ? true : undefined}
      opacity={isBusy ? 0.45 : 1}
      transition="opacity 160ms ease"
      data-standing-back={isBusy ? "true" : undefined}
    >
      {children}
    </Box>
  );
}

/**
 * One full-width button per federated method, marked and named the way the
 * provider is: the mark is what somebody scanning the screen looks for.
 */
export function FederatedMethodButton({
  method,
  isLastUsed,
  onChosen,
}: {
  method: SignInMethod;
  isLastUsed?: boolean;
  onChosen: (method: SignInMethod) => void;
}) {
  if (method.id === "claude") {
    return (
      <ClaudeMethodButton
        badge={isLastUsed ? <LastUsedBadge /> : null}
        onClick={() => onChosen(method)}
      />
    );
  }
  return (
    <MethodButton
      icon={<SignInMethodIcon method={method} />}
      label={signInMethodActionLabel(method)}
      badge={isLastUsed ? <LastUsedBadge /> : null}
      onClick={() => onChosen(method)}
    />
  );
}

export function LastUsedBadge() {
  return (
    <Badge
      textStyle="micro"
      fontWeight="medium"
      borderRadius="full"
      paddingX="9px"
      backgroundColor={"frontDoor.tint"}
      color={"frontDoor.ink"}
      data-testid="last-used-method"
    >
      Last used
    </Badge>
  );
}

/** A thin "or" between the address step and the methods beside it, in the card's own type. */
export function MethodDivider() {
  return (
    <HStack width="full" gap="2.5" paddingY="1.5">
      <Divider />
      <Text textStyle="caption" color="fg.subtle">
        or
      </Text>
      <Divider />
    </HStack>
  );
}

function Divider() {
  return <div className="lw-front-door-hairline" />;
}

function MethodEntry({
  method,
  isLastUsed,
  onFederatedMethodChosen,
  renderLocalMethod,
  callbackUrl,
  onPasskeyError,
  passkeyIsBusy,
  onPasskeyBusyChange,
  autoStartPasskey,
  onPasskeyAutoStarted,
  onPasskeyDeclined,
}: {
  method: SignInMethod;
  isLastUsed: boolean;
  onFederatedMethodChosen: (method: SignInMethod) => void;
  renderLocalMethod?: (method: SignInMethod) => ReactNode;
  callbackUrl?: string;
  onPasskeyError: (error: unknown) => void;
  /** Another seat's ceremony is running; this one stands back while it does. */
  passkeyIsBusy: boolean;
  /** Told by the passkey seat itself, whenever its own ceremony starts or ends. */
  onPasskeyBusyChange: (isBusy: boolean) => void;
  autoStartPasskey?: boolean;
  onPasskeyAutoStarted?: () => void;
  onPasskeyDeclined?: () => void;
}) {
  if (method.kind === "federated") {
    return (
      <StandsBackWhileBusy isBusy={passkeyIsBusy}>
        <FederatedMethodButton
          method={method}
          isLastUsed={isLastUsed}
          onChosen={onFederatedMethodChosen}
        />
      </StandsBackWhileBusy>
    );
  }

  // A passkey is local but a BUTTON, so its badge floats on the seat like
  // the providers, not stacked like a form. Drawn here so both doors offer
  // it identically. Never stood back from its own busy flag — it's the seat
  // the ceremony started from, and already shows its own working state.
  if (method.kind === "passkey") {
    return (
      <PasskeySignInButton
        callbackUrl={callbackUrl}
        badge={isLastUsed ? <LastUsedBadge /> : null}
        onError={onPasskeyError}
        onBusyChange={onPasskeyBusyChange}
        autoStart={autoStartPasskey}
        onAutoStarted={onPasskeyAutoStarted}
        onDeclined={onPasskeyDeclined}
      />
    );
  }

  const local = renderLocalMethod?.(method);
  if (local) {
    return (
      <StandsBackWhileBusy isBusy={passkeyIsBusy}>
        <VStack width="full" align="stretch" gap={2}>
          {isLastUsed ? (
            <HStack width="full">
              <LastUsedBadge />
            </HStack>
          ) : null}
          {local}
        </VStack>
      </StandsBackWhileBusy>
    );
  }

  // A local method the screen has nothing to render for is still named, so
  // the picker never silently drops a method the decision offered.
  return <Text>{signInMethodActionLabel(method)}</Text>;
}
