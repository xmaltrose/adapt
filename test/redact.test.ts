import { describe, expect, it } from 'vitest';
import { REDACTED, redactString, redactUrl, redactValue } from '../src/main/autodarts/redact';

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXBhcnQ';

describe('redactValue', () => {
  it('redacts sensitive keys and keeps structure', () => {
    const input = { accessToken: 'abc', user: { name: 'Alice', password: 'x' }, score: 60, nested: [{ Authorization: 'Bearer zzz' }] };
    expect(redactValue(input)).toEqual({ accessToken: REDACTED, user: { name: 'Alice', password: REDACTED }, score: 60, nested: [{ Authorization: REDACTED }] });
  });

  it('walks objects under sensitive keys instead of dropping them', () => {
    expect(redactValue({ session: { id: 'abc', players: 2 } })).toEqual({ session: { id: 'abc', players: 2 } });
  });

  it('redacts JWTs embedded in arbitrary strings', () => {
    expect(redactValue({ msg: `token is ${JWT} ok` })).toEqual({ msg: `token is ${REDACTED} ok` });
  });

  it('does not mutate the input', () => {
    const input = { token: 'x' };
    redactValue(input);
    expect(input.token).toBe('x');
  });

  it('handles primitives and null', () => {
    expect(redactValue(null)).toBeNull();
    expect(redactValue(42)).toBe(42);
  });
});

describe('redactString', () => {
  it('redacts bearer headers', () => {
    expect(redactString('Authorization: Bearer abcdefghijkl.mnop')).toBe(`Authorization: Bearer ${REDACTED}`);
  });
});

describe('redactUrl', () => {
  it('redacts token query params and OAuth code/state', () => {
    const out = redactUrl('wss://api.autodarts.com/ws?token=secret&board=1');
    expect(out).toContain('board=1');
    expect(out).not.toContain('secret');
    const cb = redactUrl('https://play.autodarts.com/callback?code=abc&state=xyz');
    expect(cb).not.toContain('abc');
    expect(cb).not.toContain('xyz');
  });

  it('redacts implicit-flow fragments and userinfo', () => {
    const out = redactUrl('https://user:pw@play.autodarts.com/#access_token=foo&x=1');
    expect(out).not.toContain('foo');
    expect(out).not.toContain('pw@');
  });

  it('leaves normal URLs alone', () => {
    expect(redactUrl('https://play.autodarts.com/boards/123')).toBe('https://play.autodarts.com/boards/123');
  });
});
