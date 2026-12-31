import { fork, spawnSync } from 'node:child_process';
import { on, once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

const allowlistPath = fileURLToPath(
  new URL('../presets/dependency-allowlist.cjs', import.meta.url),
);

const AllowlistSchema = z.record(z.string(), z.array(z.string()));

const loadAllowlist = (): z.infer<typeof AllowlistSchema> => {
  const { stdout } = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1])))', allowlistPath],
    { encoding: 'utf8' },
  );
  return AllowlistSchema.parse(JSON.parse(stdout));
};

const WEB = [
  '@keel/runtime',
  '@keel/ui',
  '@tanstack/react-query',
  '@tanstack/react-router',
  '@tanstack/react-table',
  'neverthrow',
  'react',
  'react-dom',
  'zod',
] as const;
const API = [
  '@electric-sql/pglite',
  '@hono/node-server',
  '@hono/zod-openapi',
  '@keel/runtime',
  'drizzle-orm',
  'hono',
  'neverthrow',
  'pg',
  'zod',
] as const;
const SHARED = ['@keel/runtime', 'neverthrow', 'zod'] as const;
const TEST_ONLY = ['@electric-sql/pglite', 'drizzle-kit', 'vitest'] as const;

type Scope = 'web' | 'web-test' | 'api' | 'api-test' | 'shared' | 'shared-test' | 'e2e' | 'config';

const EXPECTED_ALLOWLIST: Readonly<Record<Scope, readonly string[]>> = {
  web: WEB,
  'web-test': [...WEB, ...TEST_ONLY],
  api: API,
  'api-test': [...new Set([...API, ...TEST_ONLY])],
  shared: SHARED,
  'shared-test': [...SHARED, ...TEST_ONLY],
  e2e: ['@keel/e2e', '@playwright/test', 'zod'],
  config: [
    '@keel/config',
    '@tanstack/router-plugin',
    '@vitejs/plugin-react',
    'drizzle-kit',
    'vite',
  ],
};

describe('外部パッケージの一覧', () => {
  const allowlist = loadAllowlist();

  it('区分の一覧が固定されている', () => {
    expect(Object.keys(allowlist).toSorted()).toEqual(Object.keys(EXPECTED_ALLOWLIST).toSorted());
  });

  it.each(Object.entries(EXPECTED_ALLOWLIST))(
    '%s で通すパッケージが固定されていて、重複がない',
    (scope, packages) => {
      expect(allowlist[scope]?.toSorted()).toEqual(packages.toSorted());
    },
  );
});

const presetPath = fileURLToPath(new URL('../presets/dependency-cruiser.cjs', import.meta.url));
const depcruiseBin = fileURLToPath(new URL('../node_modules/.bin/depcruise', import.meta.url));
const cruiseWorkerPath = fileURLToPath(new URL('./cruise-worker.mjs', import.meta.url));

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(z.object({ from: z.string(), rule: z.object({ name: z.string() }) })),
  }),
});

const newPresetReloadingConfig = (): string =>
  `delete require.cache[require.resolve(${JSON.stringify(presetPath)})];\nmodule.exports = require(${JSON.stringify(presetPath)});\n`;

const startCruiser = () => {
  const child = fork(cruiseWorkerPath, {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const stopped = Promise.all([
    child.stderr === null ? '' : text(child.stderr),
    once(child, 'exit'),
  ]).then(
    ([errors, [code]]) => `dependency-cruiser のプロセスが終了した (${String(code)})\n${errors}`,
  );
  const replies = on(child, 'message', { close: ['exit'] });
  const readErrors = async (): Promise<string> => {
    const reply = await replies.next();
    return reply.done === true ? stopped : String(reply.value[0]);
  };
  const ready = readErrors();
  return {
    ready,
    cruise: async (root: string, targets: readonly string[]): Promise<string> => {
      expect(targets, '解析する対象が 1 つも無い').not.toEqual([]);
      const outputTo = join(root, 'cruise-output.json');
      const reply = readErrors();
      child.send({ root, targets, outputTo }, () => undefined);
      const errors = await reply;
      expect(existsSync(outputTo), errors).toBe(true);
      return readFileSync(outputTo, 'utf8');
    },
    stop: async (): Promise<void> => {
      if (child.connected) {
        child.disconnect();
      }
      await stopped;
    },
  };
};

const setUpCruiser = (): ((root: string, targets: readonly string[]) => Promise<string>) => {
  let cruiser: ReturnType<typeof startCruiser>;
  beforeAll(async () => {
    cruiser = startCruiser();
    await cruiser.ready;
  });
  afterAll(() => cruiser.stop());
  return (root, targets) => cruiser.cruise(root, targets);
};

type Files = Readonly<Record<string, string>>;
type Links = Readonly<Record<string, string>>;

const ALLOWLIST_RULE_PATTERN = /-packages-allowlist(-unresolved|-test-only)?$/;

const newInstalledPackage = (directory: string, name: string): Files => ({
  [`${directory}/node_modules/${name}/package.json`]: JSON.stringify({ name, main: 'index.js' }),
  [`${directory}/node_modules/${name}/index.js`]: 'module.exports = {};\n',
});

const newProject = (files: Files, links: Links = {}): string => {
  const base = mkdtempSync(join(tmpdir(), 'keel-allowlist-'));
  onTestFinished(() => {
    rmSync(base, { recursive: true, force: true });
  });
  const root = join(base, 'project');
  for (const [path, content] of Object.entries({
    '.dependency-cruiser.cjs': newPresetReloadingConfig(),
    'package.json': '{"name":"fixture"}\n',
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(target, join(root, path));
  }
  return root;
};

const cruise = setUpCruiser();

const cruiseProject = async (files: Files, links: Links = {}): Promise<readonly string[]> => {
  const targets = ['apps', 'packages', 'e2e'].filter((target) =>
    Object.keys(files).some((path) => path.startsWith(`${target}/`)),
  );
  const output = await cruise(newProject(files, links), targets);
  return CruiseOutputSchema.parse(JSON.parse(output))
    .summary.violations.filter(({ rule }) => ALLOWLIST_RULE_PATTERN.test(rule.name))
    .map(({ from, rule }) => `${from} ${rule.name}`)
    .toSorted();
};

const SCOPES = [
  { scope: 'web', workspace: 'apps/web', file: 'apps/web/src/shared/sample.tsx' },
  { scope: 'web-test', workspace: 'apps/web', file: 'apps/web/src/shared/sample.test.tsx' },
  { scope: 'api', workspace: 'apps/api', file: 'apps/api/src/__qa/sample.ts' },
  { scope: 'api-test', workspace: 'apps/api', file: 'apps/api/src/domain/sample.spec.ts' },
  { scope: 'shared', workspace: 'packages/shared', file: 'packages/shared/src/sample.ts' },
  {
    scope: 'shared-test',
    workspace: 'packages/shared',
    file: 'packages/shared/src/sample.test.ts',
  },
  { scope: 'e2e', workspace: 'e2e', file: 'e2e/qa/sample.spec.ts' },
  { scope: 'config', workspace: 'apps/web', file: 'apps/web/sample.config.ts' },
] as const;

const ALL_PACKAGES = [...new Set(Object.values(EXPECTED_ALLOWLIST).flat()), 'lodash', '@x/evil'];

const hasTestList = (scope: Scope): boolean => `${scope}-test` in EXPECTED_ALLOWLIST;

const newImportSamples = (): readonly {
  readonly path: string;
  readonly name: string;
  readonly scope: Scope;
}[] =>
  SCOPES.flatMap(({ scope, file }) =>
    ALL_PACKAGES.map((name, index) => ({
      path: file.replace('sample', `sample-${String(index)}`),
      name,
      scope,
    })),
  );

describe('一覧にない外部パッケージの import を禁止するルール', () => {
  it.each([
    { label: 'インストール済み', suffix: '', installed: true },
    { label: '解決できない', suffix: '-unresolved', installed: false },
  ])('$label のパッケージは、区分ごとの一覧にあるものだけを通す', async ({ suffix, installed }) => {
    const samples = newImportSamples();
    const violations = await cruiseProject({
      ...Object.assign(
        {},
        ...(installed
          ? SCOPES.flatMap(({ workspace }) =>
              ALL_PACKAGES.map((name) => newInstalledPackage(workspace, name)),
            )
          : []),
      ),
      ...Object.fromEntries(samples.map(({ path, name }) => [path, `import '${name}';\n`])),
    });
    expect(violations).toEqual(
      samples
        .filter(({ name, scope }) => !EXPECTED_ALLOWLIST[scope].includes(name))
        .map(({ path, name, scope }) => {
          const rule = `${path} ${scope.replace('-test', '')}-packages-allowlist`;
          return TEST_ONLY.some((testOnly) => testOnly === name) && hasTestList(scope)
            ? `${rule}-test-only`
            : `${rule}${suffix}`;
        })
        .toSorted(),
    );
  });

  it('import の書き方と拡張子によらず報告する', async () => {
    const forms = {
      'named.ts': "import { x } from 'lodash';",
      'type.ts': "import type { X } from 'lodash';",
      'export.ts': "export { x } from 'lodash';",
      'export-type.ts': "export type { X } from 'lodash';",
      'dynamic.ts': "export const load = () => import('lodash');",
      'template.ts': 'export const load = () => import(`lodash`);',
      'require.ts': "const x = require('lodash');",
      'import-equals.ts': "import x = require('lodash');",
      'import-type.ts': "export type X = import('lodash').X;",
      'triple-slash.ts': '/// <reference types="lodash" />\nexport {};',
      'subpath.ts': "import 'lodash/fp/index.js';",
      'relative.ts': "import '../node_modules/lodash/index.js';",
      'vendored.ts': "import './node_modules/react/index.js';",
      'nested.ts': "import 'react/node_modules/lodash/index.js';",
      'escaped.ts': "import 'react/../lodash';",
      'subpath-import.ts': "import '#lodash';",
      ...Object.fromEntries(
        ['tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map((extension) => [
          `extension.${extension}`,
          "import 'lodash';",
        ]),
      ),
    };
    const violations = await cruiseProject({
      ...newInstalledPackage('apps/web', 'react'),
      ...newInstalledPackage('apps/web', 'lodash'),
      ...newInstalledPackage('apps/web/src', 'react'),
      'apps/web/node_modules/lodash/fp/index.js': 'module.exports = {};\n',
      'apps/web/node_modules/react/node_modules/lodash/index.js': 'module.exports = {};\n',
      'apps/web/package.json': JSON.stringify({
        name: '@fixture/web',
        imports: { '#lodash': 'lodash' },
        dependencies: { react: '1.0.0', lodash: '1.0.0' },
      }),
      ...Object.fromEntries(
        Object.entries(forms).map(([name, code]) => [`apps/web/src/${name}`, `${code}\n`]),
      ),
    });
    expect(violations).toEqual(
      Object.keys(forms)
        .map((name) => `apps/web/src/${name} web-packages-allowlist`)
        .toSorted(),
    );
  });

  it('解決できない import も、一覧の名前に似ているだけなら報告する', async () => {
    const names = [
      'react-evil',
      'zod.js',
      '@keel/runtime-evil',
      '@evil/react',
      '@evil/vitest',
      'vitest-evil',
      'https://esm.sh/react',
    ];
    const violations = await cruiseProject(
      Object.fromEntries(
        names.map((name, index) => [
          `apps/web/src/sample-${String(index)}.ts`,
          `import '${name}';\n`,
        ]),
      ),
    );
    expect(violations).toEqual(
      names.map(
        (_name, index) =>
          `apps/web/src/sample-${String(index)}.ts web-packages-allowlist-unresolved`,
      ),
    );
  });

  it('一覧にあるパッケージのサブパス・型・動的 import と、ルートへの巻き上げを通す', async () => {
    const violations = await cruiseProject({
      ...newInstalledPackage('apps/api', 'drizzle-orm'),
      ...newInstalledPackage('.', 'react-dom'),
      'apps/api/node_modules/drizzle-orm/pg-core/index.js': 'module.exports = {};\n',
      'node_modules/react-dom/client.js': 'module.exports = {};\n',
      'apps/api/src/schema.ts':
        "import type { SQL } from 'drizzle-orm';\nimport { pgTable } from 'drizzle-orm/pg-core';\nexport const load = () => import('drizzle-orm/pg-core');\nexport type Schema = SQL;\nexport const table = pgTable;\n",
      'apps/web/src/main.tsx':
        "import { createRoot } from 'react-dom/client';\nimport { jsx } from 'react/jsx-runtime';\nimport { HttpErrorSchema } from '@keel/runtime/http-error';\nexport const values = [createRoot, jsx, HttpErrorSchema];\n",
    });
    expect(violations).toEqual([]);
  });

  it('リポジトリの中のファイルと Node.js の組み込みモジュールは対象にしない', async () => {
    const violations = await cruiseProject({
      'settings.ts': 'export const settings = {};\n',
      'apps/api/src/value.ts': 'export const value = 1;\n',
      'apps/api/src/main.ts':
        "import { readFileSync } from 'node:fs';\nimport { join } from 'path';\nimport { settings } from '../../../settings.ts';\nimport { missing } from './missing.ts';\nimport { value } from './value.ts';\nexport const values = [readFileSync, join, settings, missing, value];\n",
      'scripts/tool.ts': "import 'lodash';\n",
    });
    expect(violations).toEqual([]);
  });

  it('テスト専用のパッケージは、本番コードから型だけでも import させない', async () => {
    const violations = await cruiseProject({
      ...newInstalledPackage('apps/web', 'vitest'),
      'apps/web/src/type.ts': "import type { Mock } from 'vitest';\nexport type X = Mock;\n",
      'apps/web/src/config.ts': "import 'vitest/config';\n",
      'apps/web/src/lookalike.test.ts': "import 'vitest-evil';\n",
      'apps/web/src/config.test.ts': "import 'vitest/config';\n",
      'apps/api/src/pglite.ts': "import type { PGlite } from '@electric-sql/pglite';\n",
    });
    expect(violations).toEqual([
      'apps/web/src/config.ts web-packages-allowlist-test-only',
      'apps/web/src/lookalike.test.ts web-packages-allowlist-unresolved',
      'apps/web/src/type.ts web-packages-allowlist-test-only',
    ]);
  });

  it('src の外のテストには、設定ファイルの一覧を使う', async () => {
    const violations = await cruiseProject({
      'apps/web/vite.test.ts': "import 'vite';\nimport 'vitest';\n",
      'packages/shared/tool.config.ts': "import 'react';\n",
    });
    expect(violations).toEqual([
      'apps/web/vite.test.ts config-packages-allowlist-unresolved',
      'packages/shared/tool.config.ts config-packages-allowlist-unresolved',
    ]);
  });

  describe('ワークスペースの中のパッケージ', () => {
    const importer = {
      'apps/web/src/sample.ts': "import '@any-name/models';\n",
      'apps/api/src/sample.test.ts': "import type { X } from '@any-name/models/sub';\n",
    };
    const newLinks = (target: string): Links => ({
      'apps/web/node_modules/@any-name/models': target,
      'apps/api/node_modules/@any-name/models': target,
    });

    it.each([
      { label: 'main で解決できる', manifest: { main: 'src/index.ts' } },
      { label: 'exports だけを持つ', manifest: { exports: { '.': './src/index.ts' } } },
    ])('名前によらず通す: $label', async ({ manifest }) => {
      expect(
        await cruiseProject(
          {
            ...importer,
            'packages/shared/package.json': JSON.stringify({
              name: '@any-name/models',
              ...manifest,
            }),
            'packages/shared/src/index.ts': 'export const model = 1;\n',
          },
          newLinks('../../../../packages/shared'),
        ),
      ).toEqual([]);
    });

    it.each([
      { label: 'リポジトリの外', target: '../../../../../outside', file: '../outside/index.js' },
      {
        label: 'apps と packages の外のディレクトリ',
        target: '../../../../vendor/models',
        file: 'vendor/models/index.js',
      },
      {
        label: 'packages の中に置いた node_modules',
        target: '../../../../packages/shared/node_modules/models',
        file: 'packages/shared/node_modules/models/index.js',
      },
      {
        label: 'リンク先がない',
        target: '../../../../packages/missing',
        file: 'packages/shared/src/index.ts',
      },
    ])('リンク先が次の場所なら報告する: $label', async ({ target, file }) => {
      const violations = await cruiseProject(
        { ...importer, [file]: 'module.exports = {};\n' },
        newLinks(target),
      );
      expect(violations).toHaveLength(2);
    });

    it('同じ名前の外部パッケージがほかのワークスペースにあれば報告する', async () => {
      const violations = await cruiseProject(
        {
          ...importer,
          ...newInstalledPackage('apps/api', '@any-name/models'),
          'packages/shared/src/index.ts': 'export const model = 1;\n',
        },
        { 'apps/web/node_modules/@any-name/models': '../../../../packages/shared' },
      );
      expect(violations).toHaveLength(2);
    });
  });

  it('直し方をメッセージで案内する', () => {
    const { stdout, status } = spawnSync(
      depcruiseBin,
      ['--config', '.dependency-cruiser.cjs', '--output-type', 'err-long', 'apps'],
      { cwd: newProject({ 'apps/web/src/a.ts': "import 'lodash';\n" }), encoding: 'utf8' },
    );
    expect(status).not.toBe(0);
    expect(stdout.replaceAll(/\s+/g, '')).toContain(
      'このパッケージは、keelの一覧にありません。アプリには足せません。必要な場合は、keelの一覧に足す提案をしてください（人の確認が要ります）。',
    );
  });
});
