/**
 * The `/api/v1/roles` management family: the organization's custom RBAC roles and the
 * permission catalog they are built from.
 */
import { resolveEndpoint } from "@/internal/endpoint";

import {
  createManagementRequest,
  managementPath,
  type ManagementRequest,
  resolveManagementToken,
} from "../_shared/management-request";

export interface CustomRole {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  /** `admin`, `member` and `viewer` are built in; they cannot be changed or deleted. */
  builtIn: boolean;
  /** Null on a built-in role. */
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CreateRoleInput {
  name: string;
  description?: string;
  /** `resource:action` keys; at least one. */
  permissions: string[];
}

/** Partial. A permissions list replaces the set outright. */
export interface UpdateRoleInput {
  name?: string;
  description?: string | null;
  permissions?: string[];
}

export interface PermissionCatalog {
  resources: {
    resource: string;
    /** True when the resource only takes effect at organization scope. */
    organizationExclusive: boolean;
    actions: string[];
    permissions: string[];
  }[];
  actions: string[];
}

export class RolesApiError extends Error {
  constructor(
    message: string,
    public readonly operation: string,
    public readonly originalError?: unknown,
    /** The HTTP status the platform answered with; a body-less refusal is read by it. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = "RolesApiError";
  }
}

export class RolesApiService {
  readonly #request: ManagementRequest;

  constructor(config?: { endpoint?: string; apiKey?: string }) {
    this.#request = createManagementRequest({
      endpoint: resolveEndpoint(config?.endpoint),
      token: resolveManagementToken({ apiKey: config?.apiKey }),
      errorFactory: ({ message, operation, body, status }) =>
        new RolesApiError(message, operation, body, status),
    });
  }

  /** Built-ins first, then custom; `builtIn` narrows to one or the other. */
  async list({ builtIn }: { builtIn?: boolean } = {}): Promise<{ roles: CustomRole[] }> {
    return this.#request({
      operation: "list roles",
      path: managementPath("/api/v1/roles"),
      query: { builtIn },
    });
  }

  async get(id: string): Promise<CustomRole> {
    return this.#request({
      operation: `fetch custom role "${id}"`,
      path: managementPath(`/api/v1/roles/${encodeURIComponent(id)}`),
    });
  }

  async create(input: CreateRoleInput): Promise<CustomRole> {
    return this.#request({
      operation: "create custom role",
      path: managementPath("/api/v1/roles"),
      method: "POST",
      body: input,
    });
  }

  async update({ id, input }: { id: string; input: UpdateRoleInput }): Promise<CustomRole> {
    return this.#request({
      operation: `update custom role "${id}"`,
      path: managementPath(`/api/v1/roles/${encodeURIComponent(id)}`),
      method: "PATCH",
      body: input,
    });
  }

  async delete(id: string): Promise<{ success: true }> {
    return this.#request({
      operation: `delete custom role "${id}"`,
      path: managementPath(`/api/v1/roles/${encodeURIComponent(id)}`),
      method: "DELETE",
    });
  }

  async permissions(): Promise<PermissionCatalog> {
    return this.#request({
      operation: "fetch the permission catalog",
      path: managementPath("/api/v1/roles/permissions"),
    });
  }
}
