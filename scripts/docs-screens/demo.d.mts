export interface Demo {
  root: string; repo: string; env: Record<string, string>;
  tq(args: string[], lang?: string, input?: string): { code: number | null; stdout: string; out: string };
  git(...a: string[]): string;
  init(lang?: string): unknown;
  normalize(text: string): string;
  unmeasuredClaude(installed?: string): { installed: string; measured: string };
}
export function createDemo(base: string): Demo;
export function assertPublic(text: string, forbidden: string[]): void;
