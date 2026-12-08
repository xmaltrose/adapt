// Adapt UI kit — optional JS helpers (served at /adapt/ui.js as window.AdaptUI).
// Every builder returns a plain DOM element styled with the a-* classes from /adapt/ui.css, so you can mix them with
// your own markup. Text is always set via textContent.

type Child = Node | string | null | undefined | false;
type Tone = 'ok' | 'warn' | 'bad' | 'accent' | undefined;

interface HProps {
  class?: string;
  text?: string;
  id?: string;
  title?: string;
  attrs?: Record<string, string>;
  on?: Partial<Record<keyof HTMLElementEventMap, (e: Event) => void>>;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: HProps = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.id) el.id = props.id;
  if (props.title) el.title = props.title;
  if (props.text !== undefined) el.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const [k, fn] of Object.entries(props.on ?? {})) if (fn) el.addEventListener(k, fn);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

let uid = 0;
const nextId = (p: string) => `a-${p}-${++uid}`;

function button(label: string, onClick: () => void, opts: { variant?: 'primary' | 'ghost' | 'danger'; size?: 'sm' | 'lg'; title?: string } = {}): HTMLButtonElement {
  const cls = ['a-btn', opts.variant ? `a-btn-${opts.variant}` : '', opts.size ? `a-btn-${opts.size}` : ''].filter(Boolean).join(' ');
  const b = h('button', { class: cls, text: label, ...(opts.title ? { title: opts.title } : {}) });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** Label + control (+ hint below the control). */
function field(label: string, control: HTMLElement, opts: { hint?: string; stack?: boolean } = {}): HTMLDivElement {
  const target = control.matches('input, select, textarea') ? control : control.querySelector<HTMLElement>('input, select, textarea');
  if (target && !target.id) target.id = nextId('f');
  const lab = h('label', { class: 'a-label', text: label });
  if (target) lab.htmlFor = target.id;
  const wrap = h('div', { class: `a-field${opts.stack ? ' a-field-stack' : ''}` }, lab, control);
  if (opts.hint) {
    const hint = h('span', { class: 'a-hint', text: opts.hint, id: nextId('h') });
    target?.setAttribute('aria-describedby', hint.id);
    wrap.append(hint);
  }
  return wrap;
}

function input(opts: { value?: string | number; type?: 'text' | 'number' | 'search'; placeholder?: string; min?: number; max?: number; step?: number; maxLength?: number; onInput?: (v: string) => void; onChange?: (v: string) => void } = {}): HTMLInputElement {
  const i = h('input', { class: 'a-input' });
  i.type = opts.type ?? 'text';
  if (opts.value !== undefined) i.value = String(opts.value);
  if (opts.placeholder) i.placeholder = opts.placeholder;
  if (opts.min !== undefined) i.min = String(opts.min);
  if (opts.max !== undefined) i.max = String(opts.max);
  if (opts.step !== undefined) i.step = String(opts.step);
  if (opts.maxLength !== undefined) i.maxLength = opts.maxLength;
  i.spellcheck = false;
  if (opts.onInput) i.addEventListener('input', () => opts.onInput?.(i.value));
  if (opts.onChange) i.addEventListener('change', () => opts.onChange?.(i.value));
  return i;
}

function select(options: [string, string][], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', { class: 'a-select' });
  for (const [v, label] of options) {
    const o = h('option', { text: label });
    o.value = v;
    s.append(o);
  }
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

function checkbox(label: string, checked: boolean, onChange: (v: boolean) => void, opts: { hint?: string } = {}): HTMLLabelElement & { control: HTMLInputElement } {
  const i = h('input');
  i.type = 'checkbox';
  i.checked = checked;
  i.addEventListener('change', () => onChange(i.checked));
  const text = h('span', {}, label, opts.hint ? h('span', { class: 'a-hint', text: opts.hint }) : null);
  const l = h('label', { class: 'a-check' }, i, text) as HTMLLabelElement & { control: HTMLInputElement };
  Object.defineProperty(l, 'control', { value: i });
  return l;
}

function toggle(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLLabelElement & { control: HTMLInputElement } {
  const i = h('input');
  i.type = 'checkbox';
  i.setAttribute('role', 'switch');
  i.checked = checked;
  i.addEventListener('change', () => onChange(i.checked));
  const l = h('label', { class: 'a-switch' }, i, label ? h('span', { text: label }) : null) as HTMLLabelElement & { control: HTMLInputElement };
  Object.defineProperty(l, 'control', { value: i });
  return l;
}

function range(opts: { min: number; max: number; step?: number; value: number; unit?: string; label?: string; onInput: (v: number) => void }): HTMLDivElement & { control: HTMLInputElement; setValue: (v: number) => void } {
  const i = h('input');
  i.type = 'range';
  i.min = String(opts.min);
  i.max = String(opts.max);
  i.step = String(opts.step ?? 1);
  i.value = String(opts.value);
  if (opts.label) i.setAttribute('aria-label', opts.label);
  const out = h('output', { text: `${opts.value}${opts.unit ?? ''}` });
  i.addEventListener('input', () => {
    out.textContent = `${i.value}${opts.unit ?? ''}`;
    opts.onInput(Number(i.value));
  });
  const wrap = h('div', { class: 'a-range' }, i, out) as HTMLDivElement & { control: HTMLInputElement; setValue: (v: number) => void };
  Object.defineProperty(wrap, 'control', { value: i });
  wrap.setValue = (v: number) => {
    i.value = String(v);
    out.textContent = `${v}${opts.unit ?? ''}`;
  };
  return wrap;
}

function segmented<T extends string | number>(options: [T, string][], value: T, onChange: (v: T) => void): HTMLDivElement & { setValue: (v: T) => void } {
  const wrap = h('div', { class: 'a-seg', attrs: { role: 'group' } }) as HTMLDivElement & { setValue: (v: T) => void };
  const buttons = options.map(([v, label]) => {
    const b = h('button', { text: label });
    b.type = 'button';
    b.addEventListener('click', () => {
      wrap.setValue(v);
      onChange(v);
    });
    wrap.append(b);
    return [v, b] as const;
  });
  wrap.setValue = (v: T) => buttons.forEach(([bv, b]) => b.setAttribute('aria-pressed', String(bv === v)));
  wrap.setValue(value);
  return wrap;
}

function color(value: string, onInput: (hex: string) => void, opts: { label?: string } = {}): HTMLDivElement & { control: HTMLInputElement } {
  const i = h('input');
  i.type = 'color';
  i.value = value;
  if (opts.label) i.setAttribute('aria-label', opts.label);
  i.addEventListener('input', () => onInput(i.value));
  const wrap = h('div', { class: 'a-color' }, i) as HTMLDivElement & { control: HTMLInputElement };
  Object.defineProperty(wrap, 'control', { value: i });
  return wrap;
}

function card(title: string | null, ...children: Child[]): HTMLElement {
  return h('section', { class: 'a-card' }, title ? h('div', { class: 'a-card-head' }, h('h2', { class: 'a-section-title', text: title })) : null, ...children);
}

function listRow(label: string, hint: string | null, ...actions: Child[]): HTMLLIElement {
  return h(
    'li',
    { class: 'a-list-row' },
    h('div', { class: 'a-list-text' }, h('div', { class: 'a-list-label', text: label }), hint ? h('div', { class: 'a-hint', text: hint }) : null),
    h('div', { class: 'a-row' }, ...actions),
  );
}

function badge(text: string, tone?: Tone): HTMLSpanElement {
  return h('span', { class: `a-badge${tone ? ` a-badge-${tone}` : ''}`, text });
}

function spinner(opts: { large?: boolean } = {}): HTMLSpanElement {
  return h('span', { class: `a-spinner${opts.large ? ' a-spinner-lg' : ''}`, attrs: { 'aria-hidden': 'true' } });
}

/** "Loading …" row with a spinner (block = centred, larger — for whole sections). */
function loading(text: string, opts: { block?: boolean } = {}): HTMLDivElement {
  return h('div', { class: `a-loading${opts.block ? ' a-loading-block' : ''}`, attrs: { role: 'status' } }, spinner({ large: opts.block }), h('span', { text }));
}

function empty(title: string, text?: string, action?: HTMLElement): HTMLDivElement {
  return h('div', { class: 'a-empty' }, h('div', { class: 'a-title', text: title }), text ? h('div', { text }) : null, action ?? null);
}

let toastEl: HTMLDivElement | null = null;
let toastTimer: number | undefined;
function toast(message: string, opts: { error?: boolean; ms?: number } = {}): void {
  if (!toastEl) {
    toastEl = h('div', { class: 'a-toast', attrs: { role: 'status' } });
    document.body.append(toastEl);
  }
  toastEl.textContent = message;
  toastEl.className = `a-toast${opts.error ? ' a-toast-bad' : ''}`;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (toastEl) toastEl.hidden = true;
  }, opts.ms ?? 3500);
}

/** A small "Saving… / Saved / Not saved" label. */
function saveIndicator(el: HTMLElement) {
  el.classList.add('a-save');
  el.setAttribute('aria-live', 'polite');
  const set = (text: string, cls = '') => {
    el.textContent = text;
    el.className = `a-save${cls ? ` ${cls}` : ''}`;
  };
  return {
    saving: () => set('Saving…'),
    saved: (text = 'All changes saved') => set(text, 'a-save-ok'),
    failed: (text = 'Not saved') => set(text, 'a-save-bad'),
  };
}

/** Debounced save: call schedule() after every change; `save` runs once things settle. */
function autosave(save: () => Promise<unknown>, opts: { delay?: number; indicator?: ReturnType<typeof saveIndicator>; onError?: (e: Error) => void } = {}) {
  let timer: number | undefined;
  return {
    schedule() {
      opts.indicator?.saving();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        save().then(
          () => opts.indicator?.saved(),
          (e: unknown) => {
            opts.indicator?.failed();
            const err = e instanceof Error ? e : new Error(String(e));
            if (opts.onError) opts.onError(err);
            else toast(err.message, { error: true });
          },
        );
      }, opts.delay ?? 250);
    },
  };
}

(window as unknown as { AdaptUI: unknown }).AdaptUI = Object.freeze({
  version: 1,
  h,
  button,
  field,
  input,
  select,
  checkbox,
  switch: toggle,
  range,
  segmented,
  color,
  card,
  listRow,
  badge,
  empty,
  spinner,
  loading,
  toast,
  saveIndicator,
  autosave,
});

export {};
