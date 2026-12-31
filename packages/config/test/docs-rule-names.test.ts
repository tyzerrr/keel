import { describe, expect, it } from 'vitest';
import {
  collectTargetDocPaths,
  extractKeelReferencesFromDocument,
  loadRegisteredKeelRuleNames,
  loadWorkspacePackages,
  readDocumentTexts,
} from './docs-ratchet-shared.ts';
import type { DocumentText, WorkspacePackageInfo } from './docs-ratchet-shared.type.ts';

const DOCUMENTED_KEEL_NAME_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ['*', '文書内のパッケージ総称ワイルドカード（@keel/*）'],
  ['<kebab-case>', '文書内のルール名ひな形（@keel/<kebab-case>）'],
  ['xxx', '文書内のルール名ひな形（@keel/xxx）'],
  [
    'require-route-auth-middleware',
    '削除済みのルール。antipatterns.md の DOM-07 に名前が残っている。文章のレーンがその行を直すときに、この例外も消す',
  ],
  [
    'require-idempotency-key',
    '削除済みのルール。antipatterns.md の DOM-08 に名前が残っている。文章のレーンがその行を直すときに、この例外も消す',
  ],
  [
    'require-keel-context',
    '削除済みのルール。antipatterns.md の DOM-07 に名前が残っている。文章のレーンがその行を直すときに、この例外も消す',
  ],
  [
    'no-optional-openapi-body',
    '削除済みのルール。antipatterns.md の TS-08 に名前が残っている。文章のレーンがその行を直すときに、この例外も消す',
  ],
]);

const FIX_GUIDANCE = 'ルール名を直すか、文書から消す。文章の変更は文章レーンに頼む';

const isKnownWorkspaceTarget = ({
  name,
  packageExportsByName,
}: {
  readonly name: string;
  readonly packageExportsByName: ReadonlyMap<string, ReadonlySet<string>>;
}): { readonly isPackage: boolean; readonly isValid: boolean } => {
  const segments = name.split('/');
  const packageName = `@keel/${segments[0] ?? ''}`;
  const exportsSet = packageExportsByName.get(packageName);
  if (exportsSet === undefined) {
    return { isPackage: false, isValid: false };
  }
  if (segments.length === 1) {
    return { isPackage: true, isValid: true };
  }
  const subpathKey = `./${segments.slice(1).join('/')}`;
  return { isPackage: true, isValid: exportsSet.has(subpathKey) };
};

const evaluateDocumentedKeelNames = ({
  documents,
  registeredRules,
  workspacePackages,
  exceptions,
}: {
  readonly documents: readonly DocumentText[];
  readonly registeredRules: ReadonlySet<string>;
  readonly workspacePackages: readonly WorkspacePackageInfo[];
  readonly exceptions: ReadonlyMap<string, string>;
}): readonly string[] => {
  const packageExportsByName = new Map(
    workspacePackages.map((pkg) => [pkg.name, new Set(pkg.exportsKeys)] as const),
  );
  const references = documents.flatMap((doc) => extractKeelReferencesFromDocument(doc));
  const seenNames = new Set(references.map((ref) => ref.name));

  const referenceViolations = references.flatMap((ref) => {
    const pkgCheck = isKnownWorkspaceTarget({
      name: ref.name,
      packageExportsByName,
    });
    if (pkgCheck.isPackage) {
      if (pkgCheck.isValid || exceptions.has(ref.name)) {
        return [];
      }
      return [
        `${ref.file}:${ref.line} の ${ref.token} はパッケージの exports に存在しません。${FIX_GUIDANCE}`,
      ];
    }
    if (registeredRules.has(ref.name) || exceptions.has(ref.name)) {
      return [];
    }
    return [
      `${ref.file}:${ref.line} の ${ref.token} は @keel/eslint-plugin に登録されていません。${FIX_GUIDANCE}`,
    ];
  });

  const exceptionViolations = [...exceptions.entries()].flatMap(([name, reason]) => {
    const pkgCheck = isKnownWorkspaceTarget({ name, packageExportsByName });
    return [
      ...(reason.trim() === '' ? [`例外表の @keel/${name} に理由が書かれていません。`] : []),
      ...(registeredRules.has(name)
        ? [
            `例外表の @keel/${name} はすでに @keel/eslint-plugin に登録済みです。例外表から削除してください。`,
          ]
        : []),
      ...(pkgCheck.isPackage && pkgCheck.isValid
        ? [
            `例外表の @keel/${name} は実在するパッケージまたは exports サブパスです。例外表から削除してください。`,
          ]
        : []),
      ...(seenNames.has(name)
        ? []
        : [
            `例外表の @keel/${name} は対象文書から消えています。古い例外を残さず例外表から削除してください。`,
          ]),
    ];
  });

  return [...referenceViolations, ...exceptionViolations];
};

describe('文書に書かれた @keel/ ルール名とパッケージサブパスの整合性', () => {
  it('対象文書とワークスペースパッケージが 1 件以上解決できる', () => {
    const docs = collectTargetDocPaths();
    expect(docs.emptyPatterns).toEqual([]);
    expect(docs.paths.length).toBeGreaterThan(0);

    const workspace = loadWorkspacePackages();
    expect(workspace.errors).toEqual([]);
    expect(workspace.packages.length).toBeGreaterThan(0);

    expect(loadRegisteredKeelRuleNames().length).toBeGreaterThan(0);
  });

  it('対象文書に書かれた @keel/<名前> がすべて登録済みルールまたは実在パッケージ exports であり、古い例外がない', () => {
    const docs = collectTargetDocPaths();
    expect(docs.emptyPatterns).toEqual([]);
    expect(docs.paths.length).toBeGreaterThan(0);

    const workspace = loadWorkspacePackages();
    expect(workspace.errors).toEqual([]);

    const violations = evaluateDocumentedKeelNames({
      documents: readDocumentTexts({ paths: docs.paths }),
      registeredRules: new Set(loadRegisteredKeelRuleNames()),
      workspacePackages: workspace.packages,
      exceptions: DOCUMENTED_KEEL_NAME_EXCEPTIONS,
    });

    expect(violations).toEqual([]);
  });
});

describe('evaluateDocumentedKeelNames', () => {
  const samplePackages: readonly WorkspacePackageInfo[] = [
    { name: '@keel/runtime', exportsKeys: ['.', './http', './table'] },
  ];
  const sampleRules: ReadonlySet<string> = new Set(['no-raw-db', 'no-physical-delete']);

  it('登録済みルール・実在パッケージ・実在サブパス・妥当な例外は通過する', () => {
    const violations = evaluateDocumentedKeelNames({
      documents: [
        {
          file: 'docs/sample.md',
          content: [
            '@keel/no-raw-db を使う',
            '@keel/runtime と @keel/runtime/http を参照する',
            'ひな形は @keel/xxx とする',
          ].join('\n'),
        },
      ],
      registeredRules: sampleRules,
      workspacePackages: samplePackages,
      exceptions: new Map([['xxx', 'ひな形']]),
    });

    expect(violations).toEqual([]);
  });

  it('未登録ルール名をパス・行番号・名前・直し方つきで検出する', () => {
    const violations = evaluateDocumentedKeelNames({
      documents: [
        {
          file: 'docs/sample.md',
          content: '1行目\n`@keel/no-such-rule` を書いた',
        },
      ],
      registeredRules: sampleRules,
      workspacePackages: samplePackages,
      exceptions: new Map(),
    });

    expect(violations).toEqual([
      `docs/sample.md:2 の @keel/no-such-rule は @keel/eslint-plugin に登録されていません。${FIX_GUIDANCE}`,
    ]);
  });

  it('パッケージの exports にないサブパスを検出する', () => {
    const violations = evaluateDocumentedKeelNames({
      documents: [
        {
          file: 'docs/sample.md',
          content: '`@keel/runtime/unknown-subpath`',
        },
      ],
      registeredRules: sampleRules,
      workspacePackages: samplePackages,
      exceptions: new Map(),
    });

    expect(violations).toEqual([
      `docs/sample.md:1 の @keel/runtime/unknown-subpath はパッケージの exports に存在しません。${FIX_GUIDANCE}`,
    ]);
  });

  it('例外表の名前が登録済みになった場合と文書から消えた場合を検出する', () => {
    const violations = evaluateDocumentedKeelNames({
      documents: [
        {
          file: 'docs/sample.md',
          content: '`@keel/no-raw-db`',
        },
      ],
      registeredRules: sampleRules,
      workspacePackages: samplePackages,
      exceptions: new Map([
        ['no-raw-db', 'すでに登録済み'],
        ['vanished-rule', 'もう文書にない'],
      ]),
    });

    expect(violations).toEqual([
      '例外表の @keel/no-raw-db はすでに @keel/eslint-plugin に登録済みです。例外表から削除してください。',
      '例外表の @keel/vanished-rule は対象文書から消えています。古い例外を残さず例外表から削除してください。',
    ]);
  });

  it('対象 glob が 0 件のときは emptyPatterns に記録される', () => {
    const result = collectTargetDocPaths({
      patterns: ['nonexistent-dir-for-test/**/*.md'],
    });
    expect(result.paths).toEqual([]);
    expect(result.emptyPatterns).toEqual(['nonexistent-dir-for-test/**/*.md']);
  });
});
