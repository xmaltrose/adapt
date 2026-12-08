import { describe, expect, it } from 'vitest';
import { displayLink, findAutodartsLink, isLobbyLink, samePage } from '../src/main/autodarts/links';

const ID = '01a245f9-a5c7-7c31-b359-9141a9dae91a';
const LOBBY = `https://play.autodarts.com/lobby/${ID}`;

describe('findAutodartsLink', () => {
  it('finds a link on its own, in a chat message, without https://, and on the old .io host', () => {
    expect(findAutodartsLink(LOBBY)).toBe(LOBBY);
    expect(findAutodartsLink(`  join my lobby: ${LOBBY} see you there`)).toBe(LOBBY);
    expect(findAutodartsLink(`play.autodarts.com/lobby/${ID}`)).toBe(LOBBY);
    expect(findAutodartsLink(`http://play.autodarts.io/lobby/${ID}`)).toBe(LOBBY);
    expect(findAutodartsLink(`HTTPS://PLAY.AUTODARTS.COM/lobby/${ID}`)).toBe(LOBBY);
  });
  it('keeps the query and hash (a private lobby may need them) but not chat punctuation around it', () => {
    expect(findAutodartsLink(`(${LOBBY}?invite=abc#x).`)).toBe(`${LOBBY}?invite=abc#x`);
    expect(findAutodartsLink(`<${LOBBY}>`)).toBe(LOBBY);
    expect(findAutodartsLink(`"${LOBBY}"`)).toBe(LOBBY);
  });
  it('accepts other app pages', () => {
    expect(findAutodartsLink('https://play.autodarts.com/matches/x')).toBe('https://play.autodarts.com/matches/x');
    expect(findAutodartsLink('play.autodarts.com')).toBe('https://play.autodarts.com/');
  });
  it('rejects anything that is not the Autodarts app', () => {
    for (const t of [
      '',
      'hello',
      'https://autodarts.com/lobby/x',
      'https://play.autodarts.com.evil.example/lobby/x',
      'https://evil.example/lobby/x',
      'https://play.autodarts.com:8443/lobby/x',
      'javascript:alert(1)',
      ID,
    ]) {
      expect(findAutodartsLink(t)).toBeNull();
    }
  });
  it('only ever returns an https URL on play.autodarts.com', () => {
    for (const t of [`http://play.autodarts.com/lobby/${ID}`, `see xplay.autodarts.com/lobby/${ID}`, `https://evil.example/?u=play.autodarts.com/lobby/${ID}`, `https://user:pw@play.autodarts.com/lobby/${ID}`]) {
      const link = findAutodartsLink(t);
      expect(link && new URL(link).origin).toBe('https://play.autodarts.com');
    }
  });
});

describe('lobby links', () => {
  it('tells lobby links from other pages', () => {
    expect(isLobbyLink(LOBBY)).toBe(true);
    expect(isLobbyLink(`${LOBBY}/`)).toBe(true);
    expect(isLobbyLink(`https://play.autodarts.com/join/${ID}`)).toBe(true);
    expect(isLobbyLink('https://play.autodarts.com/matches/x')).toBe(false);
    expect(isLobbyLink('https://play.autodarts.com/lobbies')).toBe(false);
  });
  it('shortens ids for display and compares pages without query or slash', () => {
    expect(displayLink(LOBBY)).toBe('play.autodarts.com/lobby/01a245f9…');
    expect(samePage(`${LOBBY}/?a=1`, LOBBY)).toBe(true);
    expect(samePage(LOBBY, 'https://play.autodarts.com/lobby/other')).toBe(false);
  });
});
