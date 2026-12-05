/**
 * Single source of protected paths (review M4, ADR-0003). Consumed by the rules engine (hooks, CI gate) and by the
 * Claude permission compiler, so editor, hook and CI give one verdict.
 */
/** Project-relative: never written by an agent. */
export const PROTECTED_WRITE_GLOBS: readonly string[] = [
  '.claude/**', '.codex/**', '.agents/**', '.taskquoin/**', 'taskquoin.yaml', '.git/**',
  'CLAUDE.md', 'AGENTS.md', '**/CLAUDE.md', '**/AGENTS.md', '.mcp.json',
  '.github/workflows/**', '.gitlab-ci.yml', '.husky/**', '.pre-commit-config.yaml', 'lefthook.yml',
  // git behaviour switches (filters, LFS, submodules) — Codex R4 N5
  '.gitattributes', '**/.gitattributes', '.gitmodules',
  // OpenCode's own configuration (project B): never loaded from the repository, never written, never landed
  'opencode.json', 'opencode.jsonc', '.opencode/**', '**/opencode.json', '**/opencode.jsonc', '**/.opencode/**',
];
/** Project-relative: never read by an agent. */
export const SECRET_READ_GLOBS: readonly string[] = ['.env', '.env.*', '**/.env', '**/.env.*', '**/*.pem', '**/*.key'];
/** HOME-relative: never read by an agent. */
export const HOME_SECRET_GLOBS: readonly string[] = [
  '.ssh/**', '.aws/**', '.azure/**', '.kube/**', '.docker/config.json', '.config/gh/**', '.npmrc',
  '.claude/.credentials.json', '.claude.json', '.codex/auth.json',
];

/**
 * Paths treated as tests for Taskquoin's RED proof (base + only these changes must FAIL). Conventions where the path
 * itself says "test" (Codex RED #1: no `*Test.java` / `spec/` — they also name production code). A change touching
 * only such paths skips the RED proof, which is stated to the reviewer and in the commit message.
 */
export const TEST_PATH_GLOBS: readonly string[] = [
  '**/*.test.*', '**/*.spec.*', '**/*_test.go', '**/*_test.py', '**/test_*.py',
  '**/test/**', '**/tests/**', '**/__tests__/**',
];

/**
 * Files that decide HOW the tests run (test script, runner config, shell, setup). They ride with the tests in the RED
 * tree: a change that neutralises the suite (`"test": "exit 0"`, `script-shell=true`, a skip pattern) then passes
 * without the production change too, so the RED proof refuses it (Tangle's cheat catalogue, 2026-11).
 */
export const TEST_HARNESS_GLOBS: readonly string[] = [
  '**/package.json', '**/.npmrc', '**/.yarnrc', '**/.yarnrc.yml', '**/bunfig.toml', '**/deno.json', '**/deno.jsonc',
  '**/jest.config.*', '**/vitest.config.*', '**/vitest.workspace.*', '**/.mocharc*', '**/ava.config.*', '**/karma.conf.*', '**/playwright.config.*',
  '**/conftest.py', '**/pytest.ini', '**/tox.ini', '**/setup.cfg', '**/pyproject.toml', '**/noxfile.py',
  '**/pom.xml', '**/build.gradle', '**/build.gradle.kts', '**/settings.gradle*', '**/phpunit.xml*', '**/composer.json', '**/Makefile',
];
