import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkPrPolicy, parseGitDiffNameStatus, parseGitHubPullRequestEvent } from './pr-policy.ts';
import { PrPolicyErrorSchema, PrPolicyReportSchema } from './pr-policy.type.ts';

const prPolicyMainPath = resolve(dirname(fileURLToPath(import.meta.url)), 'pr-policy-main.ts');
const EntrypointErrorOutputSchema = z
  .object({
    ok: z.literal(false),
    error: PrPolicyErrorSchema,
  })
  .strict();
const tempDirs: string[] = [];

const createTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'keel-pr-policy-'));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const VALID_BODY = [
  '## 何を変更する PR か？',
  'PR 規約の機械検査を追加する。',
  '',
  '## 変更前の挙動',
  'PR 規約を人手で確認していた。',
  '',
  '## 変更後の挙動',
  '純粋関数で PR 規約違反を検出する。',
  '',
  '## Follow up するべきこと',
  'なし',
  '',
  '## テストで確かめたこと',
  '- `pnpm --filter @keel/cli test`: 通過',
  '',
  '## メモ',
  'なし',
  '',
  '<details>',
  '<summary>English</summary>',
  '',
  '## What does this PR change?',
  'Adds pure PR policy checks.',
  '',
  '## Behavior before this change',
  'PR policy checks were manual.',
  '',
  '## Behavior after this change',
  'PR policy violations are detected deterministically.',
  '',
  '## Follow-ups',
  'None.',
  '',
  '## Verification / Tests',
  '- `pnpm --filter @keel/cli test`: passed',
  '',
  '## Notes',
  'None.',
  '',
  '</details>',
].join('\n');

const VALID_SHA = '0719f43e12dae335ceb133ed20e59f994d887f20';

describe('checkPrPolicy', () => {
  it('すべての規約を満たす PR は ok=true・違反 0 件を返す', () => {
    const result = checkPrPolicy({
      title: 'feat(cli): PR 規約の機械検査を追加',
      body: VALID_BODY,
      files: [
        { path: 'packages/cli/src/pr-policy.type.ts', status: 'A' },
        { path: 'packages/cli/src/pr-policy.ts', status: 'A' },
        { path: 'packages/cli/src/pr-policy.test.ts', status: 'A' },
      ],
    });

    const report = result._unsafeUnwrap();
    expect(PrPolicyReportSchema.safeParse(report).success).toBe(true);
    expect(report).toEqual({ ok: true, violations: [] });
  });

  it('不正な入力構造は InvalidArgument の Err を返す', () => {
    const result = checkPrPolicy({ title: 123, body: VALID_BODY, files: [] });

    const error = result._unsafeUnwrapErr();
    expect(error.kind).toBe('InvalidArgument');
    expect(error.message.length).toBeGreaterThan(0);
  });

  it('未知のプロパティを含む入力は strict 検証で Err を返す', () => {
    const result = checkPrPolicy({
      title: 'feat(cli): ok',
      body: VALID_BODY,
      files: [],
      extra: true,
    });

    const error = result._unsafeUnwrapErr();
    expect(error.kind).toBe('InvalidArgument');
  });

  describe('タイトル規約 (Conventional Commits)', () => {
    it.each([
      'feat(cli): 新規コマンドを追加',
      'fix(eslint-plugin): すり抜けを修正',
      'refactor(config): 共通設定を整理',
      'test(runtime): 境界値テストを追加',
      'docs(keel-review): 観点表を更新',
      'ci: PR 検証ワークフローを追加',
      'chore(deps): ロックファイルを更新',
      'feat(runtime)!: findMany を廃止',
      'perf(cli): AST 走査を高速化',
      'style(ui): スタイルを整える',
      'build(config): ビルド設定を更新',
      'revert(cli): 変更を戻す',
    ])('妥当なタイトル "%s" は通過する', (title) => {
      const report = checkPrPolicy({ title, body: VALID_BODY, files: [] })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it.each([
      ['種別がない', 'PR 規約チェックを追加'],
      ['未知の種別', 'wip(cli): 作業中'],
      ['大文字の種別', 'Feat(cli): 追加'],
      ['大文字を含むスコープ', 'feat(CLI): 追加'],
      ['空のスコープ', 'feat(): 追加'],
      ['コロンの後にスペースがない', 'feat(cli):スペースなし'],
      ['件名が空', 'feat(cli):   '],
      ['改行を含む', 'feat(cli): 1行目\n2行目'],
    ])('%s ("%s") は INVALID_TITLE になる', (_label, title) => {
      const report = checkPrPolicy({ title, body: VALID_BODY, files: [] })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_TITLE']);
      expect(report.violations[0]?.message).toContain('Conventional Commits');
    });
  });

  describe('本文テンプレート規約', () => {
    it('末尾に CodeRabbit の自動生成セクションがあっても通過する', () => {
      const bodyWithCodeRabbit = [
        VALID_BODY,
        '',
        '<!-- This is an auto-generated comment: release notes by coderabbit.ai -->',
        '',
        '<!-- coderabbit-ai-generated:v1 -->',
        '',
        '## Summary by CodeRabbit',
        '',
        '* **Chores**',
        '  * Added PR policy check.',
        '',
        '<!-- end of auto-generated comment: release notes by coderabbit.ai -->',
      ].join('\n');

      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyWithCodeRabbit,
        files: [],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('本文の説明文中に `## Summary by CodeRabbit` と言及があっても誤って切り捨てない', () => {
      const bodyMentioningCodeRabbit = VALID_BODY.replace(
        '純粋関数で PR 規約違反を検出する。',
        '末尾の `## Summary by CodeRabbit` を無視して PR 規約違反を検出する。',
      );

      const report = checkPrPolicy({
        title: 'feat(cli): PR ポリシーを追加',
        body: bodyMentioningCodeRabbit,
        files: [],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('日本語セクション内に別の details 折りたたみがあっても通過する', () => {
      const bodyWithInnerDetails = VALID_BODY.replace(
        '- `pnpm --filter @keel/cli test`: 通過',
        '<details>\n<summary>実行ログ</summary>\npassed\n</details>',
      );

      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyWithInnerDetails,
        files: [],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('CRLF 改行でも通過する', () => {
      const crlfBody = VALID_BODY.replaceAll('\n', '\r\n');
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: crlfBody,
        files: [],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('日本語の必須見出しが欠けていると INVALID_BODY になる', () => {
      const bodyMissingSection = VALID_BODY.replace(
        '## テストで確かめたこと\n- `pnpm --filter @keel/cli test`: 通過\n\n',
        '',
      );
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyMissingSection,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
      expect(report.violations[0]?.message).toContain('## テストで確かめたこと');
    });

    it('英語の details 折りたたみがないと INVALID_BODY になる', () => {
      const bodyWithoutEnglish = VALID_BODY.slice(0, VALID_BODY.indexOf('<details>')).trim();
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyWithoutEnglish,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
      expect(report.violations[0]?.message).toContain('<details>');
    });

    it('英語セクションの必須見出しが欠けていると INVALID_BODY になる', () => {
      const bodyMissingEnglishHeading = VALID_BODY.replace(
        '## Verification / Tests\n- `pnpm --filter @keel/cli test`: passed\n\n',
        '',
      );
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyMissingEnglishHeading,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
      expect(report.violations[0]?.message).toContain('## Verification / Tests');
    });

    it('必須見出しの中身が空（HTML コメントのみ）だと INVALID_BODY になる', () => {
      const bodyWithEmptySection = VALID_BODY.replace(
        '- `pnpm --filter @keel/cli test`: 通過',
        '<!-- TODO -->',
      );
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: bodyWithEmptySection,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
      expect(report.violations[0]?.message).toContain('## テストで確かめたこと');
    });

    it('見出しの順序が入れ替わっていると INVALID_BODY になる', () => {
      const swappedBody = VALID_BODY.replace(
        '## 変更前の挙動\nPR 規約を人手で確認していた。\n\n## 変更後の挙動\n純粋関数で PR 規約違反を検出する。',
        '## 変更後の挙動\n純粋関数で PR 規約違反を検出する。\n\n## 変更前の挙動\nPR 規約を人手で確認していた。',
      );
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: swappedBody,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
    });

    it('コードブロック内に書いた見出しだけでは必須見出しを満たさない', () => {
      const fencedBody = VALID_BODY.replace('## メモ\nなし', '```markdown\n## メモ\nなし\n```');
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body: fencedBody,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
      expect(report.violations[0]?.message).toContain('## メモ');
    });

    it.each([
      [
        '英語セクション内に入れ子の <details> がある',
        VALID_BODY.replace(
          '- `pnpm --filter @keel/cli test`: passed',
          '<details>\n<summary>Log</summary>\npassed\n</details>',
        ),
      ],
      [
        '英語セクション内にインラインコードの `</details>` がある',
        VALID_BODY.replace(
          'Adds pure PR policy checks.',
          'Checks closing `</details>` tag placement.',
        ),
      ],
      [
        '日本語セクション内にインラインコードの `<details><summary>English</summary>...</details>` がある',
        VALID_BODY.replace(
          'PR 規約の機械検査を追加する。',
          '`<details><summary>English</summary>...</details>` の検査を追加する。',
        ),
      ],
      [
        '日本語セクション内のコードフェンスに English の <details> ブロック例がある',
        VALID_BODY.replace(
          'PR 規約の機械検査を追加する。',
          '```markdown\n<details><summary>English</summary>\nexample\n</details>\n```',
        ),
      ],
      [
        '4 連バッククォートのフェンス内に 3 連フェンスがあり後続の節にも 3 連フェンスがある',
        VALID_BODY.replace(
          'PR 規約を人手で確認していた。',
          '````markdown\n```ts\nconst x = 1;\n```\n````',
        ).replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '```bash\npnpm --filter @keel/cli test\n```',
        ),
      ],
      [
        '日本語と英語の節に箇条書き内のコードフェンスがある',
        VALID_BODY.replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '- ```bash\n  pnpm test\n  ```',
        ).replace('- `pnpm --filter @keel/cli test`: passed', '- ```bash\n  pnpm test\n  ```'),
      ],
      [
        '日本語と英語の節に番号付きリスト内のコードフェンスがある',
        VALID_BODY.replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '1. ```bash\n   pnpm test\n   ```',
        ).replace('- `pnpm --filter @keel/cli test`: passed', '1. ```bash\n   pnpm test\n   ```'),
      ],
      [
        '変更前の挙動にリスト内コードフェンスがあり後続の節に通常のコードフェンスがある',
        VALID_BODY.replace(
          'PR 規約を人手で確認していた。',
          '- ```bash\n  pnpm test\n  ```',
        ).replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '```bash\npnpm --filter @keel/cli test\n```',
        ),
      ],
      [
        '箇条書き内のチルダフェンスおよびバッククォートフェンス内のチルダ行がある',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ```markdown\n  ~~~\n  ```').replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '- ~~~bash\n  pnpm test\n  ~~~',
        ),
      ],
      [
        'リスト内バッククォートフェンスの終了行を省略し後続の節に通常のフェンスがある',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ```bash\n  pnpm test').replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '```bash\npnpm --filter @keel/cli test\n```',
        ),
      ],
      [
        'リスト内チルダフェンスの終了行を省略し後続の節に通常のフェンスがある',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ~~~bash\n  pnpm test').replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '~~~bash\npnpm --filter @keel/cli test\n~~~',
        ),
      ],
    ])('%s 正しい本文は ok=true で通過する', (_label, body) => {
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body,
        files: [],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it.each([
      [
        '4 連バッククォートのフェンス内にだけ `## メモ` がある',
        VALID_BODY.replace(
          '## メモ\nなし',
          '````markdown\n```ts\nconst x = 1;\n```\n## メモ\nなし\n````',
        ),
      ],
      [
        '2 文字字下げしたコードフェンス内にだけ `## メモ` がある',
        VALID_BODY.replace('## メモ\nなし', '  ```markdown\n## メモ\nなし\n  ```'),
      ],
      [
        'HTML コメント内にだけ `## メモ` がある',
        VALID_BODY.replace('## メモ\nなし', '<!--\n## メモ\nなし\n-->'),
      ],
      [
        '英語ブロック全体が HTML コメントで囲まれている',
        VALID_BODY.replace(
          '<details>\n<summary>English</summary>',
          '<!--\n<details>\n<summary>English</summary>',
        ).replace('</details>', '</details>\n-->'),
      ],
      [
        'リスト内バッククォートフェンスを非字下げで閉じ後続の節に通常のフェンスがある',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ```bash\n  pnpm test\n```').replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '```bash\npnpm --filter @keel/cli test\n```',
        ),
      ],
      [
        'リスト内チルダフェンスを非字下げで閉じ後続の節に通常のフェンスがある',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ~~~bash\n  pnpm test\n~~~').replace(
          '- `pnpm --filter @keel/cli test`: 通過',
          '~~~bash\npnpm --filter @keel/cli test\n~~~',
        ),
      ],
      [
        'リスト内バッククォートフェンスを非字下げで閉じ後続に通常のフェンスがない',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '- ```bash\n  pnpm test\n```'),
      ],
      [
        '通常のバッククォートフェンスが閉じておらず後続の見出しが本文末尾まで取り込まれる',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '```bash\npnpm test'),
      ],
      [
        '通常のチルダフェンスが閉じておらず後続の見出しが本文末尾まで取り込まれる',
        VALID_BODY.replace('PR 規約を人手で確認していた。', '~~~bash\npnpm test'),
      ],
    ])('%s 場合は INVALID_BODY になる', (_label, body) => {
      const report = checkPrPolicy({
        title: 'ci: PR ポリシーを追加',
        body,
        files: [],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['INVALID_BODY']);
    });
  });

  describe('変更ファイル数と pnpm-lock.yaml 規約', () => {
    it('変更ファイルが 5 件ちょうどなら通過する', () => {
      const report = checkPrPolicy({
        title: 'refactor(cli): 既存ファイルを調整',
        body: VALID_BODY,
        files: [
          { path: 'packages/cli/src/a.ts', status: 'M' },
          { path: 'packages/cli/src/b.ts', status: 'M' },
          { path: 'packages/cli/src/c.ts', status: 'M' },
          { path: 'packages/cli/src/d.ts', status: 'M' },
          { path: 'packages/cli/src/e.ts', status: 'M' },
        ],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('変更ファイルが 6 件以上あると TOO_MANY_FILES になる', () => {
      const report = checkPrPolicy({
        title: 'refactor(cli): 既存ファイルを調整',
        body: VALID_BODY,
        files: [
          { path: 'packages/cli/src/a.ts', status: 'M' },
          { path: 'packages/cli/src/b.ts', status: 'M' },
          { path: 'packages/cli/src/c.ts', status: 'M' },
          { path: 'packages/cli/src/d.ts', status: 'M' },
          { path: 'packages/cli/src/e.ts', status: 'M' },
          { path: 'packages/cli/src/f.ts', status: 'M' },
        ],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['TOO_MANY_FILES']);
      expect(report.violations[0]?.message).toContain('6');
    });

    it('pnpm-lock.yaml 単独の 1 ファイル PR は通過する', () => {
      const report = checkPrPolicy({
        title: 'chore(deps): pnpm-lock.yaml を更新',
        body: VALID_BODY,
        files: [{ path: 'pnpm-lock.yaml', status: 'M' }],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('pnpm-lock.yaml が他ファイルと同居していると LOCKFILE_NOT_ISOLATED になる', () => {
      const report = checkPrPolicy({
        title: 'chore(deps): 依存を追加',
        body: VALID_BODY,
        files: [
          { path: 'package.json', status: 'M' },
          { path: 'pnpm-lock.yaml', status: 'M' },
        ],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['LOCKFILE_NOT_ISOLATED']);
      expect(report.violations[0]?.message).toContain('pnpm-lock.yaml');
    });
  });

  describe('追加実装ファイルのテスト同伴規約', () => {
    it('packages/*/src に追加された .tsx に .test.tsx があれば通過する', () => {
      const report = checkPrPolicy({
        title: 'feat(ui): Badge コンポーネントを追加',
        body: VALID_BODY,
        files: [
          { path: 'packages/ui/src/badge.type.ts', status: 'A' },
          { path: 'packages/ui/src/badge.tsx', status: 'A' },
          { path: 'packages/ui/src/badge.test.tsx', status: 'A' },
        ],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('除外対象 (type.ts / d.ts / index.ts / bin.ts / *-main.ts / src/testing/* / css) は単独追加でも通過する', () => {
      const report = checkPrPolicy({
        title: 'feat(cli): 型定義とエントリポイントを追加',
        body: VALID_BODY,
        files: [
          { path: 'packages/cli/src/sample.type.ts', status: 'A' },
          { path: 'packages/cli/src/sample.d.ts', status: 'A' },
          { path: 'packages/cli/src/index.ts', status: 'A' },
          { path: 'packages/cli/src/pr-policy-main.ts', status: 'A' },
          { path: 'packages/eslint-plugin/src/testing/helper.ts', status: 'A' },
        ],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('既存実装ファイルの変更 (M) や削除 (D) はテスト同伴を要求しない', () => {
      const report = checkPrPolicy({
        title: 'fix(cli): 既存ファイルを調整',
        body: VALID_BODY,
        files: [
          { path: 'packages/cli/src/lint.ts', status: 'M' },
          { path: 'packages/cli/src/old.ts', status: 'D' },
        ],
      })._unsafeUnwrap();
      expect(report).toEqual({ ok: true, violations: [] });
    });

    it('packages/*/src に追加された実装ファイルに対応するテストがないと MISSING_TEST_FILE になる', () => {
      const report = checkPrPolicy({
        title: 'feat(runtime): 新しいヘルパーを追加',
        body: VALID_BODY,
        files: [
          { path: 'packages/runtime/src/zebra.ts', status: 'A' },
          { path: 'packages/runtime/src/alpha.ts', status: 'A' },
        ],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual([
        'MISSING_TEST_FILE',
        'MISSING_TEST_FILE',
      ]);
      expect(report.violations[0]?.message).toContain('packages/runtime/src/alpha.ts');
      expect(report.violations[1]?.message).toContain('packages/runtime/src/zebra.ts');
    });

    it('対応テストが削除 (D) されている場合はテスト同伴とみなさない', () => {
      const report = checkPrPolicy({
        title: 'feat(runtime): 新しいヘルパーを追加',
        body: VALID_BODY,
        files: [
          { path: 'packages/runtime/src/helper.ts', status: 'A' },
          { path: 'packages/runtime/src/helper.test.ts', status: 'D' },
        ],
      })._unsafeUnwrap();
      expect(report.ok).toBe(false);
      expect(report.violations.map((v) => v.code)).toEqual(['MISSING_TEST_FILE']);
    });
  });
});

describe('parseGitHubPullRequestEvent', () => {
  it('GitHub Actions の pull_request イベント JSON から title / body / baseSha を抽出する', () => {
    const rawJson = JSON.stringify({
      action: 'opened',
      number: 42,
      pull_request: {
        title: 'ci: ワークフローを追加',
        body: VALID_BODY,
        base: { sha: VALID_SHA, ref: 'main' },
        head: { sha: VALID_SHA },
      },
    });

    const parsed = parseGitHubPullRequestEvent(rawJson)._unsafeUnwrap();
    expect(parsed).toEqual({
      title: 'ci: ワークフローを追加',
      body: VALID_BODY,
      baseSha: VALID_SHA,
    });
  });

  it('pull_request.body が null の場合は空文字として扱う', () => {
    const rawJson = JSON.stringify({
      pull_request: {
        title: 'ci: ワークフローを追加',
        body: null,
        base: { sha: VALID_SHA },
      },
    });

    const parsed = parseGitHubPullRequestEvent(rawJson)._unsafeUnwrap();
    expect(parsed.body).toBe('');
  });

  it('不正な JSON や base.sha が 40 桁 SHA でない場合は Err を返す', () => {
    expect(parseGitHubPullRequestEvent('{bad json')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
    expect(
      parseGitHubPullRequestEvent(
        JSON.stringify({
          pull_request: {
            title: 'ci: x',
            body: '',
            base: { sha: '--exec=evil' },
          },
        }),
      )._unsafeUnwrapErr().kind,
    ).toBe('InvalidArgument');
  });
});

describe('parseGitDiffNameStatus', () => {
  it('A / M / D / T / R / C の出力をファイル一覧へ変換する', () => {
    const stdout = [
      'A\tpackages/cli/src/pr-policy.ts',
      'M\teslint.config.js',
      'D\told.ts',
      'T\tscript.sh',
      'R100\tpackages/cli/src/old-name.ts\tpackages/cli/src/new-name.ts',
      'C095\tpackages/cli/src/a.ts\tpackages/cli/src/b.ts',
    ].join('\n');

    const files = parseGitDiffNameStatus(stdout)._unsafeUnwrap();
    expect(files).toEqual([
      { path: 'packages/cli/src/pr-policy.ts', status: 'A' },
      { path: 'eslint.config.js', status: 'M' },
      { path: 'old.ts', status: 'D' },
      { path: 'script.sh', status: 'T' },
      { path: 'packages/cli/src/new-name.ts', status: 'R' },
      { path: 'packages/cli/src/b.ts', status: 'C' },
    ]);
  });

  it('空文字列は空配列を返す', () => {
    expect(parseGitDiffNameStatus('\n  \n')._unsafeUnwrap()).toEqual([]);
  });

  it('未知のステータスや列数不足の行は Err を返す', () => {
    expect(parseGitDiffNameStatus('X\tfoo.ts')._unsafeUnwrapErr().kind).toBe('InvalidArgument');
    expect(parseGitDiffNameStatus('R100\tonly-one-path.ts')._unsafeUnwrapErr().kind).toBe(
      'InvalidArgument',
    );
  });
});

describe('pr-policy-main.ts エントリポイント', () => {
  const commitFiles = ({
    repoDir,
    files,
    message,
  }: {
    readonly repoDir: string;
    readonly files: readonly { readonly path: string; readonly content: string }[];
    readonly message: string;
  }): string => {
    for (const file of files) {
      const fullPath = join(repoDir, file.path);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, file.content);
    }
    runGit(repoDir, ['add', '.']);
    runGit(repoDir, [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-m',
      message,
    ]);
    return runGit(repoDir, ['rev-parse', 'HEAD']);
  };

  const initRepoWithMergeCommit = ({
    prFiles,
    extraBaseFiles = [],
  }: {
    readonly prFiles: readonly { readonly path: string; readonly content: string }[];
    readonly extraBaseFiles?: readonly { readonly path: string; readonly content: string }[];
  }): { readonly repoDir: string; readonly baseSha: string } => {
    const repoDir = createTempDir();
    runGit(repoDir, ['init', '-b', 'main']);
    const baseSha = commitFiles({
      repoDir,
      files: [{ path: 'README.md', content: '# test\n' }],
      message: 'init',
    });

    runGit(repoDir, ['checkout', '-b', 'pr']);
    commitFiles({ repoDir, files: prFiles, message: 'pr' });

    runGit(repoDir, ['checkout', 'main']);
    if (extraBaseFiles.length > 0) {
      commitFiles({ repoDir, files: extraBaseFiles, message: 'advance base' });
    }
    runGit(repoDir, [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      'merge',
      '--no-ff',
      'pr',
      '-m',
      'merge pr',
    ]);
    return { repoDir, baseSha };
  };

  it('Node 26 でビルドなし直接実行でき、規約を満たす PR は終了コード 0 と JSON を返す', () => {
    const { repoDir, baseSha } = initRepoWithMergeCommit({
      prFiles: [
        { path: 'packages/cli/src/sample.ts', content: 'export const x = 1;\n' },
        { path: 'packages/cli/src/sample.test.ts', content: 'export const t = 1;\n' },
      ],
    });
    const eventPath = join(repoDir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title: 'feat(cli): サンプルを追加',
          body: VALID_BODY,
          base: { sha: baseSha },
        },
      }),
    );

    const run = spawnSync(process.execPath, [prPolicyMainPath], {
      cwd: repoDir,
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
      encoding: 'utf8',
    });

    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, violations: [] });
  });

  it('PR の分岐後に base へ 6 ファイルが入っても、イベントの古い base.sha に引っ張られず PR 差分だけを検査する', () => {
    const { repoDir, baseSha } = initRepoWithMergeCommit({
      prFiles: [
        { path: 'packages/cli/src/sample.ts', content: 'export const x = 1;\n' },
        { path: 'packages/cli/src/sample.test.ts', content: 'export const t = 1;\n' },
      ],
      extraBaseFiles: [
        { path: 'docs/a.md', content: 'a\n' },
        { path: 'docs/b.md', content: 'b\n' },
        { path: 'docs/c.md', content: 'c\n' },
        { path: 'docs/d.md', content: 'd\n' },
        { path: 'docs/e.md', content: 'e\n' },
        { path: 'docs/f.md', content: 'f\n' },
      ],
    });
    const eventPath = join(repoDir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title: 'feat(cli): サンプルを追加',
          body: VALID_BODY,
          base: { sha: baseSha },
        },
      }),
    );

    const run = spawnSync(process.execPath, [prPolicyMainPath], {
      cwd: repoDir,
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
      encoding: 'utf8',
    });

    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, violations: [] });
  });

  it('違反がある PR は終了コード 1 と違反一覧 JSON を標準出力に返す', () => {
    const { repoDir, baseSha } = initRepoWithMergeCommit({
      prFiles: [{ path: 'packages/cli/src/no-test.ts', content: 'export const x = 1;\n' }],
    });
    const eventPath = join(repoDir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title: 'bad title',
          body: VALID_BODY,
          base: { sha: baseSha },
        },
      }),
    );

    const run = spawnSync(process.execPath, [prPolicyMainPath], {
      cwd: repoDir,
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
      encoding: 'utf8',
    });

    expect(run.status).toBe(1);
    const parsed = PrPolicyReportSchema.safeParse(JSON.parse(run.stdout));
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.ok : true).toBe(false);
    expect(parsed.success ? parsed.data.violations.map((v) => v.code) : []).toEqual([
      'INVALID_TITLE',
      'MISSING_TEST_FILE',
    ]);
  });

  it('HEAD がマージコミットでない場合は終了コード 1 と InvalidArgument エラー JSON を返す', () => {
    const repoDir = createTempDir();
    runGit(repoDir, ['init', '-b', 'main']);
    const baseSha = commitFiles({
      repoDir,
      files: [{ path: 'README.md', content: '# test\n' }],
      message: 'init',
    });
    commitFiles({
      repoDir,
      files: [
        { path: 'packages/cli/src/sample.ts', content: 'export const x = 1;\n' },
        { path: 'packages/cli/src/sample.test.ts', content: 'export const t = 1;\n' },
      ],
      message: 'linear commit',
    });
    const eventPath = join(repoDir, 'event.json');
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          title: 'feat(cli): サンプルを追加',
          body: VALID_BODY,
          base: { sha: baseSha },
        },
      }),
    );

    const run = spawnSync(process.execPath, [prPolicyMainPath], {
      cwd: repoDir,
      env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
      encoding: 'utf8',
    });

    expect(run.status).toBe(1);
    const parsed = EntrypointErrorOutputSchema.safeParse(JSON.parse(run.stdout));
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.error.kind : '').toBe('InvalidArgument');
  });

  it('GITHUB_EVENT_PATH が未設定のときは終了コード 1 とエラー JSON を返す', () => {
    const repoDir = createTempDir();
    const { GITHUB_EVENT_PATH: _unused, ...envWithoutEvent } = process.env;

    const run = spawnSync(process.execPath, [prPolicyMainPath], {
      cwd: repoDir,
      env: envWithoutEvent,
      encoding: 'utf8',
    });

    expect(run.status).toBe(1);
    const parsed = EntrypointErrorOutputSchema.safeParse(JSON.parse(run.stdout));
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.error.kind : '').toBe('InvalidArgument');
  });
});
