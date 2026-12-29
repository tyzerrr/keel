import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import { newKeelEslintConfig } from '../presets/eslint.config.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const appEslint = new ESLint({
  cwd: '/repo',
  overrideConfigFile: true,
  overrideConfig: newKeelEslintConfig(),
});

const keelEslint = new ESLint({
  cwd: repositoryRoot,
  overrideConfigFile: resolve(repositoryRoot, 'eslint.config.js'),
});

const lintApp = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await appEslint.lintText(code, { filePath: `/repo/${filePath}` });
  return results.flatMap(({ messages }) => messages);
};

const lintKeel = async (code: string, filePath: string): Promise<readonly Linter.LintMessage[]> => {
  const results = await keelEslint.lintText(code, {
    filePath: resolve(repositoryRoot, filePath),
  });
  return results.flatMap(({ messages }) => messages);
};

const matchingMessages = (
  messages: readonly Linter.LintMessage[],
  ruleId: string,
  substring: string,
): readonly Linter.LintMessage[] =>
  messages.filter((message) => message.ruleId === ruleId && message.message.includes(substring));

describe('項目 1: アプリの本番コードで Hono アプリを直接作らせない', () => {
  const IMPORT_RULE = 'no-restricted-imports';
  const RAW_HONO_MESSAGE_FRAGMENT =
    'Hono のアプリを直接作らないでください。createKeelApp() が入れる認証・パスの検査・冪等性の準備を通らなくなります。';

  it.each([
    ['hono からの直接 import', "import { Hono } from 'hono';\nexport const a = new Hono();\n"],
    ['hono からの別名 import', "import { Hono as H } from 'hono';\nexport const a = new H();\n"],
    [
      'hono の名前空間 import',
      "import * as hono from 'hono';\nexport const a = new hono.Hono();\n",
    ],
    ['hono の再 export', "export { Hono } from 'hono';\n"],
    [
      'hono/quick からの import',
      "import { Hono } from 'hono/quick';\nexport const a = new Hono();\n",
    ],
    [
      'hono/quick からの別名 import',
      "import { Hono as H } from 'hono/quick';\nexport const a = new H();\n",
    ],
    [
      'hono/tiny からの import',
      "import { Hono } from 'hono/tiny';\nexport const a = new Hono();\n",
    ],
    [
      'hono/tiny の名前空間 import',
      "import * as tiny from 'hono/tiny';\nexport const a = new tiny.Hono();\n",
    ],
    [
      'hono/hono-base からの HonoBase import',
      "import { HonoBase } from 'hono/hono-base';\nexport const a = new HonoBase();\n",
    ],
    [
      'hono/factory からの createFactory import',
      "import { createFactory } from 'hono/factory';\nexport const a = createFactory().createApp();\n",
    ],
    [
      'hono/factory からの Factory import',
      "import { Factory } from 'hono/factory';\nexport const a = new Factory().createApp();\n",
    ],
    [
      'hono/factory からの Factory 別名 import',
      "import { Factory as F } from 'hono/factory';\nexport const a = new F().createApp();\n",
    ],
    [
      '@hono/zod-openapi からの OpenAPIHono import',
      "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = new OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi からの OpenAPIHono 別名 import',
      "import { OpenAPIHono as OA } from '@hono/zod-openapi';\nexport const a = new OA();\n",
    ],
    [
      '@hono/zod-openapi の名前空間 import',
      "import * as oa from '@hono/zod-openapi';\nexport const a = new oa.OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi の default import',
      "import oa from '@hono/zod-openapi';\nexport const a = oa;\n",
    ],
    ['@hono/zod-openapi の再 export', "export { OpenAPIHono } from '@hono/zod-openapi';\n"],
  ])(
    'packages/shared/src と apps/worker/src の本番コードで %s を禁止する',
    async (_label, code) => {
      for (const filePath of ['packages/shared/src/raw-app.ts', 'apps/worker/src/raw-app.ts']) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          IMPORT_RULE,
          RAW_HONO_MESSAGE_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['hono からの別名 import', "import { Hono as H } from 'hono';\nexport const a = new H();\n"],
    [
      'hono の名前空間 import',
      "import * as hono from 'hono';\nexport const a = new hono.Hono();\n",
    ],
    ['hono の再 export', "export { Hono } from 'hono';\n"],
    [
      'hono/quick からの import',
      "import { Hono } from 'hono/quick';\nexport const a = new Hono();\n",
    ],
    [
      'hono/tiny からの import',
      "import { Hono } from 'hono/tiny';\nexport const a = new Hono();\n",
    ],
    [
      'hono/hono-base からの import',
      "import { HonoBase } from 'hono/hono-base';\nexport const a = new HonoBase();\n",
    ],
    [
      'hono/factory からの import',
      "import { createFactory } from 'hono/factory';\nexport const a = createFactory().createApp();\n",
    ],
    [
      '@hono/zod-openapi からの別名 import',
      "import { OpenAPIHono as OA } from '@hono/zod-openapi';\nexport const a = new OA();\n",
    ],
    [
      '@hono/zod-openapi の名前空間 import',
      "import * as oa from '@hono/zod-openapi';\nexport const a = new oa.OpenAPIHono();\n",
    ],
    [
      '@hono/zod-openapi の default import',
      "import oa from '@hono/zod-openapi';\nexport const a = oa;\n",
    ],
    ['@hono/zod-openapi の再 export', "export { OpenAPIHono } from '@hono/zod-openapi';\n"],
  ])('apps/api/src の本番コードで %s を禁止する', async (_label, code) => {
    for (const filePath of [
      'apps/api/src/app.ts',
      'apps/api/src/qa-main.ts',
      'apps/api/src/__qa/qa-app.ts',
    ]) {
      const hits = (await lintApp(code, filePath)).filter(({ ruleId }) => ruleId === IMPORT_RULE);
      expect({ filePath, hit: hits.length >= 1 }).toEqual({ filePath, hit: true });
    }
  });

  it.each([
    ['new HonoBase()', 'export const a = new HonoBase();\n'],
    ['new mod.HonoBase()', 'export const a = new mod.HonoBase();\n'],
    ['new mod["HonoBase"]()', "export const a = new mod['HonoBase']();\n"],
  ])(
    'apps/api/src・apps/worker/src・packages/shared/src の本番コードで %s を禁止する',
    async (_label, code) => {
      for (const filePath of [
        'apps/api/src/app.ts',
        'apps/worker/src/app.ts',
        'packages/shared/src/app.ts',
      ]) {
        const hits = matchingMessages(
          await lintApp(code, filePath),
          'no-restricted-syntax',
          RAW_HONO_MESSAGE_FRAGMENT,
        );
        expect({ filePath, count: hits.length }).toEqual({ filePath, count: 1 });
      }
    },
  );

  it.each([
    ['new Hono()', 'export const a = new Hono();\n'],
    ['new OpenAPIHono()', 'export const a = new OpenAPIHono();\n'],
  ])('packages/shared/src の本番コードでも %s を禁止する', async (_label, code) => {
    const hits = matchingMessages(
      await lintApp(code, 'packages/shared/src/app.ts'),
      'no-restricted-syntax',
      RAW_HONO_MESSAGE_FRAGMENT,
    );
    expect(hits).toHaveLength(1);
  });

  it.each([
    ['packages/shared/src/types.ts', "import type { Hono } from 'hono';\nexport type A = Hono;\n"],
    [
      'packages/shared/src/types.ts',
      "import type { OpenAPIHono } from '@hono/zod-openapi';\nexport type A = OpenAPIHono;\n",
    ],
    [
      'apps/worker/src/types.ts',
      "import { type Hono } from 'hono/quick';\nexport type A = Hono;\n",
    ],
    [
      'apps/api/src/adapter/presentation/routes/clients.ts',
      "import { createRoute, z } from '@hono/zod-openapi';\nexport const r = [createRoute, z];\n",
    ],
    [
      'apps/api/src/app.ts',
      "import { createKeelApp } from '@keel/runtime/http';\nexport const a = createKeelApp;\n",
    ],
    [
      'packages/shared/src/raw-app.test.ts',
      "import { Hono } from 'hono';\nexport const a = new Hono();\n",
    ],
  ])('%s で正当な書き方・型専用 import・対象外テストは許可する: %s', async (filePath, code) => {
    const messages = await lintApp(code, filePath);
    expect(messages.filter((m) => m.message.includes(RAW_HONO_MESSAGE_FRAGMENT))).toEqual([]);
  });

  it('keel 本体の runtime 実装はアプリ専用ルールの対象外である', async () => {
    const code =
      "import { OpenAPIHono } from '@hono/zod-openapi';\nexport const a = new OpenAPIHono();\n";
    const messages = await lintKeel(code, 'packages/runtime/src/sample.ts');
    expect(messages.filter((m) => m.message.includes(RAW_HONO_MESSAGE_FRAGMENT))).toEqual([]);
  });
});
