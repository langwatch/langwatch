/** One passkey change, addressed to the account owner. */
export type PasskeyChangeNotice = {
  email: string;
  change: "added" | "removed";
  passkeyName: string | null;
  securityUrl: string | null;
};

/** The mail telling an account owner a passkey was added or removed. */
export abstract class PasskeyChangeMailChannel {
  abstract sendPasskeyChange(input: PasskeyChangeNotice): Promise<void>;
}
