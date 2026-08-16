import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildCipherDecryptIndex,
  diffEncryptedCiphersAgainstIndex,
  mergeDecryptedCiphers,
} from '../webapp/src/lib/cipher-decrypt-diff';
import type { Cipher } from '../webapp/src/lib/types';

function enc(id: string, revisionDate = '2026-08-16T00:00:00Z'): Cipher {
  return { id, revisionDate } as unknown as Cipher;
}

function dec(id: string): Cipher {
  return { id, decName: `dec-${id}` } as unknown as Cipher;
}

test('diff reports nothing when refs and revisions are unchanged', () => {
  const encrypted = [enc('a'), enc('b')];
  const index = buildCipherDecryptIndex(encrypted, [dec('a'), dec('b')]);

  const diff = diffEncryptedCiphersAgainstIndex(encrypted, index);

  assert.deepEqual(diff.changed, []);
  assert.deepEqual(diff.removedIds, []);
});

test('diff flags a rewritten object even with the same revision (folder cascade case)', () => {
  const original = enc('a');
  const index = buildCipherDecryptIndex([original], [dec('a')]);
  const rewritten = { ...original, folderId: null } as Cipher;

  const diff = diffEncryptedCiphersAgainstIndex([rewritten], index);

  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0], rewritten);
});

test('diff flags additions and removals', () => {
  const encryptedA = enc('a');
  const encryptedB = enc('b');
  const index = buildCipherDecryptIndex([encryptedA, encryptedB], [dec('a'), dec('b')]);

  const diff = diffEncryptedCiphersAgainstIndex([encryptedA, enc('c')], index);

  assert.deepEqual(diff.changed.map((cipher) => cipher.id), ['c']);
  assert.deepEqual(diff.removedIds, ['b']);
});

test('merge keeps identity of unchanged items and follows encrypted order', () => {
  const encryptedA = enc('a');
  const encryptedB = enc('b');
  const decryptedA = dec('a');
  const decryptedB = dec('b');
  const index = buildCipherDecryptIndex([encryptedA, encryptedB], [decryptedA, decryptedB]);

  const freshB = dec('b');
  const merged = mergeDecryptedCiphers([encryptedB, encryptedA], index, new Map([['b', freshB]]));

  assert.equal(merged?.length, 2);
  assert.equal(merged?.[0], freshB);
  assert.equal(merged?.[1], decryptedA);
});

test('merge prunes removed items', () => {
  const index = buildCipherDecryptIndex([enc('a'), enc('b')], [dec('a'), dec('b')]);

  const merged = mergeDecryptedCiphers([enc('a')], index, new Map());

  assert.deepEqual(merged?.map((cipher) => cipher.id), ['a']);
});

test('merge returns null when an id cannot be resolved', () => {
  const index = buildCipherDecryptIndex([enc('a')], [dec('a')]);

  assert.equal(mergeDecryptedCiphers([enc('a'), enc('ghost')], index, new Map()), null);
});
