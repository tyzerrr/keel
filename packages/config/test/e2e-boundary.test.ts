import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

const RULE = 'e2e-must-not-import-apps';
const presetPath = fileURLToPath(new URL('../presets/dependency-cruiser.cjs', import.meta.url));
const depcruiseBin = fileURLToPath(new URL('../node_modules/.bin/depcruise', import.meta.url));

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(
      z.object({ from: z.string(), to: z.string(), rule: z.object({ name: z.string() }) }),
    ),
  }),
});

const cruiseE2e = (params: {
  readonly files: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
}): readonly string[] => {
  const root = mkdtempSync(join(tmpdir(), 'keel-e2e-boundary-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  Object.entries({
    '.dependency-cruiser.cjs': `module.exports = require(${JSON.stringify(presetPath)});\n`,
    'package.json': '{ "name": "fixture" }\n',
    'apps/api/package.json': '{ "name": "@example/api", "main": "src/main.ts" }\n',
    'apps/api/src/main.ts': 'export const amount = 1;\n',
    'packages/shared/package.json': '{ "name": "@example/shared", "main": "src/index.ts" }\n',
    'packages/shared/src/index.ts': 'export const schema = 1;\n',
    ...params.files,
  }).forEach(([path, content]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
  Object.entries(params.links ?? {}).forEach(([path, target]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(target, join(root, path), 'dir');
  });
  const { stdout } = spawnSync(
    depcruiseBin,
    ['--config', '.dependency-cruiser.cjs', '--output-type', 'json', 'apps', 'packages', 'e2e'],
    { cwd: root, encoding: 'utf8' },
  );
  return CruiseOutputSchema.parse(JSON.parse(stdout)).summary.violations.flatMap(
    ({ from, rule }) => (rule.name === RULE ? [from] : []),
  );
};

describe('e2e/ から apps/ への import の禁止（実バイナリ）', () => {
  it.each([
    ['相対パス', "import { amount } from '../apps/api/src/main.ts';\nexport const a = amount;\n"],
    ['型だけ', "import type { amount } from '../apps/api/src/main.ts';\nexport type A = amount;\n"],
    ['再 export', "export { amount } from '../apps/api/src/main.ts';\n"],
    ['動的 import()', "export const load = () => import('../apps/api/src/main.ts');\n"],
    [
      'テンプレートリテラルの import()',
      'export const load = () => import(`../apps/api/src/main.ts`);\n',
    ],
  ])('%sの import を検出する', (_label, source) => {
    const files = { 'e2e/a.spec.ts': source };

    expect(cruiseE2e({ files })).toEqual(['e2e/a.spec.ts']);
    expect(cruiseE2e({ files, links: { 'node_modules/@example/api': '../../apps/api' } })).toEqual([
      'e2e/a.spec.ts',
    ]);
  });

  it.each([
    ['ルートの node_modules', 'node_modules/@example/api', '../../apps/api'],
    ['e2e の node_modules', 'e2e/node_modules/@example/api', '../../../apps/api'],
  ])('%s にあるワークスペースのパッケージ名での import を検出する', (_label, path, target) => {
    const sources = {
      'e2e/main.spec.ts': "import { amount } from '@example/api';\nexport const a = amount;\n",
      'e2e/subpath.spec.ts':
        "import { amount } from '@example/api/src/main.ts';\nexport const a = amount;\n",
      'e2e/unresolved.spec.ts': "import '@example/api/missing';\n",
    };

    expect(cruiseE2e({ files: sources, links: { [path]: target } }).toSorted()).toEqual(
      Object.keys(sources).toSorted(),
    );
  });

  it('packages/shared の node_modules にあるアプリへのリンクを経由した import を検出する', () => {
    const violations = cruiseE2e({
      files: {
        'e2e/a.spec.ts':
          "import { amount } from '../packages/shared/node_modules/@example/api/src/main.ts';\nexport const a = amount;\n",
      },
      links: { 'packages/shared/node_modules/@example/api': '../../../../apps/api' },
    });

    expect(violations).toEqual(['e2e/a.spec.ts']);
  });

  it.each([
    ['実体', 'apps/api/node_modules/zod', {}],
    ['リンク', 'vendor/zod', { 'apps/api/node_modules/zod': '../../../vendor/zod' }],
    [
      'アプリの node_modules へのリンク',
      'apps/api/node_modules/zod',
      { 'packages/shared/node_modules/zod': '../../../apps/api/node_modules/zod' },
    ],
    [
      'アプリの下位の node_modules へのリンク',
      'apps/api/tools/node_modules/zod',
      { 'packages/shared/node_modules/zod': '../../../apps/api/tools/node_modules/zod' },
    ],
  ])(
    'アプリの依存に同じパッケージが%sで入っていても、E2E 用のパッケージの import は許す',
    (_label, directory, links) => {
      const violations = cruiseE2e({
        files: {
          'e2e/fixtures.ts': "import { z } from 'zod';\nexport const schema = z;\n",
          'node_modules/zod/package.json': '{ "name": "zod", "main": "index.js" }\n',
          'node_modules/zod/index.js': 'export const z = 1;\n',
          'apps/api/node_modules/.bin/zod': '',
          [`${directory}/package.json`]: '{ "name": "zod", "main": "index.js" }\n',
          [`${directory}/index.js`]: 'export const z = 1;\n',
        },
        links,
      });

      expect(violations).toEqual([]);
    },
  );

  it('E2E 用のパッケージと同じ名前の、アプリの中のディレクトリへのリンクを検出する', () => {
    const violations = cruiseE2e({
      files: {
        'e2e/a.spec.ts': "import { amount } from 'zod/main.ts';\nexport const a = amount;\n",
        'apps/api/node_modules/zod/package.json': '{ "name": "zod" }\n',
      },
      links: { 'node_modules/zod': '../apps/api/src' },
    });

    expect(violations).toEqual(['e2e/a.spec.ts']);
  });

  it('packages/shared・E2E 用のパッケージ・e2e の中の import は許す', () => {
    const violations = cruiseE2e({
      files: {
        'e2e/fixtures.ts': [
          "import { schema } from '@example/shared';",
          "import { schema as relative } from '../packages/shared/src/index.ts';",
          "import { test } from '@playwright/test';",
          "import { helper } from './apps/helper.ts';",
          'export const all = [schema, relative, test, helper];',
          '',
        ].join('\n'),
        'e2e/apps/helper.ts': 'export const helper = 1;\n',
      },
      links: {
        'node_modules/@example/shared': '../../packages/shared',
        'node_modules/@example/api': '../../apps/api',
      },
    });

    expect(violations).toEqual([]);
  });

  it('アプリと名前の前半が同じだけの別のパッケージは許す', () => {
    const violations = cruiseE2e({
      files: { 'e2e/a.spec.ts': "import '@example/api-client';\n" },
      links: { 'node_modules/@example/api': '../../apps/api' },
    });

    expect(violations).toEqual([]);
  });
});
