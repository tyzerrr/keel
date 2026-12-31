import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';
import {
  ARCHIVE_IMPORT_ALLOWED_PATHS,
  ARCHIVE_IMPORT_FORBIDDEN_PATHS,
} from './runtime-archive-places.ts';

const ARCHIVE_MESSAGE_FRAGMENT = '削除済みの行を含めて読む口は';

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

  it('名前が前方一致するだけのモジュールと、既定の口には誤検知しない', async () => {
    const code =
      "import { createScopedReader } from '@keel/runtime';\nimport { x } from '@keel/runtime/archive-extras';\nexport const a = [createScopedReader, x];\n";
    expect(await listReportsByPath(ARCHIVE_IMPORT_FORBIDDEN_PATHS, code)).toEqual(
      ARCHIVE_IMPORT_FORBIDDEN_PATHS.map((filePath) => [filePath, []]),
    );
  });
});
