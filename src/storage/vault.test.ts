import { describe, expect, it } from 'vitest';
import { DEFAULT_SESSION_TTL_HOURS, isSessionExpired } from './vault.ts';

describe('vault session expiry helper', () => {
  it('defaults to 24-hour TTL and flags expired sessions accurately', () => {
    expect(DEFAULT_SESSION_TTL_HOURS).toBe(24);
    const now = Date.parse('2026-12-23T12:00:00Z');
    expect(isSessionExpired(null, now)).toBe(false);
    expect(isSessionExpired({ authenticatedAt: undefined }, now)).toBe(false);
    expect(isSessionExpired({ authenticatedAt: now - 23 * 3600 * 1000 }, now)).toBe(false);
    expect(isSessionExpired({ authenticatedAt: now - 24 * 3600 * 1000 }, now)).toBe(true);
    expect(isSessionExpired({ authenticatedAt: now - 13 * 3600 * 1000, sessionTtlHours: 12 }, now)).toBe(true);
    expect(isSessionExpired({ authenticatedAt: now - 48 * 3600 * 1000, sessionTtlHours: 168 }, now)).toBe(false);
  });
});
