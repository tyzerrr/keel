import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { describe, expect, it } from 'vitest';
import {
  findEnclosingTestCall,
  isE2eSpecFile,
  isNamedOrigin,
  isPlaywrightTestCallee,
  isQaSpecFile,
  listMethodReceiverOrigins,
  listStaticStrings,
} from './e2e-spec.ts';
import { traceOrigins } from './origin.ts';
import { inspectCode } from './testing/inspect-code.ts';

const findCallAt = (
  code: string,
  marker: string,
): {
  readonly sourceCode: ReturnType<typeof inspectCode>;
  readonly call: TSESTree.CallExpression;
} => {
  const sourceCode = inspectCode(code);
  const index = code.lastIndexOf(marker);
  const startNode = sourceCode.getNodeByRangeIndex(index);
  const climbToCall = (node: TSESTree.Node | null): TSESTree.CallExpression | null => {
    if (node === null) {
      return null;
    }
    return node.type === AST_NODE_TYPES.CallExpression ? node : climbToCall(node.parent ?? null);
  };
  const call = climbToCall(startNode);
  if (call === null) {
    throw new Error(`前提条件: ${marker} の呼び出しがあるはず`);
  }
  return { sourceCode, call };
};

const SOURCE_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'] as const;

describe('isE2eSpecFile', () => {
  it.each(SOURCE_EXTENSIONS)('e2e 配下の .spec.%s を対象とする', (extension) => {
    expect(isE2eSpecFile(`/repo/e2e/smoke.spec.${extension}`)).toBe(true);
    expect(isE2eSpecFile(`/repo/e2e/qa/clients.list.qa.spec.${extension}`)).toBe(true);
    expect(isE2eSpecFile(`C:\\repo\\e2e\\qa\\clients.list.qa.spec.${extension}`)).toBe(true);
  });

  it.each([
    ['/repo/e2e/fixtures.ts'],
    ['/repo/e2e/helpers/util.ts'],
    ['/repo/packages/e2e/src/keel-test.spec.ts'],
    ['/repo/packages/e2e/qa/clients.list.qa.spec.ts'],
    ['/repo/apps/web/src/a.spec.ts'],
  ])('%s は対象外である', (filename) => {
    expect(isE2eSpecFile(filename)).toBe(false);
  });
});

describe('isQaSpecFile', () => {
  it.each(SOURCE_EXTENSIONS)('e2e/qa 配下の .qa.spec.%s を対象とする', (extension) => {
    expect(isQaSpecFile(`/repo/e2e/qa/clients.list.qa.spec.${extension}`)).toBe(true);
    expect(isQaSpecFile(`/repo/e2e/qa/nested/clients.list.qa.spec.${extension}`)).toBe(true);
    expect(isQaSpecFile(`C:\\repo\\e2e\\qa\\clients.list.qa.spec.${extension}`)).toBe(true);
  });

  it.each([
    ['/repo/e2e/smoke.spec.ts'],
    ['/repo/e2e/clients.list.qa.spec.ts'],
    ['/repo/e2e/qa/clients.list.spec.ts'],
    ['/repo/e2e/qa/helpers.ts'],
    ['/repo/packages/e2e/qa/clients.list.qa.spec.ts'],
  ])('%s は対象外である', (filename) => {
    expect(isQaSpecFile(filename)).toBe(false);
  });
});

describe('isNamedOrigin', () => {
  it('識別子と別名 import の元の名前を判定する', () => {
    const tFound = findCallAt(
      "import { test as t } from '../fixtures.ts'; t('a', () => {});",
      't(',
    );
    const otherFound = findCallAt("other('b', () => {});", 'other(');
    const tOrigins = traceOrigins(tFound.call.callee, tFound.sourceCode, { mutable: true });
    const otherOrigins = traceOrigins(otherFound.call.callee, otherFound.sourceCode, {
      mutable: true,
    });
    expect(tOrigins.some((origin) => isNamedOrigin(origin, 'test'))).toBe(true);
    expect(otherOrigins.some((origin) => isNamedOrigin(origin, 'test'))).toBe(false);
  });
});

describe('isPlaywrightTestCallee', () => {
  it.each([
    ["test('a', () => {});", 'test(', true],
    ["test.only('a', () => {});", 'only(', true],
    ["test.skip('a', () => {});", 'skip(', true],
    ["test.fixme('a', () => {});", 'fixme(', true],
    ["test.fail('a', () => {});", 'fail(', true],
    ["test['only']('a', () => {});", "'only'", true],
    ["import { test as t } from '../fixtures.ts'; t('a', () => {});", 't(', true],
    ["const run = test; run('a', () => {});", 'run(', true],
    ["const onlyRun = test.only; onlyRun('a', () => {});", 'onlyRun(', true],
    ["import * as fixtures from '../fixtures.ts'; fixtures.test('a', () => {});", 'test(', true],
    [
      "import { test } from '../fixtures.ts'; const run = test.extend({}); run('a', () => {});",
      'run(',
      true,
    ],
    ["let run = test; run = run.extend({}); run('a', () => {});", "run('a'", true],
    ["test.fail.only('a', () => {});", 'only(', true],
    ["test.describe.only('a', () => {});", 'only(', false],
    ["const run = other.extend({}); run('a', () => {});", 'run(', false],
    ["test.describe('a', () => {});", 'describe(', false],
    ['test.beforeEach(() => {});', 'beforeEach(', false],
    ["test.step('a', () => {});", 'step(', false],
    ["it('a', () => {});", 'it(', false],
  ])('%s の呼び出し先が Playwright test 宣言か (%s)', (code, marker, expected) => {
    const { sourceCode, call } = findCallAt(code, marker);
    expect(isPlaywrightTestCallee(call.callee, sourceCode)).toBe(expected);
  });
});

describe('findEnclosingTestCall', () => {
  it('test と test.step の内側から外側の test 呼び出しを見つける', () => {
    const code =
      "test('t', async ({ qa }) => { await test.step('s', async () => { await qa.resetAndSeed(); }); });";
    const { sourceCode, call: resetCall } = findCallAt(code, 'resetAndSeed(');
    const enclosing = findEnclosingTestCall(resetCall, sourceCode);
    expect(enclosing?.type).toBe(AST_NODE_TYPES.CallExpression);
    expect(enclosing !== null ? sourceCode.getText(enclosing.callee) : null).toBe('test');
  });

  it('test の外の呼び出しでは null を返す', () => {
    const { sourceCode, call } = findCallAt(
      'const setup = async (qa) => { await qa.resetAndSeed(); };',
      'resetAndSeed(',
    );
    expect(findEnclosingTestCall(call, sourceCode)).toBeNull();
  });
});

describe('listStaticStrings', () => {
  it('リテラル・const 変数・三項演算子から静的な文字列候補を列挙する', () => {
    const { sourceCode, call } = findCallAt(
      "const a = 'POST'; const b = cond ? a : 'PATCH'; fn(b);",
      'fn(',
    );
    const arg = call.arguments[0];
    if (arg === undefined) {
      throw new Error('前提条件: 引数があるはず');
    }
    expect(listStaticStrings(arg, sourceCode)).toEqual(['POST', 'PATCH']);
  });
});

describe('listMethodReceiverOrigins', () => {
  it.each([
    ["const run = (qa) => { qa.apiRequest('POST', '/a'); };", 'apiRequest(', "'POST'"],
    ["const run = (qa) => { qa['apiRequest']('PATCH', '/b'); };", "'apiRequest'", "'PATCH'"],
    [
      "const run = (qa) => { const { apiRequest } = qa; apiRequest('DELETE', '/c'); };",
      "apiRequest('DELETE'",
      "'DELETE'",
    ],
    ["const run = (qa) => { qa.apiRequest.call(qa, 'GET', '/d'); };", "call(qa, 'GET'", "'GET'"],
    [
      "const run = (qa) => { const bound = qa.apiRequest.bind(qa, 'PUT'); bound('/e'); };",
      "bound('/e')",
      "'PUT'",
    ],
  ])('%s のレシーバと第 1 引数 %s を解決する', (code, marker, expectedFirstArg) => {
    const { sourceCode, call } = findCallAt(code, marker);
    const hits = listMethodReceiverOrigins(call, new Set(['apiRequest']), sourceCode);
    expect(
      hits.map(({ methodName, args }) => ({
        methodName,
        firstArg: args?.[0] === undefined ? null : sourceCode.getText(args[0]),
      })),
    ).toContainEqual({ methodName: 'apiRequest', firstArg: expectedFirstArg });
  });

  it.each([
    ["const run = (qa) => { qa.apiRequest('GET'); };", 'apiRequest(', ['qa'], [[]]],
    ["const run = (ctx) => { ctx.qa.apiRequest('GET'); };", 'apiRequest(', ['ctx'], [['qa']]],
    ["const run = (qa, other) => { qa.apiRequest.call(other, 'GET'); };", 'call(', ['other'], [[]]],
  ])('%s のレシーバを解決する', (code, marker, nodes, paths) => {
    const { sourceCode, call } = findCallAt(code, marker);
    const receivers = listMethodReceiverOrigins(call, new Set(['apiRequest']), sourceCode).flatMap(
      (hit) => hit.receivers,
    );
    expect([...new Set(receivers.map(({ node }) => sourceCode.getText(node)))]).toEqual(nodes);
    expect([...new Set(receivers.map(({ path }) => JSON.stringify(path)))]).toEqual(
      paths.map((path) => JSON.stringify(path)),
    );
  });

  it.each([
    ["const run = (qa) => { qa.loginAs('admin'); };", 'loginAs('],
    ["const run = (qa) => { qa.apiRequest.bind(qa, 'PUT'); };", 'bind('],
  ])('%s は対象の呼び出しとして扱わない', (code, marker) => {
    const { sourceCode, call } = findCallAt(code, marker);
    expect(listMethodReceiverOrigins(call, new Set(['apiRequest']), sourceCode)).toEqual([]);
  });
});
