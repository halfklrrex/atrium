import { describe, expect, it } from 'vitest';
import {
  IDENTITY_LIMITS,
  avatarStoragePath,
  avatarStoragePrefix,
  isSafeUid,
  avatarUrl,
  effectivePhotoUrl,
  identityNameSchema,
  identityOverrideOf,
  updateMyIdentityRequestSchema,
  updateMyIdentityResultSchema,
} from '../index';

describe('identityNameSchema', () => {
  it('trims and accepts 1 to 60 characters', () => {
    expect(identityNameSchema.parse('  Avery Quinn  ')).toBe('Avery Quinn');
    expect(identityNameSchema.parse('a')).toBe('a');
    expect(identityNameSchema.safeParse('x'.repeat(IDENTITY_LIMITS.nameMax)).success).toBe(true);
  });
  it('refuses empty, too long and multi-line names', () => {
    expect(identityNameSchema.safeParse('').success).toBe(false);
    expect(identityNameSchema.safeParse('   ').success).toBe(false);
    expect(identityNameSchema.safeParse('x'.repeat(IDENTITY_LIMITS.nameMax + 1)).success).toBe(
      false,
    );
    expect(identityNameSchema.safeParse('Avery\nQuinn').success).toBe(false);
    expect(identityNameSchema.safeParse('Avery\rQuinn').success).toBe(false);
    expect(identityNameSchema.safeParse('Avery\u2028Quinn').success).toBe(false);
  });
  it('counts the length after trimming', () => {
    expect(identityNameSchema.safeParse(` ${'x'.repeat(IDENTITY_LIMITS.nameMax)} `).success).toBe(
      true,
    );
  });
});

describe('updateMyIdentityRequestSchema', () => {
  const b64 = 'UklGRnh4eHhXRUJQVlA4IA==';
  it('accepts a name, a picture, a reset and a targetUid', () => {
    expect(updateMyIdentityRequestSchema.safeParse({ displayName: 'Avery' }).success).toBe(true);
    expect(updateMyIdentityRequestSchema.safeParse({ displayName: null }).success).toBe(true);
    expect(updateMyIdentityRequestSchema.safeParse({ picture: null }).success).toBe(true);
    expect(updateMyIdentityRequestSchema.safeParse({ picture: { dataBase64: b64 } }).success).toBe(
      true,
    );
    expect(
      updateMyIdentityRequestSchema.safeParse({ displayName: 'Bot', targetUid: 'ai1' }).success,
    ).toBe(true);
  });
  it('refuses an empty request, unknown keys and bad pictures', () => {
    expect(updateMyIdentityRequestSchema.safeParse({}).success).toBe(false);
    expect(updateMyIdentityRequestSchema.safeParse({ targetUid: 'ai1' }).success).toBe(false);
    expect(updateMyIdentityRequestSchema.safeParse({ displayName: 'A', extra: 1 }).success).toBe(
      false,
    );
    expect(
      updateMyIdentityRequestSchema.safeParse({ picture: { dataBase64: 'not base64!!' } }).success,
    ).toBe(false);
    const tooBig = 'A'.repeat(Math.ceil(IDENTITY_LIMITS.pictureMaxBytes / 3) * 4 + 4);
    expect(
      updateMyIdentityRequestSchema.safeParse({ picture: { dataBase64: tooBig } }).success,
    ).toBe(false);
  });
  it('the result schema is strict', () => {
    expect(
      updateMyIdentityResultSchema.safeParse({
        displayNameOverride: null,
        photoVersion: null,
        photoURL: null,
      }).success,
    ).toBe(true);
    expect(
      updateMyIdentityResultSchema.safeParse({ displayNameOverride: null, extra: 1 }).success,
    ).toBe(false);
  });
});

describe('avatar helpers', () => {
  it('builds the storage path and the versioned public URL', () => {
    expect(avatarStoragePath('u1', 7)).toBe('avatars/u1/7.webp');
    expect(avatarStoragePrefix('u1')).toBe('avatars/u1/');
    expect(avatarUrl('u1', 3)).toBe('https://atrium-workboards.web.app/avatar/u1?v=3');
  });
  it('reads the override fields defensively', () => {
    expect(identityOverrideOf(null)).toEqual({ displayNameOverride: null, photoVersion: null });
    expect(identityOverrideOf({ displayNameOverride: ' ', photoVersion: -1 })).toEqual({
      displayNameOverride: null,
      photoVersion: null,
    });
    expect(identityOverrideOf({ displayNameOverride: 'Avery', photoVersion: 2 })).toEqual({
      displayNameOverride: 'Avery',
      photoVersion: 2,
    });
  });
  it('prefers the Atrium picture over the Google one', () => {
    const google = 'https://example.com/a.png';
    expect(effectivePhotoUrl('u1', null, google)).toBe(google);
    expect(effectivePhotoUrl('u1', { displayNameOverride: null, photoVersion: null }, google)).toBe(
      google,
    );
    expect(effectivePhotoUrl('u1', { displayNameOverride: null, photoVersion: 0 }, google)).toBe(
      avatarUrl('u1', 0),
    );
  });
});

describe('isSafeUid', () => {
  it('accepts plain uids and refuses anything that could change a Storage path', () => {
    expect(isSafeUid('abc_DEF-123')).toBe(true);
    expect(isSafeUid('a'.repeat(128))).toBe(true);
    for (const bad of [
      '',
      'a'.repeat(129),
      '../x',
      'a/b',
      'a b',
      'a.b',
      'a\nb',
      'é',
      7,
      null,
      undefined,
    ]) {
      expect(isSafeUid(bad), String(bad)).toBe(false);
    }
  });
});
