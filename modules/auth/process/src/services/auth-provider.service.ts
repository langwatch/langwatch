/**
 * This deployment's sign-in mode (ADR-027): the configured provider only when licensed, mounted
 * and out of any release flag (ADR-268 v4), otherwise email mode (main's `resolveAuthProvider`).
 */
export class AuthProviderService {
  static create(deps: {
    configuredProvider: string;
    providerMounted: boolean;
    platformSsoAllowed: () => Promise<boolean>;
    providerReleased: (provider: string) => Promise<boolean>;
  }): AuthProviderService {
    return new AuthProviderService(deps);
  }

  private constructor(
    private readonly deps: {
      configuredProvider: string;
      providerMounted: boolean;
      platformSsoAllowed: () => Promise<boolean>;
      providerReleased: (provider: string) => Promise<boolean>;
    },
  ) {}

  async resolve(): Promise<string> {
    const provider = this.deps.configuredProvider;
    if (provider === "email") return "email";
    if (!(await this.deps.platformSsoAllowed())) return "email";
    if (!this.deps.providerMounted) return "email";
    return (await this.deps.providerReleased(provider)) ? provider : "email";
  }
}
