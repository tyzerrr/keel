import { defineConfig } from 'eslint/config';
import {
  crossCuttingConfigs,
  newExemptionConfigs,
} from './packages/config/presets/eslint-base.mjs';

export const exemptions = [
  {
    files: ['packages/runtime/src/idempotency.ts'],
    exempt: { rule: '@keel/no-raw-db' },
    reason: '生の db を包んで隠す側の実装なので、ここだけは db を直接呼ぶ。',
  },
  {
    files: ['packages/runtime/src/idempotency.test.ts', 'packages/runtime/src/scoped-repo.test.ts'],
    exempt: { rule: '@keel/no-raw-db' },
    reason: 'リポジトリを通さずに行の中身を確かめるため、テストから実 DB を直接読む。',
  },
  {
    files: ['packages/runtime/src/http-error.ts'],
    exempt: { rule: '@keel/no-to-prefix-functions', names: ['toHttpResponse'] },
    reason: 'アプリが使っている公開 API の名前なので変えない。',
  },
  {
    files: ['packages/ui/src/api-error.ts'],
    exempt: { rule: '@keel/parse-returns-result', names: ['parseApiError'] },
    reason: '解析に失敗しても ApiError へ畳み込むため、Result を返す必要がない。',
  },
  {
    files: [
      'packages/cli/src/cli.ts',
      'packages/cli/src/pr-policy-main.ts',
      'packages/cli/src/runner.ts',
    ],
    exempt: { rule: '@keel/no-ambient-inputs' },
    reason: 'CLI の入口とプロセス起動の境界で、時刻と環境変数を読んで内側へ渡す。',
  },
  {
    files: ['packages/e2e/src/keel-test.ts'],
    exempt: { rule: '@keel/no-ambient-inputs' },
    reason: 'Playwright フィクスチャの入口で、接続先の環境変数と冪等キーの乱数を読む。',
  },
  {
    files: ['packages/runtime/src/idempotency.ts', 'packages/ui/src/use-app-mutation.ts'],
    exempt: { rule: '@keel/no-ambient-inputs' },
    reason: '現在時刻と冪等キーの既定値をここで 1 度だけ作り、呼び出し側は差し替えられる。',
  },
  {
    files: ['packages/cli/src/runner.test.ts'],
    exempt: { rule: '@keel/no-real-time-wait-in-tests' },
    reason: '実際の子プロセスの終了を待つため、偽のタイマーを使えない。',
  },
  {
    files: ['packages/e2e/src/keel-test.test.ts'],
    exempt: { rule: '@keel/no-real-time-wait-in-tests' },
    reason: 'レスポンス本文の到着の遅れを実時間で再現している。',
  },
  {
    files: ['packages/cli/src/runner.test.ts'],
    exempt: { rule: '@keel/no-blind-async-wait-in-tests' },
    reason: '子プロセスの終了を知らせるイベントがなく、間隔を空けて生存を確かめる。',
  },
  {
    files: ['packages/e2e/src/keel-test.test.ts'],
    exempt: { rule: '@keel/no-blind-async-wait-in-tests' },
    reason: 'レスポンス本文の到着の遅れを実時間で再現している。',
  },
  {
    files: ['packages/runtime/src/idempotency.test.ts'],
    exempt: { rule: '@keel/no-blind-async-wait-in-tests' },
    reason: 'ミューテックスの待ち行列が進む順序を、マイクロタスク 1 回分の待機で確かめている。',
  },
  {
    files: ['packages/e2e/src/keel-test.type.ts'],
    exempt: { group: 'no-zod-passthrough' },
    reason:
      'シード結果の未知のキーを受け入れている。QA Agent の開発が落ち着いたら .strict() へ直す。',
  },
  {
    files: ['packages/runtime/src/pagination.type.ts'],
    exempt: { group: 'no-zod-preprocess' },
    reason:
      'PaginationQuerySchema が数値・文字列両対応に z.preprocess を使っている。runtime の改修レーンで z.union と .pipe() へ置き換えて外す。',
  },
  {
    files: ['packages/cli/src/verify.ts', 'packages/cli/src/verify-web-bundle.ts'],
    exempt: { group: 'no-create-require' },
    reason:
      'パッケージ解決パスの検査に createRequire(fromFile).resolve.paths を使っている（require 実行はしていない）。',
  },
  {
    files: ['packages/e2e/src/keel-test.test.ts'],
    exempt: { group: 'no-create-require' },
    reason:
      'Playwright CLI のパス解決に createRequire(import.meta.url).resolve を使っている。QA スレッド担当ファイルのため変更せず免除する。',
  },
  {
    files: ['packages/runtime/src/scoped-repo.type.ts'],
    exempt: { group: 'no-partial' },
    reason:
      'AtLeastOne<T> ユーティリティ型の定義で Partial<Omit<T, K>> を使っている。別レーンが書き換え中のため変更せず免除する。',
  },
  {
    files: ['packages/runtime/src/http.ts', 'packages/runtime/src/scoped-repo.ts'],
    exempt: { group: 'no-runtime-type-escape' },
    reason:
      'フレームワーク境界の内部実装で Reflect / Proxy / Object.defineProperty / Object.assign を使っている。Wave 4 の作り直しで消す予定。',
  },
  {
    files: ['packages/cli/src/featuremap-routes.ts'],
    exempt: { rule: '@keel/no-same-type-positional-params' },
    reason: '呼び出し側の変更が広がるため、オブジェクト引数への書き換えは掃除レーンで行う。',
  },
  {
    files: ['packages/cli/src/qa-guard.ts', 'packages/e2e/src/keel-test.ts'],
    exempt: { rule: '@keel/no-same-type-positional-params' },
    reason: 'QA Agent が開発中のファイル。開発が落ち着いたらオブジェクト引数へ書き換える。',
  },
  {
    files: ['packages/runtime/src/qa-seed.test.ts'],
    exempt: { group: 'no-zod-custom-without-validator' },
    reason:
      'QA スレッド担当ファイルの既存違反（144 行目の z.custom<SeedManifest>()）。検証関数付きへ改修したら免除を外す。',
  },
  {
    files: ['packages/ui/src/api-request.test.ts'],
    exempt: { group: 'no-zod-custom-without-validator' },
    reason:
      '所有外のテストファイルの既存違反（220 行目の循環参照テスト用 z.custom<string>()）。検証関数付きへ改修したら免除を外す。',
  },
  {
    files: ['packages/runtime/src/qa-protocol.type.ts'],
    exempt: { group: 'no-qa-auth-protocol-literals' },
    reason: 'QA 認証のヘッダー名・Cookie 名の定数の定義元。',
  },
  {
    files: ['packages/e2e/src/qa-session.ts'],
    exempt: { group: 'no-qa-auth-protocol-literals' },
    reason:
      'QA スレッド担当ファイル。QA スレッドが @keel/runtime/qa-protocol の import へ切り替えたら消す。',
  },
  {
    files: [
      'packages/runtime/src/keel-route-response.ts',
      'packages/runtime/src/keel-route-response.test.ts',
    ],
    exempt: { group: 'no-zod-coerce-option' },
    reason:
      '応答スキーマの変換検査で Zod 内部定義の coerce プロパティを検証・テストする実装とテスト（所有外）。',
  },
];

export const newRepositoryEslintConfig = (rows) =>
  defineConfig(
    {
      ignores: ['**/dist/**', '**/node_modules/**'],
    },
    crossCuttingConfigs,
    {
      linterOptions: {
        noInlineConfig: true,
        reportUnusedDisableDirectives: 'error',
      },
    },
    newExemptionConfigs(rows),
  );

export default newRepositoryEslintConfig(exemptions);
