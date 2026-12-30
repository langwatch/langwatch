import { ConfigParseError, parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { assertAuthServerConfig, authBrowserConfig, authServerConfig } from "../auth.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({ owners: [{ name: "auth", config: authServerConfig }], environment }).auth;

/** The running module's answer on whether sign-up's Turnstile check runs (ADR-211). */
const noChallenge = { offersSignUpChallenge: () => false, findMountedSocialMethodIds: () => [] };
const challengeRuns = { offersSignUpChallenge: () => true, findMountedSocialMethodIds: () => [] };

describe("auth server configuration", () => {
  describe("given the passkey switch is written the way the deployment reads it", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("reads passkeys and two-step enrollment through the auth schema", () => {
      expect(read({ PASSKEYS_ENABLED: "on" }).passkeysEnabled).toBe(true);
      expect(read({ MFA_ENROLLMENT_OPEN: "on" }).mfaEnrollmentOpen).toBe(true);
    });
  });

  describe("given an installation that has not turned passkeys off", () => {
    /** @scenario "A passkey is offered on every deployment, not on some of them" */
    it("offers passkeys, whether or not two-step enrollment is open", () => {
      expect(read({}).passkeysEnabled).toBe(true);
      expect(read({ MFA_ENROLLMENT_OPEN: "on" }).passkeysEnabled).toBe(true);
      expect(read({ PASSKEYS_ENABLED: "on" }).passkeysEnabled).toBe(true);
    });
  });

  describe("given an operator who turned passkeys off", () => {
    /** @scenario "An operator can turn passkeys off for the whole deployment" */
    it("offers no passkey anywhere the switch reaches", () => {
      expect(read({ PASSKEYS_ENABLED: "off" }).passkeysEnabled).toBe(false);
      expect(read({ PASSKEYS_ENABLED: "off", MFA_ENROLLMENT_OPEN: "on" }).passkeysEnabled).toBe(
        false,
      );
    });
  });

  describe("given a switch written outside on and off", () => {
    /** @scenario "A switch the previous release compared to one word reads any other value as it did" */
    it("offers passkeys unless off, and opens two-step enrolment only on on", () => {
      expect(read({ PASSKEYS_ENABLED: "true" }).passkeysEnabled).toBe(true);
      expect(read({ PASSKEYS_ENABLED: "OFF" }).passkeysEnabled).toBe(true);
      expect(read({ MFA_ENROLLMENT_OPEN: "yes" }).mfaEnrollmentOpen).toBe(false);
      expect(read({ MFA_ENROLLMENT_OPEN: "true" }).mfaEnrollmentOpen).toBe(false);
    });
  });

  describe("given the two-step switch written the way the previous release read it", () => {
    /** @scenario "A switch the previous release spelled on and off reads the same way" */
    it('opens enrolment on "on" and keeps it closed on "off", blank or unset', () => {
      expect(read({ MFA_ENROLLMENT_OPEN: "on" }).mfaEnrollmentOpen).toBe(true);
      expect(read({ MFA_ENROLLMENT_OPEN: "off" }).mfaEnrollmentOpen).toBe(false);
      expect(read({ MFA_ENROLLMENT_OPEN: "" }).mfaEnrollmentOpen).toBe(false);
      expect(read({}).mfaEnrollmentOpen).toBe(false);
    });
  });

  describe("given the browser config the served page carries", () => {
    /** @scenario "The served page names the identifier-first screens as the sign-in front door" */
    it("names the identifier-first screens as the front door with no switch set", async () => {
      await expect(authBrowserConfig.project(read({}), noChallenge)).resolves.toMatchObject({
        identityFrontDoor: true,
      });
      await expect(
        authBrowserConfig.project(read({ PASSKEYS_ENABLED: "on" }), noChallenge),
      ).resolves.toMatchObject({ identityFrontDoor: true });
    });
  });

  describe("when the installation names the public URL readers sign in on", () => {
    /** @scenario "The served page carries the public URL readers sign in on" */
    it("hands that URL to the page, and omits it when none is named", async () => {
      await expect(
        authBrowserConfig.project(
          read({ NEXTAUTH_URL: "https://langwatch.acme.example" }),
          noChallenge,
        ),
      ).resolves.toMatchObject({ publicUrl: "https://langwatch.acme.example" });
      await expect(authBrowserConfig.project(read({}), noChallenge)).resolves.not.toHaveProperty(
        "publicUrl",
      );
    });
  });

  describe("given the CLI refresh-token lifetime", () => {
    const lifetime = (raw?: string) =>
      read({ LANGWATCH_CLI_REFRESH_TOKEN_TTL_SECONDS: raw }).cliRefreshTokenTtlSeconds;

    /** @scenario "A CLI refresh token lives 90 days unless the deployment says otherwise" */
    it("leaves the lifetime to the service's default when the deployment names none", () => {
      expect(lifetime()).toBeUndefined();
    });

    /** @scenario "An operator shortens the CLI refresh-token lifetime" */
    it("reads the operator's lifetime in seconds", () => {
      expect(lifetime("3600")).toBe(3600);
    });

    /** @scenario "An unreadable CLI refresh-token lifetime keeps the default" */
    it.each(["0", "-5", "1.5", "soon", ""])("boots and ignores %j", (raw) => {
      expect(lifetime(raw)).toBeUndefined();
    });
  });

  describe("given the browser asks whether passwords are on here", () => {
    it("projects the same rule the credential routes mount by", async () => {
      const passwords = async (environment: Record<string, string>) =>
        (await authBrowserConfig.project(read(environment), noChallenge)).emailPasswordEnabled;

      await expect(passwords({})).resolves.toBe(true);
      await expect(passwords({ IS_SAAS: "true" })).resolves.toBe(true);
      await expect(passwords({ IS_SAAS: "true", AUTH_PROVIDER: "auth0" })).resolves.toBe(false);
      await expect(
        passwords({ IS_SAAS: "true", AUTH_PROVIDER: "auth0", LOCAL_PASSWORDS_ENABLED: "on" }),
      ).resolves.toBe(true);
    });
  });

  describe("given the federated providers the Connect buttons offer", () => {
    const providers = async (environment: Record<string, string>) =>
      (await authBrowserConfig.project(read(environment), noChallenge)).federatedProviders;

    /** @scenario "The browser is told which providers the deployment offers" */
    it("lists the named provider then each social one, and none in email mode", async () => {
      await expect(
        providers({ AUTH_PROVIDER: "auth0", GOOGLE_CLIENT_ID: "g", GITHUB_CLIENT_ID: "h" }),
      ).resolves.toEqual(["auth0", "google", "github"]);
      await expect(providers({ GOOGLE_CLIENT_ID: "g" })).resolves.toEqual([]);
    });

    /** @scenario "The rail and the Connect list offer Claude after Microsoft" */
    it("offers Claude last among the social providers once it is mounted", async () => {
      const mounted = { ...noChallenge, findMountedSocialMethodIds: () => ["google", "claude"] };
      const environment = {
        AUTH_PROVIDER: "google",
        GOOGLE_CLIENT_ID: "g",
        CLAUDE_CLIENT_ID: "c",
        AZURE_AD_CLIENT_ID: "m",
        AZURE_AD_TENANT_ID: "t",
      };
      await expect(
        authBrowserConfig.project(read(environment), mounted).then((c) => c.federatedProviders),
      ).resolves.toEqual(["google", "azure-ad", "claude"]);
      await expect(providers({ CLAUDE_CLIENT_ID: "c" })).resolves.toEqual([]);
    });

    /** @scenario "The rail and the Connect list offer Claude after Microsoft" */
    it("leaves Claude out when its id is set without the secret, so nothing mounted", async () => {
      await expect(
        providers({ AUTH_PROVIDER: "google", GOOGLE_CLIENT_ID: "g", CLAUDE_CLIENT_ID: "c" }),
      ).resolves.toEqual(["google"]);
    });

    /** @scenario "The rail and the Connect list offer Claude after Microsoft" */
    it("leaves a named Claude out too while it is not mounted", async () => {
      await expect(
        providers({ AUTH_PROVIDER: "claude", GOOGLE_CLIENT_ID: "g", CLAUDE_CLIENT_ID: "c" }),
      ).resolves.toEqual(["google"]);
    });

    /** @scenario "Cloud's Connect buttons offer the native providers, never Auth0" */
    it("leaves Auth0 out on cloud, and keeps it on a self-hosted install", async () => {
      const cloud = { IS_SAAS: "true", AUTH_PROVIDER: "auth0", GOOGLE_CLIENT_ID: "g" };

      await expect(providers({ ...cloud, LOCAL_PASSWORDS_ENABLED: "on" })).resolves.toEqual([
        "google",
      ]);
      await expect(providers(cloud)).resolves.toEqual(["google"]);
      await expect(
        providers({ AUTH_PROVIDER: "auth0", LOCAL_PASSWORDS_ENABLED: "on", GOOGLE_CLIENT_ID: "g" }),
      ).resolves.toEqual(["auth0", "google"]);
    });
  });

  describe("given the installation's sign-up mode", () => {
    const signUpMode = async (environment: Record<string, string>) =>
      (await authBrowserConfig.project(read(environment), noChallenge)).signUpMode;

    /** @scenario "The sign-in screen learns the installation is invite-only" */
    it("hands the page invite_only when it is set, and open otherwise", async () => {
      await expect(signUpMode({ SIGN_UP_MODE: "invite_only" })).resolves.toBe("invite_only");
      await expect(signUpMode({})).resolves.toBe("open");
      await expect(signUpMode({ SIGN_UP_MODE: "" })).resolves.toBe("open");
    });

    it("refuses a mode nothing reads rather than leaving sign-up open", () => {
      expect(() => read({ SIGN_UP_MODE: "closed" })).toThrow(ConfigParseError);
    });
  });

  describe("given a deployment that sets the Turnstile keys", () => {
    const ALWAYS_PASSES_SECRET = "1x0000000000000000000000000000000AA";

    /** @scenario "The page learns the site key, and never the secret key" */
    it("hands the page the site key and nothing of the secret key", async () => {
      const projected = await authBrowserConfig.project(
        read({
          TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
          TURNSTILE_SECRET_KEY: ALWAYS_PASSES_SECRET,
        }),
        challengeRuns,
      );

      expect(projected.turnstileSiteKey).toBe("1x00000000000000000000AA");
      expect(JSON.stringify(projected)).not.toContain(ALWAYS_PASSES_SECRET);
    });

    /** @scenario "The page learns the site key, and never the secret key" */
    it("hands the page no site key when none is set, or a blank one", async () => {
      await expect(authBrowserConfig.project(read({}), challengeRuns)).resolves.not.toHaveProperty(
        "turnstileSiteKey",
      );
      await expect(
        authBrowserConfig.project(read({ TURNSTILE_SITE_KEY: "  " }), challengeRuns),
      ).resolves.not.toHaveProperty("turnstileSiteKey");
    });

    /** @scenario "The page learns the site key, and never the secret key" */
    it("hands the page no site key when the check does not run, so no widget shows unchecked", async () => {
      await expect(
        authBrowserConfig.project(
          read({ TURNSTILE_SITE_KEY: "1x00000000000000000000AA" }),
          noChallenge,
        ),
      ).resolves.not.toHaveProperty("turnstileSiteKey");
    });
  });

  describe("given only one half of the browser session identity is named", () => {
    /** @scenario "A cross-field rule refuses a half-configured feature at boot" */
    it("refuses the configuration and names both variables", () => {
      expect(() =>
        assertAuthServerConfig(
          {
            sessionUrl: undefined,
            mfaEnrollmentOpen: false,
            passkeysEnabled: false,
            passkeyHandleSecret: undefined,
            trustedIdpOrigins: undefined,
            idpSimulatorUrl: undefined,
            localPasswords: false,
            socialProviderBases: {
              google: undefined,
              github: undefined,
              gitlab: undefined,
              microsoft: undefined,
              claude: undefined,
            },
            isSaas: false,
            signUpMode: "open",
            publicBaseUrl: undefined,
            nodeEnvironment: undefined,
            cliRefreshTokenTtlSeconds: undefined,
            turnstileSiteKey: undefined,
            signInProviders: {
              authProvider: undefined,
              legacyProvider: undefined,
              googleClientId: undefined,
              githubClientId: undefined,
              gitlabClientId: undefined,
              azureAdClientId: undefined,
              azureAdTenantId: undefined,
              claudeClientId: undefined,
              auth0ClientId: undefined,
              auth0Issuer: undefined,
              oktaClientId: undefined,
              oktaIssuer: undefined,
              cognitoClientId: undefined,
              cognitoIssuer: undefined,
              oneLoginClientId: undefined,
              oneLoginIssuer: undefined,
              oidcClientId: undefined,
              oidcIssuer: undefined,
            },
          },
          "secret",
        ),
      ).toThrow(/NEXTAUTH_SECRET and NEXTAUTH_URL/);
    });
  });
});
