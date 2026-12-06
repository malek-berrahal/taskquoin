/**
 * PROVES (skill rule 1, testing.md T4, AC-5/AC-6, ADR-0020): no single key of the keyboard approves, in any step; the
 * form opens on `unread` until the gate's artifact was read to the end in this session FOR THE HASH THAT WAITS (read
 * for another hash: `changed`), and no key sequence approves from there; an Enter inside a pasted chunk or a chunk of
 * several keys never submits, nor one that came within 50 ms of the chunk before it; keys typed before the form (or
 * in the first 60 ms of a step) are dropped; Esc + Enter in one chunk cancels; the binding is re-read after the last
 * keystroke and a change refuses (`stale`, "changed since it was shown"); the commit's code word (or 12 to 64
 * characters that begin the hash) calls the existing approve path exactly once with the WHOLE hash and
 * `<name> (via taskquoin dashboard)`; the plan's choice starts on "Later" (Enter = nothing) and "Approve the plan" +
 * a lone Enter approves the whole hash; the name is asked first when the session has none, trimmed, capped at 64,
 * `/…` and controls refused, an empty one cancels, `onName` once; a mismatch clears the field; Esc and Ctrl+C cancel
 * while typing ("nothing was approved") but after `sent` they change nothing; a gate approved since the last poll opens
 * as `not-waiting` with no field. The renderer: exactly `height` lines within the columns at 40..200 in en/fr/ja/ar
 * and both charsets, the hash bold in colour and no escape at colour 0, and hostile request / approver / reason /
 * artifact names / binding never reach the screen raw.
 * DOES NOT PROVE: the separate `taskquoin approve` process and the loop around the form (Task 9 tests).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RunView, StepId } from '@taskquoin/application';
import { approvalForm, FIELD_MAX, NAME_MAX, type CenterContext, type FormStep, type Pending } from '../src/dashboard-approve.ts';
import { codeWord } from '../src/code-word.ts';
import { renderApprovalCenter } from '../src/tui/components/approval-center.ts';
import { displayWidth } from '../src/i18n/width.ts';
import { caps, CORPUS, FORBIDDEN, LANGS, SGR, withLang } from './support/tui-fixtures.ts';

process.env.TZ = 'UTC';
const TREE = '9c1e04b7aa31d2f04c11aa0b3e2e5f9d8c7b6a51';
const PLAN = 'ab'.repeat(32);
const IDS: StepId[] = ['planning', 'critique', 'plan-approval', 'implementation', 'verify', 'red-proof', 'review', 'commit-approval', 'commit'];

function view(gate: 'plan' | 'commit' = 'commit', o: { binding?: string; reason?: string; artifacts?: string[] } = {}): RunView {
  const waitAt = gate === 'plan' ? 2 : 7;
  return {
    runId: 'run-20261122T101500-ab12cd', status: 'waiting-approval', current: gate === 'plan' ? 'approve-plan' : 'approve-commit', attempts: 2,
    startedAt: '2026-11-22T10:15:00.000Z', pending: { gate, binding: o.binding ?? (gate === 'plan' ? PLAN : TREE) }, ...(o.reason !== undefined ? { reason: o.reason } : {}),
    steps: IDS.map((id, i) => ({
      id, state: i < waitAt ? 'done' as const : i === waitAt ? 'waiting' as const : 'pending' as const, attempts: [],
      ...(i === waitAt ? { startedAt: '2026-11-22T10:31:44.000Z' } : {}),
      artifacts: id === 'review' ? (o.artifacts ?? ['diff-2', 'review-2']) : id === 'verify' ? ['verify-2'] : id === 'planning' ? ['plan'] : [],
      ...(id === 'verify' ? { outcome: 'tests-green' } : id === 'review' ? { outcome: 'review:APPROVE' } : {}),
    })),
  };
}

const ctxOf = (o: Partial<CenterContext> = {}): CenterContext => ({ view: view(), request: 'rate-limit the /login route', read: new Set(['diff-2']), acceptedRisks: [], waiting: 1, ...o });

/**
 * A form whose artifact was read to the end for the hash that waits (`unread: true`: not read). The guards' clock moves
 * 100 ms per reading: every chunk comes after the settle time and apart from the one before (`ms` sets the step).
 */
function harness(o: { binding?: string; approver?: string | null; gate?: 'plan' | 'commit'; ctx?: Partial<CenterContext>; unread?: boolean } = {}) {
  const calls: unknown[][] = [];
  const names: string[] = [];
  const gate = o.gate ?? 'commit';
  let current: Pending | undefined = { gate, binding: o.binding ?? (gate === 'plan' ? PLAN : TREE), at: '2026-11-22T10:31:44.000Z' };
  let mark: string | undefined = o.unread ? undefined : current.binding;
  let clock = Date.parse('2026-11-22T10:33:02.000Z');
  let ms = 0, step = 100;
  const form = approvalForm({
    runId: 'ab12cd', gate, ...(o.approver === null ? {} : { approver: o.approver ?? 'alice' }),
    pending: () => current,
    readMark: () => mark,
    approve: async (...a: unknown[]) => { calls.push(a); return 0; },
    onName: (n) => { names.push(n); },
    context: () => ctxOf({ view: view(gate), ...o.ctx }),
    now: () => new Date(clock += 1000),
    clock: () => (ms += step),
  });
  return { form, calls, names, change: (b: string) => { current = { gate, binding: b, at: '2026-11-22T10:32:58.000Z' }; }, gone: () => { current = undefined; }, other: (p: Pending) => { current = p; },
    read: (b: string | undefined) => { mark = b; }, pace: (n: number) => { step = n; } };
}
const typeKeys = async (form: ReturnType<typeof harness>['form'], s: string): Promise<void> => { for (const k of s) await form.key(k); };
const text = (lines: string[]): string => lines.join('\n').replace(SGR, '');
const flat = (lines: string[]): string => text(lines).replace(/[│╭╮╰╯─|+-]+/g, ' ').replace(/\s+/g, ' ');

// ---- testing.md T4, as written (the approver is the name: the form adds the surface once — F30) -------------------

test('T4: no single key approves', async () => {
  const { form, calls } = harness();
  for (const k of ['y', 'Y', '\r', ' ', 'a', '\u001b']) await form.key(k);
  assert.equal(calls.length, 0);
  const h = harness(); h.form.open();
  for (const k of ['y', 'Y', '\r', ' ', 'a', '\u001b']) await h.form.key(k);
  assert.equal(h.calls.length, 0);
});

test('T4: an Enter inside a pasted chunk never submits', async () => {
  const { form, calls } = harness(); form.open();
  await form.key('9c1e04b7aa31\r');
  assert.equal(calls.length, 0);
  const s = form.state();
  assert.equal(s.step, 'hash'); assert.equal((s as Extract<FormStep, { step: 'hash' }>).text, '9c1e04b7aa31', 'the text is there, the Enter was not a submit');
  const b = harness(); b.form.open();
  await b.form.key('\x1b[200~9c1e04b7aa31\r\n\x1b[201~');
  assert.equal(b.calls.length, 0, 'a bracketed paste with a line break does not submit either');
});

test('T4: keys typed before the form appeared are discarded', async () => {
  const { form, calls } = harness();
  form.typeAhead('9c1e04b7aa31\r');
  form.open(); await form.key('\r');
  assert.equal(calls.length, 0);
  assert.equal(form.state().step, 'cancelled', 'the field was empty: Enter cancels');
});

test('T4: the binding is re-read after the last keystroke', async () => {
  const { form, calls, change } = harness(); form.open();
  for (const k of '9c1e04b7aa3') await form.key(k);
  change('77d0e2c41f95aa00000000000000000000000000'); await form.key('1'); await form.key('\r');
  assert.equal(calls.length, 0); assert.match(form.render(caps()).join('\n'), /changed since it was shown/);
  assert.equal(form.state().step, 'stale');
});

test('ADR-0020: not read to the end → `unread`; no key sequence approves from there; read for another hash → `changed`', async () => {
  const u = harness({ unread: true }); u.form.open();
  assert.deepEqual(u.form.state(), { step: 'unread' });
  const shown = flat(u.form.render(caps({ columns: 120, rows: 40 })));
  assert.match(shown, /To approve the change, first read every changed file to the end/);
  assert.match(shown, /d Read the diff Esc Later/);
  for (const k of [...ALL_KEYS, '9c1e04b7aa31', codeWord(TREE), TREE, '\r', 'p', 'y']) { await u.form.key(k); await u.form.key('\r'); }
  assert.equal(u.calls.length, 0, 'nothing typed into an unread form approves');
  assert.equal(u.form.state().step, 'unread', 'the form takes no key there: d and Esc belong to the loop');
  const p = harness({ unread: true, gate: 'plan' }); p.form.open();
  for (const k of ['\x1b[B', '2', '\r', 'j', '\r']) await p.form.key(k);
  assert.equal(p.calls.length, 0);
  assert.match(flat(p.form.render(caps({ columns: 120, rows: 40 }))), /To approve the plan, first read it to the end/);
  const c = harness(); c.read('77d0e2c41f95aa00000000000000000000000000'); c.form.open();
  assert.deepEqual(c.form.state(), { step: 'unread', changed: true });
  assert.match(flat(c.form.render(caps({ columns: 120, rows: 40 }))), /The code changed since you read it: read it again\. Nothing was approved\./);
  // a reading bound to another hash, met after the last keystroke, refuses too
  const late = harness(); late.form.open(); await typeKeys(late.form, codeWord(TREE)); late.read('7'.repeat(40)); await late.form.key('\r');
  assert.equal(late.form.state().step, 'stale'); assert.equal(late.calls.length, 0);
});

test('ADR-0020: the commit\'s code word approves; case, spaces and a space for the hyphen are forgiven; another word refuses', async () => {
  const w = harness(); w.form.open();
  assert.match(flat(w.form.render(caps({ columns: 120, rows: 40 }))), new RegExp(`fingerprint 9c1e04b7aa31 · word: ${codeWord(TREE).replace('-', ' ')}`));
  await typeKeys(w.form, ` ${codeWord(TREE).toUpperCase().replace('-', ' ')} `); await w.form.key('\r');
  assert.deepEqual(w.calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
  const x = harness(); x.form.open();
  await typeKeys(x.form, codeWord('0'.repeat(40))); await x.form.key('\r');
  assert.equal(x.calls.length, 0);
  assert.equal((x.form.state() as Extract<FormStep, { step: 'hash' }>).error, 'mismatch');
});

test('ADR-0020: the plan\'s choice — "Later" first (Enter = nothing), a digit only moves, "Approve the plan" + a lone Enter approves the whole hash', async () => {
  const later = harness({ gate: 'plan' }); later.form.open();
  assert.deepEqual({ ...later.form.state(), shown: undefined }, { step: 'choice', shown: undefined, at: 0 });
  assert.match(flat(later.form.render(caps({ columns: 120, rows: 40 }))), /You read the plan to the end\. Approve it\? ▸ 1\. Later 2\. Approve the plan/);
  await later.form.key('\r');
  assert.equal(later.form.state().step, 'cancelled'); assert.equal(later.calls.length, 0);
  const digit = harness({ gate: 'plan' }); digit.form.open();
  await digit.form.key('2');
  assert.equal((digit.form.state() as Extract<FormStep, { step: 'choice' }>).at, 1);
  assert.equal(digit.calls.length, 0, 'a digit moves, it never validates');
  await digit.form.key('2\r'); await digit.form.key('\x1b[B\r');
  assert.equal(digit.calls.length, 0, 'an Enter in a chunk of several keys never validates');
  await digit.form.key('\x1b\r');
  assert.equal(digit.form.state().step, 'cancelled', 'Esc + Enter in one chunk cancels'); assert.equal(digit.calls.length, 0);
  const yes = harness({ gate: 'plan' }); yes.form.open();
  await yes.form.key('\x1b[B'); await yes.form.key('\r');
  assert.deepEqual(yes.calls, [['ab12cd', 'plan', PLAN, 'alice (via taskquoin dashboard)']]);
  const moved = harness({ gate: 'plan' }); moved.form.open(); await moved.form.key('\x1b[B'); moved.change('cd'.repeat(32)); await moved.form.key('\r');
  assert.equal(moved.form.state().step, 'stale', 'the plan changed after the last key: refused'); assert.equal(moved.calls.length, 0);
});

test('ADR-0020 guards: a chunk in the first 60 ms of a step is dropped; an Enter within 50 ms of the chunk before it never submits', async () => {
  const h = harness(); h.pace(10); h.form.open();
  await h.form.key('9'); // 10 ms after the step was shown: typed before it
  assert.equal((h.form.state() as Extract<FormStep, { step: 'hash' }>).text, '');
  h.pace(100); await typeKeys(h.form, '9c1e04b7aa31');
  h.pace(20); await h.form.key('\r'); // 20 ms after the last letter: not by itself
  assert.equal(h.calls.length, 0);
  assert.equal((h.form.state() as Extract<FormStep, { step: 'hash' }>).error, 'enterAlone');
  assert.match(flat(h.form.render(caps({ columns: 120, rows: 40 }))), /that Enter came with the text, so nothing was sent — press Enter alone/);
  h.pace(100); await h.form.key('\r');
  assert.deepEqual(h.calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
  const p = harness({ gate: 'plan' }); p.form.open(); await p.form.key('\x1b[B'); p.pace(30); await p.form.key('\r');
  assert.equal(p.calls.length, 0, 'the plan\'s Enter too');
});

test('T4: the beginning of the hash, typed after the diff was read, approves exactly once, through the existing function, with the whole hash', async () => {
  const { form, calls } = harness(); form.open();
  for (const k of '9c1e04b7aa31\r') await form.key(k);
  assert.deepEqual(calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
  assert.equal(form.state().step, 'sent');
});

// ---- every key of the keyboard, alone ---------------------------------------------------------------------------------

const ALL_KEYS = [
  ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), // every printable ASCII character
  '\r', '\n', '\t', '\x7f', '\b', '\x03', '\x1b', '\x04', '\x07', '\x00', '\u202e', '\u200b', 'é', '日',
  '\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D', '\x1b[H', '\x1b[F', '\x1b[5~', '\x1b[6~', '\x1b[Z', '\x1bOA', '\x1b[15~', '\x1bx', '\x1b[200~\x1b[201~',
];

test('every key of the keyboard, alone or held down, never approves — at the name step, at the word step, at the plan\'s choice, after a refusal', async () => {
  for (const k of ALL_KEYS) {
    const plan = harness({ gate: 'plan' }); plan.form.open();
    for (let i = 0; i < 21; i++) await plan.form.key(k);
    assert.equal(plan.calls.length, 0, `${JSON.stringify(k)} at the plan's choice`);
    for (const approver of ['alice', null] as const) {
      const h = harness({ approver }); h.form.open();
      await h.form.key(k);
      for (let i = 0; i < 20; i++) await h.form.key(k);
      await h.form.key('\r');
      assert.equal(h.calls.length, 0, `${JSON.stringify(k)} (${approver ?? 'no name'})`);
    }
    const s = harness({ binding: k.repeat(40) }); s.form.open(); // even a binding made of that very key needs a word or 12 keys AND an Enter
    await s.form.key(k);
    assert.equal(s.calls.length, 0, `${JSON.stringify(k)} against a binding of itself`);
  }
});

test('a pasted hash is allowed once the form is shown, but only a separate Enter submits', async () => {
  const { form, calls } = harness(); form.open();
  await form.key('\x1b[200~9c1e04b7aa31\x1b[201~');
  assert.equal(calls.length, 0);
  await form.key('\r');
  assert.deepEqual(calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
});

test('a bracketed paste begun before the form was shown is dropped up to its end', async () => {
  const { form, calls } = harness();
  form.typeAhead('\x1b[200~9c1e04b7');
  form.open();
  await form.key('aa31\x1b[201~');
  assert.equal((form.state() as Extract<FormStep, { step: 'hash' }>).text, '', 'the paste began before the form: none of it is typed');
  await form.key('\r');
  assert.equal(calls.length, 0);
});

test('a key before open() is dropped, never typed', async () => {
  const { form } = harness();
  await form.key('9'); form.open();
  assert.equal((form.state() as Extract<FormStep, { step: 'hash' }>).text, '');
});

// ---- the name -----------------------------------------------------------------------------------------------------

test('without a name in the session the name comes first, then the word; onName once; a second form opens on the word', async () => {
  const h = harness({ approver: null }); h.form.open();
  assert.equal(h.form.state().step, 'name');
  assert.match(flat(h.form.render(caps())), /Your name \(asked once per session\):/);
  await typeKeys(h.form, 'alice');
  await h.form.key('\r');
  assert.deepEqual(h.names, ['alice']);
  assert.equal(h.form.state().step, 'hash');
  await typeKeys(h.form, '9c1e04b7aa31'); await h.form.key('\r');
  assert.deepEqual(h.calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
  assert.deepEqual(h.names, ['alice'], 'asked once');
  const again = harness({ approver: h.names[0]! }); again.form.open();
  assert.equal(again.form.state().step, 'hash');
});

test('a name typed in one chunk is kept (its Enter does not submit it); `/alice` and an empty name are refused', async () => {
  const h = harness({ approver: null }); h.form.open();
  await h.form.key('alice\r');
  assert.equal(h.form.state().step, 'name');
  assert.equal((h.form.state() as Extract<FormStep, { step: 'name' }>).text, 'alice');
  const slash = harness({ approver: null }); slash.form.open();
  await typeKeys(slash.form, '/alice'); await slash.form.key('\r');
  assert.deepEqual(slash.form.state(), { step: 'name', text: '', error: 'slash' });
  assert.deepEqual(slash.names, []);
  assert.match(flat(slash.form.render(caps())), /never starts with \//);
  for (const typed of ['', '   ']) {
    const e = harness({ approver: null }); e.form.open();
    await typeKeys(e.form, typed); await e.form.key('\r');
    assert.equal(e.form.state().step, 'cancelled', JSON.stringify(typed));
    assert.deepEqual(e.names, []); assert.equal(e.calls.length, 0);
  }
});

test('I6: a name starting with - is refused like one starting with / (taskquoin approve would read it as an option); a session approver too', async () => {
  for (const typed of ['-bob', '--as', ' -x']) {
    const h = harness({ approver: null }); h.form.open();
    await typeKeys(h.form, typed); await h.form.key('\r');
    assert.deepEqual(h.form.state(), { step: 'name', text: '', error: 'dash' }, typed);
    assert.deepEqual(h.names, []); assert.equal(h.calls.length, 0);
    assert.match(text(h.form.render(caps())).replace(/[│╭╮╰╯─]+/g, ' ').replace(/\s+/g, ' '), /a name never starts with -/);
  }
  const kept = harness({ approver: '-bob' }); kept.form.open();
  assert.equal(kept.form.state().step, 'name');
});

test('F32: the name is trimmed and capped at 64 characters; `as` is that name and the surface, once', async () => {
  const h = harness({ approver: null }); h.form.open();
  await typeKeys(h.form, '  ' + 'x'.repeat(100) + '  '); await h.form.key('\r');
  assert.deepEqual(h.names, ['x'.repeat(NAME_MAX)]);
  await typeKeys(h.form, '9c1e04b7aa31'); await h.form.key('\r');
  assert.equal(h.calls[0]![3], 'x'.repeat(NAME_MAX) + ' (via taskquoin dashboard)');
  const t = harness({ approver: '  bob  ' }); t.form.open();
  await typeKeys(t.form, '9c1e04b7aa31'); await t.form.key('\r');
  assert.equal(t.calls[0]![3], 'bob (via taskquoin dashboard)');
});

test('a pasted or typed control / bidi character is refused: `controls`, nothing appended — in the name and in the hash', async () => {
  const h = harness({ approver: null }); h.form.open();
  await typeKeys(h.form, 'al');
  await h.form.key('\x1b[200~ice\u202e\x1b[201~');
  assert.deepEqual(h.form.state(), { step: 'name', text: 'al', error: 'controls' });
  await h.form.key('\u202e');
  assert.deepEqual(h.form.state(), { step: 'name', text: 'al', error: 'controls' });
  await h.form.key('\x1b[200~multi\nline\x1b[201~');
  assert.equal((h.form.state() as Extract<FormStep, { step: 'name' }>).text, 'al');
  const k = harness(); k.form.open();
  await k.form.key('\x1b[200~9c1e\u200b04b7aa31\x1b[201~');
  assert.deepEqual({ ...k.form.state(), shown: undefined }, { step: 'hash', shown: undefined, text: '', error: 'controls' });
  await k.form.key('\r');
  assert.equal(k.calls.length, 0);
});

test('a session approver holding a hostile character is never used: the name is asked again', () => {
  for (const bad of CORPUS) {
    const h = harness({ approver: bad }); h.form.open();
    assert.equal(h.form.state().step, 'name', JSON.stringify(bad));
  }
});

// ---- the hash -----------------------------------------------------------------------------------------------------

test('a mismatch clears the field and says so; a correct retype then submits once; upper case is lower-cased', async () => {
  const { form, calls } = harness(); form.open();
  await typeKeys(form, '9c1e04b7aa30'); await form.key('\r');
  assert.equal(calls.length, 0);
  const s = form.state() as Extract<FormStep, { step: 'hash' }>;
  assert.equal(s.step, 'hash'); assert.equal(s.text, ''); assert.equal(s.error, 'mismatch');
  assert.match(flat(form.render(caps())), /not the word shown, so nothing was approved — type it again/);
  await typeKeys(form, '9C1E04B7AA31'); await form.key('\r');
  assert.deepEqual(calls, [['ab12cd', 'commit', TREE, 'alice (via taskquoin dashboard)']]);
});

test('F33: the field holds a whole sha256 (64 characters); Backspace deletes; a longer prefix of the hash approves the whole hash', async () => {
  const { form, calls } = harness(); form.open();
  await typeKeys(form, '9c1e04b7aa31d2f04c11' + 'x'.repeat(80));
  assert.equal((form.state() as Extract<FormStep, { step: 'hash' }>).text.length, FIELD_MAX);
  for (let i = 0; i < 80; i++) await form.key('\x7f');
  assert.equal((form.state() as Extract<FormStep, { step: 'hash' }>).text, '');
  await typeKeys(form, '9c1e04b7aa31d2f'); await form.key('\x7f'); await form.key('f'); await form.key('\r');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![2], TREE);
});

test('a second Enter after `sent` is still one call; Esc and Ctrl+C after `sent` change nothing and never say nothing was approved (F31)', async () => {
  const { form, calls } = harness(); form.open();
  await typeKeys(form, '9c1e04b7aa31'); await form.key('\r');
  await form.key('\r'); await typeKeys(form, '9c1e04b7aa31'); await form.key('\r');
  assert.equal(calls.length, 1);
  for (const k of ['\x1b', '\x03']) {
    await form.key(k);
    assert.equal(form.state().step, 'sent');
    assert.ok(!/nothing was approved/i.test(flat(form.render(caps()))), 'after sent the screen never says nothing was approved');
  }
});

test('Esc, Ctrl+C and Esc + Enter cancel at the name, the word and the choice: `cancelled`, "nothing was approved" on screen, no call', async () => {
  for (const k of ['\x1b\r', '\x1b']) {
    const p = harness({ gate: 'plan' }); p.form.open(); await p.form.key('\x1b[B'); await p.form.key(k);
    assert.equal(p.form.state().step, 'cancelled'); assert.equal(p.calls.length, 0);
  }
  for (const k of ['\x1b', '\x03', '\x1b\r']) for (const approver of [null, 'alice'] as const) {
    const h = harness({ approver }); h.form.open();
    await typeKeys(h.form, approver ? '9c1e04b7aa31' : 'ali');
    await h.form.key(k);
    assert.equal(h.form.state().step, 'cancelled');
    assert.match(flat(h.form.render(caps())), /nothing was approved/);
    await h.form.key('\r');
    assert.equal(h.calls.length, 0);
  }
});

test('Review Focus 2: the gate approved (or moved on) since the last poll → `not-waiting`, no field, nothing approved', async () => {
  const h = harness(); h.gone(); h.form.open();
  assert.equal(h.form.state().step, 'not-waiting');
  const shown = flat(h.form.render(caps()));
  assert.match(shown, /No longer waiting — approved or changed elsewhere/);
  assert.ok(!/Type the word|Your name/.test(shown), 'no field');
  await typeKeys(h.form, '9c1e04b7aa31'); await h.form.key('\r');
  assert.equal(h.calls.length, 0);
  const other = harness(); other.other({ gate: 'plan', binding: PLAN }); other.form.open();
  assert.equal(other.form.state().step, 'not-waiting', 'another gate waits: not this one');
  // and with no name yet, the gate gone when the name is given: no hash step
  const late = harness({ approver: null }); late.form.open();
  await typeKeys(late.form, 'alice'); late.gone(); await late.form.key('\r');
  assert.equal(late.form.state().step, 'not-waiting');
});

test('stale (layouts.md): shown and waiting hashes, the re-verify time, "Nothing was approved. Read the new diff: d", title stale', async () => {
  const { form, calls, change } = harness(); form.open();
  await typeKeys(form, '9c1e04b7aa31');
  change('77d0e2c41f95aa00000000000000000000000000');
  await form.key('\r');
  const s = form.state() as Extract<FormStep, { step: 'stale' }>;
  assert.equal(s.step, 'stale'); assert.equal(s.now?.at, '2026-11-22T10:32:58.000Z');
  const shown = flat(form.render(caps()));
  assert.match(shown, /✖ Refused: the tree changed since it was shown/);
  assert.match(shown, /shown 9c1e04b7aa31 at 10:33:0\d/);
  assert.match(shown, /waiting 77d0e2c41f95 re verified and re reviewed at 10:32:58/);
  assert.match(shown, /Nothing was approved\. Read the new diff: d/);
  assert.match(shown, /Approval center stale/);
  assert.equal(calls.length, 0);
  const g = harness(); g.form.open(); await typeKeys(g.form, '9c1e04b7aa31'); g.gone(); await g.form.key('\r');
  assert.match(flat(g.form.render(caps())), /no longer waiting/);
  assert.equal(g.calls.length, 0);
});

test('refresh() (each poll) marks the hash step changed for display only: it neither refuses nor submits', async () => {
  const { form, calls, change } = harness(); form.open();
  assert.match(flat(form.render(caps())), /Status ◆ waiting for you since 10:31:44 · re read 10:33:0\d ✔ unchanged/);
  change('77d0e2c41f95aa00000000000000000000000000'); form.refresh();
  const s = form.state() as Extract<FormStep, { step: 'hash' }>;
  assert.equal(s.step, 'hash'); assert.equal(s.changed, true);
  assert.match(flat(form.render(caps())), /re read 10:33:0\d ✖ changed$|re read 10:33:0\d ✖ changed /);
  change(TREE); form.refresh();
  assert.equal((form.state() as Extract<FormStep, { step: 'hash' }>).changed, false);
  assert.equal(calls.length, 0);
});

// ---- the renderer ------------------------------------------------------------------------------------------------

async function everyStep(): Promise<{ label: string; form: ReturnType<typeof harness>['form'] }[]> {
  const out: { label: string; form: ReturnType<typeof harness>['form'] }[] = [];
  const name = harness({ approver: null }); name.form.open(); await typeKeys(name.form, 'alice-with-a-rather-long-name'); out.push({ label: 'name', form: name.form });
  const slash = harness({ approver: null }); slash.form.open(); await typeKeys(slash.form, '/x'); await slash.form.key('\r'); out.push({ label: 'name+error', form: slash.form });
  const hash = harness(); hash.form.open(); await typeKeys(hash.form, '9c1e04'); out.push({ label: 'hash', form: hash.form });
  const mis = harness(); mis.form.open(); await typeKeys(mis.form, '000000000000'); await mis.form.key('\r'); out.push({ label: 'mismatch', form: mis.form });
  const plan = harness({ gate: 'plan', binding: PLAN }); plan.form.open(); await plan.form.key('\x1b[B'); out.push({ label: 'plan', form: plan.form });
  const unread = harness({ unread: true }); unread.form.open(); out.push({ label: 'unread', form: unread.form });
  const unreadPlan = harness({ unread: true, gate: 'plan' }); unreadPlan.read('cd'.repeat(32)); unreadPlan.form.open(); out.push({ label: 'changed', form: unreadPlan.form });
  const alone = harness(); alone.form.open(); await typeKeys(alone.form, 'tiger'); alone.pace(10); await alone.form.key('\r'); alone.pace(100); out.push({ label: 'enterAlone', form: alone.form });
  const stale = harness(); stale.form.open(); await typeKeys(stale.form, '9c1e04b7aa31'); stale.change('7'.repeat(40)); await stale.form.key('\r'); out.push({ label: 'stale', form: stale.form });
  const sent = harness(); sent.form.open(); await typeKeys(sent.form, '9c1e04b7aa31'); await sent.form.key('\r'); out.push({ label: 'sent', form: sent.form });
  const can = harness(); can.form.open(); await can.form.key('\x1b'); out.push({ label: 'cancelled', form: can.form });
  const nw = harness(); nw.gone(); nw.form.open(); out.push({ label: 'not-waiting', form: nw.form });
  return out;
}

test('every step: exactly `height` lines, each within the columns, at 40..200 in en/fr/ja/ar, UTF-8 and ASCII; the hash and the field stay', async () => {
  for (const lang of LANGS) await withLang(lang, async () => {
    for (const { label, form } of await everyStep()) {
      for (const columns of [40, 60, 80, 100, 120, 200]) for (const height of [10, 12, 20, 30, 40]) for (const charset of ['utf8', 'ascii'] as const) {
        const c = caps({ columns, rows: height, charset });
        const lines = form.render(c, height);
        assert.equal(lines.length, height, `${lang} ${label} ${columns}x${height} ${charset}: lines`);
        for (const l of lines) assert.ok(displayWidth(l.replace(SGR, '')) <= columns, `${lang} ${label} ${columns}x${height} ${charset}: ${displayWidth(l.replace(SGR, ''))} > ${columns}: ${l}`);
        const shown = text(lines);
        if (label === 'hash' || label === 'mismatch') {
          assert.ok(shown.includes('9c1e04b7aa31'), `${lang} ${label} ${columns}x${height}: the hash stays`);
          assert.ok(shown.includes(label === 'hash' ? `9c1e04${charset === 'utf8' ? '█' : '#'}` : charset === 'utf8' ? '█' : '#'), `${lang} ${label} ${columns}x${height}: the field and its caret stay`);
        }
        if (charset === 'ascii') assert.ok(!/[◆✔✖◉·…█─│╭╮╰╯]/u.test(shown), `${lang} ${label} ${columns}: ASCII only for marks: ${shown}`);
      }
    }
  });
});

test('the 12-character hash is bold in colour; colour 0 writes no escape at all', async () => {
  const { form } = harness(); form.open();
  assert.ok(form.render(caps({ colorDepth: 24 })).join('\n').includes('\x1b[1m9c1e04b7aa31\x1b[22m'));
  for (const { label, form: f } of await everyStep()) assert.ok(!f.render(caps({ colorDepth: 0 })).join('').includes('\x1b'), `${label}: no escape at colour 0`);
  const s = harness(); s.form.open(); await typeKeys(s.form, '9c1e04b7aa31'); s.change('7'.repeat(40)); await s.form.key('\r');
  const stale = s.form.render(caps({ colorDepth: 24 })).join('\n');
  assert.ok(stale.includes('\x1b[1m9c1e04b7aa31\x1b[22m') && stale.includes('\x1b[1m777777777777\x1b[22m'), 'both hashes bold in the stale screen');
});

test('the body is R2\'s approval body with the dashboard as surface: approver via the dashboard, no /show hints, the request on the title', () => {
  const { form } = harness(); form.open();
  const shown = flat(form.render(caps({ columns: 120, rows: 30 })));
  assert.match(shown, /◆ Commit approval run ab12cd — "rate limit the \/login route"/);
  assert.match(shown, /Approver alice \(via taskquoin dashboard\)/);
  assert.match(shown, new RegExp(`fingerprint 9c1e04b7aa31 · word: ${codeWord(TREE).replace('-', ' ')} Type the word: █`));
  assert.match(shown, /Esc cancels · press Enter separately to confirm · earlier keystrokes are ignored/);
  assert.match(shown, /Approval center 1 waiting/);
  assert.ok(!/\/show/.test(shown), 'the console\'s /show hints are not the dashboard\'s keys');
  assert.ok(!/via taskquoin console/.test(shown));
});

test('hostile request, approver, reason, artifact names and binding never reach the screen raw (CORPUS)', async () => {
  for (const bad of CORPUS) {
    const probes: string[][] = [];
    const a = harness({ ctx: { request: bad, view: view('commit', { reason: bad, artifacts: [`diff-2${bad}`, 'review-2'] }), read: new Set([`r${bad}`]), acceptedRisks: [bad] } }); a.form.open();
    probes.push(a.form.render(caps({ columns: 120, rows: 40 })), a.form.render(caps({ columns: 40, rows: 12 })));
    const b = harness({ binding: `9c1e04b7aa31${bad}` }); b.form.open(); await typeKeys(b.form, '9c1e04b7aa31'); b.change(`77${bad}`); await b.form.key('\r');
    probes.push(b.form.render(caps({ columns: 100, rows: 30 })));
    assert.equal(b.calls.length, 0);
    const direct = renderApprovalCenter({ step: 'sent', shown: { binding: bad, at: bad }, as: bad }, { ...ctxOf({ request: bad }), gate: 'commit', approver: bad, reReadAt: bad, outcome: { kind: 'refused', exit: bad, tail: [bad, bad] } }, caps(), 30);
    probes.push(direct);
    for (const p of probes) {
      const visible = p.join('\n').replace(SGR, '');
      assert.ok(!FORBIDDEN.test(visible), `${JSON.stringify(bad)}: ${JSON.stringify(visible.match(FORBIDDEN))}`);
      assert.ok(!visible.includes('\x1b'), `${JSON.stringify(bad)}: an escape reached the screen`);
    }
  }
});

test('the dashboard frame shows the centre under the run\'s top bar: exactly `rows` lines, no help overlay, too small still wins', async () => {
  const { renderDashboard, initialUi } = await import('../src/tui/components/dashboard-frame.ts');
  const { form } = harness(); form.open();
  const m = {
    fixed: { version: '1.0.0', repo: 'demo', acceptedRisks: [], squad: [], runtimeVersions: {}, checkedAt: '' },
    runs: [{ runId: 'run-20261122T101500-ab12cd', short: 'ab12cd', status: 'waiting-approval', request: 'x', startedAt: '', waiting: 'commit' }],
    selected: { runId: 'run-20261122T101500-ab12cd', view: view(), request: 'x', marked: 0, events: [], skipped: 0, cut: false, liveness: 'none' },
    lastChange: '2026-11-22T10:33:00.000Z',
  } as unknown as Parameters<typeof renderDashboard>[0];
  const ui = { ...initialUi(), screen: 'center' as const, help: true, center: { render: (c: Parameters<typeof form.render>[0], h: number) => form.render(c, h) } };
  for (const [columns, rows] of [[120, 34], [80, 24], [60, 20], [40, 12]] as const) {
    const lines = renderDashboard(m, ui, caps({ columns, rows }), Date.parse('2026-11-22T10:33:00.000Z'));
    assert.equal(lines.length, rows);
    const shown = text(lines);
    assert.match(shown, /run ab12cd/, `${columns}: the top bar`);
    assert.match(shown, /Approval center/, `${columns}: the centre`);
    assert.ok(shown.includes('9c1e04b7aa31'), `${columns}: the hash`);
    assert.ok(!/Keys/.test(shown), `${columns}: no help overlay over the form`);
  }
  assert.match(text(renderDashboard(m, ui, caps({ columns: 36, rows: 10 }), 0)).replace(/\s+/g, ' '), /needs 40 × 12/);
});

// ---- Task 9: the separate `taskquoin approve` process ---------------------------------------------------------------

import { EventEmitter } from 'node:events';
import { fstatSync, statSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { approvalRecorded, spawnApprove } from '../src/dashboard-approve.ts';

interface FakeKid extends EventEmitter { pid: number | undefined; unrefed: boolean; unref(): void }
function fakeSpawn(o: { log?: string; pid?: number | undefined } = {}) {
  const calls: { cmd: string; args: string[]; opts: { cwd: string; detached: boolean; stdio: unknown[]; env: NodeJS.ProcessEnv } }[] = [];
  const kids: FakeKid[] = [];
  const spawn = ((cmd: string, args: string[], opts: { cwd: string; detached: boolean; stdio: unknown[]; env: NodeJS.ProcessEnv }) => {
    calls.push({ cmd, args, opts });
    if (o.log !== undefined) writeSync(opts.stdio[1] as number, o.log);
    const kid = Object.assign(new EventEmitter(), { pid: 'pid' in o ? o.pid : 4242, unrefed: false, unref() { kid.unrefed = true; } }) as FakeKid;
    kids.push(kid);
    return kid;
  }) as unknown as typeof import('node:child_process').spawn;
  return { spawn, calls, kids };
}

test('spawnApprove: argv and options exactly (no shell), stdout/stderr to a 0600 log in a 0700 directory, never a pipe; unref; the parent closes its descriptor', async () => {
  const f = fakeSpawn({ log: 'hello\n' });
  const c = spawnApprove({ node: '/usr/bin/node', entry: '/opt/tq/main.ts', cwd: '/work/repo', env: { PATH: '/bin', HOME: '/h' }, runId: 'run-x-ab12cd', gate: 'commit', expect: '9c1e04b7aa31', as: 'alice (via taskquoin dashboard)', spawn: f.spawn });
  assert.equal(f.calls.length, 1);
  const { cmd, args, opts } = f.calls[0]!;
  assert.equal(cmd, '/usr/bin/node');
  // one element per option (I6): a value is never read as an option of its own
  assert.deepEqual(args, ['/opt/tq/main.ts', 'approve', 'run-x-ab12cd', 'commit', '--expect=9c1e04b7aa31', '--as=alice (via taskquoin dashboard)']);
  assert.deepEqual(Object.keys(opts).sort(), ['cwd', 'detached', 'env', 'stdio']);
  assert.equal(opts.cwd, '/work/repo'); assert.equal(opts.detached, true);
  assert.deepEqual(opts.env, { PATH: '/bin', HOME: '/h', NO_COLOR: '1', TASKQUOIN_NO_SETUP: '1' });
  assert.equal(opts.stdio[0], 'ignore');
  assert.equal(typeof opts.stdio[1], 'number', 'stdout is a file descriptor, not a pipe');
  assert.equal(opts.stdio[2], opts.stdio[1], 'stderr goes to the same log');
  assert.throws(() => fstatSync(opts.stdio[1] as number), /EBADF/, 'the parent closed its copy of the descriptor');
  assert.equal(f.kids[0]!.unrefed, true);
  assert.equal(c.pid, 4242);
  assert.equal(statSync(c.logPath).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(c.logPath)).mode & 0o777, 0o700);
  assert.match(dirname(c.logPath), /taskquoin-approve-/);
  assert.equal(c.tail(), 'hello');
  f.kids[0]!.emit('exit', 1, null);
  assert.deepEqual(await c.exited, { code: 1, signal: null });
});

test('spawnApprove: the log tail is neutralised line by line and keeps the last lines; a spawn error resolves `exited`; no pid throws', async () => {
  const E = String.fromCharCode(0x1b);
  const f = fakeSpawn({ log: `${'x'.repeat(5000)}\nfirst\r\nrun run-c is busy (pid 4242)\n${E}]52;c;Y3Vy${String.fromCharCode(7)} \u202e evil\n\n` });
  const c = spawnApprove({ node: 'n', entry: 'e', cwd: '/', env: {}, runId: 'r', gate: 'plan', expect: 'a'.repeat(12), as: 'bob (via taskquoin dashboard)', spawn: f.spawn });
  const tail = c.tail(4096).split('\n');
  assert.deepEqual(tail.slice(-2), ['run run-c is busy (pid 4242)', '‹ESC›]52;c;Y3Vy‹BEL› ‹U+202E› evil']);
  assert.ok(!tail.some((l) => FORBIDDEN.test(l)));
  assert.ok(!tail.join('').includes('x'.repeat(4097)), 'only the last bytes are read');
  f.kids[0]!.emit('error', new Error('ENOENT'));
  assert.deepEqual(await c.exited, { code: null, signal: null });
  const none = fakeSpawn({ pid: undefined });
  assert.throws(() => spawnApprove({ node: 'n', entry: 'e', cwd: '/', env: {}, runId: 'r', gate: 'plan', expect: 'a'.repeat(12), as: 'b', spawn: none.spawn }), /could not be started/);
});

test('approvalRecorded: the store, not the exit code — a matching event or state record is true; another approver, binding or gate is false; trimmed (F32); a record already there before is not this one', () => {
  const sent = { gate: 'commit' as const, binding: TREE, as: 'alice (via taskquoin dashboard)' };
  const ev = (o: Record<string, unknown> = {}) => ({ type: 'approval', node: 'approve-commit', approvedBy: sent.as, binding: TREE, ts: '2026-11-22T10:33:05.000Z', ...o });
  const st = (o: Record<string, unknown> = {}) => ({ approvals: { 'approve-commit': { approvedBy: sent.as, binding: TREE, at: '2026-11-22T10:33:05.000Z', ...o } } }) as never;
  assert.equal(approvalRecorded(undefined, [ev()], sent), true);
  assert.equal(approvalRecorded(st(), [], sent), true);
  assert.equal(approvalRecorded(undefined, [ev({ approvedBy: `${sent.as} ` })], sent), true, 'the approver as recorded is trimmed');
  assert.equal(approvalRecorded(undefined, [ev({ approvedBy: 'mallory (via taskquoin console)' })], sent), false);
  assert.equal(approvalRecorded(undefined, [ev({ binding: '7'.repeat(40) })], sent), false);
  assert.equal(approvalRecorded(undefined, [ev({ node: 'approve-plan' })], sent), false);
  assert.equal(approvalRecorded(undefined, [ev({ type: 'node.transition' })], sent), false);
  assert.equal(approvalRecorded(st({ approvedBy: 'mallory' }), [], sent), false);
  assert.equal(approvalRecorded(st({ binding: '7'.repeat(40) }), [], sent), false);
  assert.equal(approvalRecorded({ approvals: {} } as never, [], sent), false);
  // the same approval already in the store when the form was sent is not this one
  assert.equal(approvalRecorded(st(), [ev()], sent, { state: st(), events: [ev()] }), false);
  assert.equal(approvalRecorded(st(), [ev(), ev({ ts: '2026-11-22T10:40:00.000Z' })], sent, { state: st(), events: [ev()] }), true);
  assert.equal(approvalRecorded(st({ at: '2026-11-22T10:40:00.000Z' }), [], sent, { state: st(), events: [] }), true);
});

test('the quit question fits every size, says the run goes on in process N and that quitting does not stop it; below 40 × 12 too', async () => {
  const { renderDashboard, initialUi } = await import('../src/tui/components/dashboard-frame.ts');
  const m = {
    fixed: { version: '1.0.0', repo: 'demo', acceptedRisks: [], squad: [], runtimeVersions: {}, checkedAt: '' },
    runs: [], lastChange: '2026-11-22T10:33:00.000Z',
  } as unknown as Parameters<typeof renderDashboard>[0];
  for (const lang of LANGS) await withLang(lang, () => {
    for (const [columns, rows] of [[120, 34], [80, 24], [40, 12], [36, 10], [200, 60]] as const) for (const charset of ['utf8', 'ascii'] as const) {
      const lines = renderDashboard(m, { ...initialUi(), quit: { short: 'ab12cd', pid: 4242 } }, caps({ columns, rows, charset }), 0);
      assert.equal(lines.length, rows);
      for (const l of lines) assert.ok(displayWidth(l.replace(SGR, '')) <= columns, `${lang} ${columns}x${rows}: ${l}`);
      const shown = text(lines).replace(/[│╭╮╰╯─|+-]+/g, ' ').replace(/\s+/g, ' ');
      assert.ok(shown.includes('4242') && shown.includes('ab12cd'), `${lang} ${columns}x${rows}: run and pid: ${shown}`);
      if (lang === 'en') assert.match(shown, /continues in process 4242 until its next gate (?:— )?quitting does not stop it/);
      if (lang === 'en') assert.match(shown, /q quit (?:· )?Esc stay/);
    }
  });
});
