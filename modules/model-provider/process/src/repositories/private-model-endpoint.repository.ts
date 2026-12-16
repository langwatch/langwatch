/** A private endpoint as stored (ADR-203): one organization's addresses and port. */
export interface PrivateModelEndpointRecord {
  id: string;
  organizationId: string;
  name: string;
  region: string;
  addresses: string[];
  port: number;
  createdById: string | null;
}

/** A hostname an organization bound to one of its own endpoints. */
export interface PrivateModelEndpointBindingRecord {
  id: string;
  organizationId: string;
  endpointId: string;
  hostname: string;
  createdById: string | null;
}

/**
 * The endpoints and bindings model-provider owns. Every read and write names the organization,
 * so another organization's row is never found, and an endpoint leaves with its bindings.
 */
export interface PrivateModelEndpointRepository {
  findEndpoints(input: { organizationId: string }): Promise<PrivateModelEndpointRecord[]>;
  findEndpoint(input: {
    organizationId: string;
    id: string;
  }): Promise<PrivateModelEndpointRecord | null>;
  createEndpoint(input: PrivateModelEndpointRecord): Promise<PrivateModelEndpointRecord>;
  /** Changes an existing endpoint; one removed meanwhile throws not-found, never comes back. */
  updateEndpoint(input: PrivateModelEndpointRecord): Promise<PrivateModelEndpointRecord>;
  /** Deletes the endpoint and every binding to it, together, holding the endpoint's row lock. */
  removeEndpoint(input: { organizationId: string; id: string }): Promise<void>;
  findBindings(input: { organizationId: string }): Promise<PrivateModelEndpointBindingRecord[]>;
  findBinding(input: {
    organizationId: string;
    id: string;
  }): Promise<PrivateModelEndpointBindingRecord | null>;
  findBindingByHostname(input: {
    organizationId: string;
    hostname: string;
  }): Promise<PrivateModelEndpointBindingRecord | null>;
  /**
   * Inserts a binding while holding its endpoint's row lock, so a concurrent removal either runs
   * first (not-found) or deletes this binding with the endpoint.
   */
  createBinding(
    input: PrivateModelEndpointBindingRecord,
  ): Promise<PrivateModelEndpointBindingRecord>;
  /** Changes an existing binding under its target endpoint's lock; a gone row throws not-found. */
  updateBinding(
    input: PrivateModelEndpointBindingRecord,
  ): Promise<PrivateModelEndpointBindingRecord>;
  /**
   * Whether a binding write failed on the organization's hostname already being bound: the
   * unique index catching a concurrent bind the service's own check let through.
   */
  isHostnameTaken(error: unknown): boolean;
  removeBinding(input: { organizationId: string; id: string }): Promise<void>;
}
