import { PageLayout } from "@langwatch/design-system/page-layout";
import { VStack } from "@langwatch/design-system/primitives";

import { BannedEmailDomainsContent } from "../../../features/banned-email-domains/ui/sections/banned-email-domains-content.tsx";
import { PlusAddressDomainsSection } from "../../../features/plus-address-domains/ui/sections/plus-address-domains-section.tsx";

export default function OpsBannedEmailDomainsScreen() {
  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Banned email domains</PageLayout.Heading>
      </PageLayout.Header>
      <PageLayout.Container width="fill">
        <VStack align="stretch" gap={12}>
          <BannedEmailDomainsContent />
          <PlusAddressDomainsSection />
        </VStack>
      </PageLayout.Container>
    </>
  );
}
