import { readFileSync } from 'node:fs';
import { ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as idempotencySubpath from './idempotency.browser.ts';
import * as qaProtocolSubpath from './qa-protocol.ts';
import * as tableSubpath from './table.ts';
import { validateZodSchema } from './validate-zod-schema.ts';

const BROWSER_SUBPATH_KEYS = [
  './auth-context',
  './http-error',
  './idempotency',
  './pagination',
  './qa-protocol',
  './record-id',
];

const ExportConditionsSchema = z.object({
  types: z.string().optional(),
  import: z.string().optional(),
  default: z.string().optional(),
});

const PackageExportsSchema = z.object({
  exports: z.record(z.string(), z.union([z.string(), ExportConditionsSchema])),
});

const readPackageExports = (): z.infer<typeof PackageExportsSchema>['exports'] => {
  const parsed = PackageExportsSchema.safeParse(
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
  );
  if (!parsed.success) {
    throw new Error(`Invalid runtime package.json: ${parsed.error.message}`);
  }
  return parsed.data.exports;
};

const packageExports = readPackageExports();

const readBrowserSubpathFiles = (): readonly string[] =>
  Object.entries(packageExports)
    .filter(([key]) => BROWSER_SUBPATH_KEYS.includes(key))
    .map(([, entry]) => (typeof entry === 'string' ? entry : (entry.import ?? '')))
    .filter((target) => target.startsWith('./dist/'))
    .map((target) => target.replace(/^\.\/dist\//, '').replace(/\.js$/, '.ts'))
    .sort();

const browserSubpathFiles = readBrowserSubpathFiles();

const specifierPattern =
  /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g;

const serverOnlyPattern = /^(?:drizzle-orm(?:\/|$)|node:|hono(?:\/|$)|@hono\/)/;

const readSpecifiers = (fileName: string): readonly string[] =>
  Array.from(
    readFileSync(new URL(`./${fileName}`, import.meta.url), 'utf8').matchAll(specifierPattern),
    (match) => match[1] ?? match[2] ?? '',
  );

const localFileName = (specifier: string): string =>
  specifier.replace(/^\.\//, '').replace(/\.(?:js|ts)$/, '.ts');

const collectExternalSpecifiers = (
  fileName: string,
  visited: ReadonlySet<string> = new Set(),
): readonly string[] =>
  visited.has(fileName)
    ? []
    : readSpecifiers(fileName).flatMap((specifier) =>
        specifier.startsWith('./')
          ? collectExternalSpecifiers(localFileName(specifier), new Set([...visited, fileName]))
          : [specifier],
      );

describe('browser-safe subpath entries', () => {
  it('サーバー専用モジュールからは drizzle-orm への到達を検出できる', () => {
    expect(
      collectExternalSpecifiers('scoped-repo.ts').filter((specifier) =>
        serverOnlyPattern.test(specifier),
      ),
    ).not.toEqual([]);
  });

  it('QA シードモジュールからは node:crypto への到達を検出できる', () => {
    expect(collectExternalSpecifiers('qa-seed.ts')).toContain('node:crypto');
  });

  it('公開エントリは QA シード経由で node:crypto に到達するサーバー専用モジュールである', () => {
    expect(
      collectExternalSpecifiers('index.ts').filter((specifier) => specifier.startsWith('node:')),
    ).toContain('node:crypto');
  });

  it('package.json の exports から明示したブラウザ安全サブパス一覧を導出できる', () => {
    expect(browserSubpathFiles).toEqual([
      'auth-context.type.ts',
      'http-error.type.ts',
      'idempotency.browser.ts',
      'pagination.browser.ts',
      'qa-protocol.ts',
      'record-id.ts',
    ]);
  });

  it.each(browserSubpathFiles)(
    '%s は推移的にも drizzle-orm・hono・node: 組み込みモジュールを import しない',
    (fileName) => {
      expect(
        collectExternalSpecifiers(fileName).filter((specifier) =>
          serverOnlyPattern.test(specifier),
        ),
      ).toEqual([]);
    },
  );

  it('./table と今後の ./http はブラウザ安全サブパスとして扱わない', () => {
    expect(BROWSER_SUBPATH_KEYS).not.toContain('./table');
    expect(BROWSER_SUBPATH_KEYS).not.toContain('./http');
    expect(browserSubpathFiles).not.toContain('table.ts');
  });

  it('サーバー専用の table サブパスは drizzle-orm に到達し、http サブパスは hono と node: に到達する', () => {
    expect(
      collectExternalSpecifiers('table.ts').filter((specifier) =>
        serverOnlyPattern.test(specifier),
      ),
    ).not.toEqual([]);
    expect(
      collectExternalSpecifiers('http.ts').filter((specifier) => serverOnlyPattern.test(specifier)),
    ).toEqual(expect.arrayContaining(['hono', '@hono/zod-openapi', 'node:process']));
  });
});

describe('browser-safe qa-protocol subpath', () => {
  it('package.json の exports に default 条件付きで ./qa-protocol を宣言する', () => {
    expect(packageExports['./qa-protocol']).toEqual({
      types: './dist/qa-protocol.d.ts',
      import: './dist/qa-protocol.js',
      default: './dist/qa-protocol.js',
    });
  });

  it('qa-protocol サブパスは定数と要求・応答スキーマを公開する', () => {
    expect(qaProtocolSubpath.QA_KEEL_ENVS).toEqual(['local', 'qa', 'fuzz']);
    expect(qaProtocolSubpath.QA_RUN_ID_HEADER).toBe('x-keel-qa-run-id');
    expect(qaProtocolSubpath.QA_RESET_PATH).toBe('/__qa/reset');
    expect(qaProtocolSubpath.QA_NOW_SOURCE).toEqual({
      headerName: 'x-keel-qa-now',
      cookieName: 'keel_qa_now',
    });
    expect(validateZodSchema(qaProtocolSubpath.KeelQaResetRequestSchema, {})).toEqual(
      ok({ scenario: 'default' }),
    );
    expect(qaProtocolSubpath.KeelQaResetResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('server-only table subpath', () => {
  it('package.json の exports に default 条件付きで ./table を宣言する', () => {
    expect(packageExports['./table']).toEqual({
      types: './dist/table.d.ts',
      import: './dist/table.js',
      default: './dist/table.js',
    });
  });

  it.each(Object.entries(packageExports))(
    '%s は import と同じ default 条件を持つ',
    (_key, entry) => {
      expect(entry).toEqual(
        expect.objectContaining({ import: expect.stringMatching(/^\.\/dist\//) }),
      );
      expect(typeof entry === 'string' ? entry : entry.default).toBe(
        typeof entry === 'string' ? entry : entry.import,
      );
    },
  );

  it('table サブパスは keelBaseColumns と escapeLikePattern を公開する', () => {
    expect(tableSubpath.keelBaseColumns).toBeTypeOf('function');
    expect(tableSubpath.escapeLikePattern).toBeTypeOf('function');
    expect(tableSubpath.escapeLikePattern('a%b')).toBe('a\\%b');
  });

  it('idempotency サブパスはヘッダ定数と parseIdempotencyKey を公開する', () => {
    expect(idempotencySubpath.IDEMPOTENCY_KEY_HEADER).toBe('idempotency-key');
    expect(idempotencySubpath.IDEMPOTENCY_REPLAYED_HEADER).toBe('x-keel-idempotent-replayed');
    expect(idempotencySubpath.parseIdempotencyKey('  req-001  ')._unsafeUnwrap()).toBe('req-001');
    expect(idempotencySubpath.parseIdempotencyKey('')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
    expect(idempotencySubpath.parseIdempotencyKey('bad key!')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
  });
});

describe('idempotency スキーマの境界値', () => {
  it.each(['a'.repeat(128), 'abc.DEF_1:2-3'])('IdempotencyKeySchema は %s を受理する', (value) => {
    expect(validateZodSchema(idempotencySubpath.IdempotencyKeySchema, value)._unsafeUnwrap()).toBe(
      value,
    );
  });

  it.each(['a'.repeat(129), '日本語', ''])('IdempotencyKeySchema は %s を拒否する', (value) => {
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyKeySchema, value)._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });

  it('IdempotencyScopeSchema は 256 文字まで受理し、257 文字と空白のみを拒否する', () => {
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyScopeSchema, 'x'.repeat(256))._unsafeUnwrap(),
    ).toBe('x'.repeat(256));
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyScopeSchema,
        'x'.repeat(257),
      )._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyScopeSchema, '   ')._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });

  it('IdempotencyRequestHashSchema は小文字 64 桁のみ受理する', () => {
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyRequestHashSchema,
        '0'.repeat(64),
      )._unsafeUnwrap(),
    ).toBe('0'.repeat(64));
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyRequestHashSchema,
        '0'.repeat(63),
      )._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyRequestHashSchema,
        '0'.repeat(65),
      )._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyRequestHashSchema,
        'A'.repeat(64),
      )._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });

  it.each([200, 299])('IdempotencyStatusCodeSchema は %s を受理する', (value) => {
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyStatusCodeSchema, value)._unsafeUnwrap(),
    ).toBe(value);
  });

  it.each([199, 300, 304, 200.5])('IdempotencyStatusCodeSchema は %s を拒否する', (value) => {
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyStatusCodeSchema, value)._unsafeUnwrapErr(),
    ).toEqual(
      expect.objectContaining({
        kind: 'InvalidArgument',
        message: 'HTTP ステータスコードは 200〜299 の整数で指定してください',
      }),
    );
  });

  it('IdempotencyResponseBodySchema は文字列を受理し非文字列を拒否する', () => {
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyResponseBodySchema, '')._unsafeUnwrap(),
    ).toBe('');
    expect(
      validateZodSchema(
        idempotencySubpath.IdempotencyResponseBodySchema,
        '{"ok":true}',
      )._unsafeUnwrap(),
    ).toBe('{"ok":true}');
    expect(
      validateZodSchema(idempotencySubpath.IdempotencyResponseBodySchema, 123)._unsafeUnwrapErr()
        .kind,
    ).toBe('InvalidArgument');
  });
});
