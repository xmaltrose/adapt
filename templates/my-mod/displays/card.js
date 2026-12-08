// The display: game events come straight from Adapt (adapt.on), everything else from main.js (adapt.onData).
// Always set text with textContent: player names come from Autodarts.
const $ = (id) => document.getElementById(id);
const root = $('root');
const demo = adapt.params.get('demo') === '1';

// The dartboard from /adapt/board.js: follow() shows where the darts of the current turn landed, live.
const board = AdaptBoard.create($('board'), { markerSize: 0.09, labels: false }); // small board: bigger markers
if (adapt.params.get('board') === '0') $('board').hidden = true;
else board.follow(adapt);

// Hide the card while the mod is off or paused: no events arrive then.
adapt.onStatus(({ active }) => (root.hidden = !active && !demo));

// Game events (needs the "events" permission).
adapt.on('turn_complete', (turn) => {
  const who = turn.player ? `${turn.player}: ` : '';
  $('last-turn').textContent = turn.busted ? `${who}bust` : `${who}${turn.total}`;
});

// What main.js sent with ctx.display.send(). The last one is replayed when the display connects, so a celebration that
// happened earlier must not play again: remember the first one we see instead of showing it.
let seenCelebration = undefined;
let hideTimer = null;
adapt.onData((d) => render(d));

function render(d) {
  if (!d || typeof d !== 'object') return;
  root.style.setProperty('--accent', d.look?.color ?? '#00c2a8');

  const avg = d.average;
  $('average-row').hidden = !avg;
  if (avg) {
    $('average-label').textContent = avg.label;
    $('average').textContent = avg.value ?? 'Open Statistics in Autodarts once';
    $('average').classList.toggle('muted', avg.value === null);
  }

  const c = d.celebration;
  const id = c?.id ?? null;
  if (seenCelebration === undefined) seenCelebration = id;
  if (c && id !== seenCelebration) {
    seenCelebration = id;
    const el = $('celebration');
    el.textContent = `${d.look?.message ?? '180!'} ${c.who}`;
    el.hidden = false;
    el.classList.remove('pop');
    void el.offsetWidth; // restart the animation
    el.classList.add('pop');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (el.hidden = true), 5000);
  }
}

if (demo) {
  root.hidden = false;
  $('last-turn').textContent = 'Player 1: 140';
  board.show([
    { coords: { x: -0.01, y: 0.62 }, number: 20, bed: 'Triple', dartNumber: 1 },
    { coords: { x: 0.04, y: 0.6 }, number: 20, bed: 'Triple', dartNumber: 2 },
    { coords: { x: 0.2, y: 0.55 }, number: 1, bed: 'SingleInner', dartNumber: 3 },
  ]);
  render({ look: { message: '180!', color: '#00c2a8' }, celebration: null, average: { label: 'My average', value: '52.3' } });
  render({ look: { message: '180!', color: '#00c2a8' }, celebration: { id: 1, who: 'Player 1' }, average: { label: 'My average', value: '52.3' } });
}
