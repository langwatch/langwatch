import type { Instant } from "@langwatch/time";

/** One registered passkey, as the assertion check reads it. */
export type StoredPasskey = Readonly<{
  id: string;
  userId: string;
  /** base64url, as the authenticator names the credential. */
  credentialId: string;
  /** The COSE public key, standard base64 as Better Auth's passkey plugin stores it. */
  publicKey: string;
  counter: number;
  transports: readonly string[];
  /** The name its holder gave it; null when it has none. */
  name: string | null;
  /** When it was registered. */
  createdAt: Instant;
}>;

/** The `Passkey` rows Better Auth's plugin registers, read and advanced by auth alone. */
export abstract class PasskeyRepository {
  abstract findForUser(input: { userId: string }): Promise<StoredPasskey[]>;
  /** Every row naming this credential id, whoever holds it. */
  abstract findByCredentialId(input: { credentialId: string }): Promise<StoredPasskey[]>;
  /** The row with this id, as one element, or none. */
  abstract findById(input: { id: string }): Promise<StoredPasskey[]>;
  /** Moves the signature counter forward; never backwards. */
  abstract advanceCounter(input: { id: string; counter: number }): Promise<void>;
}
