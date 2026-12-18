import { RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, it } from 'vitest';
import {
  noCommentsRule,
  noNaiveTimestampRule,
  noPhysicalDeleteRule,
  noRawDateFormatRule,
  noRawDbRule,
  noRawFormElementsRule,
  staticRouteMetadataRule,
  staticTestIdRule,
} from './rules.js';

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
    parserOptions: {
      ecmaFeatures: { jsx: true },
    },
  },
});

tester.run('no-raw-db', noRawDbRule, {
  valid: [
    {
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: "import { createScopedRepo } from '@keel/runtime';",
    },
    {
      filename: '/repo/apps/api/src/index.ts',
      code: "import { db } from './db/client.js';",
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: "import { db } from '../../db/client.js';",
      errors: [{ messageId: 'noRawDbImport' }],
    },
  ],
});

tester.run('no-physical-delete', noPhysicalDeleteRule, {
  valid: [
    {
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'repo.softDelete(id, version);',
    },
    {
      filename: '/repo/apps/api/src/__qa/seed.ts',
      code: 'db.delete(invoices);',
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/api/src/features/invoice/repository.ts',
      code: 'db.delete(invoices);',
      errors: [{ messageId: 'noPhysicalDelete' }],
    },
  ],
});

tester.run('no-raw-form-elements', noRawFormElementsRule, {
  valid: [
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Button testId='invoice.save'>Save</Button>;",
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const F = () => <button>Save</button>;',
      errors: [{ messageId: 'noRawElement' }],
    },
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: 'export const F = () => <input type="text" />;',
      errors: [{ messageId: 'noRawElement' }],
    },
  ],
});

tester.run('static-testid', staticTestIdRule, {
  valid: [
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Button testId='invoice.save-btn'>Save</Button>;",
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = () => <Button>Save</Button>;",
      errors: [{ messageId: 'missingTestId' }],
    },
    {
      filename: '/repo/apps/web/src/features/invoice/Form.tsx',
      code: "import { Button } from '@keel/ui'; export const F = ({ id }: { id: string }) => <Button testId={`invoice.${id}`}>Save</Button>;",
      errors: [{ messageId: 'dynamicTestId' }],
    },
  ],
});

tester.run('static-route-metadata', staticRouteMetadataRule, {
  valid: [
    {
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: 'invoice.list',
            title: '請求書一覧',
            allowedRoles: ['admin', 'accounting', 'viewer'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          component: Page,
        });
      `,
      errors: [{ messageId: 'missingStaticData' }],
    },
    {
      filename: '/repo/apps/web/src/routes/invoices.tsx',
      code: `
        export const Route = createFileRoute('/invoices')({
          staticData: {
            featureId: dynamicId,
            title: '請求書一覧',
            allowedRoles: ['admin'],
            seedScenario: 'default',
          },
          component: Page,
        });
      `,
      errors: [{ messageId: 'invalidField' }],
    },
  ],
});

tester.run('no-naive-timestamp', noNaiveTimestampRule, {
  valid: [
    {
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at', { withTimezone: true });",
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/api/src/db/schema.ts',
      code: "const col = timestamp('issued_at');",
      errors: [{ messageId: 'requireTimezone' }],
    },
  ],
});

tester.run('no-raw-date-format', noRawDateFormatRule, {
  valid: [
    {
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: "import { DateTime } from '@keel/ui'; export const V = ({ d }: { d: string }) => <DateTime testId='inv.date' value={d} />;",
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/web/src/features/invoice/View.tsx',
      code: 'export const V = ({ d }: { d: Date }) => <span>{d.toLocaleDateString()}</span>;',
      errors: [{ messageId: 'noRawDateFormat' }],
    },
  ],
});

tester.run('no-comments', noCommentsRule, {
  valid: [
    {
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: 'export const answer = 42;',
    },
  ],
  invalid: [
    {
      filename: '/repo/apps/api/src/features/invoice/service.ts',
      code: '// stale comment\nexport const answer = 42;',
      errors: [{ messageId: 'noComments' }],
    },
  ],
});
