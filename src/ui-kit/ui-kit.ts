// Gallery for the Adapt UI kit (/adapt/ui-kit.html). Every example shows the component and how to make it.

interface Kit {
  h: (tag: string, props?: Record<string, unknown>, ...children: unknown[]) => HTMLElement;
  [k: string]: (...args: never[]) => HTMLElement;
}
const ui = (window as unknown as { AdaptUI: Kit & Record<string, (...a: unknown[]) => unknown> }).AdaptUI;
const h = ui.h as (tag: string, props?: Record<string, unknown>, ...children: unknown[]) => HTMLElement;
const call = <T = HTMLElement>(name: string, ...args: unknown[]) => (ui[name] as (...a: unknown[]) => T)(...args);

function demo(title: string, live: Node[], code: string): HTMLElement {
  const pre = h('pre', { text: code.trim() });
  return call('card', title, h('div', { class: 'demo' }, h('div', { class: 'a-stack' }, ...live), pre));
}

function html(markup: string): Node[] {
  const t = document.createElement('template');
  t.innerHTML = markup.trim(); // static, trusted markup from this file
  return [...t.content.childNodes];
}

const sections: HTMLElement[] = [
  demo(
    'Buttons',
    html(`<div class="a-row"><button class="a-btn a-btn-primary">Save</button><button class="a-btn">Default</button><button class="a-btn a-btn-ghost">Ghost</button><button class="a-btn a-btn-danger">Remove</button><button class="a-btn a-btn-sm">Small</button></div>`),
    `<button class="a-btn a-btn-primary">Save</button>
<button class="a-btn">Default</button>
<button class="a-btn a-btn-ghost">Ghost</button>
<button class="a-btn a-btn-danger">Remove</button>
<button class="a-btn a-btn-sm">Small</button>

// JS
AdaptUI.button('Save', onSave, { variant: 'primary' })`,
  ),
  demo(
    'Fields with hints',
    [
      call('field', 'Your name', call('input', { placeholder: '' }), { hint: 'Leave empty to use your Autodarts name.' }),
      call('field', 'Preset', call('input', { type: 'number', value: 3, min: 1, max: 250 })),
      call('field', 'Mode', call('select', [['calm', 'Calm'], ['wild', 'Wild']], 'calm', () => undefined)),
    ],
    `<div class="a-field">
  <label class="a-label" for="name">Your name</label>
  <input class="a-input" id="name">
  <span class="a-hint">Leave empty to use your Autodarts name.</span>
</div>

// JS
AdaptUI.field('Your name', AdaptUI.input({ onInput: save }),
              { hint: 'Leave empty to use your Autodarts name.' })`,
  ),
  demo(
    'Checkbox and switch',
    [
      call('checkbox', 'Hide opponents’ names', true, () => undefined, { hint: 'They appear as “Opponent”.' }),
      call('switch', 'Instant switching', false, () => undefined),
    ],
    `<label class="a-check"><input type="checkbox"> Hide opponents’ names</label>
<label class="a-switch"><input type="checkbox" role="switch"> Instant switching</label>

// JS
AdaptUI.checkbox('Hide opponents’ names', true, (on) => …, { hint: '…' })
AdaptUI.switch('Instant switching', false, (on) => …)`,
  ),
  demo(
    'Slider with value, segmented buttons, colour',
    [
      call('field', 'Brightness', call('range', { min: 0, max: 100, value: 80, unit: '%', label: 'Brightness', onInput: () => undefined })),
      call('field', 'Position', call('segmented', [['top', 'Above'], ['bottom', 'Below']], 'top', () => undefined)),
      call('field', 'Accent', call('color', '#3fb6a8', () => undefined, { label: 'Accent' })),
    ],
    `AdaptUI.range({ min: 0, max: 100, value: 80, unit: '%', onInput: (v) => … })
AdaptUI.segmented([['top', 'Above'], ['bottom', 'Below']], 'top', (v) => …)
AdaptUI.color('#3fb6a8', (hex) => …)

<!-- markup -->
<div class="a-range"><input type="range"><output>80%</output></div>
<div class="a-seg"><button aria-pressed="true">Above</button><button>Below</button></div>
<div class="a-color"><input type="color"></div>`,
  ),
  demo(
    'List rows, badges and status dots',
    [
      h(
        'ul',
        { class: 'a-list' },
        call('listRow', '180', 'Plays when someone scores 180', call('badge', 'Rainbow', 'accent'), call('button', 'Edit', () => undefined, { size: 'sm' })),
        call('listRow', 'Bust', null, call('badge', 'Not set'), call('button', 'Choose…', () => undefined, { size: 'sm' })),
      ),
      ...html(`<div class="a-row"><span class="a-badge a-badge-ok"><span class="a-dot a-dot-ok"></span>Running</span><span class="a-badge a-badge-warn">Paused</span><span class="a-badge a-badge-bad">Error</span><span class="a-chip">chip</span></div>`),
    ],
    `AdaptUI.listRow('180', 'Plays when someone scores 180',
                AdaptUI.badge('Rainbow', 'accent'),
                AdaptUI.button('Edit', onEdit, { size: 'sm' }))

<span class="a-badge a-badge-ok"><span class="a-dot a-dot-ok"></span>Running</span>`,
  ),
  demo(
    'Banners, empty state, toast and save indicator',
    [
      ...html(`<div class="a-banner a-banner-warn"><strong>Heads up.</strong> Autodarts was updated.</div>`),
      call('empty', 'No device yet', 'Add your WLED controller to get started.', call('button', 'Find devices', () => undefined, { variant: 'primary' })),
      h('div', { class: 'a-row' }, call('button', 'Show a toast', () => call('toast', 'Saved!')), h('span', { id: 'save-demo' })),
    ],
    `<div class="a-banner a-banner-warn">…</div>
AdaptUI.empty('No device yet', 'Add your controller…', button)
AdaptUI.toast('Saved!')               // or { error: true }

const ind = AdaptUI.saveIndicator(document.getElementById('save'));
const saver = AdaptUI.autosave(() => adaptPage.call('save', cfg), { indicator: ind });
saver.schedule();                    // after every change`,
  ),
  demo(
    'Loading',
    [call('loading', 'Loading effects from 192.168.1.50…'), call('loading', 'Loading your settings…', { block: true }), h('div', { class: 'a-row' }, call('spinner'), h('span', { class: 'a-hint', text: 'inline spinner' }))],
    `<div class="a-loading" role="status"><span class="a-spinner"></span>Loading effects…</div>
<div class="a-loading a-loading-block" role="status"><span class="a-spinner a-spinner-lg"></span>Loading your settings…</div>

// JS
AdaptUI.loading('Loading effects…')
AdaptUI.loading('Loading your settings…', { block: true })
AdaptUI.spinner()`,
  ),
  demo(
    'Tabs and dialog',
    html(`<div class="a-tabs" role="tablist"><button aria-selected="true">Preset</button><button>Colour</button><button>Effect</button></div>
<div><button class="a-btn" id="open-dialog">Open dialog</button></div>
<dialog class="a-dialog" id="dialog"><div class="a-dialog-head"><h2>Choose an effect</h2></div><div class="a-dialog-body">Dialog content.</div><div class="a-dialog-foot"><button class="a-btn a-btn-ghost" id="close-dialog">Cancel</button><button class="a-btn a-btn-primary" id="ok-dialog">Use this</button></div></dialog>`),
    `<div class="a-tabs"><button aria-selected="true">Preset</button>…</div>

<dialog class="a-dialog">
  <div class="a-dialog-head"><h2>Title</h2></div>
  <div class="a-dialog-body">…</div>
  <div class="a-dialog-foot">…buttons…</div>
</dialog>`,
  ),
];

// Dartboard (/adapt/board.js): a separate script, for pages and displays.
const AdaptBoard = (window as unknown as { AdaptBoard?: { create: (el: Element, o?: object) => { show: (d: object[]) => unknown } } }).AdaptBoard;
if (AdaptBoard) {
  const box = h('div', { attrs: { style: 'width: 260px; height: 260px' } });
  AdaptBoard.create(box).show([
    { coords: { x: -0.02, y: 0.62 }, number: 20, bed: 'Triple', dartNumber: 1 },
    { coords: { x: 0.36, y: -0.31 }, number: 2, bed: 'SingleInner', dartNumber: 2 },
    { coords: { x: 0.01, y: -0.03 }, number: 25, bed: 'Double', dartNumber: 3 },
  ]);
  sections.push(
    demo(
      'Dartboard',
      [box],
      `<script src="/adapt/board.js"></script>

const board = AdaptBoard.create(el, { markerSize: 0.05 });
board.follow(adapt);   // displays: the current turn, live
board.show([throw1, throw2]);   // or set darts yourself
board.clear();

// Colours: CSS variables on el, e.g.
// --adapt-board-marker, --adapt-board-highlight
// Live only: keep no positions (no heatmaps).`,
    ),
  );
}

document.getElementById('gallery')?.append(...sections);
const ind = call<{ saved: () => void }>('saveIndicator', document.getElementById('save-demo'));
ind.saved();
const dlg = document.getElementById('dialog') as HTMLDialogElement | null;
document.getElementById('open-dialog')?.addEventListener('click', () => dlg?.showModal());
for (const id of ['close-dialog', 'ok-dialog']) document.getElementById(id)?.addEventListener('click', () => dlg?.close());
for (const tabs of document.querySelectorAll('.a-tabs')) {
  for (const b of tabs.querySelectorAll('button')) {
    b.addEventListener('click', () => tabs.querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', String(x === b))));
  }
}

export {};
