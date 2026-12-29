import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noWideRecordLookupRule } from './no-wide-record-lookup.ts';

const ruleTester = newRuleTester();

const filename = '/repo/packages/cli/src/cli.ts';

const WIDE_RECORD = [{ messageId: 'noWideRecordLookup' }] as const;

describe('no-wide-record-lookup のメッセージ', () => {
  it('as const satisfies Readonly<Record<...>> への直し方を案内する', () => {
    const message = noWideRecordLookupRule.meta.messages.noWideRecordLookup;
    expect(message).toContain('as const satisfies Readonly<Record<');
  });
});

ruleTester.run('no-wide-record-lookup', noWideRecordLookupRule, {
  valid: [
    ...newBypassSnippets({
      target: 'LABELS',
      prelude:
        "const LABELS = { passed: 'PASS', skipped: 'SKIP', failed: 'FAIL' } as const satisfies Readonly<Record<CheckResult['status'], string>>;",
      use: (x) => `export const line = (check: CheckResult): string => \`\${${x}[check.status]}\`;`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
    }),
    {
      name: '仕様案の valid 例（ユニオンキー・動的参照なし・スプレッドあり）',
      filename,
      code: [
        "const LABELS = { passed: 'PASS', skipped: 'SKIP', failed: 'FAIL' } as const satisfies Readonly<Record<CheckResult['status'], string>>;",
        'export const line = (check: CheckResult): string => LABELS[check.status];',
        'const payload: Record<string, unknown> = { version: 1 };',
        'save(payload);',
        'const files: Readonly<Record<string, string>> = { ...base };',
        'export const readFile = (name: string) => files[name];',
      ].join('\n'),
    },
    {
      name: '狭いキー型（リテラルユニオン・ブランド型・型エイリアス・ジェネリクス・数値インデックス・テンプレートリテラル）',
      filename,
      code: [
        "const A: Readonly<Record<'passed' | 'failed', string>> = { passed: 'PASS', failed: 'FAIL' };",
        "export const readA = (s: 'passed' | 'failed') => A[s];",
        "type StatusKey = string & { readonly __brand: 'Status' };",
        "const B: Readonly<Record<StatusKey, string>> = { passed: 'PASS' };",
        'export const readB = (s: StatusKey) => B[s];',
        "type Status = 'passed' | 'failed';",
        "const C: Readonly<Record<Status, string>> = { passed: 'PASS', failed: 'FAIL' };",
        'export const readC = (s: Status) => C[s];',
        'type Lookup<K extends string, V> = Readonly<Record<K, V>>;',
        "const D: Lookup<'passed' | 'failed', string> = { passed: 'PASS', failed: 'FAIL' };",
        "export const readD = (s: 'passed' | 'failed') => D[s];",
        "const E: { readonly [key: number]: string } = { 0: 'zero', 1: 'one' };",
        'export const readE = (n: number) => E[n];',
        "const F: Readonly<Record<`prefix_${string}`, string>> = { prefix_a: 'A' };",
        'export const readF = (k: `prefix_${string}`) => F[k];',
      ].join('\n'),
    },
    {
      name: 'リテラルキー参照・ドット参照・列挙・ネストされた非ワイドプロパティの参照',
      filename,
      code: [
        "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS', failed: 'FAIL' };",
        "export const parts = [LABELS.passed, LABELS['passed'], LABELS['passed' as const], Object.keys(LABELS), Object.entries(LABELS)];",
        "const NESTED: Readonly<Record<string, { readonly text: string }>> = { passed: { text: 'PASS' } };",
        "export const readNested = (prop: 'text') => NESTED['passed'][prop];",
      ].join('\n'),
    },
    {
      name: '空オブジェクトのアキュムレータは静的対応表ではない',
      filename,
      code: "const paths: Record<string, string> = {}; export const read = (key: string) => { paths[key] = 'x'; return paths[key]; };",
    },
    {
      name: '動的キーやスプレッドを含むオブジェクトリテラル',
      filename,
      code: [
        "const dynamic: Readonly<Record<string, string>> = { [dynamicKey]: 'PASS' };",
        'export const readA = (k: string) => dynamic[k];',
        "const merged: Readonly<Record<string, string>> = { passed: 'PASS', ...extra };",
        'export const readB = (k: string) => merged[k];',
      ].join('\n'),
    },
    {
      name: 'satisfies だけで型を広げていない定数対応表（F1）',
      filename,
      code: [
        "const T1 = { passed: 'P', failed: 'F' } as const satisfies Readonly<Record<string, string>>;",
        'export const label1 = (s: keyof typeof T1): string => T1[s];',
        "const T2 = { passed: 'P' } satisfies Record<string, string>;",
        "export const label2 = (s: 'passed' | 'failed') => T2[s];",
        "const T3 = ({ passed: 'P' } satisfies Readonly<Record<string, string>>) as const;",
        'export const label3 = (k: keyof typeof T3) => T3[k];',
        "const T4 = { passed: 'P' } as const satisfies { readonly [key: string]: string };",
        'export const label4 = (k: keyof typeof T4) => T4[k];',
        'type Labels = { readonly [key: string]: string };',
        "const T5 = { passed: 'P' } as const satisfies Labels;",
        'export const label5 = (k: keyof typeof T5) => T5[k];',
        "const TABLES = { en: { passed: 'P' } as const satisfies Readonly<Record<string, string>> } as const;",
        'export const label6 = (k: keyof typeof TABLES.en) => TABLES.en[k];',
        "export const label7 = (k: 'passed') => ({ passed: 'P' } as const satisfies Readonly<Record<string, string>>)[k];",
      ].join('\n'),
    },
    {
      name: '外側が動的キーでも内側が狭いキー型の 2 段対応表（F2）',
      filename,
      code: [
        "const T1: Record<'en' | 'ja', Record<'passed', string>> = { en: { passed: 'P' }, ja: { passed: 'Q' } };",
        "export const label1 = (lang: 'en' | 'ja', status: 'passed') => T1[lang][status];",
        "const T2: { readonly en: Record<'passed', string>; readonly ja: Record<'passed', string> } = { en: { passed: 'P' }, ja: { passed: 'Q' } };",
        "export const label2 = (lang: 'en' | 'ja', status: 'passed') => T2[lang][status];",
      ].join('\n'),
    },
    {
      name: '広い型注釈や satisfies のない定数オブジェクト',
      filename,
      code: [
        "const A = { passed: 'PASS', failed: 'FAIL' } as const;",
        'export const readA = (k: keyof typeof A) => A[k];',
        "const B = { passed: 'PASS' };",
        'export const readB = (k: keyof typeof B) => B[k];',
      ].join('\n'),
    },
    {
      name: '引数や関数戻り値の Record<string, T> は静的オブジェクトリテラルではない',
      filename,
      code: [
        'export const readParam = (table: Readonly<Record<string, string>>, key: string) => table[key];',
        'const table: Readonly<Record<string, string>> = getTable();',
        'export const readCall = (key: string) => table[key];',
      ].join('\n'),
    },
    {
      name: '単純な書き込みと delete は読み取りではない',
      filename,
      code: "const cache: Record<string, string> = { a: '1' }; export const write = (k: string, v: string) => { cache[k] = v; delete cache[k]; };",
    },
    {
      name: '自己参照する型エイリアスと変数でも停止する',
      filename,
      code: [
        "type Loop = Loop; const LABELS: Loop = { passed: 'PASS' }; export const readA = (k: string) => LABELS[k];",
        'let x = x; export const readB = (k: string) => x[k];',
      ].join('\n'),
    },
  ],
  invalid: [
    ...newBypassCases({
      target: 'LABELS',
      prelude: "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' };",
      use: (x) => `export const read = (status: string) => ${x}[status];`,
      filename,
      covers: ['wrapper', 'branch', 'await', 'alias', 'cycle', 'container'],
      errors: WIDE_RECORD,
    }),
    ...newBypassCases({
      target: 'LABELS',
      prelude: "const LABELS = { passed: 'PASS' } as Readonly<Record<string, string>>;",
      use: (x) => `export const read = (status: string) => ${x}?.[status];`,
      filename,
      covers: ['wrapper', 'branch', 'alias', 'container'],
      errors: WIDE_RECORD,
    }),
    ...[
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS', skipped: 'SKIP' }; export const line = (check: CheckResult): string => `${LABELS[check.status]}`;",
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' } as const satisfies Record<string, string>; export const read = (k: string) => LABELS[k];",
      "const LABELS: Record<string, string> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: Partial<Record<string, string>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: Readonly<Partial<Record<string, string>>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: Readonly<Record<string | number, string>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS = { passed: 'PASS' } as Readonly<Record<string, string>>; export const read = (k: string) => LABELS[k];",
      "const LABELS = ({ passed: 'PASS' } as Readonly<Record<string, string>>) satisfies Record<string, string>; export const read = (k: string) => LABELS[k];",
      "const LABELS = <Readonly<Record<string, string>>>{ passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: { readonly [key: string]: string } = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: { [key: string]: string } = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const LABELS: { readonly [K in string]: string } = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "type Labels = Readonly<Record<string, string>>; const LABELS: Labels = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "type StringMap<V> = Readonly<Record<string, V>>; const LABELS: StringMap<string> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "type Lookup<K extends string, V> = Readonly<Record<K, V>>; const LABELS: Lookup<string, string> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "type WideKey = string; const LABELS: Readonly<Record<WideKey, string>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "interface Labels { readonly [key: string]: string } const LABELS: Labels = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "type A = Record<string, string>; type B = Readonly<A>; const LABELS: B = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      "const TABLES: Readonly<Record<'en', Readonly<Record<string, string>>>> = { en: { passed: 'PASS' } }; export const read = (k: string) => TABLES.en[k];",
      "const TABLES: Record<'en' | 'ja', Record<string, string>> = { en: { passed: 'P' }, ja: { passed: 'Q' } }; export const label = (lang: 'en' | 'ja', status: 'passed' | 'failed') => `${TABLES[lang][status]}`;",
      "const TABLES: Record<'en' | 'ja', Record<string, string>> = { en: { passed: 'P' }, ja: { passed: 'Q' } }; export const label = (lang: 'en' | 'ja', status: 'passed' | 'failed') => { const t = TABLES[lang]; return t[status]; };",
      "const TABLES: { readonly en: Record<string, string>; readonly ja: Record<string, string> } = { en: { passed: 'P' }, ja: { passed: 'Q' } }; export const label = (lang: 'en' | 'ja', status: 'passed' | 'failed') => TABLES[lang][status];",
      "interface Tables { readonly en: Record<string, string>; readonly ja: Record<string, string> } const TABLES: Tables = { en: { passed: 'P' }, ja: { passed: 'Q' } }; export const label = (lang: 'en' | 'ja', status: string) => TABLES[lang][status];",
      "const TABLES = { en: { passed: 'PASS' } as Readonly<Record<string, string>> } as const; export const read = (k: string) => TABLES.en[k];",
      "export const read = (k: string) => ({ passed: 'PASS' } as Readonly<Record<string, string>>)[k];",
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; export const read = (k: string) => (Object.hasOwn(LABELS, k) ? LABELS[k] : undefined);",
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[`${k}`];",
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; export const read = (k: string) => { const { [k]: label } = LABELS; return label; };",
      "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; const key = 'passed'; export const read = () => LABELS[key];",
      "const LABELS: Readonly<Record<string, string>> = { ['passed']: 'PASS', 200: 'OK' }; export const read = (k: string) => LABELS[k];",
    ].map((code) => ({ name: code, filename, code, errors: WIDE_RECORD })),
    {
      name: 'テストファイルも対象',
      filename: '/repo/packages/cli/src/cli.test.ts',
      code: "const LABELS: Readonly<Record<string, string>> = { passed: 'PASS' }; export const read = (k: string) => LABELS[k];",
      errors: WIDE_RECORD,
    },
  ],
});
