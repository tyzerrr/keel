# AGENTS.md

このリポジトリは、B2B 業務 Web アプリの自律型 AI 受託開発基盤 **`keel`** の本体です。
このリポジトリで作業するすべての AI Agent は、実装・レビュー・設計判断において以下の方針を前提として動いてください。

詳細な全体設計は [docs/blueprint.md](./docs/blueprint.md)（人間閲覧用 HTML 版は `docs/blueprint.html`）を正本とします。

---

## 1. コンセプトとリポジトリの役割

- **ゴール**：人間は要件・期待値確認と非同期ゲート確認に集中し、実装・レビュー・QA・セキュリティ・負荷テスト・デプロイを AI が高品質に自律完走できる「決定的なレール」を提供する。
- **2 リポジトリ運用**
  - `tyzerrr/keel`（このリポ）：基盤本体（`@keel/runtime`, `@keel/ui`, `@keel/e2e`, `@keel/eslint-plugin`, `@keel/config`, `@keel/cli` 等）。最強モデル（Neon / Opus / Fable 等）＋人間で厳格に開発する。
  - `tyzerrr/keel-poc`：Stage 1〜5 の PoC 実験場（ミニ請求書管理アプリ）。本番ワーカーと同じモデル（Cursor の Grok 4.7）をレールの上で走らせ、見つかったミスを `keel` へ還元する。

---

## 2. 設計原則（必ず守る思想）

1. **強制力の逆ピラミッド（強い手段から順に落とす）**
   1. コード構造・型設計（間違ったコードをコンパイル不能にする）
   2. 静的解析（Lint / 依存関係チェック / 型 / CI）
   3. 実環境での検証（実 DB + 実ブラウザで動かした証跡を出す）
   4. 文章（Playbook / Skill）
   5. 人間レビュー（最後の手段）
2. **Trust first, then parallel（信頼が先、並列化は後）**
   - 1 並列で安定しない仕組みは並列化しない。
3. **1 ミス = 1 ルール（ラチェット運用）**
   - Agent のミスを注意書き（Markdown）で抑え込まない。型・Runtime・UI 部品・Lint ルールに落として再発を構造的に防ぐ。
4. **決定的な処理は CLI、判断だけ Agent**
   - `keel` CLI は **LLM を一切呼ばない**。全コマンドは `--json` で純粋な JSON を出力し、人間・Agent・CI が同一コマンドを実行する。
5. **腐るドキュメントを作らない**
   - 手書きの仕様書・コード内コメントは原則禁止（Lint で強制）。要件の正本は Linear Issue、アプリの地図はコードから AST 抽出する `featuremap.json` とする。

---

## 3. やらないと決めたこと（Non-Goals）

以下を勝手に復活・導入しないでください：

- **`spec.yaml` / 仕様同期チェック**：廃止。要件の正本は Linear Issue に一本化。
- **PostgreSQL RLS**：使わない。マルチテナント分離は `scopedRepo(ctx)`＋生 `db` 禁止 Lint＋自動テストの多重防御で担保する。
- **AWS Amplify（Backend / Hosting とも）**：使わない。インフラは **CloudFront + S3（SPA）＋ ECS Fargate（API/Worker）＋ RDS** を Terraform + ecspresso で統一する（同一オリジン `/api/*`・Node 26 自由度・CI デプロイ制御のため）。
- **自前 Dispatcher / 初期からの Merge Queue**：まずは Cursor 標準の Linear 連携・Automations と Branch Protection / Auto-merge で始め、並列競合が実証されてから検討する。

---

## 4. `keel` 本体の開発・コーディングポリシー

- **ランタイム統一**：`Nix (flake.nix)`・`engines.node`・`@types/node`・本番コンテナはすべて **Node.js 26** + **pnpm 12** で統一する。
- **関数型・値ベース設計**（`eslint-plugin-functional` で強制）
  - `class` 禁止（`functional/no-classes`）
  - `this` 禁止（`functional/no-this-expressions`）
  - プロダクションコードでの `throw` 禁止（`functional/no-throw-statements`、テストファイルのみ許可）
  - 失敗は例外ではなく **`neverthrow` の `Result`** とプレーンオブジェクトのドメインエラーで返す。
  - 型定義は `*.type.ts` へ分離し、**Newtype（Branded Type）** で ID・金額・ロール等のプリミティブ取り違えをコンパイル時に防ぐ。
- **テスト方針**
  - Vitest を使用し、独自 ESLint ルールは必ず `RuleTester` による TDD（valid / invalid 両方）を書く。
- **CLI 方針（`packages/cli`）**
  - `gunshi` + `tsdown` で構築し、標準出力に余計な装飾ヘッダを出さず（`renderHeader: null`）、`--json` 出力がそのまま `JSON.parse` / `jq` できることを保証する。
- **PR 方針（`create-pr` スキル準拠）**
  - 1 PR あたり **5 ファイル以内** を基準とし、超過する場合は Stacked PR に分割する（`pnpm-lock.yaml` は独立 1 ファイル PR に分離）。
  - 1 PR = 1 変更意図を厳守する。

---

## 5. パッケージ構成とコマンド

| パッケージ | 責務 |
|---|---|
| `packages/runtime` | テナント分離リポジトリ・論理削除・楽観ロック・金額/税切捨て・ページネーション・ドメインエラー基盤 |
| `packages/ui` | `testId` 必須の共通 UI 部品（JST 固定 `<DateTime>`・ページネーション内蔵 `<Table>`・Toast / Mutation） |
| `packages/e2e` | Playwright 共通フィクスチャ（`console.error` / `pageerror` / `5xx` 自動失格・テナント/ロール切替） |
| `packages/eslint-plugin` | 独自ガードレール Lint ルール群（`RuleTester` TDD 必須） |
| `packages/config` | Biome / oxlint / ESLint / dependency-cruiser / ls-lint / tsconfig 共有プリセット |
| `packages/cli` | `keel` CLI 本体（`lint` / `verify` / `featuremap` 等、LLM 非依存） |

### よく使うコマンド
- `pnpm build` — 全パッケージビルド
- `pnpm typecheck` — 全パッケージ型チェック
- `pnpm test` — 全パッケージ Vitest 実行
