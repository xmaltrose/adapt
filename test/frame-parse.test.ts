import { describe, expect, it } from 'vitest';
import { parseFramePayload } from '../src/main/autodarts/frame-parse';

describe('parseFramePayload', () => {
  it('parses JSON text frames', () => {
    expect(parseFramePayload(1, '{"a":1}')).toEqual({ format: 'json', value: { a: 1 } });
  });
  it('parses newline-delimited JSON batches', () => {
    expect(parseFramePayload(1, '{"a":1}\n{"b":2}\n')).toEqual({ format: 'json-lines', value: [{ a: 1 }, { b: 2 }] });
  });
  it('keeps non-JSON text as text', () => {
    expect(parseFramePayload(1, 'ping')).toEqual({ format: 'text', value: 'ping' });
    expect(parseFramePayload(1, '{broken')).toEqual({ format: 'text', value: '{broken' });
  });
  it('keeps binary frames as base64', () => {
    expect(parseFramePayload(2, 'AAEC')).toEqual({ format: 'binary', value: 'AAEC' });
  });
});
