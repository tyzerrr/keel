import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  loadWorkspaceModuleExports,
  loadWorkspacePackages,
  loadWorkspacePublicMemberNames,
  readTemplateReplacementCandidates,
} from './docs-ratchet-shared.ts';

const createTempWorkspace = (files: Readonly<Record<string, string>>): string => {
  const rootDir = mkdtempSync(join(tmpdir(), 'keel-docs-ratchet-'));
  onTestFinished(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });
  for (const [relativePath, content] of Object.entries(files)) {
    const absPath = join(rootDir, relativePath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  return rootDir;
};

describe('loadWorkspacePackages / loadWorkspaceModuleExports の exports 形式の扱い', () => {
  it('入れ子の条件や null を含む exports でも loadWorkspacePackages は errors を返さない', () => {
    const rootDir = createTempWorkspace({
      'packages/alpha/package.json': JSON.stringify(
        {
          name: '@keel/alpha',
          exports: {
            '.': {
              import: {
                types: './dist/index.d.ts',
                default: './dist/index.js',
              },
            },
            './internal/*': null,
            './alt': ['./dist/a.js', './dist/b.js'],
          },
        },
        null,
        2,
      ),
    });

    const result = loadWorkspacePackages({ rootDir });
    expect(result.errors).toEqual([]);
    expect(result.packages).toEqual([
      {
        name: '@keel/alpha',
        exportsKeys: ['.', './alt', './internal/*'],
      },
    ]);
  });

  it('入れ子の条件・null・配列の exports を loadWorkspaceModuleExports がパッケージ名とキー付きで errors に返す', () => {
    const rootDir = createTempWorkspace({
      'packages/alpha/package.json': JSON.stringify(
        {
          name: '@keel/alpha',
          exports: {
            '.': {
              import: {
                types: './dist/index.d.ts',
                default: './dist/index.js',
              },
            },
            './internal/*': null,
            './alt': ['./dist/a.js', './dist/b.js'],
          },
        },
        null,
        2,
      ),
    });

    const result = loadWorkspaceModuleExports({ rootDir });
    expect(result.modules).toEqual([]);
    expect(result.errors).toHaveLength(3);
    expect(result.errors[0]).toContain('@keel/alpha');
    expect(result.errors[0]).toContain("exports['.']");
    expect(result.errors[1]).toContain('@keel/alpha');
    expect(result.errors[1]).toContain("exports['./alt']");
    expect(result.errors[2]).toContain('@keel/alpha');
    expect(result.errors[2]).toContain("exports['./internal/*']");
  });
});

describe('loadWorkspacePublicMemberNames の公開型メンバー収集', () => {
  it('本番ソースの export 型からプロパティ・メソッド・文字列リテラル型を集め、テストと非公開型を除く', () => {
    const rootDir = createTempWorkspace({
      'packages/runtime/src/sample.type.ts': [
        'export type SampleRepo = {',
        '  readonly softDelete: () => void;',
        '  findPage(): void;',
        '};',
        "export type ErrorKind = 'InvalidArgument' | 'NotFound';",
        'type InternalOnly = { readonly secretMember: string };',
      ].join('\n'),
      'packages/runtime/src/sample.test.ts':
        'export type TestOnlyType = { readonly fromUnitTest: string };',
      'packages/runtime/src/sample.type.test.ts':
        'export type TypeTestOnly = { readonly fromTypeTest: string };',
    });

    const result = loadWorkspacePublicMemberNames({
      rootDir,
      sourceDirs: ['packages/runtime/src'],
    });
    expect(result.errors).toEqual([]);
    expect(result.members).toEqual(['InvalidArgument', 'NotFound', 'findPage', 'softDelete']);
  });

  it('本番ソースが 1 件もないディレクトリは errors に報告する', () => {
    const rootDir = createTempWorkspace({
      'packages/runtime/src/only.test.ts': 'export type X = { readonly a: string };',
    });

    const result = loadWorkspacePublicMemberNames({
      rootDir,
      sourceDirs: ['packages/runtime/src'],
    });
    expect(result.members).toEqual([]);
    expect(result.errors).toEqual([
      'packages/runtime/src に本番ソースファイルが 1 件も見つかりませんでした',
    ]);
  });
});

describe('readTemplateReplacementCandidates の AST 読み取り', () => {
  it('型エイリアスの合併と区切り文字つき定数から差し込み候補名を読み取れる', () => {
    const rootDir = createTempWorkspace({
      'rules/sample.type.ts': [
        "export type InputPart = 'TextField' | 'Checkbox';",
        "export type AllPart = 'Button' | InputPart;",
      ].join('\n'),
      'rules/sample.ts': "const DYNAMIC_PARTS = 'TextField / Checkbox / FileInput';",
    });

    expect(
      readTemplateReplacementCandidates({
        rootDir,
        source: {
          kind: 'string-literal-type-alias',
          filePath: 'rules/sample.type.ts',
          typeName: 'AllPart',
        },
      }),
    ).toEqual({ ok: true, names: ['Button', 'Checkbox', 'TextField'] });

    expect(
      readTemplateReplacementCandidates({
        rootDir,
        source: {
          kind: 'delimited-string-const',
          filePath: 'rules/sample.ts',
          constName: 'DYNAMIC_PARTS',
          separator: ' / ',
        },
      }),
    ).toEqual({ ok: true, names: ['Checkbox', 'FileInput', 'TextField'] });
  });

  it('宣言が存在しない場合は失敗を返す', () => {
    const rootDir = createTempWorkspace({
      'rules/sample.type.ts': "export type Other = 'Button';",
      'rules/sample.ts': "const OTHER = 'Button';",
    });

    expect(
      readTemplateReplacementCandidates({
        rootDir,
        source: {
          kind: 'string-literal-type-alias',
          filePath: 'rules/sample.type.ts',
          typeName: 'MissingType',
        },
      }),
    ).toEqual({
      ok: false,
      error: 'rules/sample.type.ts に型エイリアス MissingType が見つかりません',
    });

    expect(
      readTemplateReplacementCandidates({
        rootDir,
        source: {
          kind: 'delimited-string-const',
          filePath: 'rules/sample.ts',
          constName: 'MISSING_CONST',
          separator: ' / ',
        },
      }),
    ).toEqual({
      ok: false,
      error: 'rules/sample.ts に定数 MISSING_CONST が見つかりません',
    });
  });
});
