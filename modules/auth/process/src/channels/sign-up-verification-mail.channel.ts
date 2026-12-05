/** One sign-up confirmation link, addressed. */
export type SignUpVerificationLink = { email: string; verificationUrl: string };

/** The way back into an account a sign-up named, addressed. */
export type SignUpAccountExistsNotice = {
  email: string;
  signInUrl: string;
  resetPasswordUrl: string;
};

/** The mail a sign-up sends: a confirmation link, or the notice an account already exists. */
export abstract class SignUpVerificationMailChannel {
  abstract sendVerificationLink(input: SignUpVerificationLink): Promise<void>;
  abstract sendAccountExistsNotice(input: SignUpAccountExistsNotice): Promise<void>;
}
