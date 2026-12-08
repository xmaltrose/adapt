// Turns raw CDP WebSocket payloads into structured values. Pure — no Electron imports.

export type ParsedPayload =
  | { format: 'json'; value: unknown }
  | { format: 'json-lines'; value: unknown[] }
  | { format: 'text'; value: string }
  | { format: 'binary'; value: string };

/**
 * @param opcode WebSocket opcode from CDP (1 = text, 2 = binary; binary payloads are base64).
 * @param payloadData `response.payloadData` from Network.webSocketFrame{Received,Sent}.
 */
export function parseFramePayload(opcode: number, payloadData: string): ParsedPayload {
  if (opcode === 2) return { format: 'binary', value: payloadData };
  const trimmed = payloadData.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { format: 'json', value: JSON.parse(trimmed) as unknown };
    } catch {
      // Some WS protocols batch several JSON messages per frame, newline-delimited.
      if (trimmed.includes('\n')) {
        const values: unknown[] = [];
        for (const line of trimmed.split('\n')) {
          const l = line.trim();
          if (!l) continue;
          try {
            values.push(JSON.parse(l) as unknown);
          } catch {
            return { format: 'text', value: payloadData };
          }
        }
        return { format: 'json-lines', value: values };
      }
    }
  }
  return { format: 'text', value: payloadData };
}
