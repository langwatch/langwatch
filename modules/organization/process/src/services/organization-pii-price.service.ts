/**
 * An organization's acceptances of the PII price (ADR-201 decision 15): for the whole organization
 * and for PII checks alone. Specs: modules/data-privacy/specs/pii-redaction-billing.feature,
 * modules/data-privacy/specs/pii-checks-monthly-maximum.feature
 */
import type { PiiPriceAcceptances } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import type { OrganizationRepository } from "../repositories/organization.repository.ts";

export class OrganizationPiiPriceService {
  static create(input: { repository: OrganizationRepository }): OrganizationPiiPriceService {
    return new OrganizationPiiPriceService(input.repository);
  }

  private constructor(private readonly repository: OrganizationRepository) {}

  isPiiRedactionModelAccepted(input: { organizationId: string }): Promise<boolean> {
    return this.repository.isPiiRedactionModelAccepted(input);
  }

  recordPiiRedactionModelAcceptance(input: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    return this.repository.recordPiiRedactionModelAcceptance({ ...input, at: nowInstant() });
  }

  getPiiPriceAcceptances(input: { organizationId: string }): Promise<PiiPriceAcceptances> {
    return this.repository.getPiiPriceAcceptances(input);
  }

  recordPiiChecksPriceAcceptance(input: { organizationId: string; userId: string }): Promise<void> {
    return this.repository.recordPiiChecksPriceAcceptance({ ...input, at: nowInstant() });
  }

  recordPiiChecksStaffCharge(input: { organizationId: string }): Promise<void> {
    return this.repository.recordPiiChecksStaffCharge({ ...input, at: nowInstant() });
  }

  withdrawPiiChecksStaffCharge(input: { organizationId: string }): Promise<void> {
    return this.repository.withdrawPiiChecksStaffCharge(input);
  }
}
