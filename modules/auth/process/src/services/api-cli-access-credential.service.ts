import { CliDeviceSessionService } from "../features/cli-device/services/cli-device-session.service.ts";
import type {
  ApiProjectCredential,
  ApiRestCredentialPeers,
} from "./api-rest-credentials.service.ts";

type CliProjects = ApiRestCredentialPeers["cliProjects"];

type CliAccessCredential = ApiProjectCredential & Readonly<{ actsAsPerson: { userId: string } }>;

/** A project-bound access token (`lw_at_`, header or bearer) as its person. */
export class ApiCliAccessCredentialService {
  static create({ cliProjects }: { cliProjects: CliProjects }): ApiCliAccessCredentialService {
    return new ApiCliAccessCredentialService(cliProjects);
  }

  private constructor(private readonly cliProjects: CliProjects) {}

  /** The person behind the request's token; null when it carries no CLI access token. */
  async findCredential({ request }: { request: Request }): Promise<CliAccessCredential | null> {
    const xAuthToken = request.headers.get("x-auth-token")?.trim();
    const presented = xAuthToken?.startsWith("lw_at_")
      ? `Bearer ${xAuthToken}`
      : request.headers.get("authorization");
    const token = CliDeviceSessionService.extractBearerCliAccessToken(presented);
    if (!token) return null;

    const held = await this.cliProjects.getCliAccessProject({ authorization: `Bearer ${token}` });

    return {
      project: held.project,
      resolved: {
        type: "cliAccessToken",
        userId: held.userId,
        organizationId: held.organizationId,
        project: held.project,
      },
      markUsed: () => {},
      actsAsPerson: { userId: held.userId },
    };
  }
}
