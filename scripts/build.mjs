// Bundles main, preload and UI with esbuild into dist/. `--watch` rebuilds on change.
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/ui', { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info', legalComments: 'none' };
const configs = [
  { ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main/index.js', platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] },
  // Mod host (Electron utilityProcess) and the per-mod worker bootstrap.
  { ...common, entryPoints: ['src/main/mods/mod-host.ts'], outfile: 'dist/main/mod-host.js', platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] },
  { ...common, entryPoints: ['src/main/mods/mod-worker.ts'], outfile: 'dist/main/mod-worker.js', platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] },
  // Sandboxed preloads may only require('electron'), so everything else is bundled in.
  { ...common, entryPoints: ['src/preload/ui-preload.ts'], outfile: 'dist/preload/ui-preload.js', platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] },
  { ...common, entryPoints: ['src/ui-kit/adapt-ui.ts'], outfile: 'dist/web/adapt-ui.js', platform: 'browser', format: 'iife', target: 'chrome110', sourcemap: false },
  { ...common, entryPoints: ['src/ui-kit/ui-kit.ts'], outfile: 'dist/web/ui-kit.js', platform: 'browser', format: 'iife', target: 'chrome110', sourcemap: false },
  { ...common, entryPoints: ['src/web/adapt-page.ts'], outfile: 'dist/web/adapt-page.js', platform: 'browser', format: 'iife', target: 'chrome110', sourcemap: false },
  { ...common, entryPoints: ['src/web/adapt-client.ts'], outfile: 'dist/web/adapt-client.js', platform: 'browser', format: 'iife', target: 'chrome110', sourcemap: false },
  { ...common, entryPoints: ['src/web/adapt-board.ts'], outfile: 'dist/web/adapt-board.js', platform: 'browser', format: 'iife', target: 'chrome110', sourcemap: false },
  { ...common, entryPoints: ['src/ui/ui.ts'], outfile: 'dist/ui/ui.js', platform: 'browser', format: 'iife', target: 'chrome130' },
];

const copyStatic = () => {
  cpSync('src/ui/index.html', 'dist/ui/index.html');
  cpSync('src/ui/ui.css', 'dist/ui/ui.css');
  // UI kit: served to mod pages by the local server, and used by Adapt's own menu.
  mkdirSync('dist/web', { recursive: true });
  cpSync('src/ui-kit/adapt-ui.css', 'dist/web/adapt-ui.css');
  cpSync('src/ui-kit/ui-kit.html', 'dist/web/ui-kit.html');
  cpSync('src/ui-kit/adapt-ui.css', 'dist/ui/adapt-ui.css');
  // App icon for windows (taskbar / Wayland xdg-toplevel-icon) and the menu's logo mark.
  cpSync('build/icons/256x256.png', 'dist/ui/icon.png');
  cpSync('assets/logo/adapt-mark.svg', 'dist/ui/mark.svg');
};

if (watch) {
  copyStatic();
  for (const c of configs) await (await context(c)).watch();
  console.log('watching… (static UI files are copied once; restart watch after editing index.html/ui.css)');
} else {
  await Promise.all(configs.map((c) => build(c)));
  copyStatic();
}
