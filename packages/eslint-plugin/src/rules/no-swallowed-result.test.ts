import tsParser from '@typescript-eslint/parser';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { afterAll, describe, it } from 'vitest';
import { noSwallowedResultRule } from './no-swallowed-result.ts';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2023,
    sourceType: 'module',
  },
});

const filename = '/repo/packages/runtime/src/invoice.ts';

const tsxFilename = '/repo/apps/web/src/features/invoices/InvoicePage.tsx';

const jsxLanguageOptions = { parserOptions: { ecmaFeatures: { jsx: true } } };

const neverthrowImport = "import { ok, okAsync, err, errAsync } from 'neverthrow';\n";

ruleTester.run('no-swallowed-result', noSwallowedResultRule, {
  valid: [
    {
      name: 'match の両方のハンドラで値を扱うのは許可される',
      filename,
      code: 'export const label = (r: R) => r.match((v) => v.name, (e) => describeError(e));',
    },
    {
      name: 'match の onErr が意味のある処理を持つブロックなら許可される',
      filename,
      code: 'r.match(() => {}, (e) => { report(e); });',
    },
    {
      name: 'match の onErr が null を返すのは UI の描画分岐として許可される',
      filename,
      code: 'export const View = (r: R) => r.match((v) => v.label, () => null);',
    },
    {
      name: 'match の onErr が名前付きのフォールバック関数なら許可される',
      filename,
      code: 'export const port = (r: R) => r.match((v) => v, fallbackPort);',
    },
    {
      name: '1 引数の String.prototype.match は対象外',
      filename,
      code: 'export const digits = (s: string) => s.match(/\\d+/);',
    },
    {
      name: 'orElse がエラーを受け取って変換するのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((e) => (e.kind === 'NotFound' ? ok(DEFAULT) : err(e)));`,
    },
    {
      name: 'match の onErr がエラーを記録してから返すブロックなら許可される',
      filename,
      code: 'export const f = (r: R) => r.match((v) => v, (e) => { log(e); return e; });',
    },
    {
      name: 'match に異なる名前付きハンドラを渡すのは許可される',
      filename,
      code: 'export const f = (r: R) => r.match(handleOk, handleErr);',
    },
    {
      name: 'orElse がエラーを記録してから既定値を返すのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((e) => { log(e); return okAsync(''); });`,
    },
    {
      name: 'orElse がエラー引数を変換してから ok / okAsync に包むのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => [r.orElse((e) => ok(describeError(e))), r.orElse((e) => okAsync(describeError(e)))];`,
    },
    {
      name: 'orElse がエラー引数を別変数へ変換して ok で返すのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((e) => { const message = describeError(e); return ok(message); });`,
    },
    {
      name: 'orElse がエラー引数で分岐して条件式で ok / err を返すのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((e) => (e.kind === 'NotFound' ? ok(0) : err(e)));`,
    },
    {
      name: 'JSX のあるファイルで、pragma と同じ名前の引数を JSX の中で読む orElse は許可される',
      filename: tsxFilename,
      languageOptions: jsxLanguageOptions,
      code: `${neverthrowImport}export const View = () => load().orElse((React) => ok(<p>{React.message}</p>));`,
    },
    {
      name: 'pragma と同じ名前の引数を JSX の要素名として読む orElse は許可される',
      filename: tsxFilename,
      languageOptions: jsxLanguageOptions,
      code: `${neverthrowImport}export const View = () => load().orElse((React) => ok(<React.Fallback />));`,
    },
    {
      name: '0 引数でも ok 以外 (別の Result 生成関数) を返す orElse は許可される',
      filename,
      code: 'export const f = (r: R, error: unknown) => r.orElse(() => stringifyAsPrimitive(error));',
    },
    {
      name: '0 引数で err を返す orElse はエラーを握りつぶさないため許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(() => err(newUnavailableError()));`,
    },
    {
      name: 'neverthrow 以外のローカル ok 関数は対象外',
      filename,
      code: 'const ok = (v: unknown) => v; export const f = (r: R) => [r.orElse(() => ok(1)), r.orElse((e) => ok(e))];',
    },
    {
      name: 'neverthrow 以外のローカル ok 関数を orElse に直接渡すのは対象外',
      filename,
      code: 'const ok = (v: unknown) => v; export const f = (r: R) => r.orElse(ok);',
    },
    {
      name: 'orElse に名前付きの回復関数を直接渡すのは許可される',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(recoverNotFound);`,
    },
    {
      name: 'isOk() の三項で失敗時に業務上の既定値を返すのは許可される',
      filename,
      code: 'export const f = (r: R) => (r.isOk() ? r.value : DEFAULT_LABEL);',
    },
    {
      name: '別の Result の値とエラーを組み合わせる三項は対象外',
      filename,
      code: 'export const f = (r: R, s: R) => [r.isOk() ? s.value : s.error, r.isOk() ? r.value : s.error];',
    },
    {
      name: 'ネストした関数内の ok 返却は orElse コールバックの戻り値として扱わない',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(() => { const g = () => ok(1); return retry(g); });`,
    },
    {
      name: 'catch でエラーを記録・再変換するのは許可される',
      filename,
      code: 'export const f = (p: Promise<number>) => p.catch((e) => newUnavailableError(e));',
    },
    {
      name: 'catch で名前付きのフォールバック関数を渡すのは許可される',
      filename,
      code: 'export const f = (p: Promise<number>) => p.catch(fallbackToCachedValue);',
    },
    {
      name: 'catch が意味のある値を返すのは許可される',
      filename,
      code: 'export const f = (p: Promise<readonly number[]>) => p.catch(() => []);',
    },
    {
      name: 'unwrapOr という名前のプロパティを持つオブジェクトリテラル定義は対象外',
      filename,
      code: 'export const fake = { unwrapOr: () => 1 };',
    },
    {
      name: 'テストファイル (*.test.ts) は対象外',
      filename: '/repo/packages/runtime/src/invoice.test.ts',
      code: 'r.unwrapOr(0); r.match((v) => v, () => {}); p.catch(() => {});',
    },
    {
      name: 'テストファイル (*.spec.tsx) は対象外',
      filename: '/repo/apps/web/src/features/invoice/View.spec.tsx',
      code: `${neverthrowImport}r.orElse(() => ok(1));`,
    },
  ],
  invalid: [
    {
      name: 'unwrapOr の呼び出しは禁止',
      filename,
      code: 'export const port = (r: R) => r.unwrapOr(3000);',
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'ブラケット記法の unwrapOr は禁止',
      filename,
      code: "export const port = (r: R) => r['unwrapOr'](3000);",
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'テンプレートリテラルのブラケット記法の unwrapOr は禁止',
      filename,
      code: 'export const port = (r: R) => r[`unwrapOr`](3000);',
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'オプショナルチェーンの unwrapOr は禁止',
      filename,
      code: 'export const port = (r?: R) => r?.unwrapOr(3000);',
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'unwrapOr を変数へ取り出す別名化は禁止',
      filename,
      code: 'export const port = (r: R) => { const fallback = r.unwrapOr; return fallback.call(r, 3000); };',
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'unwrapOr の分割代入は禁止',
      filename,
      code: 'export const port = (r: R) => { const { unwrapOr } = r; const { unwrapOr: or } = r; return [unwrapOr, or]; };',
      errors: [{ messageId: 'noUnwrapOr' }, { messageId: 'noUnwrapOr' }],
    },
    {
      name: '文字列キーでの unwrapOr の分割代入は禁止',
      filename,
      code: "export const port = (r: R) => { const { 'unwrapOr': or } = r; return or; };",
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: '0 引数の orElse で ok を返す (式本体) のは禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(() => ok(0));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '0 引数の orElse で okAsync を返す (式本体) のは禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(() => okAsync(''));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '0 引数の orElse で ok を返す (ブロック本体) のは禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(() => { return ok(0); });`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '条件分岐の中で ok を返す 0 引数の orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R, flag: boolean) => r.orElse(() => { if (flag) { return ok(0); } return okAsync(1); });`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'エラー引数を _e として受け取るが使わない orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((_e) => ok(0));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'エラー引数を受け取るが参照しない orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse((e) => ok(0));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'エラー引数を受け取るが関数式で参照しない orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(function (e) { return okAsync(0); });`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '0 引数の orElse で条件式の両分岐が ok / okAsync なのも禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R, flag: boolean) => r.orElse(() => (flag ? ok(0) : okAsync(1)));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '0 引数の orElse で条件式の片方の分岐だけが ok なのも禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R, flag: boolean) => r.orElse(() => (flag ? ok(0) : err(newUnavailableError())));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'function 式の 0 引数 orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => r.orElse(function () { return okAsync(0); });`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '別名 import した ok / okAsync を返す 0 引数 orElse も禁止',
      filename,
      code: "import { ok as succeed, okAsync as succeedAsync } from 'neverthrow'; export const f = (r: R) => [r.orElse(() => succeed(0)), r.orElse(() => succeedAsync(0))];",
      errors: [{ messageId: 'noSilentOrElse' }, { messageId: 'noSilentOrElse' }],
    },
    {
      name: '名前空間 import の neverthrow.ok / neverthrow.okAsync を返す 0 引数 orElse も禁止',
      filename,
      code: "import * as neverthrow from 'neverthrow'; export const f = (r: R) => [r.orElse(() => neverthrow.ok(0)), r.orElse(() => neverthrow['okAsync'](0))];",
      errors: [{ messageId: 'noSilentOrElse' }, { messageId: 'noSilentOrElse' }],
    },
    {
      name: 'require した neverthrow の ok を返す 0 引数 orElse も禁止',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const { ok } = require('neverthrow'); const nt = require('neverthrow'); module.exports = (r) => [r.orElse(() => ok(0)), r.orElse(() => nt.okAsync(0))];",
      errors: [{ messageId: 'noSilentOrElse' }, { messageId: 'noSilentOrElse' }],
    },
    {
      name: 'ブラケット記法・オプショナルチェーンの orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r?: R) => [r?.orElse(() => ok(0)), r?.['orElse'](() => ok(0))];`,
      errors: [{ messageId: 'noSilentOrElse' }, { messageId: 'noSilentOrElse' }],
    },
    {
      name: 'orElse がエラー引数をそのまま ok / okAsync で包み直すのは禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => [r.orElse((e) => ok(e)), r.orElse((e) => okAsync(e)), r.orElse((fallbackText) => okAsync(fallbackText))];`,
      errors: [
        { messageId: 'noIdentityOrElse' },
        { messageId: 'noIdentityOrElse' },
        { messageId: 'noIdentityOrElse' },
      ],
    },
    {
      name: 'ブロック本体・function 式でエラー引数をそのまま ok / okAsync で返す orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => [r.orElse((e) => { return ok(e); }), r.orElse(function (e) { return okAsync(e); })];`,
      errors: [{ messageId: 'noIdentityOrElse' }, { messageId: 'noIdentityOrElse' }],
    },
    {
      name: '条件式や分岐でエラー引数をそのまま ok に包む orElse も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R, flag: boolean) => [r.orElse((e) => (flag ? ok(e) : err(e))), r.orElse((e) => { if (flag) { return okAsync(e); } return err(e); })];`,
      errors: [{ messageId: 'noIdentityOrElse' }, { messageId: 'noIdentityOrElse' }],
    },
    {
      name: '別名・名前空間・require の ok / okAsync にエラー引数をそのまま渡す orElse も禁止',
      filename: '/repo/packages/cli/scripts/build.cjs',
      code: "const { ok } = require('neverthrow'); const nt = require('neverthrow'); module.exports = (r) => [r.orElse((e) => ok(e)), r.orElse((e) => nt.okAsync(e))];",
      errors: [{ messageId: 'noIdentityOrElse' }, { messageId: 'noIdentityOrElse' }],
    },
    {
      name: 'ES import の別名・名前空間でエラー引数をそのまま okAsync に渡す orElse も禁止',
      filename,
      code: "import * as neverthrow from 'neverthrow'; import { ok as succeed } from 'neverthrow'; export const f = (r: R) => [r.orElse((e) => neverthrow.okAsync(e)), r.orElse((e) => succeed(e))];",
      errors: [{ messageId: 'noIdentityOrElse' }, { messageId: 'noIdentityOrElse' }],
    },
    {
      name: 'orElse に ok / okAsync を関数のまま渡す point-free 形も禁止',
      filename,
      code: `${neverthrowImport}export const f = (r: R) => [r.orElse(ok), r.orElse(okAsync), r?.['orElse'](ok)];`,
      errors: [
        { messageId: 'noIdentityOrElse' },
        { messageId: 'noIdentityOrElse' },
        { messageId: 'noIdentityOrElse' },
      ],
    },
    {
      name: '名前空間・別名 import の ok ファクトリを関数のまま orElse に渡すのも禁止',
      filename,
      code: "import * as nt from 'neverthrow'; import { okAsync as succeed } from 'neverthrow'; export const f = (r: R) => [r.orElse(nt.okAsync), r.orElse(succeed)];",
      errors: [{ messageId: 'noIdentityOrElse' }, { messageId: 'noIdentityOrElse' }],
    },
    {
      name: 'isOk() / isErr() の三項で値とエラーをそのまま畳み込むのは禁止',
      filename,
      code: 'export const f = (r: R) => [r.isOk() ? r.value : r.error, r.isErr() ? r.error : r.value];',
      errors: [{ messageId: 'noIdentityMatchErr' }, { messageId: 'noIdentityMatchErr' }],
    },
    {
      name: '否定・オプショナルチェーン・ブラケット記法の恒等三項も禁止',
      filename,
      code: "export const f = (r?: R) => [!r?.isOk() ? r?.error : r?.value, r['isErr']() ? r['error'] : r['value']];",
      errors: [{ messageId: 'noIdentityMatchErr' }, { messageId: 'noIdentityMatchErr' }],
    },
    {
      name: 'match の onErr がエラー引数をそのまま返す恒等関数なのは禁止',
      filename,
      code: 'export const f = (r: R) => [r.match((v) => v, (e) => e), r.match((v) => v, (e) => { return e; }), r.match((v) => v, function (e) { return e; })];',
      errors: [
        { messageId: 'noIdentityMatchErr' },
        { messageId: 'noIdentityMatchErr' },
        { messageId: 'noIdentityMatchErr' },
      ],
    },
    {
      name: 'match で onOk と onErr に同じ識別子を渡すのは禁止',
      filename,
      code: 'const id = <T>(x: T) => x; export const f = (r: R) => [r.match(id, id), r.match(identity, identity)];',
      errors: [{ messageId: 'noIdentityMatchErr' }, { messageId: 'noIdentityMatchErr' }],
    },
    {
      name: 'match の onErr が空ブロックなのは禁止',
      filename,
      code: 'r.match((v) => use(v), () => {}); r.match((v) => use(v), (e) => {});',
      errors: [{ messageId: 'noEmptyMatchErr' }, { messageId: 'noEmptyMatchErr' }],
    },
    {
      name: 'match の onErr が return; / return undefined; だけなのは禁止',
      filename,
      code: 'r.match((v) => use(v), () => { return; }); r.match((v) => use(v), () => { return undefined; });',
      errors: [{ messageId: 'noEmptyMatchErr' }, { messageId: 'noEmptyMatchErr' }],
    },
    {
      name: 'match の onErr が undefined / void 0 を返すだけなのは禁止',
      filename,
      code: 'r.match((v) => v, () => undefined); r.match((v) => v, (e) => undefined); r.match((v) => v, () => void 0);',
      errors: [
        { messageId: 'noEmptyMatchErr' },
        { messageId: 'noEmptyMatchErr' },
        { messageId: 'noEmptyMatchErr' },
      ],
    },
    {
      name: 'function 式・ブラケット記法・オプショナルチェーンの空 match も禁止',
      filename,
      code: "r['match']((v) => v, function () {}); r?.match((v) => v, () => {});",
      errors: [{ messageId: 'noEmptyMatchErr' }, { messageId: 'noEmptyMatchErr' }],
    },
    {
      name: 'catch で空ブロックを渡すのは禁止',
      filename,
      code: 'p.catch(() => {}); p.catch((e) => {}); p.catch(function () {});',
      errors: [
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
      ],
    },
    {
      name: 'catch で undefined / void 0 / null / {} を返すのは禁止',
      filename,
      code: 'p.catch(() => undefined); p.catch(() => void 0); p.catch(() => null); p.catch(() => ({}));',
      errors: [
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
      ],
    },
    {
      name: 'catch で return; / return undefined; / return null; / return {}; だけのブロックは禁止',
      filename,
      code: 'p.catch(() => { return; }); p.catch(() => { return undefined; }); p.catch(() => { return null; }); p.catch(() => { return {}; });',
      errors: [
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
        { messageId: 'noEmptyCatch' },
      ],
    },
    {
      name: 'ブラケット記法・オプショナルチェーンの空 catch も禁止',
      filename,
      code: "p['catch'](() => {}); p?.catch(() => undefined);",
      errors: [{ messageId: 'noEmptyCatch' }, { messageId: 'noEmptyCatch' }],
    },
    {
      name: '.js / .mjs ファイルでも禁止される',
      filename: '/repo/packages/cli/scripts/run.mjs',
      code: 'p.catch(() => {}); r.unwrapOr(0);',
      errors: [{ messageId: 'noEmptyCatch' }, { messageId: 'noUnwrapOr' }],
    },
    {
      name: 'テストに似た名前でも .test. / .spec. でないファイルは対象',
      filename: '/repo/packages/runtime/src/test-helpers.ts',
      code: 'r.unwrapOr(0);',
      errors: [{ messageId: 'noUnwrapOr' }],
    },
    {
      name: 'JSX のあるファイルで、読まない引数に pragma と同じ名前を付けた orElse も禁止',
      filename: tsxFilename,
      languageOptions: jsxLanguageOptions,
      code: `${neverthrowImport}export const View = () => load().orElse((React) => ok(<i />));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'フラグメントだけのファイルで、読まない引数に pragma と同じ名前を付けた orElse も禁止',
      filename: tsxFilename,
      languageOptions: jsxLanguageOptions,
      code: `${neverthrowImport}export const View = () => load().orElse((React) => ok(<></>));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: 'pragma を h に変えた設定で、読まない引数を h と名付けた orElse も禁止',
      filename: tsxFilename,
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true }, jsxPragma: 'h' } },
      code: `${neverthrowImport}export const View = () => load().orElse((h) => ok(<i />));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
    {
      name: '分割代入で受けた読まない引数に pragma と同じ名前を付けた orElse も禁止',
      filename: tsxFilename,
      languageOptions: jsxLanguageOptions,
      code: `${neverthrowImport}export const View = () => load().orElse(({ React }) => ok(<i />));`,
      errors: [{ messageId: 'noSilentOrElse' }],
    },
  ],
});
