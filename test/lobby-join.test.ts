import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { CdpSniffer } from '../src/main/autodarts/cdp-sniffer';
import { joinFailureReason, joinPageLobby, joinRequestLobby, watchLobbyJoins, type JoinFailure } from '../src/main/autodarts/lobby-join';

const ID = '01a246ac-863a-787e-ab4d-338a5f1dfa71';
const JOIN = `https://api.autodarts.com/gs/v0/lobbies/${ID}/players`;

describe('join links and requests', () => {
  it('recognizes the invite page and the join request', () => {
    expect(joinPageLobby(`https://play.autodarts.com/join/${ID}`)).toBe(ID);
    expect(joinPageLobby(`https://play.autodarts.com/lobby/${ID}`)).toBeNull();
    expect(joinRequestLobby('POST', JOIN)).toBe(ID);
    expect(joinRequestLobby('GET', `https://api.autodarts.com/gs/v0/lobbies/${ID}`)).toBe(ID);
    expect(joinRequestLobby('GET', JOIN)).toBeNull();
    expect(joinRequestLobby('DELETE', `https://api.autodarts.com/gs/v0/lobbies/${ID}`)).toBeNull();
    expect(joinRequestLobby('POST', `https://evil.example/gs/v0/lobbies/${ID}/players`)).toBeNull();
  });

  it('takes Autodarts’ reason from the error body (shape verified 2026-12-05)', () => {
    expect(joinFailureReason(JSON.stringify({ statusCode: 400, error: { status: 400, code: 'bad_request', message: 'lobby is already full' } }))).toBe('Lobby is already full');
    expect(joinFailureReason(JSON.stringify({ error: 'Not Found', message: `lobby ${ID} not found` }))).toBe('Lobby not found');
    expect(joinFailureReason(JSON.stringify({ error: { message: '<b>x</b>' } }))).toBe('Bx/b');
    expect(joinFailureReason('not json')).toBeNull();
    expect(joinFailureReason(null)).toBeNull();
    expect(joinFailureReason(JSON.stringify({ statusCode: 500 }))).toBeNull();
  });
});

describe('watchLobbyJoins', () => {
  const setup = (bodies: Record<string, string>) => {
    const sniffer = Object.assign(new EventEmitter(), { getResponseBody: (id: string) => Promise.resolve(bodies[id] ?? null) });
    const failures: JoinFailure[] = [];
    watchLobbyJoins(sniffer as unknown as CdpSniffer, (f) => failures.push(f));
    const send = (id: string, method: string, url = JOIN) => sniffer.emit('cdp', 'Network.requestWillBeSent', { requestId: id, request: { url, method } }, '');
    const answer = (id: string, status: number) => {
      sniffer.emit('cdp', 'Network.responseReceived', { requestId: id, response: { status } }, '');
      sniffer.emit('cdp', 'Network.loadingFinished', { requestId: id }, '');
    };
    return { sniffer, failures, send, answer };
  };

  it('reports a refused join with its reason, and nothing for a successful one or a preflight', async () => {
    const { failures, send, answer } = setup({ '2': JSON.stringify({ statusCode: 400, error: { code: 'bad_request', message: 'lobby is already full' } }) });
    send('0', 'OPTIONS');
    answer('0', 204);
    send('1', 'POST');
    answer('1', 201);
    send('2', 'POST');
    answer('2', 400);
    await new Promise((r) => setTimeout(r, 0));
    expect(failures).toEqual([{ lobbyId: ID, status: 400, reason: 'Lobby is already full' }]);
  });

  it('reports a lobby that could not be loaded (404 "lobby not found", verified)', async () => {
    const { failures, send, answer } = setup({ '1': JSON.stringify({ statusCode: 404, error: { code: 'not_found', message: 'lobby not found' } }) });
    send('1', 'GET', `https://api.autodarts.com/gs/v0/lobbies/${ID}`);
    answer('1', 404);
    await new Promise((r) => setTimeout(r, 0));
    expect(failures).toEqual([{ lobbyId: ID, status: 404, reason: 'Lobby not found' }]);
  });

  it('reports a join that got no answer, but not one the page cancelled', () => {
    const { sniffer, failures, send } = setup({});
    send('1', 'POST');
    sniffer.emit('cdp', 'Network.loadingFailed', { requestId: '1', canceled: true }, '');
    send('2', 'POST');
    sniffer.emit('cdp', 'Network.loadingFailed', { requestId: '2', errorText: 'net::ERR_INTERNET_DISCONNECTED' }, '');
    expect(failures).toEqual([{ lobbyId: ID, status: null, reason: null }]);
  });
});
