export const QA_E2E_ROOT = 'e2e';

export const QA_SUITE_ROOT = `${QA_E2E_ROOT}/qa`;

const SUITE_PREFIX = `${QA_SUITE_ROOT}/`;

const NON_CANONICAL_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

export const isQaSuitePath = (path: string): boolean =>
  path.startsWith(SUITE_PREFIX) &&
  !path.includes('\\') &&
  path
    .slice(SUITE_PREFIX.length)
    .split('/')
    .every((segment) => !NON_CANONICAL_SEGMENTS.has(segment));
