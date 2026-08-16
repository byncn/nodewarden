import type { Cipher } from '@/lib/types';

// Differential vault decryption support: lets the app re-decrypt only the ciphers that
// actually moved instead of the whole vault on every push notification or local patch.

export interface CipherDecryptIndexEntry {
  encryptedRef: Cipher;
  revision: string;
  decrypted: Cipher;
}

export type CipherDecryptIndex = Map<string, CipherDecryptIndexEntry>;

// Object identity is part of the key: every code path that rewrites an encrypted cipher
// produces a new object reference (upsertById / snapshot patching), so a reference change
// flags the item for re-decryption even when its revisionDate did not move (e.g. the
// local folder-deletion cascade clears folderId without a server round trip).
export function diffEncryptedCiphersAgainstIndex(
  encryptedCiphers: Cipher[],
  index: CipherDecryptIndex
): { changed: Cipher[]; removedIds: string[] } {
  const present = new Set(encryptedCiphers.map((cipher) => cipher.id));
  const removedIds: string[] = [];
  for (const id of index.keys()) {
    if (!present.has(id)) removedIds.push(id);
  }

  const changed: Cipher[] = [];
  for (const cipher of encryptedCiphers) {
    const entry = index.get(cipher.id);
    if (!entry || entry.encryptedRef !== cipher || entry.revision !== (cipher.revisionDate || '')) {
      changed.push(cipher);
    }
  }
  return { changed, removedIds };
}

// Merges freshly decrypted items with the previous decrypted objects, following the
// encrypted array order. Unchanged items keep their object identity so downstream
// memoized rows and indexes do not re-render. Returns null when an id cannot be
// resolved (caller should fall back to a full decrypt).
export function mergeDecryptedCiphers(
  encryptedCiphers: Cipher[],
  index: CipherDecryptIndex,
  freshDecrypted: Map<string, Cipher>
): Cipher[] | null {
  const merged: Cipher[] = new Array(encryptedCiphers.length);
  for (let i = 0; i < encryptedCiphers.length; i += 1) {
    const id = encryptedCiphers[i].id;
    const decrypted = freshDecrypted.get(id) ?? index.get(id)?.decrypted;
    if (!decrypted) return null;
    merged[i] = decrypted;
  }
  return merged;
}

export function buildCipherDecryptIndex(encryptedCiphers: Cipher[], decryptedCiphers: Cipher[]): CipherDecryptIndex {
  const decryptedById = new Map(decryptedCiphers.map((cipher) => [cipher.id, cipher]));
  const index: CipherDecryptIndex = new Map();
  for (const cipher of encryptedCiphers) {
    const decrypted = decryptedById.get(cipher.id);
    if (decrypted) {
      index.set(cipher.id, { encryptedRef: cipher, revision: cipher.revisionDate || '', decrypted });
    }
  }
  return index;
}
