import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Alert, Heading, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import type { PlusAddressDomainDecision } from "@langwatch/organization-contract";
import { useState } from "react";

import { usePlusAddressDomains } from "../../behavior/use-plus-address-domains.ts";
import {
  PLUS_ADDRESS_DOMAINS_HEADING,
  PLUS_ADDRESS_DOMAINS_INTRO,
  PLUS_ADDRESS_DOMAINS_NOT_ENFORCED,
  REMOVE_PLUS_ADDRESS_DOMAIN_CONSEQUENCE,
  removePlusAddressDomainTitle,
} from "../../model/plus-address-domain-copy.ts";
import { AllowPlusAddressDomainForm } from "../blocks/allow-plus-address-domain-form.tsx";
import { PlusAddressDomainsTable } from "../blocks/plus-address-domains-table.tsx";
import { PlusAddressDomainFailure } from "../elements/plus-address-domain-failure.tsx";

/**
 * Which domains allow plus-addressed sign-ups (ADR-221): allow with an optional reason, list,
 * remove after a confirmation; each change is signed with the operator's passkey.
 */
export function PlusAddressDomainsSection() {
  const [domain, setDomain] = useState("");
  const [reason, setReason] = useState("");
  const [allowFailure, setAllowFailure] = useState<unknown>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeFailure, setRemoveFailure] = useState<unknown>(null);
  const { list, signing, signChange } = usePlusAddressDomains();

  const allow = async (decision: PlusAddressDomainDecision) => {
    setAllowFailure(null);
    try {
      await signChange(decision);
      setDomain("");
      setReason("");
    } catch (failure) {
      setAllowFailure(failure);
    }
  };
  const remove = async (removed: string) => {
    setRemoveFailure(null);
    try {
      await signChange({ change: "remove", domains: [removed] });
      setRemoving(null);
    } catch (failure) {
      setRemoveFailure(failure);
    }
  };

  return (
    <VStack align="stretch" gap={6} as="section" aria-label={PLUS_ADDRESS_DOMAINS_HEADING}>
      <Heading as="h2" size="md">
        {PLUS_ADDRESS_DOMAINS_HEADING}
      </Heading>
      <Text color="fg.muted">{PLUS_ADDRESS_DOMAINS_INTRO}</Text>
      {list.data && !list.data.enforced ? (
        <Alert.Root status="info">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{PLUS_ADDRESS_DOMAINS_NOT_ENFORCED}</Alert.Title>
          </Alert.Content>
        </Alert.Root>
      ) : null}
      <AllowPlusAddressDomainForm
        domain={domain}
        reason={reason}
        onDomainChange={(value) => {
          setDomain(value);
          setAllowFailure(null);
        }}
        onReasonChange={(value) => {
          setReason(value);
          setAllowFailure(null);
        }}
        onAllow={(decision) => void allow(decision)}
        pending={signing && removing === null}
        failure={allowFailure}
      />
      {list.error ? (
        <HandledErrorAlert
          error={list.error}
          fallbackTitle="Couldn't load the allowed domains"
          onRetry={() => void list.refetch()}
        />
      ) : null}
      {list.isLoading ? <SkeletonRows rows={3} /> : null}
      {list.data ? (
        <PlusAddressDomainsTable rows={list.data.domains} onRemove={setRemoving} />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => {
          if (!signing) {
            setRemoving(null);
            setRemoveFailure(null);
          }
        }}
        onConfirm={() => {
          if (removing && !signing) void remove(removing);
        }}
        title={removePlusAddressDomainTitle({ domain: removing ?? "this domain" })}
        description={REMOVE_PLUS_ADDRESS_DOMAIN_CONSEQUENCE}
        confirmLabel="Remove"
        loading={signing}
      >
        {removeFailure ? <PlusAddressDomainFailure failure={removeFailure} /> : null}
      </ConfirmDialog>
    </VStack>
  );
}
