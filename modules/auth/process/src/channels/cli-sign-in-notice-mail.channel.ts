/** One approved device sign-in, as its notice mail carries it. */
export type CliSignInNoticeMail = Readonly<{
  to: string;
  appName: string;
  requestedFromAddress: string | null;
  requestedFromCountry: string | null;
  approvedAtMs: number;
  reaches: readonly string[];
  reachesLaterOrganizations: boolean;
  devicesUrl: string;
}>;

/** The mail telling a person a device was signed in to their account. */
export abstract class CliSignInNoticeMailChannel {
  abstract sendNotice(input: CliSignInNoticeMail): Promise<void>;
}
