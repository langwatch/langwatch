import { randomBytes } from "node:crypto";

const SHARE_TOKEN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SHARE_TOKEN_CHARS = 32;

/** Unbiased: a byte is masked to six bits and redrawn when it falls past the alphabet. */
export function generateShareToken(): string {
  let token = "";
  while (token.length < SHARE_TOKEN_CHARS) {
    for (const byte of randomBytes(SHARE_TOKEN_CHARS)) {
      const index = byte & 63;
      if (index < SHARE_TOKEN_ALPHABET.length && token.length < SHARE_TOKEN_CHARS) {
        token += SHARE_TOKEN_ALPHABET[index];
      }
    }
  }
  return token;
}
