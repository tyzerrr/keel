import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  extractRelativeSegment,
  isApiProductionFile,
  isApiRouteFile,
  isApiSourceFile,
  isApiUsecaseFile,
  isDeclarationFile,
  isQaFile,
  isTestFile,
  isWebFeatureApiFile,
  isWebFeatureApiSource,
  isWebSourceFile,
  resolveModulePath,
} from './file-target.ts';

const SOURCE_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'];

describe('isTestFile', () => {
  it.each(SOURCE_EXTENSIONS)('.test.%s と .spec.%s をテストファイルと判定する', (extension) => {
    expect(isTestFile(`/repo/apps/api/src/a.test.${extension}`)).toBe(true);
    expect(isTestFile(`C:\\repo\\apps\\api\\src\\a.spec.${extension}`)).toBe(true);
  });

  it.each([
    ['/repo/apps/api/src/test.ts'],
    ['/repo/apps/api/src/a.test.util.ts'],
    ['/repo/apps/api/src/a.test.json'],
    ['/repo/a.test.d/a.ts'],
  ])('%s はテストファイルではない', (filename) => {
    expect(isTestFile(filename)).toBe(false);
  });
});

describe('isDeclarationFile', () => {
  it.each([['a.d.ts'], ['a.d.mts'], ['a.d.cts']])('%s は宣言ファイルである', (filename) => {
    expect(isDeclarationFile(filename)).toBe(true);
  });

  it.each([['a.ts'], ['d.ts'], ['a.d.tsx']])('%s は宣言ファイルではない', (filename) => {
    expect(isDeclarationFile(filename)).toBe(false);
  });
});

describe('isQaFile', () => {
  it('__qa ディレクトリ配下だけを QA 用と判定する', () => {
    expect(isQaFile('/repo/apps/api/src/__qa/seed.ts')).toBe(true);
    expect(isQaFile('C:\\repo\\apps\\api\\src\\__qa\\nested\\seed.ts')).toBe(true);
    expect(isQaFile('/repo/apps/api/src/qa/seed.ts')).toBe(false);
    expect(isQaFile('/repo/apps/api/src/my__qa/seed.ts')).toBe(false);
    expect(isQaFile('/repo/apps/api/src/__qa.ts')).toBe(false);
  });
});

describe('isApiSourceFile / isWebSourceFile', () => {
  it.each(SOURCE_EXTENSIONS)('.%s のソースを対象にする', (extension) => {
    expect(isApiSourceFile(`/repo/apps/api/src/routes/a.${extension}`)).toBe(true);
    expect(isApiSourceFile(`apps\\api\\src\\a.${extension}`)).toBe(true);
    expect(isWebSourceFile(`/repo/apps/web/src/features/a.${extension}`)).toBe(true);
  });

  it('別アプリ・src の外・ソース以外は対象にしない', () => {
    expect(isApiSourceFile('/repo/apps/web/src/a.ts')).toBe(false);
    expect(isWebSourceFile('/repo/apps/api/src/a.ts')).toBe(false);
    expect(isApiSourceFile('/repo/apps/api/scripts/a.ts')).toBe(false);
    expect(isApiSourceFile('/repo/myapps/api/src/a.ts')).toBe(false);
    expect(isApiSourceFile('/repo/apps/api/src/a.json')).toBe(false);
  });
});

describe('isApiProductionFile', () => {
  it('ファイル名の途中に type や test を含む実装ファイルは対象にする', () => {
    expect(isApiProductionFile('/repo/apps/api/src/routes/a.type.impl.ts')).toBe(true);
    expect(isApiProductionFile('/repo/apps/api/src/routes/a.test.util.ts')).toBe(true);
    expect(isApiProductionFile('/repo/apps/api/src/routes/a.tsx')).toBe(true);
    expect(isApiProductionFile('/repo/apps/api/src/__qa/seed.ts')).toBe(true);
  });

  it.each([['a.test.ts'], ['a.spec.js'], ['a.type.ts'], ['a.d.ts']])(
    '%s は対象にしない',
    (name) => {
      expect(isApiProductionFile(`/repo/apps/api/src/routes/${name}`)).toBe(false);
    },
  );
});

describe('isApiRouteFile', () => {
  it.each([
    ['adapter/presentation/routes/invoices.ts'],
    ['adapter/presentation/routes/v1/invoices.tsx'],
    ['features/invoices/routes.ts'],
    ['features/billing/invoices/routes.jsx'],
    ['features/routes.mjs'],
  ])('%s はルートファイルである', (path) => {
    expect(isApiRouteFile(`/repo/apps/api/src/${path}`)).toBe(true);
  });

  it.each([
    ['adapter/presentation/openapi/invoices.ts'],
    ['features/invoices/service.ts'],
    ['features/invoices/my-routes.ts'],
  ])('%s はルートファイルではない', (path) => {
    expect(isApiRouteFile(`/repo/apps/api/src/${path}`)).toBe(false);
  });
});

describe('isApiUsecaseFile', () => {
  it('apps/api/src/usecase 配下のソースだけを対象にする', () => {
    expect(isApiUsecaseFile('/repo/apps/api/src/usecase/interfaces/container.type.ts')).toBe(true);
    expect(isApiUsecaseFile('/repo/apps/api/src/usecase/interactors/a.jsx')).toBe(true);
    expect(isApiUsecaseFile('/repo/apps/api/src/domain/usecase/a.ts')).toBe(false);
  });
});

describe('extractRelativeSegment', () => {
  it.each([
    ['/repo/apps/api/src/usecase/a.ts', 'usecase/a.ts'],
    ['apps/api/src/usecase/a.ts', 'usecase/a.ts'],
    ['C:\\repo\\apps\\api\\src\\a.ts', 'a.ts'],
    ['/apps/api/src/old/apps/api/src/a.ts', 'a.ts'],
    ['/repo/apps/api/src/', ''],
    ['/repo/myapps/api/src/a.ts', null],
    ['/repo/apps/web/src/a.ts', null],
  ])('%s から apps/api/src/ より後ろの %s を取り出す', (filename, expected) => {
    expect(extractRelativeSegment(filename, 'apps/api/src/')).toBe(expected);
  });

  it.each([['/repo/apps/api/src/usecase/a.ts'], ['apps/api/src/usecase/a.ts']])(
    '先頭スラッシュ付きのマーカーでも %s から相対パスを取り出す',
    (filename) => {
      expect(extractRelativeSegment(filename, '/apps/api/src/')).toBe('usecase/a.ts');
    },
  );

  it.each([['/repo/a.ts'], ['a.ts']])(
    'ルート単体のマーカーは %s に対して null を返す',
    (filename) => {
      expect(extractRelativeSegment(filename, '/')).toBeNull();
    },
  );

  it('引数の入れ替え・末尾スラッシュのないマーカー・空文字のマーカーは型エラーになる', () => {
    type Args = Parameters<typeof extractRelativeSegment>;
    expectTypeOf<[string, 'apps/api/src/']>().toExtend<Args>();
    expectTypeOf<['apps/api/src/', string]>().not.toExtend<Args>();
    expectTypeOf<[string, 'apps/api/src']>().not.toExtend<Args>();
    expectTypeOf<[string, '']>().not.toExtend<Args>();
  });
});

describe('isWebFeatureApiFile', () => {
  it.each(SOURCE_EXTENSIONS)('features 直下の機能の api.%s を対象にする', (extension) => {
    expect(isWebFeatureApiFile(`/repo/apps/web/src/features/clients/api.${extension}`)).toBe(true);
    expect(isWebFeatureApiFile(`apps\\web\\src\\features\\clients\\api.${extension}`)).toBe(true);
  });

  it.each([
    ['/repo/apps/web/src/features/api.ts'],
    ['/repo/apps/web/src/features/clients/api.test.ts'],
    ['/repo/apps/web/src/features/clients/components/api.ts'],
    ['/repo/apps/web/src/shared/api.ts'],
    ['/repo/apps/api/src/features/clients/api.ts'],
  ])('%s は対象にしない', (filename) => {
    expect(isWebFeatureApiFile(filename)).toBe(false);
  });
});

describe('resolveModulePath / isWebFeatureApiSource', () => {
  const FILE = '/repo/apps/web/src/features/clients/components/ClientsList.tsx';

  it.each([
    ['../api.ts', '/repo/apps/web/src/features/clients/api', true],
    ['../../home/api', '/repo/apps/web/src/features/home/api', true],
    ['./api.ts', '/repo/apps/web/src/features/clients/components/api', false],
    ['@/features/clients/api.js', '@/features/clients/api', true],
    ['~features/clients/api', '~features/clients/api', true],
    ['@/shared/api.ts', '@/shared/api', false],
    ['@/myfeatures/clients/api', '@/myfeatures/clients/api', false],
    ['@keel/ui', '@keel/ui', false],
    ['@/features/clients/./api.ts', '@/features/clients/api', true],
    ['@/features/clients/components/../api.ts', '@/features/clients/api', true],
    ['@/features/clients//api.ts', '@/features/clients/api', true],
    ['@/features/clients/api/../model.ts', '@/features/clients/model', false],
    ['../api.ts?v=1', '/repo/apps/web/src/features/clients/api', true],
    ['../api.ts#top', '/repo/apps/web/src/features/clients/api', true],
    ['@/features/clients/api.ts?v=1#top', '@/features/clients/api', true],
    ['#features/clients/api', '#features/clients/api', true],
    ['#features/clients/api?v=1', '#features/clients/api', true],
    ['#features/clients/api.ts#top', '#features/clients/api', true],
    ['@/shared/client.ts?from=/features/clients/api', '@/shared/client', false],
  ])('%s を %s に解決し、機能の API モジュールか（%s）を判定する', (source, path, expected) => {
    expect(resolveModulePath({ filename: FILE, source })).toBe(path);
    expect(isWebFeatureApiSource({ filename: FILE, source })).toBe(expected);
  });

  it('Windows の区切りのファイル名からも相対パスを解決する', () => {
    expect(resolveModulePath({ filename: 'C:\\repo\\src\\a.ts', source: './b.ts' })).toBe(
      'C:/repo/src/b',
    );
  });
});
