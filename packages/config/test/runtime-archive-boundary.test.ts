import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractDepcruiseConfig from 'dependency-cruiser/config-utl/extract-depcruise-config';
import { ESLint } from 'eslint';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  ARCHIVE_IMPORT_ALLOWED_PATHS,
  ARCHIVE_IMPORT_FORBIDDEN_PATHS,
} from './runtime-archive-places.ts';

const ARCHIVE_MESSAGE_FRAGMENT = '削除済みの行を含めて読む口は';

const ARCHIVE_IMPORT_RULE = 'no-runtime-archive-outside-archive-repositories';
const ARCHIVE_BORROW_RULE = 'api-archive-repositories-only-from-di';
const ARCHIVE_REPOSITORY =
  'apps/api/src/adapter/infrastructure/db/repositories/client-archive-repository.ts';

const depcruisePresetPath = fileURLToPath(
  new URL('../presets/dependency-cruiser.cjs', import.meta.url),
);

const CruiseOutputSchema = z.object({
  summary: z.object({
    violations: z.array(z.object({ from: z.string(), rule: z.object({ name: z.string() }) })),
  }),
});

const INSTALLED_RUNTIME: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: 'fixture',
    dependencies: { '@keel/runtime': '0.1.0' },
  }),
  'node_modules/@keel/runtime/package.json': JSON.stringify({
    name: '@keel/runtime',
    type: 'module',
    exports: { './archive': './dist/archive.js' },
  }),
  'node_modules/@keel/runtime/dist/archive.js':
    'export const createScopedArchiveReader = () => {};\n',
};

const listViolatingPaths = async (
  files: Readonly<Record<string, string>>,
  ruleName: string,
): Promise<readonly string[]> => {
  const root = mkdtempSync(join(tmpdir(), 'keel-archive-boundary-'));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  const targets = ['apps', 'packages', 'e2e'].filter((directory) =>
    Object.keys(files).some((relPath) => relPath.startsWith(`${directory}/`)),
  );
  const config = await extractDepcruiseConfig(depcruisePresetPath);
  const { output } = await cruise(targets, {
    ...config.options,
    baseDir: root,
    ruleSet: { forbidden: config.forbidden },
    validate: true,
  });
  const { violations } = CruiseOutputSchema.parse(output).summary;
  return [
    ...new Set(violations.flatMap(({ from, rule }) => (rule.name === ruleName ? [from] : []))),
  ].toSorted();
};

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const listReports = async (filePath: string, code: string): Promise<readonly (string | null)[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) =>
    messages.flatMap(({ message, ruleId }) =>
      message.includes(ARCHIVE_MESSAGE_FRAGMENT) ? [ruleId] : [],
    ),
  );
};

const listReportsByPath = (
  paths: readonly string[],
  code: string,
): Promise<readonly (readonly [string, readonly (string | null)[]])[]> =>
  Promise.all(
    paths.map(
      async (filePath): Promise<readonly [string, readonly (string | null)[]]> => [
        filePath,
        await listReports(filePath, code),
      ],
    ),
  );

const IMPORT_FORMS: readonly (readonly [string, string])[] = [
  [
    '値 import',
    "import { createScopedArchiveReader } from '@keel/runtime/archive';\nexport const a = createScopedArchiveReader;\n",
  ],
  [
    '型専用 import',
    "import type { ScopedArchiveRow } from '@keel/runtime/archive';\nexport type A = ScopedArchiveRow<never>;\n",
  ],
  [
    'インライン型 import',
    "import { type ScopedArchiveRow } from '@keel/runtime/archive';\nexport type A = ScopedArchiveRow<never>;\n",
  ],
  [
    '名前空間 import',
    "import * as archive from '@keel/runtime/archive';\nexport const a = archive;\n",
  ],
  ['名前つき再 export', "export { createScopedArchiveReader } from '@keel/runtime/archive';\n"],
  ['型専用再 export', "export type { ScopedArchiveRow } from '@keel/runtime/archive';\n"],
  ['すべて再 export', "export * from '@keel/runtime/archive';\n"],
  [
    'import = require(…)',
    "import archive = require('@keel/runtime/archive');\nexport const a = archive;\n",
  ],
];

const INLINE_IMPORT_TYPE =
  "export type A = import('@keel/runtime/archive').ScopedArchiveRow<never>;\n";

const ALL_FORMS: typeof IMPORT_FORMS = [...IMPORT_FORMS, ["import('…') の型", INLINE_IMPORT_TYPE]];

describe('@keel/runtime/archive の import 境界（no-runtime-archive-import）', () => {
  it.each(IMPORT_FORMS)('許可した置き場所以外では %s を禁止する', async (_label, code) => {
    expect(await listReportsByPath(ARCHIVE_IMPORT_FORBIDDEN_PATHS, code)).toEqual(
      ARCHIVE_IMPORT_FORBIDDEN_PATHS.map((filePath) => [filePath, ['no-restricted-imports']]),
    );
  });

  it("許可した置き場所以外では import('…') の型も禁止する", async () => {
    expect(await listReportsByPath(ARCHIVE_IMPORT_FORBIDDEN_PATHS, INLINE_IMPORT_TYPE)).toEqual(
      ARCHIVE_IMPORT_FORBIDDEN_PATHS.map((filePath) => [filePath, ['no-restricted-syntax']]),
    );
  });

  it.each(ALL_FORMS)('アーカイブ用リポジトリとテストでは %s を許可する', async (_label, code) => {
    expect(await listReportsByPath(ARCHIVE_IMPORT_ALLOWED_PATHS, code)).toEqual(
      ARCHIVE_IMPORT_ALLOWED_PATHS.map((filePath) => [filePath, []]),
    );
  });

  it('値の動的 import は、本番コードのどこでも既存の動的 import 禁止が止める', async () => {
    const code = "export const load = () => import('@keel/runtime/archive');\n";
    const targets = [
      ...ARCHIVE_IMPORT_FORBIDDEN_PATHS,
      ...ARCHIVE_IMPORT_ALLOWED_PATHS.filter((filePath) => !/\.(test|spec)\.ts$/.test(filePath)),
    ];
    const reports = await Promise.all(
      targets.map(async (filePath) => {
        const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
        const isReported = results.some(({ messages }) =>
          messages.some(({ ruleId }) => ruleId === 'no-restricted-syntax'),
        );
        return [filePath, isReported];
      }),
    );
    expect(reports).toEqual(targets.map((filePath) => [filePath, true]));
  });

  it('案内文は、有効な行だけを読む口と、削除済みを含めて読む口の両方を名前で示す', async () => {
    const results = await appEslint.lintText(
      "import type { ScopedArchiveRow } from '@keel/runtime/archive';\nexport type A = ScopedArchiveRow<never>;\n",
      { filePath: `/repo/${ARCHIVE_REPOSITORY.replace('client-archive-', 'client-')}` },
    );
    const guidance = results
      .flatMap(({ messages }) => messages.map(({ message }) => message))
      .find((message) => message.includes(ARCHIVE_MESSAGE_FRAGMENT));

    expect(guidance).toContain('@keel/runtime の createScopedReader');
    expect(guidance).toContain('@keel/runtime/archive の createScopedArchiveReader');
  });

  it('名前が前方一致するだけのモジュールと、既定の口には誤検知しない', async () => {
    const code =
      "import { createScopedReader } from '@keel/runtime';\nimport { x } from '@keel/runtime/archive-extras';\nexport const a = [createScopedReader, x];\n";
    expect(await listReportsByPath(ARCHIVE_IMPORT_FORBIDDEN_PATHS, code)).toEqual(
      ARCHIVE_IMPORT_FORBIDDEN_PATHS.map((filePath) => [filePath, []]),
    );
  });
});

describe('@keel/runtime/archive の import 境界（dependency-cruiser）', () => {
  const EVERY_PATH = [...ARCHIVE_IMPORT_FORBIDDEN_PATHS, ...ARCHIVE_IMPORT_ALLOWED_PATHS];

  it.each(
    ALL_FORMS.flatMap(([form, code]) => [
      [`${form}・パッケージを解決できる場合`, code, INSTALLED_RUNTIME] as const,
      [`${form}・パッケージを解決できない場合`, code, {}] as const,
    ]),
  )('ESLint と同じ置き場所の表どおりに禁止・許可する（%s）', async (_label, code, installed) => {
    const files = Object.fromEntries(EVERY_PATH.map((filePath) => [filePath, code]));

    expect(await listViolatingPaths({ ...installed, ...files }, ARCHIVE_IMPORT_RULE)).toEqual(
      ARCHIVE_IMPORT_FORBIDDEN_PATHS.toSorted(),
    );
  });

  it('アーカイブ用リポジトリを import できるのは adapter/di とテストだけである', async () => {
    const borrowers = {
      'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
        './client-archive-repository.ts',
      'apps/api/src/adapter/infrastructure/db/repositories/invoice-archive-repository.ts':
        './client-archive-repository.ts',
      'apps/api/src/usecase/interactors/list-clients.ts':
        '../../adapter/infrastructure/db/repositories/client-archive-repository.ts',
      'apps/api/src/adapter/presentation/routes/clients.ts':
        '../../infrastructure/db/repositories/client-archive-repository.ts',
      'apps/api/src/__qa/seed.ts':
        '../adapter/infrastructure/db/repositories/client-archive-repository.ts',
    };
    const users = {
      'apps/api/src/adapter/di/container.ts':
        '../infrastructure/db/repositories/client-archive-repository.ts',
      'apps/api/src/adapter/infrastructure/db/repositories/client-archive-repository.test.ts':
        './client-archive-repository.ts',
    };
    const importers = Object.entries({ ...borrowers, ...users }).map(([filePath, target]) => [
      filePath,
      filePath.endsWith('list-clients.ts')
        ? `import type { ClientArchiveRepository } from '${target}';\nexport type Used = ClientArchiveRepository;\n`
        : `import { clientArchiveRepository } from '${target}';\nexport const used = clientArchiveRepository;\n`,
    ]);

    expect(
      await listViolatingPaths(
        {
          [ARCHIVE_REPOSITORY]:
            'export const clientArchiveRepository = {};\nexport type ClientArchiveRepository = typeof clientArchiveRepository;\n',
          ...Object.fromEntries(importers),
        },
        ARCHIVE_BORROW_RULE,
      ),
    ).toEqual(Object.keys(borrowers).toSorted());
  });

  it('アーカイブ用ではないリポジトリの import には誤検知しない', async () => {
    expect(
      await listViolatingPaths(
        {
          'apps/api/src/adapter/infrastructure/db/repositories/client-repository.ts':
            'export const clientRepository = {};\n',
          'apps/api/src/adapter/infrastructure/db/repositories/invoice-repository.ts':
            "import { clientRepository } from './client-repository.ts';\nexport const used = clientRepository;\n",
        },
        ARCHIVE_BORROW_RULE,
      ),
    ).toEqual([]);
  });
});
