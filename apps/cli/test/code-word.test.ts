/**
 * PROVES: the code word of an approval (ADR-0020) — the list is 256 distinct, short, lower-case ASCII words, none of
 * them readable as hexadecimal; the word is two of them, derived from the first two bytes of the hash (deterministic, the same in every
 * language); fixed vectors cover both Git hash lengths; what is typed is forgiven its case, the spaces around it and a
 * space for the hyphen; the 12-to-64 character beginning of the hash is accepted too, and nothing else is.
 * DOES NOT PROVE: that a human reads before typing (the viewer's "read to the end" is the other half of the gesture).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CODE_WORDS, codeWord, matchesCodeWord, matchesGesture } from '../src/code-word.ts';
import { setLanguage } from '../src/i18n/index.ts';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

test('the list: 256 distinct words, 3 to 7 lower-case ASCII letters, never hexadecimal', () => {
  assert.equal(CODE_WORDS.length, 256);
  assert.equal(new Set(CODE_WORDS).size, 256);
  for (const w of CODE_WORDS) {
    assert.match(w, /^[a-z]{3,7}$/, w);
    assert.doesNotMatch(w, /^[0-9a-f]+$/, `${w} could be read as a hash`);
  }
});

test('the word: two words of the list joined by a hyphen, deterministic, the same in every language', () => {
  const h = sha('a plan');
  const w = codeWord(h);
  assert.match(w, /^[a-z]{3,7}-[a-z]{3,7}$/);
  const [a, b] = w.split('-');
  assert.ok(CODE_WORDS.includes(a!) && CODE_WORDS.includes(b!));
  assert.equal(codeWord(h), w);
  assert.equal(codeWord(h.toUpperCase()), w, 'the case of the hash does not matter');
  try { setLanguage('fr'); assert.equal(codeWord(h), w); setLanguage('ja'); assert.equal(codeWord(h), w); } finally { setLanguage('en'); }
  assert.equal(codeWord('9d2f0c1e5a7b9d2f0c1e5a7b9d2f0c1e5a7b9d2f'), codeWord('9d2f0c1e5a7b9d2f0c1e5a7b9d2f0c1e5a7b9d2f'), 'a 40-character git tree id too');
});

test('the first two bytes select words from the fixed list', () => {
  assert.equal(codeWord('0001' + 'a'.repeat(36)), 'acorn-album');
  assert.equal(codeWord('03ff' + 'b'.repeat(60)), 'amber-tower');
  assert.equal(codeWord('03ff' + 'c'.repeat(36)), 'amber-tower');
});

test('what is typed: case, spaces around and a space for the hyphen are forgiven; another word is refused', () => {
  const h = sha('the diff');
  const w = codeWord(h);
  const [a, b] = w.split('-');
  assert.equal(matchesCodeWord(w, h), true);
  assert.equal(matchesCodeWord(`  ${w.toUpperCase()}  `, h), true);
  assert.equal(matchesCodeWord(`${a} ${b}`, h), true);
  assert.equal(matchesCodeWord(`${a}_${b}`, h), true);
  const fullWidth = [...w].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
  assert.equal(matchesCodeWord(fullWidth, h), true);
  assert.equal(matchesCodeWord(`${a}  -  ${b}`, h), true);
  assert.equal(matchesCodeWord(`${b}-${a}`, h), a === b, 'the order counts');
  assert.equal(matchesCodeWord(a!, h), false, 'one word is not the code word');
  assert.equal(matchesCodeWord(`${a}${b}`, h), false);
  assert.equal(matchesCodeWord('', h), false);
  assert.equal(matchesCodeWord(codeWord(sha('another diff')), h), false);
  assert.equal(matchesCodeWord(w, 'not a hash'), false, 'nothing matches what is not a hash');
});

test('the gesture: the word, or the 12-to-64 character beginning of the hash; it returns the whole hash to approve', () => {
  const h = sha('the diff');
  assert.equal(matchesGesture(codeWord(h), h), h);
  assert.equal(matchesGesture(h.slice(0, 12), h), h);
  assert.equal(matchesGesture(` ${h.slice(0, 6)} ${h.slice(6, 12).toUpperCase()} `, h), h, 'spaces and upper case, like --expect');
  assert.equal(matchesGesture(h, h), h);
  assert.equal(matchesGesture(h.slice(0, 11), h), undefined, '11 characters are not enough');
  assert.equal(matchesGesture('0'.repeat(12), h), undefined);
  assert.equal(matchesGesture('y', h), undefined);
  assert.equal(matchesGesture('', h), undefined);
  assert.equal(matchesGesture(codeWord(sha('another')), h), undefined);
});
