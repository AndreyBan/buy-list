const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const ID_LENGTH = 15
// Largest multiple of 36 below 256: bytes at or above it are rejected so every char is equally likely.
const LIMIT = 256 - (256 % ALPHABET.length)

/** PocketBase-style record id: 15 chars of [a-z0-9]. */
export function newId(): string {
  let out = ''
  while (out.length < ID_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH))
    for (const b of bytes) {
      if (b < LIMIT && out.length < ID_LENGTH) out += ALPHABET[b % ALPHABET.length]
    }
  }
  return out
}
