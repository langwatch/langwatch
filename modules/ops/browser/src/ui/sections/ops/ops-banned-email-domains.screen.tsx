import { PageLayout } from "@langwatch/design-system/page-layout";

import { BannedEmailDomainsContent } from "../../../features/banned-email-domains/ui/sections/banned-email-domains-content.tsx";

export default function OpsBannedEmailDomainsScreen() {
  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Banned email domains</PageLayout.Heading>
      </PageLayout.Header>
      <PageLayout.Container width="fill">
        <BannedEmailDomainsContent />
      </PageLayout.Container>
    </>
  );
}
