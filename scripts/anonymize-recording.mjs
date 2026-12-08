// Turns a real Adapt recording into a shareable test fixture:
// - replaces every UUID with a stable fake, and player/board names with "Player 1", "Board 1", …
// - drops avatar URLs, LAN URLs, device/detection metadata and camera-image frames
// Usage: node scripts/anonymize-recording.mjs <in.jsonl> <out.jsonl>

import { readFileSync, writeFileSync } from 'node:fs';

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error('usage: node scripts/anonymize-recording.mjs <in.jsonl> <out.jsonl>');
  process.exit(1);
}

const DROP_KEYS = new Set(['avatarUrl', 'internalURL', 'detection', 'metadata', 'email']);
const PERSON_HINT_KEYS = ['avatarUrl', 'userId', 'membership', 'boardId', 'country', 'index'];
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const lines = readFileSync(input, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// 1) collect personal names and board names
const names = new Map();
const boards = new Map();
const collect = (v) => {
  if (Array.isArray(v)) return v.forEach(collect);
  if (!v || typeof v !== 'object') return;
  if (typeof v.name === 'string' && PERSON_HINT_KEYS.some((k) => k in v) && !names.has(v.name)) names.set(v.name, `Player ${names.size + 1}`);
  if (typeof v.boardName === 'string' && !boards.has(v.boardName)) boards.set(v.boardName, `Board ${boards.size + 1}`);
  Object.values(v).forEach(collect);
};
lines.forEach(collect);
for (const l of lines) {
  const b = l.payload?.data?.body;
  if (b && typeof b.player === 'string' && !names.has(b.player)) names.set(b.player, `Player ${names.size + 1}`);
}

// 2) rewrite values
const scrub = (v) => {
  if (Array.isArray(v)) return v.map(scrub);
  if (typeof v === 'string') return names.get(v) ?? boards.get(v) ?? v;
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (DROP_KEYS.has(k)) continue;
    out[k] = k === 'country' ? 'xx' : scrub(val);
  }
  return out;
};

const uuids = new Map();
const fakeUuid = (u) => {
  const key = u.toLowerCase();
  if (!uuids.has(key)) uuids.set(key, `00000000-0000-4000-8000-${String(uuids.size + 1).padStart(12, '0')}`);
  return uuids.get(key);
};

const out = [];
for (const l of lines) {
  if (l.kind === 'frame' && l.payload?.channel === 'autodarts.boards.images') continue;
  const scrubbed = scrub(l);
  out.push(JSON.stringify(scrubbed).replace(UUID_RE, fakeUuid));
}
writeFileSync(output, `${out.join('\n')}\n`);
console.log(`wrote ${out.length} lines (${names.size} names, ${boards.size} boards, ${uuids.size} ids replaced) → ${output}`);
