// Every script shipped with the bundled mods must at least parse (pages, displays, main.js).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '../resources/mods');
const files: string[] = [];
const walk = (dir: string) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
};
walk(root);

describe('bundled mod scripts', () => {
  it('found the scripts', () => expect(files.length).toBeGreaterThanOrEqual(6));
  for (const f of files) {
    it(`parses: ${path.relative(root, f)}`, () => {
      expect(() => new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f })).not.toThrow();
    });
  }
});
