import { describe, expect, it } from 'vitest';
import { ACCOUNT_ME_URL_RE } from '../src/main/autodarts/constants';
import { extractAccount } from '../src/main/autodarts/session-identity';

describe('extractAccount', () => {
  it('keeps only id and username', () => {
    const body = JSON.stringify({ id: '11111111-2222-4333-8444-55555555555A', username: 'test_player', email: 'x@y.z', firstName: 'A', lastName: 'B' });
    expect(extractAccount(body)).toEqual({ id: '11111111-2222-4333-8444-55555555555a', username: 'test_player' });
  });
  it('rejects junk', () => {
    expect(extractAccount(null)).toBeNull();
    expect(extractAccount('nope')).toBeNull();
    expect(extractAccount(JSON.stringify({ id: 42 }))).toBeNull();
  });
  it('matches only the account endpoint', () => {
    expect(ACCOUNT_ME_URL_RE.test('https://api.autodarts.com/auth/v1/account/me')).toBe(true);
    expect(ACCOUNT_ME_URL_RE.test('https://api.autodarts.com/user/v1/users/abc')).toBe(false);
    expect(ACCOUNT_ME_URL_RE.test('https://evil.example/auth/v1/account/me')).toBe(false);
  });
});
