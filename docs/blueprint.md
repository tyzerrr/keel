# keel Architecture & Operations Blueprint

> **最終更新**: 2026-12-30
> **対象**: B2B 業務 Web アプリの自律型 AI 受託開発基盤 `keel`
> **正本リポジトリ**: `tyzerrr/keel`（PoC 実験場: `tyzerrr/keel-poc`）

---

## 1. ビジョンと基本思想

### ゴール
B2B 業務 Web アプリの受託開発において、**人間はクライアントとの要件・期待値確認と非同期の進捗確認（ゲート）に集中**し、実装・レビュー・マージ・QA・セキュリティ検証・負荷テスト・デプロイを **AI が自律的に高品質で回し続ける開発基盤 `keel`** を構築する。

### 設計原則（Lauren Tan `@poteto` / `pstack` の思想を受託開発に特化）

1. **Trust first, then parallel（信頼が先、並列化は後）**
   - ガードレールと検証基盤が固まる前に並列数を上げると Slop（低品質コード）を量産するだけ。まず 1 レーンで完全に信頼できる仕組みを作る。
2. **強制力の逆ピラミッド（強い順に落とす）**
   ```
   1. コード構造・型設計（間違ったコードをコンパイル不能にする）
   2. 静的解析（Lint / 依存関係チェック / 型 / CI）
   3. 実環境での検証（実 DB + 実ブラウザで動かした証拠を出す）
   4. 文章（Playbook / Skill）
   5. 人間レビュー（最後の手段）
   ```
3. **1 ミス = 1 ルール（ラチェット運用）**
   - Agent のミスを見つけたら、`AGENTS.md` に注意書きを足さない。独自 Lint ルールや共通部品を追加し、全案件へ配布して二度と同じミスが起きない構造にする。
4. **決定的な処理は CLI、判断だけ Agent**
   - `keel` CLI は **LLM を一切呼ばない**。すべてのコマンドは `--json` 純粋 JSON 出力に対応し、人間・Agent・CI が同じコマンドを実行する。
5. **「A案とB案どっち？」を構造で消す**
   - **How（作り方）の迷い**：固定スタック・固定構造・Lint で選択肢自体を消す。
   - **What（細かい業務仕様）の迷い**：B2B 標準デフォルト仕様をコードと型に内蔵し、着工前に 1 回だけ抜け漏れを一括質問する。開発中は可逆な判断で人間に聞かず、安全側で仮決定して PR 本文の `Assumptions` に記録する。
6. **腐るドキュメントを作らない**
   - 手書きの仕様書やコード内コメントは原則禁止（Lint で強制）。要件の正本は **Linear Issue**、アプリの地図はコードから自動生成する **Feature Map（JSON）** に統一する。

### やらないと決めたこと（削ぎ落とした機能）

| 廃止・保留項目 | 理由と代替手段 |
|---|---|
| `spec.yaml` / `keel spec check` | **廃止**。仕様の置き場を増やすと仕様変更のたびに同期（お守り）が発生する。要件と受け入れ条件は Linear Issue に一本化。 |
| PostgreSQL RLS | **不採用**。マルチテナント分離は `scopedRepo(ctx)`＋生 `db` 禁止 Lint＋自動テストの多重防御で担保する。 |
| AWS Amplify（Backend / Hosting） | **不採用**。B2B の PostgreSQL / 業務ロジック / バッチと合わず、Hosting も同一オリジン `/api/*`・Node 26 自由度・デプロイロック制御で **S3 + CloudFront + ECS + RDS（Terraform）** に劣るため。 |
| `keel dispatch` / 自前 Dispatcher | **今は作らない**。まず Linear のステータス遷移や標準の自動化連携で回す。並列 3〜5 以上でロック競合が実証されてから薄い排他制御を検討。 |
| GitHub Merge Queue | **1〜2 並列では不要**。Branch Protection + GitHub Auto-merge で開始し、3 並列以上になった時点で GitHub 標準設定を ON にする。 |

---

## 2. 確定した技術スタック

### 案件アプリ（全案件で固定）

| レイヤー | 技術 | 補足・規約 |
|---|---|---|
| ランタイム | **Node.js 26** + **pnpm 12**（Nix `flake.nix` 固定） | ローカル・CI・本番コンテナすべて 26 で完全統一 |
| Frontend | React 19 + Vite + TanStack（Router / Query / Table） | `@keel/ui` 共通部品経由・`staticData` 型必須化を強制 |
| Backend | Hono + `@hono/zod-openapi` + Zod | OpenAPI スキーマをコードから自動生成 |
| DB / ORM | PostgreSQL + Drizzle ORM | **RLS なし**。`scopedRepo(ctx)` + 複合 FK + 自動テストの 3 重防御 |
| 非同期ジョブ | pg-boss（PoC 検証対象） | Postgres 上で完結させ運用対象を減らす |
| インフラ | AWS 東京（**CloudFront + S3 / ECS Fargate / RDS**） | Terraform + ecspresso。AWS Organizations でクライアント×環境ごとにアカウント分離 |
| 認証・決済 | 日本 B2B 向けプリセット（後続整備） | WorkOS / Cognito / Stripe / GMO-PG から案件選定 |

### B2B デフォルト業務仕様（Markdown ではなくコード・型・Lint に内蔵）

| デフォルト仕様 | 機械強制の方法 |
|---|---|
| 削除は論理削除 | 共通テーブル定義に `deletedAt` を必須化。生の `db.delete()` を Lint で禁止 |
| 日時は UTC 保存・JST 表示 | DB は `timestamptz` のみ許可（Lint）。UI は `<DateTime>` 部品必須、生 `Date` 整形を禁止 |
| 税計算は切捨て | テンプレート内蔵の `Money` / `calcTax()` ユーティリティ経由を強制 |
| 一覧は 20 件ページネーション | 共通 `PaginationSchema`（`default(20)`）+ 共通テーブル部品を必須化 |
| 同時更新は楽観ロック | 全テーブルに `version` カラムを持ち、`scopedRepo.update(ctx, id, expectedVersion, data)` の型引数で必須化 |
| エラー時はトースト＋項目別エラー | 共通 API エラー型 + `useAppMutation` フックに内蔵 |

### `keel` 本体コーディング・CLI・Lint スタック

| 領域 | 技術・ポリシー | 補足 |
|---|---|---|
| コーディング規約 | **関数型・値ベース設計**（`eslint-plugin-functional`） | `class` / `this` / `throw` 禁止（テストのみ `throw` 許可）。失敗は **`neverthrow` の `Result`**＋プレーンオブジェクトのドメインエラー、型は `*.type.ts` 分離＋**Newtype（Branded Type）** |
| CLI 基盤 | Nix (`flake.nix`) / pnpm 12 workspace / bun / Node.js 26 | `allowBuilds` 許可リスト方式 |
| ビルド・CLI・テスト | tsdown / gunshi（`renderHeader: null`） / Vitest | 純粋 JSON 出力・LLM 非依存 |
| Lint 統合（`keel lint`） | Biome（フォーマットのみ） / oxlint（主力） / `@keel/eslint-plugin`（独自ルール） / dependency-cruiser / ls-lint /（後続 tflint・squawk） | 1 コマンドで全ツールを実行・集約 |

### AI ＆ SaaS 運用基盤

- **ワーカー（実装・QA Agent）**：ローカル PoC は Cursor（**Grok 4.7**）を基準とし、クラウド実行基盤・ワーカーモデルは Stage 3〜4 の検証を通じて選定（Linear 連携 ＋ `pstack` ベース Playbook）
- **`keel` 基盤開発**：最強フロンティアモデル（Neon / Opus / Fable 等）＋ Claude Security プラグイン
- **レビュー・CI**：CodeRabbit、GitHub（Branch Protection / Auto-merge / Renovate / Blacksmith ランナー）
- **デザイン・監視**：Figma MCP、Sentry、CloudWatch

---

## 3. `keel` CLI の責務とモノレポ構成

### `keel` CLI コマンド一覧（全コマンド `--json` 純粋 JSON 対応・LLM 非依存）

| フェーズ | コマンド | 役割 |
|---|---|---|
| **最優先（Stage 1）** | `keel lint [--fix] [--json]` | Biome / oxlint / ESLint（`@keel/eslint-plugin`） / dependency-cruiser / ls-lint を一括実行 |
| | `keel verify [--json]` | 型チェック + `keel lint` + ユニット/API テスト + OpenAPI 差分チェックを一括実行（PR 必須ゲート） |
| | `keel featuremap [--json]` | Router + OpenAPI + `testId` を静的解析し、アプリの地図 JSON を自動生成 |
| | `keel qa run [--json]` | 隔離 QA DB 準備 → アプリ起動 → Playwright 実行（シード投入・改ざん検証） → 証跡回収 → 後片付け |
| | `keel qa report [--json]` | `keel qa run` の結果から PR コメント用の QA レポートを生成（`--post-pr` で PR へ投稿） |
| **開発効率化（Stage 2〜3）** | `keel rule new <name>` | `packages/eslint-plugin` に独自 Lint ルール + RuleTester の TDD 雛形を生成 |
| | `keel new <project>` | `templates/app` から案件リポジトリを初期生成 |
| | `keel gen feature <name>` | 固定アーキテクチャ規約に沿った Feature 雛形ファイル一式を生成 |
| **Security / 負荷 / Infra（Stage 5）** | `keel security static` | Semgrep + Gitleaks + Trivy（依存関係・Terraform IaC）を実行 |
| | `keel security dast <url>` | Schemathesis + OWASP ZAP + Nuclei を実行 |
| | `keel loadtest <url>` | k6 シナリオを実行し SLO 閾値を判定 |
| | `keel infra init/plan/apply` | 固定 AWS 構成の Terraform 配置・安全実行 |
| | `keel deploy <stg\|prod>` | SPA（S3+CloudFront）と API/Worker（ecspresso → ECS）をデプロイ |

### `keel` モノレポ内パッケージ構成

| パッケージ | 役割 | 案件への届き方 |
|---|---|---|
| `packages/cli` | `keel` CLI 本体 | パッケージ／ローカルリンク配布 |
| `packages/eslint-plugin` | 独自 Lint ルール（生 `db` 禁止、物理 `delete` 禁止、生フォーム要素禁止、静的 `testId` / `staticData`、UTC `timestamptz`、生 Date 整形禁止、コメント禁止） | `@keel/eslint-plugin` |
| `packages/config` | Biome / oxlint / ESLint / tsconfig / dependency-cruiser / ls-lint 共有 Preset | `@keel/config` |
| `packages/runtime` | `scopedRepo`、論理削除・楽観ロック基盤、`Money`/`calcTax`、`PaginationSchema`、`neverthrow` Result・ドメインエラー型・Newtype | `@keel/runtime` |
| `packages/ui` | `testId` 必須の共通 UI 部品（`<Button>`, `<TextField>`, `<Select>`, `<Table>`, `<Modal>`, `<DateTime>` 等） | `@keel/ui` |
| `packages/e2e` | Playwright 共通フィクスチャ（`createKeelTest`、QA 認証バイパス、決定論的シード、暗黙エラー自動失格） | `@keel/e2e` |

---

## 4. Feature Map と QA 自動化アーキテクチャ

### Feature Map の実装方式（静的解析による自動生成・ドリフトゼロ）

1. **アプリコードに型と Lint で「地図の材料」を強制**
   - **ルート（TanStack Router）**：全ルートに `staticData: { featureId, title, allowedRoles, seedScenario }` を型必須・静的リテラル限定で宣言
   - **UI（React）**：`@keel/ui` の操作可能部品に `testId` prop を型必須化し、画面コードでの生 `<button>`/`<input>`/`<select>`/`<textarea>` を Lint で禁止
   - **API（Hono）**：`@hono/zod-openapi` + `requireRole([...])` でエンドポイントとロールを宣言
2. **`keel featuremap` が AST 解析（`ts-morph`）で決定論的 JSON を 1 秒未満で出力**
3. **責務の境界（重要）**
   - **Feature Map（JSON）＝ 今アプリにある構造の地図（As-Is）**。自動生成のため絶対に陳腐化しない。
   - **本来あるべき業務仕様（To-Be）＝ Linear Issue（Stage 1〜2 のローカル PoC では粗い `SPEC.md`）＋ Figma**。仕様乖離は「独立 QA Agent による検証＋人間の非同期確認」で防ぐ。

### 隔離 QA 環境（低コスト・高並列）

- **PR 単位の QA 環境では AWS RDS を立てない（追加課金 0 円）**。
- Stage 1 は Docker Postgres + Playwright で開始し、Stage 2 で Docker に依存しない隔離 QA Postgres（Nix PostgreSQL ネイティブ起動等）をローカルで組み込んで検証したうえで、Stage 3 以降のクラウド実行環境（コンテナ内ネイティブ起動）へテスト無改修で段階移行する。
- **暗黙エラーの自動失格**：Playwright 実行中に `console.error` / `pageerror` / 予期しない `5xx` API が 1 件でも出たら即 QA 失敗。

### 2 層 QA ＋ フィードバックループ

1. **第 1 層：実装 Agent の自己検証（PR 作成前）**
   - `keel verify` を通し、自分の変更箇所を実ブラウザで最小動作確認＋証跡取得して PR を作成。
2. **第 2 層：独立 QA Agent（別コンテキスト・別セッション）**
   - 入力：仕様（Linear Issue / `SPEC.md`）+ `featuremap.json` + PR diff（実装会話履歴は見せない）
   - 正常系・異常系・権限（BFLA）・マルチテナント越え（IDOR）・境界値・発散ケース（連打、ブラウザバック、途中リロード、楽観ロック競合）を設計・実行
   - 失敗時は再現手順＋失敗テスト＋スクショ/ログを実装 Agent へ差し戻し（**QA テストの assert 改変は禁止**、最大 3 回リトライ、超過時は人間へエスカレーション）
   - 見つかったニッチなバグは **恒久 Playwright 回帰テスト** または **Property-Based Test（`fast-check`）** として資産化。
3. **レビュー・QA 合格後の自動マージと人間判断ゲート**
   - PoC（`keel-poc` 等）でも Backend PR を含め、コードレビュー（`mergable`）を通過し、独立 QA の判定（`keel qa report --json` の `verdict`）が `passed` の PR は人間の個別レビュー待ちにせず自動マージして先へ進める。
   - `@pending:A<n>`（金額・権限・テナント・不可逆削除に関する仮決定）や `ASSUMPTION_MISSING` / `ESCALATE` が残る場合は、人間の判断ゲートで止める。
   - それ以外の理由（権限マトリクスの判定不能・未実施・必須 0 件・観測不能）で `passed_with_pending` になった PR は自動マージせず、独立 QA へ差し戻して検証の穴を埋める。

### Fuzz Swarm QA とタイミング制御（ECS 入れ替え問題への対策）

- **普段の PR マージ**：各 PR の隔離環境で PR 単位 QA → マージ → Staging 自動デプロイ
- **Fuzz Swarm QA**：
  - **夜間バッチ / RC 作成時**：特定 commit SHA を固定し、各 Fuzz Agent コンテナ内でアプリ＋ローカル Postgres を起動して並列実行（ECS 影響ゼロ）
  - **本番リリースゲート時**：Staging 自動デプロイを一時ロックし、固定状態の AWS Staging 上で最終検証を実施

---

## 5. セキュリティ検証・負荷テスト設計（Enterprise なし・4 層防御）

**「定番攻撃・ファジング＝ガードレールなしの専用 OSS ツール」「認可・業務ロジック破綻＝AI ホワイトボックス防御テスト」** で分業する。

- **第 1 層：静的スキャン（PR ごと）**：Semgrep / Gitleaks / Trivy（依存関係・Terraform IaC）/ `@keel/eslint-plugin`
- **第 2 層：動的スキャン / DAST（リリースゲート）**：Schemathesis（OpenAPI ベース Property-Based ファジング）/ OWASP ZAP / Nuclei
- **第 3 層：AI ホワイトボックス監査＆認可防御テスト**：Claude Security プラグイン ＋ 独立セキュリティ検証 Agent（IDOR / BFLA / レースコンディション / エラー情報漏洩の防御回帰テスト生成）
- **第 4 層：負荷テスト（Staging＝本番ミラー）**：k6（`p95 < 500ms`・エラー率 `< 0.1%`・RDS CPU `< 70%` 等の SLO 閾値固定、VU/RPS 上限ハードコード、実行後に Staging DB を決定論的シードへ復元）

---

## 6. 4 段階 PoC ロードマップ ＋ Staging リリースゲート

Stage 1〜2 はミニ請求書管理アプリ（`keel-poc`）、Stage 3〜4 はクラウド検証用の新規ベンチマーク題材（Stage 3・Stage 4 で同一題材）に切り替え、**1 ステージにつき変数を 1 つだけ増やして**品質・自律性・介入回数を切り分け検証したうえで、実案件投入前に Stage 5 の Staging リリースゲートを通す。

| Stage | 題材 | 新たに増やす変数 | 実行構成 | 主な検証ポイント |
|---|---|---|---|---|
| **Stage 1** | ミニ請求書管理アプリ（`keel-poc`） | 業務機能実装＋独立 QA ループ（ローカル 1 並列） | ローカル Agent（実装 1 / 独立 QA 1）→ 安定後にローカル Orchestrator 自動化 | 本番ログイン認証等は後回しにし、型・Lint・`keel verify`・独立 QA ループ上で中心業務機能（取引先管理 → 請求書管理）の自律収束、`Assumptions` 記録、QA assert 改変なしでの修正収束、介入ログのラチェット還元を確認。レビュー・QA 合格 PR は人間レビュー待ちにせず自動マージして進行 |
| **Stage 2** | ミニ請求書管理アプリ（`keel-poc` 継続） | 本番運用準備の組み込み（ローカル継続・1 並列） | ローカル Agent ＋ ローカル Orchestrator（1 並列） | 本番ログイン認証、`../keel` ローカルリンクに依存しないアプリへの配布方式、Docker に依存しない隔離 QA Postgres 起動などを順次組み込んで検証 |
| **Stage 3** | クラウド検証用の新規題材 | クラウド実行環境＋課題連携（クラウド 1 並列） | クラウド Agent（実装 1 / QA 1） | 複数 Agent の競合を入れず、クラウド実行環境固有の要因（環境構築・DB 起動・Linear 等の課題連携）だけを切り分けて検証 |
| **Stage 4** | Stage 3 と同一の新規題材 | 複数 Agent 並列実行（クラウド複数並列） | クラウド Agent 複数並列（実装複数 / 独立 QA 複数） | タスクの取り合い・ジョブキュー／排他管理・マージ競合（GitHub Merge Queue 等の要否）だけを切り分けて検証（最初から自前 Dispatcher は作らず Linear のステータス遷移等で開始し、競合観測後に薄い排他制御を追加） |
| **Stage 5** | Staging リリース候補 | 本番ミラー AWS Staging リリースゲート | AWS Staging（S3 + CloudFront / ECS Fargate / RDS） | 実案件投入前の最終検証として、Fuzz Swarm・DAST（Schemathesis / OWASP ZAP / Nuclei）・AI ホワイトボックス認可監査・k6 負荷テストを実施 |
