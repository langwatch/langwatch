/**
 * The people behind the key a signed LangWatch models call names, for the sign-up review hold
 * (ADR-223 v27). Spec: specs/auth/sign-up-screening.feature
 */
import { type ApiKeyApi, peopleBehindApiKey } from "@langwatch/api-key-contract";
import { jsonTextField } from "@langwatch/api/json-text-field";
import type { GatewayVirtualKeyRecord } from "@langwatch/gateway-contract";
import { z } from "zod";

/** `api_key_id` is the LangWatch API key behind a project's managed model key, when it is one. */
const signedKeyOfText = jsonTextField(
  z.object({
    virtual_key_id: z.string().min(1),
    organization_id: z.string().min(1),
    api_key_id: z.string().min(1).optional(),
  }),
);

type GatewaySignedKeyPeopleCollaborators = Readonly<{
  virtualKeys: {
    findById(input: {
      id: string;
      organizationId: string;
    }): Promise<Pick<
      GatewayVirtualKeyRecord,
      "createdById" | "principalUserId" | "lineageUserId" | "lineageApiKeyId"
    > | null>;
  };
  apiKeys: Pick<ApiKeyApi, "findById">;
}>;

export class GatewaySignedKeyPeopleService {
  static create(collaborators: GatewaySignedKeyPeopleCollaborators): GatewaySignedKeyPeopleService {
    return new GatewaySignedKeyPeopleService(collaborators);
  }

  private constructor(private readonly collaborators: GatewaySignedKeyPeopleCollaborators) {}

  /** A LangWatch API key's people, or a virtual key's: who made it and who it descends from. */
  async findPeople({ signedBody }: { signedBody: string }): Promise<string[]> {
    const signed = signedKeyOfText.safeParse(signedBody);
    if (!signed.success) return [];
    const {
      api_key_id: apiKeyId,
      virtual_key_id: id,
      organization_id: organizationId,
    } = signed.data;
    if (apiKeyId) return this.#peopleOfApiKey(apiKeyId);
    const key = await this.collaborators.virtualKeys.findById({ id, organizationId });
    if (!key) return [];
    const parents = key.lineageApiKeyId ? await this.#peopleOfApiKey(key.lineageApiKeyId) : [];
    const people = [key.createdById, key.principalUserId, key.lineageUserId, ...parents];
    return [...new Set(people.filter((userId) => typeof userId === "string"))];
  }

  async #peopleOfApiKey(id: string): Promise<string[]> {
    const key = await this.collaborators.apiKeys.findById({ id });
    return key ? peopleBehindApiKey({ key }) : [];
  }
}
