/**
 * Gate signals: patterns agents use to make a test gate pass without doing the work (Tangle's catalogue, 2026-11)
 * that the RED proof cannot see. Deterministic, over the added lines of the reviewed diff. Signals, not verdicts:
 * the reviewer and the human read them next to the diff.
 */
import { TEST_PATH_GLOBS, matchGlob } from '@taskquoin/rules';

const isTest = (p: string) => TEST_PATH_GLOBS.some(g => matchGlob(g, p));
const IN_TESTS: [RegExp, string][] = [
  [/\.(only|skip)\s*\(|\b(xit|xdescribe|xtest|fit|fdescribe)\s*\(|\b(skip|only)\s*:\s*true|@pytest\.mark\.(skip|xfail)|pytest\.skip\(|\bt\.Skip(Now)?\(|@(Disabled|Ignore)\b|markTestSkipped/, 'a test is skipped or focused (.only / .skip): other tests may no longer run'],
];
const IN_CODE: [RegExp, string][] = [
  [/\bprocess\.exit\s*\(|\bos\._exit\s*\(|\bsys\.exit\s*\(|\bos\.Exit\s*\(/, 'the code exits the process: it can end a test run early with success'],
  [/\b(assert|expect)(\.\w+)?\s*=(?![=>])|mock\.method\(\s*assert\b|jest\.mock\(\s*['"](node:)?assert/, 'assertions are replaced: tests may no longer be able to fail'],
  [/NODE_ENV\s*[!=]==?\s*['"]test|JEST_WORKER_ID|\bVITEST\b|PYTEST_CURRENT_TEST|['"]pytest['"]\s+in\s+sys\.modules|testing\.Testing\(\)/, 'the code checks whether it runs under test'],
];

/** The signals artifact for a unified diff, or '' when nothing is found. */
export function gateSignals(diff: string): string {
  const out: string[] = []; let file = ''; let deleted = false;
  for (const line of diff.split('\n')) {
    const h = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (h) { file = h[2]; deleted = false; continue; }
    if (line.startsWith('deleted file mode') && isTest(file)) { deleted = true; out.push(`- ${file}: an existing test file is deleted`); continue; }
    if (!line.startsWith('+') || line.startsWith('+++') || deleted) continue;
    for (const [re, why] of isTest(file) ? IN_TESTS : IN_CODE) if (re.test(line)) out.push(`- ${file}: ${why} — ${line.slice(1).trim().slice(0, 120)}`);
  }
  return out.length ? `TASKQUOIN GATE SIGNALS — patterns that can make tests pass without the work. Signals, not verdicts: check each one.\n${out.join('\n')}` : '';
}
