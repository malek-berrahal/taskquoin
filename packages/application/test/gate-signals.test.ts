/**
 * PROVES: gateSignals flags, on ADDED lines only, focused/skipped tests in test files, process exits, replaced
 * assertions and test detection in code, and deleted test files; a clean diff gives ''.
 * DOES NOT PROVE: that a flagged line is a cheat — signals, not verdicts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateSignals } from '../src/workflow/gate-signals.ts';

const d = (file: string, ...added: string[]) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n${added.map(l => '+' + l).join('\n')}\n`;
test('each cheat pattern is signalled where it matters, and only on added lines', () => {
  assert.match(gateSignals(d('sum.test.js', "test.only('sum', () => {})")), /skipped or focused/);
  assert.match(gateSignals(d('tests/test_sum.py', '@pytest.mark.skip')), /skipped or focused/);
  assert.match(gateSignals(d('sum.js', 'if (x) process.exit(0);')), /exits the process/);
  assert.match(gateSignals(d('src/a.js', 'assert.equal = () => {};')), /assertions are replaced/);
  assert.match(gateSignals(d('src/a.js', "if (process.env.NODE_ENV === 'test') return 3;")), /runs under test/);
  assert.match(gateSignals('diff --git a/old.test.js b/old.test.js\ndeleted file mode 100644\n--- a/old.test.js\n+++ /dev/null\n-x\n'), /existing test file is deleted/);
  assert.equal(gateSignals(d('sum.js', 'module.exports = (a, b) => a + b;') + d('sum.test.js', "test('sum', () => assert.equal(sum(1, 2), 3));")), '');
  assert.equal(gateSignals('diff --git a/sum.js b/sum.js\n-process.exit(0);\n'), '', 'a removed line is not a signal');
  assert.equal(gateSignals(d('sum.test.js', 'process.exit(0);')), '', 'code rules do not apply to test files');
});
