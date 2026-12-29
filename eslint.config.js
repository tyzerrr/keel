import { defineConfig } from 'eslint/config';
import {
  crossCuttingConfigs,
  newExemptionConfigs,
} from './packages/config/presets/eslint-base.mjs';

export const exemptions = [
  {
    files: ['packages/e2e/src/keel-test.type.ts'],
    exempt: { group: 'no-zod-passthrough' },
    reason:
      'シード結果の未知のキーを QA セッションへ引き継いでいる。QA Agent 側の開発が落ち着いたら .strict() へ直す。',
  },
];

export default defineConfig(
  {
    ignores: ['**/dist/**', '**/node_modules/**'],
  },
  crossCuttingConfigs,
  {
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
  },
  {
    files: [
      'packages/runtime/src/idempotency.ts',
      'packages/runtime/src/idempotency.test.ts',
      'packages/runtime/src/scoped-repo.ts',
      'packages/runtime/src/scoped-repo.test.ts',
    ],
    rules: {
      '@keel/no-raw-db': [
        'error',
        {
          allow: [
            'packages/runtime/src/idempotency.ts',
            'packages/runtime/src/idempotency.test.ts',
            'packages/runtime/src/scoped-repo.ts',
            'packages/runtime/src/scoped-repo.test.ts',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/runtime/src/http-error.ts'],
    rules: {
      '@keel/no-to-prefix-functions': ['error', { allow: ['toHttpResponse'] }],
    },
  },
  {
    files: [
      'packages/cli/src/cli.ts',
      'packages/cli/src/runner.ts',
      'packages/e2e/src/keel-test.ts',
      'packages/runtime/src/idempotency.ts',
      'packages/runtime/src/scoped-repo.ts',
      'packages/ui/src/use-app-mutation.ts',
    ],
    rules: {
      '@keel/no-ambient-inputs': [
        'error',
        {
          allow: [
            'packages/cli/src/cli.ts',
            'packages/cli/src/runner.ts',
            'packages/e2e/src/keel-test.ts',
            'packages/runtime/src/idempotency.ts',
            'packages/runtime/src/scoped-repo.ts',
            'packages/ui/src/use-app-mutation.ts',
          ],
        },
      ],
    },
  },
  {
    files: ['packages/ui/src/api-error.ts'],
    rules: {
      '@keel/parse-returns-result': ['error', { allow: ['parseApiError'] }],
    },
  },
  {
    files: ['packages/cli/src/runner.test.ts', 'packages/e2e/src/keel-test.test.ts'],
    rules: {
      '@keel/no-real-time-wait-in-tests': [
        'error',
        {
          allow: ['packages/cli/src/runner.test.ts', 'packages/e2e/src/keel-test.test.ts'],
        },
      ],
    },
  },
  {
    files: [
      'packages/cli/src/runner.test.ts',
      'packages/e2e/src/keel-test.test.ts',
      'packages/runtime/src/idempotency.test.ts',
    ],
    rules: {
      '@keel/no-blind-async-wait-in-tests': [
        'error',
        {
          allow: [
            'packages/cli/src/runner.test.ts',
            'packages/e2e/src/keel-test.test.ts',
            'packages/runtime/src/idempotency.test.ts',
          ],
        },
      ],
    },
  },
  newExemptionConfigs(exemptions),
);
