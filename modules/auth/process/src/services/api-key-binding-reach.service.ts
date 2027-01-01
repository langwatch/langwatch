import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";

type BindingReachApiKeys = Pick<ApiKeyApi, "findResolvedToken">;
type BindingReachAuthz = Pick<AuthzApi, "listApiKeyBindings">;

/** Whether a key's bindings still reach a project it could name. */
export class ApiKeyBindingReachService {
  static create(peers: {
    apiKeys: BindingReachApiKeys;
    authz: BindingReachAuthz;
  }): ApiKeyBindingReachService {
    return new ApiKeyBindingReachService(peers.apiKeys, peers.authz);
  }

  private constructor(
    private readonly apiKeys: BindingReachApiKeys,
    private readonly authz: BindingReachAuthz,
  ) {}

  /**
   * Whether every binding of the key is a project binding that no longer resolves, as an archived
   * project's does. Such a key reaches nothing, so it is an invalid credential (401), not a key
   * that forgot to name its project (400). A key with a team or organization binding never is.
   */
  async reachesNoProject(input: {
    token: string;
    key: Readonly<{ apiKeyId: string; organizationId: string }>;
  }): Promise<boolean> {
    const grants = await this.authz.listApiKeyBindings({
      organizationId: input.key.organizationId,
      apiKeyIds: [input.key.apiKeyId],
    });
    if (grants.length === 0 || grants.some(({ scopeType }) => scopeType !== "PROJECT")) {
      return false;
    }

    const resolved = await Promise.all(
      grants.map(({ scopeId }) =>
        this.apiKeys.findResolvedToken({ token: input.token, projectId: scopeId }),
      ),
    );

    return resolved.every((credential) => credential === null);
  }
}
