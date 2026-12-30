import { existsSync, globSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectTargetDocPaths,
  REPOSITORY_ROOT,
  readDocumentTexts,
} from './docs-ratchet-shared.ts';
import type { DocumentText } from './docs-ratchet-shared.type.ts';

type DocumentPathReference = {
  readonly file: string;
  readonly line: number;
  readonly raw: string;
  readonly targetPath: string;
};

const DOCUMENTED_REPO_PATH_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  [
    'packages/runtime/src/date/*.ts',
    'keel-review/SKILL.md の提案なし理由の記入例として書かれた架空パス',
  ],
]);

const FIX_GUIDANCE = 'パスを直すか、文書から消す。文章の変更は文章レーンに頼む';

const REPO_PATH_PREFIX_PATTERN = /^(?:packages\/|\.claude\/|\.github\/|docs\/)/;
const LINE_NUMBER_SUFFIX_PATTERN = /:L?\d+(?:-L?\d+)?$/;
const INLINE_CODE_PATTERN = /(?<!`)(`+)([^`\n]+)\1(?!`)/g;
const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})/;

const stripLineNumberSuffix = (rawPath: string): string =>
  rawPath.replace(LINE_NUMBER_SUFFIX_PATTERN, '');

const extractRepoPathReferencesFromDocument = ({
  file,
  content,
}: DocumentText): readonly DocumentPathReference[] => {
  const lines = content.replaceAll('\r\n', '\n').split('\n');
  const initialState: {
    readonly fenceChar: string | null;
    readonly fenceLength: number;
    readonly refs: readonly DocumentPathReference[];
  } = { fenceChar: null, fenceLength: 0, refs: [] };

  const finalState = lines.reduce((state, lineText, index) => {
    const fenceMatch = FENCE_OPEN_PATTERN.exec(lineText);
    if (state.fenceChar !== null) {
      const closePattern = new RegExp(`^ {0,3}${state.fenceChar}{${state.fenceLength},}[ \\t]*$`);
      return closePattern.test(lineText) ? { ...state, fenceChar: null, fenceLength: 0 } : state;
    }
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? '';
      return {
        ...state,
        fenceChar: marker[0] ?? null,
        fenceLength: marker.length,
      };
    }

    const lineRefs = [...lineText.matchAll(INLINE_CODE_PATTERN)].flatMap((match) => {
      const inner = (match[2] ?? '').trim();
      if (inner === '' || /\s/.test(inner) || !REPO_PATH_PREFIX_PATTERN.test(inner)) {
        return [];
      }
      return [
        {
          file,
          line: index + 1,
          raw: inner,
          targetPath: stripLineNumberSuffix(inner),
        },
      ];
    });

    return lineRefs.length === 0 ? state : { ...state, refs: [...state.refs, ...lineRefs] };
  }, initialState);

  return finalState.refs;
};

const pathExistsInRepository = ({
  rootDir,
  targetPath,
}: {
  readonly rootDir: string;
  readonly targetPath: string;
}): boolean =>
  targetPath.includes('*')
    ? globSync(targetPath, { cwd: rootDir }).length > 0
    : existsSync(resolve(rootDir, targetPath));

const evaluateDocumentedRepoPaths = ({
  documents,
  exceptions,
  pathExists,
}: {
  readonly documents: readonly DocumentText[];
  readonly exceptions: ReadonlyMap<string, string>;
  readonly pathExists: (targetPath: string) => boolean;
}): readonly string[] => {
  const references = documents.flatMap((doc) => extractRepoPathReferencesFromDocument(doc));
  const seenTargetPaths = new Set(references.map((ref) => ref.targetPath));

  const missingViolations = references.flatMap((ref) =>
    pathExists(ref.targetPath) || exceptions.has(ref.targetPath)
      ? []
      : [
          `${ref.file}:${ref.line} の \`${ref.raw}\`（参照先: ${ref.targetPath}）はリポジトリ内に存在しません。${FIX_GUIDANCE}`,
        ],
  );

  const exceptionViolations = [...exceptions.entries()].flatMap(([targetPath, reason]) => [
    ...(reason.trim() === '' ? [`例外表の \`${targetPath}\` に理由が書かれていません。`] : []),
    ...(pathExists(targetPath)
      ? [
          `例外表の \`${targetPath}\` はリポジトリ内に実在するようになりました。例外表から削除してください。`,
        ]
      : []),
    ...(seenTargetPaths.has(targetPath)
      ? []
      : [
          `例外表の \`${targetPath}\` は対象文書から消えています。古い例外を残さず例外表から削除してください。`,
        ]),
  ]);

  return [...missingViolations, ...exceptionViolations];
};

describe('文書に書かれたリポジトリ内パスの実在確認', () => {
  it('対象文書にバッククォートで書かれたリポジトリ内パスが実在し、古い例外がない', () => {
    const docs = collectTargetDocPaths();
    expect(docs.emptyPatterns).toEqual([]);
    expect(docs.paths.length).toBeGreaterThan(0);

    const violations = evaluateDocumentedRepoPaths({
      documents: readDocumentTexts({ paths: docs.paths }),
      exceptions: DOCUMENTED_REPO_PATH_EXCEPTIONS,
      pathExists: (targetPath) => pathExistsInRepository({ rootDir: REPOSITORY_ROOT, targetPath }),
    });

    expect(violations).toEqual([]);
  });
});

describe('evaluateDocumentedRepoPaths', () => {
  it('実在するパス・行番号付きパス・glob・妥当な例外は通過する', () => {
    const existing = new Set(['docs/blueprint.md', 'packages/cli/src/cli.ts', 'packages/**']);
    const violations = evaluateDocumentedRepoPaths({
      documents: [
        {
          file: 'docs/sample.md',
          content: [
            '`docs/blueprint.md` と `packages/cli/src/cli.ts:42` と `packages/**`',
            '例示の `packages/example/*.ts`',
            '```bash',
            '`packages/inside-fence/ignored.ts`',
            '```',
          ].join('\n'),
        },
      ],
      exceptions: new Map([['packages/example/*.ts', '例示パス']]),
      pathExists: (targetPath) => existing.has(targetPath),
    });

    expect(violations).toEqual([]);
  });

  it('存在しないパスと glob 0 件をパス・行番号・直し方つきで検出する', () => {
    const violations = evaluateDocumentedRepoPaths({
      documents: [
        {
          file: 'docs/sample.md',
          content: '1行目\n`.github/workflows/missing.yml:10` と `docs/missing/*.md`',
        },
      ],
      exceptions: new Map(),
      pathExists: () => false,
    });

    expect(violations).toEqual([
      `docs/sample.md:2 の \`.github/workflows/missing.yml:10\`（参照先: .github/workflows/missing.yml）はリポジトリ内に存在しません。${FIX_GUIDANCE}`,
      `docs/sample.md:2 の \`docs/missing/*.md\`（参照先: docs/missing/*.md）はリポジトリ内に存在しません。${FIX_GUIDANCE}`,
    ]);
  });

  it('例外表のパスが実在するようになった場合と文書から消えた場合を検出する', () => {
    const violations = evaluateDocumentedRepoPaths({
      documents: [
        {
          file: 'docs/sample.md',
          content: '`docs/blueprint.md`',
        },
      ],
      exceptions: new Map([
        ['docs/blueprint.md', '今は存在する'],
        ['docs/removed.md', '文書から消えた'],
      ]),
      pathExists: (targetPath) => targetPath === 'docs/blueprint.md',
    });

    expect(violations).toEqual([
      '例外表の `docs/blueprint.md` はリポジトリ内に実在するようになりました。例外表から削除してください。',
      '例外表の `docs/removed.md` は対象文書から消えています。古い例外を残さず例外表から削除してください。',
    ]);
  });
});
