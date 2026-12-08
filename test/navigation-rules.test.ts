import { describe, expect, it } from 'vitest';
import { isCapturedSocketUrl } from '../src/main/autodarts/constants';
import { classifyNavigation, classifyWindowOpen, urlForLog } from '../src/main/navigation-rules';

describe('classifyNavigation (main view)', () => {
  const nav = (u: string) => classifyNavigation(u, 'main').action;
  it('allows the app, legacy host and Autodarts login subdomains', () => {
    expect(nav('https://play.autodarts.com/boards')).toBe('allow');
    expect(nav('https://play.autodarts.io/')).toBe('allow');
    expect(nav('https://login.autodarts.com/realms/x')).toBe('allow');
  });
  it('allows known login providers, path-restricted where needed', () => {
    expect(nav('https://accounts.google.com/o/oauth2/auth')).toBe('allow');
    expect(nav('https://discord.com/oauth2/authorize?client_id=1')).toBe('allow');
    expect(nav('https://discord.com/channels/123')).toBe('external');
    expect(nav('https://github.com/login/oauth/authorize')).toBe('allow');
    expect(nav('https://github.com/autodarts')).toBe('external');
  });
  it('allows Google\'s accounts.youtube.com cookie-sync hop (seen in the real login flow)', () => {
    expect(nav('https://accounts.youtube.com/accounts/SetSID?ssdc=1&sidt=x')).toBe('allow');
    expect(nav('https://accounts.youtube.com/other')).toBe('external');
    expect(nav('https://www.youtube.com/watch?v=1')).toBe('external');
  });
  it('allows the verified Autodarts login hosts', () => {
    expect(nav('https://api.autodarts.com/auth/v1/providers/google/authorize?client_id=autodarts-play')).toBe('allow');
    expect(nav('https://play.autodarts.com/auth/google/callback?code=x')).toBe('allow');
  });
  it('sends marketing/shop/docs and other sites to the system browser', () => {
    expect(nav('https://autodarts.com/')).toBe('external');
    expect(nav('https://shop.autodarts.com/item')).toBe('external');
    expect(nav('https://example.com/')).toBe('external');
    expect(nav('mailto:hi@example.com')).toBe('external');
  });
  it('denies dangerous schemes and about:blank in the main view', () => {
    expect(nav('file:///etc/passwd')).toBe('deny');
    expect(nav('javascript:alert(1)')).toBe('deny');
    expect(nav('about:blank')).toBe('deny');
    expect(nav('not a url')).toBe('deny');
  });
  it('does not treat look-alike domains as Autodarts', () => {
    expect(nav('https://play.autodarts.com.evil.example/')).toBe('external');
    expect(nav('https://notautodarts.com/')).toBe('external');
  });
});

describe('classifyNavigation (popup)', () => {
  it('allows any https page so multi-hop login flows work', () => {
    expect(classifyNavigation('https://accounts.youtube.com/accounts/SetSID', 'popup').action).toBe('allow');
    expect(classifyNavigation('about:blank', 'popup').action).toBe('allow');
    expect(classifyNavigation('file:///x', 'popup').action).toBe('deny');
  });
});

describe('classifyWindowOpen', () => {
  it('opens login popups in-app and other links externally', () => {
    expect(classifyWindowOpen('about:blank').action).toBe('allow');
    expect(classifyWindowOpen('https://accounts.google.com/x').action).toBe('allow');
    expect(classifyWindowOpen('https://www.youtube.com/watch?v=1').action).toBe('external');
    expect(classifyWindowOpen('chrome://settings').action).toBe('deny');
  });
});

describe('isCapturedSocketUrl', () => {
  it('captures only Autodarts websockets', () => {
    expect(isCapturedSocketUrl('wss://api.autodarts.com/ms/v0/subscribe')).toBe(true);
    expect(isCapturedSocketUrl('wss://widget.intercom.io/socket')).toBe(false);
    expect(isCapturedSocketUrl('https://api.autodarts.com/')).toBe(false);
  });
});

describe('urlForLog', () => {
  it('drops query strings of third-party URLs', () => {
    expect(urlForLog('https://accounts.google.com/v3/signin/challenge/pwd?TL=secret&Email=a@b.c')).toBe('https://accounts.google.com/v3/signin/challenge/pwd?…');
    expect(urlForLog('https://accounts.youtube.com/accounts/SetSID')).toBe('https://accounts.youtube.com/accounts/SetSID');
  });
  it('keeps Autodarts URLs but redacts their secrets', () => {
    expect(urlForLog('https://play.autodarts.com/auth/google/callback?code=abc')).not.toContain('abc');
    expect(urlForLog('https://play.autodarts.com/matches/1?x=2')).toBe('https://play.autodarts.com/matches/1?x=2');
  });
});
