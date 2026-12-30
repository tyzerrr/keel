import { Linter } from '@typescript-eslint/utils/ts-eslint';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noAmbientInputsRule } from './no-ambient-inputs.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/runtime/src/invoice.ts';

const ambientCode =
  'export const snapshot = () => [Date.now(), new Date(), Math.random(), crypto.randomUUID(), process.env.HOME, process.cwd()];';

const newOsErrors = (name: string) => [{ messageId: 'noAmbientInput', data: { name } }] as const;

ruleTester.run('no-ambient-inputs', noAmbientInputsRule, {
  valid: [
    ...newBypassSnippets({
      target: 'clock',
      use: (x) => `export const f = (clock: Clock) => ${x}.now();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
    }),
    ...newBypassSnippets({
      target: 'FakeDate',
      args: '',
      prelude: 'const FakeDate = () => 0;',
      use: (call) => `export const f = () => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
    }),
    {
      name: '時計・乱数・環境変数・cwd を引数で受け取るのは許可される',
      filename,
      code: 'export const issue = (deps: { readonly now: () => Date; readonly newId: () => string; readonly env: Env; readonly cwd: string }) => [deps.now(), deps.newId(), deps.env, deps.cwd];',
    },
    {
      name: '引数付きの new Date(...) は許可される',
      filename,
      code: "export const parse = (iso: string, ms: number) => [new Date('2026-01-01T00:00:00Z'), new Date(iso), new Date(ms), new Date(2026, 0, 1)];",
    },
    {
      name: '分岐で undefined になり得る変数も undefined 除外後の new Date(raw) は許可される',
      filename,
      code: "export const f = (row: { readonly paidAt: string }): Date | null => { const raw = row.paidAt !== '' ? row.paidAt : undefined; return raw === undefined ? null : new Date(raw); };",
    },
    {
      name: '既定値が undefined の引数も undefined 除外後の new Date(raw) は許可される',
      filename,
      code: 'export const g = (raw: string | undefined = undefined): Date | null => raw === undefined ? null : new Date(raw);',
    },
    {
      name: 'Date / Math の他の静的メソッドは許可される',
      filename,
      code: "export const f = (a: number) => [Date.parse('2026-01-01'), Date.UTC(2026, 0, 1), Math.max(0, a), Math.trunc(a)];",
    },
    {
      name: 'ローカルに定義した同名オブジェクトは対象外',
      filename,
      code: 'export const f = (process: { readonly env: Env; readonly cwd: () => string }, Math: { readonly random: () => number }) => [process.env, process.cwd(), Math.random()];',
    },
    {
      name: 'ローカル変数 crypto / Date の同名メソッドは対象外',
      filename,
      code: 'const crypto = { randomUUID: () => "fixed" }; const Date = { now: () => 0 }; export const f = () => [crypto.randomUUID(), Date.now()];',
    },
    {
      name: 'グローバル以外から分割代入・別名化した同名オブジェクトは対象外',
      filename,
      code: 'const { Date, Math: M } = fakes; const Clock = fakeClock; const g = { Date: FakeDate }; export const f = () => [Date.now(), new Date(), Date(), M.random(), Clock.now(), new Clock(), Clock(), g.Date.now()];',
    },
    {
      name: 'ローカル定義の同名オブジェクトを別名化しても対象外',
      filename,
      code: 'const Date = { now: () => 0 }; const crypto = { randomUUID: () => "fixed" }; const Clock = Date; const c = crypto; export const f = () => [Clock.now(), c.randomUUID()];',
    },
    {
      name: 'node:crypto の randomUUID 以外の import は許可される',
      filename,
      code: "import { createHash } from 'node:crypto'; import { argv } from 'node:process'; export const f = () => [createHash('sha256'), argv];",
    },
    {
      name: 'ホームディレクトリを引数で受け取るのは許可される',
      filename,
      code: 'export const readHome = (homeDir: string): string => homeDir;',
    },
    {
      name: 'node:os の constants の import は許可される',
      filename,
      code: "import { constants } from 'node:os'; import os from 'node:os'; export const sigterm = [constants.signals.SIGTERM, os.constants.signals.SIGTERM];",
    },
    {
      name: 'node:os のほかのメンバーは今回の対象外',
      filename,
      code: "import { EOL, arch, cpus, platform } from 'node:os'; export const f = () => [EOL, arch(), cpus(), platform()];",
    },
    {
      name: 'node:os から型だけを import する',
      filename,
      code: "import type { UserInfo, userInfo } from 'node:os'; export const f = (user: UserInfo) => user.username;",
    },
    {
      name: 'URL の hostname など、node:os 由来でない同名メンバーは対象外',
      filename,
      code: "import { homedir } from './home.ts'; export const readHost = (url: URL): string => url.hostname; export const f = (host: Host) => [homedir(), host.tmpdir(), host.userInfo()];",
    },
    {
      name: 'node:os 由来でないアンビエント宣言や globalThis.os は対象外',
      filename,
      code: 'declare const os: { readonly hostname: () => string; readonly tmpdir: () => string; readonly userInfo: () => { readonly username: string } }; const { userInfo } = os; export const f = () => [os.hostname(), os.tmpdir(), userInfo(), globalThis.os.homedir()];',
    },
    {
      name: '宣言のない os と、ローカルに定義した os は対象外',
      filename,
      code: "import { os as deviceOs } from './device.ts'; export const f = () => [os.homedir(), window.os.hostname(), deviceOs.hostname()]; export const g = (os: Device) => os.tmpdir();",
    },
    {
      name: '同名プロパティでも Date / Math / crypto / process 以外のオブジェクトは対象外',
      filename,
      code: 'export const f = (clock: Clock, rng: Rng, ctx: Ctx) => [clock.now(), rng.random(), ctx.env, ctx.cwd(), ids.randomUUID()];',
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: ambientCode,
    },
    {
      name: '.spec.mjs のテストファイルも対象外',
      filename: '/repo/packages/runtime/src/invoice.spec.mjs',
      code: ambientCode,
    },
    {
      name: '設定ファイル (*.config.*) は対象外',
      filename: '/repo/packages/e2e/playwright.config.ts',
      code: ambientCode,
    },
    {
      name: '.cjs の設定ファイルや dependency-cruiser 設定も対象外',
      filename: '/repo/.dependency-cruiser.cjs',
      code: ambientCode,
    },
    {
      name: 'ルート直下の eslint.config.js も対象外',
      filename: 'eslint.config.js',
      code: ambientCode,
    },
    {
      name: 'エントリポイント bin.ts は対象外',
      filename: '/repo/packages/cli/src/bin.ts',
      code: ambientCode,
    },
    {
      name: 'エントリポイント main.ts / main.mjs は対象外',
      filename: '/repo/apps/api/src/main.mjs',
      code: ambientCode,
    },
    {
      name: 'QA エントリポイント qa-main.ts は対象外',
      filename: '/repo/apps/api/src/qa-main.ts',
      code: ambientCode,
    },
    {
      name: 'ルート直下の bin.js も対象外',
      filename: 'bin.js',
      code: ambientCode,
    },
    {
      name: 'allow に指定したファイルは対象外',
      filename: '/repo/packages/cli/src/runner.ts',
      options: [{ allow: ['packages/cli/src/runner.ts'] }],
      code: ambientCode,
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'Date',
      use: (x) => `export const f = () => ${x}.now();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date.now' } }],
    }),
    ...newBypassCases({
      target: 'Date',
      args: '',
      use: (call) => `export const f = () => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container', 'invocation'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date()' } }],
    }),
    ...newBypassCases({
      target: 'Date',
      use: (x) => `export const f = () => new ${x}();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      except: ['cyclicCall'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'new Date()' } }],
    }),
    ...newBypassCases({
      target: 'globalThis.Date',
      use: (x) => `export const f = () => ${x}.now();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date.now' } }],
    }),
    ...newBypassCases({
      target: 'Date.now',
      use: (x) => `export const f = () => ${x}();`,
      filename,
      covers: ['member'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date.now' } }],
    }),
    ...newBypassCases({
      target: 'nodeCrypto',
      prelude: "import * as nodeCrypto from 'node:crypto';",
      use: (x) => `export const f = () => ${x}.randomUUID();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } }],
    }),
    ...newBypassCases({
      target: "require('node:process')",
      use: (x) => `export const f = () => ${x}.env;`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'process.env' } }],
    }),
    {
      name: 'const キーによる分割代入・間接 require・動的 import 経由の暗黙入力も禁止',
      filename,
      code: "const KEY = 'now'; const { [KEY]: now } = Date; export const f = async () => [now(), require.call(null, 'node:crypto').randomUUID(), (await import('node:process')).cwd()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
      ],
    },
    {
      name: 'Date.now() は禁止',
      filename,
      code: 'export const startedAt = () => Date.now();',
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date.now' } }],
    },
    {
      name: 'ブラケット記法・globalThis 経由・オプショナルチェーンの Date.now も禁止',
      filename,
      code: "export const f = () => [Date['now'](), globalThis.Date.now(), Date?.now()];",
      errors: [
        { messageId: 'noAmbientInput' },
        { messageId: 'noAmbientInput' },
        { messageId: 'noAmbientInput' },
      ],
    },
    {
      name: 'Date.now の分割代入・別名化も禁止',
      filename,
      code: 'const { now } = Date; const now2 = Date.now; export const f = () => [now(), now2()];',
      errors: [{ messageId: 'noAmbientInput' }, { messageId: 'noAmbientInput' }],
    },
    {
      name: '引数なしの new Date() / new Date(undefined) は禁止',
      filename,
      code: 'export const f = () => [new Date(), new Date(undefined), new Date(void 0), new globalThis.Date()];',
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
      ],
    },
    {
      name: 'new を付けない Date() も現在時刻の文字列を返すため禁止',
      filename,
      code: 'export const f = () => Date();',
      errors: [{ messageId: 'noAmbientInput', data: { name: 'Date()' } }],
    },
    {
      name: 'Math.random() とそのバイパスは禁止',
      filename,
      code: "const { random } = Math; const r = Math.random; export const f = () => [Math.random(), Math['random'](), globalThis.Math.random(), random(), r()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
      ],
    },
    {
      name: 'グローバル crypto.randomUUID() とそのバイパスは禁止',
      filename,
      code: "export const f = () => [crypto.randomUUID(), globalThis.crypto.randomUUID(), crypto['randomUUID']()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
      ],
    },
    {
      name: 'node:crypto / crypto から import した randomUUID は禁止',
      filename,
      code: "import { randomUUID } from 'node:crypto'; import { randomUUID as uuid } from 'crypto'; export const f = () => [randomUUID(), uuid()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
      ],
    },
    {
      name: 'node:crypto の名前空間・デフォルト import や require 経由の randomUUID も禁止',
      filename,
      code: "import * as nodeCrypto from 'node:crypto'; import cryptoDefault from 'crypto'; const required = require('node:crypto'); const { randomUUID } = require('crypto'); export const f = () => [nodeCrypto.randomUUID(), cryptoDefault.randomUUID(), required.randomUUID(), randomUUID()];",
      errors: [
        { messageId: 'noAmbientInput' },
        { messageId: 'noAmbientInput' },
        { messageId: 'noAmbientInput' },
        { messageId: 'noAmbientInput' },
      ],
    },
    {
      name: 'process.env とそのバイパスは禁止',
      filename,
      code: "const { env } = process; export const f = () => [process.env.HOME, process['env'], globalThis.process.env, env];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
      ],
    },
    {
      name: 'node:process / process から import した env は禁止',
      filename,
      code: "import { env } from 'node:process'; import { env as environment } from 'process'; import nodeProcess from 'node:process'; export const f = () => [env, environment, nodeProcess.env];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
      ],
    },
    {
      name: 'globalThis から分割代入した Date / Math / crypto / process も禁止',
      filename,
      code: 'const { Date, Math, crypto, process } = globalThis; export const f = () => [Date.now(), new Date(), Date(), Math.random(), crypto.randomUUID(), process.env, process.cwd()];',
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
      ],
    },
    {
      name: 'global / window / self から改名・デフォルト値付きで分割代入したものも禁止',
      filename,
      code: 'const { Date: GlobalDate } = global; const { Math: M = Math } = window; const { crypto: c } = self; export const f = () => [GlobalDate.now(), new GlobalDate(), M.random(), c.randomUUID()];',
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
      ],
    },
    {
      name: 'Date / Math / crypto / process を変数へ別名化したものも禁止',
      filename,
      code: 'const Clock = Date; const rng = Math; const c = crypto; const p = process; export const f = () => [Clock.now(), new Clock(), Clock(), rng.random(), c.randomUUID(), p.env, p.cwd()];',
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
        { messageId: 'noAmbientInput', data: { name: 'new Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'Date()' } },
        { messageId: 'noAmbientInput', data: { name: 'Math.random' } },
        { messageId: 'noAmbientInput', data: { name: 'crypto.randomUUID' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
      ],
    },
    {
      name: 'globalThis の別名や多段の別名を経由したものも禁止',
      filename,
      code: 'const g = globalThis; const { Date: D } = g; const Clock = D; const Later = Clock; export const f = () => [g.Date.now(), g.process.env, Later.now()];',
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
        { messageId: 'noAmbientInput', data: { name: 'process.env' } },
        { messageId: 'noAmbientInput', data: { name: 'Date.now' } },
      ],
    },
    {
      name: 'process.cwd() とそのバイパスは禁止',
      filename,
      code: "const { cwd } = process; export const f = () => [process.cwd(), process['cwd'](), globalThis.process.cwd(), cwd()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
      ],
    },
    {
      name: 'node:process から import した cwd は禁止',
      filename,
      code: "import { cwd } from 'node:process'; import * as proc from 'process'; export const f = () => [cwd(), proc.cwd()];",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
        { messageId: 'noAmbientInput', data: { name: 'process.cwd' } },
      ],
    },
    ...['homedir', 'userInfo', 'hostname', 'tmpdir'].flatMap((member) =>
      ['node:os', 'os'].flatMap((source) => [
        {
          name: `${source} から名前つき import した ${member} は禁止`,
          filename,
          code: `import { ${member} } from '${source}'; export const read = () => ${member}();`,
          errors: newOsErrors(`os.${member}`),
        },
        {
          name: `${source} のデフォルト import 経由の ${member} は禁止`,
          filename,
          code: `import os from '${source}'; export const read = () => os.${member}();`,
          errors: newOsErrors(`os.${member}`),
        },
      ]),
    ),
    ...newBypassCases({
      target: 'nodeOs.homedir',
      prelude: "import * as nodeOs from 'node:os';",
      args: '',
      use: (call) => `export const read = () => ${call};`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'member', 'container', 'invocation'],
      except: ['nullishSelf'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'os.homedir' } }],
    }),
    ...newBypassCases({
      target: 'nodeOs',
      prelude: "import nodeOs from 'node:os';",
      use: (x) => `export const read = () => ${x}.tmpdir();`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'os.tmpdir' } }],
    }),
    ...newBypassCases({
      target: "require('os')",
      use: (x) => `export const read = () => ${x}.userInfo().username;`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      errors: [{ messageId: 'noAmbientInput', data: { name: 'os.userInfo' } }],
    }),
    {
      name: 'node:os の別名 import・動的 import・呼ばずに渡す参照も禁止',
      filename,
      code: "import { homedir as readHome } from 'node:os'; import * as os from 'node:os'; export const read = readHome; export const deps = { host: os.hostname }; export const load = async () => (await import('node:os')).tmpdir();",
      errors: [
        { messageId: 'noAmbientInput', data: { name: 'os.homedir' } },
        { messageId: 'noAmbientInput', data: { name: 'os.hostname' } },
        { messageId: 'noAmbientInput', data: { name: 'os.tmpdir' } },
      ],
    },
    {
      name: '設定ファイルに似た名前でも *.config.* でなければ対象',
      filename: '/repo/packages/runtime/src/config.ts',
      code: 'export const port = () => process.env.PORT;',
      errors: [{ messageId: 'noAmbientInput' }],
    },
    {
      name: 'エントリポイントに似た名前 (binary.ts / domain.ts) は対象',
      filename: '/repo/packages/cli/src/binary.ts',
      code: 'export const f = () => process.cwd(); export const g = () => Date.now();',
      errors: [{ messageId: 'noAmbientInput' }, { messageId: 'noAmbientInput' }],
    },
    {
      name: 'allow に含まれないファイルは allow 指定があっても対象',
      filename: '/repo/packages/cli/src/lint.ts',
      options: [{ allow: ['packages/cli/src/runner.ts'] }],
      code: 'export const f = () => process.cwd();',
      errors: [{ messageId: 'noAmbientInput' }],
    },
    {
      name: '.mjs / .cjs のアプリケーションコードも対象',
      filename: '/repo/packages/config/presets/helpers.cjs',
      code: 'module.exports = () => [process.env.CI, Math.random()];',
      errors: [{ messageId: 'noAmbientInput' }, { messageId: 'noAmbientInput' }],
    },
    {
      name: 'qa-main 以外の *-qa-main.ts や qa-main-helper.ts は免除されない',
      filename: '/repo/apps/api/src/qa-main-helper.ts',
      code: 'export const f = () => process.env.PORT;',
      errors: [{ messageId: 'noAmbientInput', data: { name: 'process.env' } }],
    },
  ],
});

const linter = new Linter({ configType: 'flat', cwd: '/repo' });

const lintWithAllow = (allow: readonly string[]) =>
  linter.verify(
    'export const value = 1;',
    {
      files: ['**/*.ts'],
      plugins: { keel: { rules: { 'no-ambient-inputs': noAmbientInputsRule } } },
      rules: { 'keel/no-ambient-inputs': ['error', { allow }] },
    },
    '/repo/packages/cli/src/index.ts',
  );

describe('no-ambient-inputs のメッセージ', () => {
  it('ホームディレクトリを引数で渡す直し方を示す', () => {
    expect(noAmbientInputsRule.meta.messages.noAmbientInput).toContain(
      'ホームディレクトリ (homeDir) は関数の引数として',
    );
  });
});

describe('no-ambient-inputs の allow オプション', () => {
  it.each([
    ['*'],
    ['/'],
    ['**/*.ts'],
    ['src'],
    ['src/'],
    ['index.ts'],
    ['../src/index.ts'],
    ['/repo/packages/cli/src/index.ts'],
    ['packages/cli/'],
    ['packages/*/src/index.ts'],
  ])('広すぎる・不正なパターン %s はスキーマ検証で拒否される', (pattern) => {
    expect(() => lintWithAllow([pattern])).toThrow(/no-ambient-inputs/);
  });

  it('リポジトリ相対のファイルパスは設定できる', () => {
    expect(lintWithAllow(['packages/cli/src/runner.ts', 'packages/e2e/src/keel-test.ts'])).toEqual(
      [],
    );
  });
});
