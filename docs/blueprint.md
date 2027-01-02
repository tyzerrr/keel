# keel Architecture & Operations Blueprint

> **最終更新**: 2026-12-31
> **対象**: B2B 業務 Web アプリの自律型 AI 受託開発基盤 `keel`
> **正本リポジトリ**: `tyzerrr/keel`（Stage 1〜2 PoC 実験場: `tyzerrr/keel-poc`）

---

## 1. ビジョンと基本思想

### ゴール
B2B 業務 Web アプリの受託開発において、**「1 週間で MVP をクライアントへデモ → 2 週間で納品」** を目標ペースとし、**人間はクライアントとの要件・期待値確認と非同期の進捗確認（ゲート）に集中**して、実装・レビュー・マージ・QA・セキュリティ検証・負荷テスト・デプロイを **AI が自律的に高品質で回し続ける開発基盤 `keel`** を構築する。

### 設計原則（Lauren Tan `@poteto` / `pstack` の思想を受託開発に特化）

1. **Trust first, then parallel（信頼が先、並列化は後）**
   - ガードレールと検証基盤が固まる前に並列数を上げると Slop（低品質コード）を量産するだけ。まず 1 レーンで完全に信頼できる仕組みを作り、インフラも手元の MacBook Pro での実測から段階的に拡張する。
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
   - **How（作り方）の迷い**：固定スタック・固定構造・Lint・依存パッケージ許可一覧で選択肢自体を消す。
   - **What（細かい業務仕様）の迷い**：B2B 標準デフォルト仕様をコードと型に内蔵し、着工前に 1 回だけ抜け漏れを一括質問する。開発中は可逆な判断で人間に聞かず、安全側で仮決定して PR 本文の `Assumptions` に記録する。
6. **腐るドキュメントを作らない**
   - 手書きの仕様書やコード内コメントは原則禁止（Lint で強制）。要件の正本は **Linear Issue**、アプリの構造地図と API 契約はコードから機械生成する **`featuremap.json`** と **`openapi.json`**（`openapi:print`）に統一する。

### やらないと決めたこと（削ぎ落とした機能）

| 廃止・保留項目 | 理由と代替手段 |
|---|---|
| `spec.yaml` / `keel spec check` | **廃止**。仕様の置き場を増やすと仕様変更のたびに同期（お守り）が発生する。要件と受け入れ条件は Linear Issue に一本化。 |
| PostgreSQL RLS | **不採用**。マルチテナント分離は `keelTable` / `tenantRef`＋`createScopedReader` / `createScopedRepo`＋生 `db` 禁止 Lint＋自動テストの多重防御で担保する。 |
| AWS Amplify（Backend / Hosting） | **不採用**。B2B の PostgreSQL / 業務ロジック / バッチと合わず、Hosting も同一オリジン `/api/*`・Node 26 自由度・デプロイロック制御で **S3 + CloudFront + ECS + RDS（Terraform）** に劣るため。 |
| `keel dispatch` / 自前 Dispatcher | **今は作らない**。まず Linear のステータス遷移や標準の自動化連携で回す。実装 3〜4 並列以上でロック競合が実証されてから薄い排他制御を検討。 |
| GitHub Merge Queue | **1〜2 並列では不要**。Branch Protection + GitHub Auto-merge で開始し、3 並列以上になった時点で GitHub 標準設定を ON にする。 |

---

## 2. 確定した技術スタック

### 案件アプリ（全案件で固定）

| レイヤー | 技術 | 補足・規約 |
|---|---|---|
| ランタイム | **Node.js 26** + **pnpm 12**（Nix `flake.nix` 固定） | ローカル・CI・本番コンテナすべて 26 で完全統一 |
| Frontend | React 19 + Vite + TanStack（Router / Query / Table） | `@keel/ui` 共通部品・`defineQueryKeys`・`apiGet` / `apiMutation`・`useAppMutation` 経由、`createFileRoute` の `staticData` 型必須化、`@keel/config/vite` による単一解決を強制 |
| Backend | Hono（内部隠蔽）+ `@keel/runtime/http` + Zod | 閉じた `createKeelApp` と `keelPublicRoute` / `keelRoute` / `keelMutationRoute` で宣言し、`renderOpenApiDocument`（`openapi:print`）から `openapi.json` を自動生成 |
| DB / ORM | PostgreSQL 17 + Drizzle ORM | **RLS なし**。`keelTable` / `tenantRef`（テーブル別 `RecordId<TName>`）+ `KeelReadOnlyDatabase` / `createScopedReader` / `createScopedRepo` + 自動テストの多重防御 |
| 非同期ジョブ | pg-boss（PoC 検証対象） | Postgres 上で完結させ運用対象を減らす |
| インフラ | AWS 東京（**CloudFront + S3 / ECS Fargate / RDS**） | Terraform + ecspresso。AWS Organizations でクライアント×環境ごとにアカウント分離 |
| 認証・決済 | 日本 B2B 向けプリセット（Stage 2 以降整備） | WorkOS / Cognito / Stripe / GMO-PG から案件選定 |

### B2B デフォルト業務仕様（Markdown ではなくコード・型・Lint に内蔵）

| デフォルト仕様 | 機械強制の方法 |
|---|---|
| 削除は論理削除 | `keelTable` が `deletedAt` 等の基底カラムを自動付与。生の `db.delete()` を Lint で禁止 |
| 日時は UTC 保存・JST 表示 | DB は `timestamptz` のみ許可（Lint）。UI は `<DateTime>` 部品必須、生 `Date` 整形を禁止 |
| 金額・税計算は整数円・切捨て | 不透明な `Money` 型と `moneyFromUnitPrice` / `addMoney` / `multiplyMoney` / `sumMoney` / `calcTax` / `calcTotalWithTax` 経由を強制（生の算術演算を型で防止） |
| 一覧は 20 件ページネーション | `PaginationQuerySchema`（既定 20 件）と `createScopedReader.findPage` / 上限必須 `findAllBounded`（最大 10,000 件）+ `<Table>` 部品を必須化 |
| 同時更新は楽観ロック＋原子的冪等性 | `createScopedRepo` の `update(id, expectedVersion, values)` / `softDelete(id, expectedVersion)` で `expectedVersion` を必須化し、更新系ルート `keelMutationRoute` が `Idempotency-Key` 検証・`readWriteTransaction`・冪等完了記録を単一トランザクションで確定 |
| HTTP 入口のパス正規化・NUL 拒否・キャッシュ抑止 | `createKeelApp` が非正規パスや制御文字を認証前に `400` 拒否し、全応答に `Cache-Control: no-store` を付与。U+0000 入力に対する DB 拒否も `400`（`INVALID_ARGUMENT`）に変換 |
| エラー時はトースト＋項目別エラー | `apiGet` / `apiMutation` と `useAppMutation`（`request` 変化時の冪等キー自動更新・成功や競合時の `affectedQueries` 再取得・未送信 `NotSent` を含む一元処理）に内蔵 |

### `keel` 本体コーディング・CLI・Lint スタック

| 領域 | 技術・ポリシー | 補足 |
|---|---|---|
| コーディング規約 | **関数型・値ベース設計**（`eslint-plugin-functional` ＋ 型つき `oxlint`） | `class` / `this` / `throw` 禁止（テストのみ `throw` 許可）。失敗は **`neverthrow` の `Result`**＋ドメインエラー、型は `*.type.ts` 分離＋**Newtype（Branded Type）** |
| CLI 基盤 | Nix (`flake.nix`) / pnpm 12 workspace / bun / Node.js 26 | `allowBuilds` 許可リスト方式 |
| ビルド・CLI・テスト | tsdown / gunshi（`renderHeader: null`） / Vitest | 純粋 JSON 出力・LLM 非依存 |
| Lint 統合（`keel lint`） | 設定改ざん検査（`config`） / Biome（フォーマット） / 型つき oxlint（`--type-aware --type-check`、`oxlint-tsgolint` 同梱） / `@keel/eslint-plugin` / dependency-cruiser（依存許可一覧含む） / ls-lint /（後続 tflint・squawk） | 1 コマンドで全ツールを実行・集約 |

### AI ＆ SaaS 運用基盤

- **ツール・契約の一本化（ワーカー実装・独立 QA）**：**Google AI Ultra（20x 枠）** を主軸に、実装・独立 QA とも **T3 Code ＋ Antigravity** に一本化する（Cursor / Cursor Cloud Agents は不採用。万一のピーク超過時のみ BYOK / GCP PAYG で逃がす）。
- **並列数とモデル配分（1 案件あたり）**：Git 競合上限を踏まえ、**実装 3〜4 並列（Gemini 4 Hydrogen 等）＋ 独立 QA 2〜3 並列（Gemini 4 Neon / Claude Opus 5.5 等）** を目標とする（Linear 連携 ＋ `pstack` ベース Playbook）。
- **`keel` 基盤開発**：最強フロンティアモデル（Neon / Opus / Fable / Carbon 等）＋ Claude Security プラグイン
- **Agent・QA 実行インフラの段階拡張**：Cloud Agents や VPS の先行契約は行わず、まず **手元の MacBook Pro（追加インフラ費 0 円）** で QA 1 コンテナ隔離＋並列運用を実測する。24 時間常駐・モバイル操作・複数案件並列が必要になった段階で **自宅常駐 Mac mini** または **国内 VPS（KAGOYA / WebARENA Indigo / AWS Lightsail 東京等）＋ Tailscale（手元・携帯 → 常駐機の片方向 ACL）** を足し、「AWS 東京指定・完全顧客分離」が要件の本番受託案件のみ同一 QA 隔離コンテナイメージを **AWS Fargate 使い捨てタスク** に載せる。
- **レビュー・CI**：CodeRabbit、GitHub（Branch Protection / Auto-merge / Renovate / Blacksmith ランナー、`checkPrPolicy` による 5 ファイル上限等の機械検査）
- **デザイン・監視**：Figma MCP、Sentry、CloudWatch

---

## 3. `keel` CLI の責務とモノレポ構成

### `keel` CLI コマンド一覧（全コマンド `--json` 純粋 JSON 対応・LLM 非依存）

| フェーズ | コマンド | 役割 |
|---|---|---|
| **最優先（Stage 1）** | `keel lint [--fix] [--json]` | 設定ファイル改ざん検査（`config`）+ Biome + 型つき oxlint + ESLint（`@keel/eslint-plugin`）+ dependency-cruiser + ls-lint を一括実行 |
| | `keel verify [--json]` | 型チェック + `keel lint` + テスト + `openapi.json`（`openapi:print`）整合 + `featuremap.json` 整合・画面/API ロール突合 + `flake.lock` / peer 依存 / Web バンドル単一解決検査を一括実行（PR 必須ゲート） |
| | `keel featuremap [--check] [--out <file>] [--json]` | Router（共有レイアウト `shell` 含む）+ 画面の API 呼び出し（`calls`）+ ルート定義 + `testId` + シード定義を静的解析し、アプリの地図 JSON を自動生成・検査 |
| | `keel qa run [--json]` | 隔離 QA DB 準備 → アプリ起動 → Playwright 実行（シード投入・改ざん検証） → 証跡回収 → 後片付け |
| | `keel qa report [--json]` | `keel qa run` の結果から PR コメント用の QA レポートを生成（`--post-pr` で、証跡を GitHub Release に上げてから PR へ投稿） |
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
| `packages/cli` | `keel` CLI 本体（`oxlint-tsgolint` 同梱解決・PR ポリシー検査を含む） | `@keel/cli`（パッケージ／リンク配布） |
| `packages/eslint-plugin` | 独自 Lint ルール 76 本と共通 AST 追跡基盤（生 `db`・物理削除・生フォーム要素・非静的 `testId` / `staticData` / Web API 呼び出し・TX 内並列クエリ・E2E 非決定記述などの禁止） | `@keel/eslint-plugin` |
| `packages/config` | Biome / 型つき oxlint / ESLint / tsconfig / dependency-cruiser（依存許可一覧 `packages/config/presets/dependency-allowlist.cjs` 含む）/ ls-lint / Vite 共有 Preset と固定設定テンプレート | `@keel/config` |
| `packages/runtime` | `keelTable` / `tenantRef`、テーブル別 `RecordId`、`KeelReadOnlyDatabase`、`createScopedReader` / `createScopedRepo`、不透明 `Money` / `calcTax`、`PaginationQuerySchema`、`@keel/runtime/http`（閉じた `createKeelApp`、`keelPublicRoute` / `keelRoute` / `keelMutationRoute`、`renderOpenApiDocument`）、`@keel/runtime/qa`（`createKeelQaApp`）、`epoch` 必須 `defineSeedScenarios`、`Result`・ドメインエラー。表記が 1 つに定まらないパス（予約文字のパーセントエンコード、壊れたエンコード、制御文字）は認証とルーティングの前に `400` で拒否され、U+0000 を含む入力に対する DB の拒否も `400`（`INVALID_ARGUMENT`）に変換される | `@keel/runtime` |
| `packages/ui` | `testId` 必須の共通 UI 部品（`<Button>`, `<TextField>`, `<TextArea>`, `<Select>`, `<Checkbox>`, `<RadioGroup>`, `<FileInput>`, `<Table>`, `<Modal>`, `<ConfirmDialog>`, `<DateTime>`, `<ToastProvider>`）、`defineQueryKeys`、`apiGet` / `apiMutation`、冪等キーと再取得を管理する `useAppMutation` | `@keel/ui` |
| `packages/e2e` | Playwright 共通フィクスチャ（`createKeelTest`、QA セッション Cookie / ヘッダー、`qa.setNow` による画面/API 固定時刻同期、暗黙エラー自動失格、レスポンス情報漏洩検査） | `@keel/e2e` |

---

## 4. Feature Map と QA 自動化アーキテクチャ

### Feature Map の実装方式（静的解析による自動生成・ドリフトゼロ）

1. **アプリコードに型と Lint で「地図の材料」を強制**
   - **ルート（TanStack Router）**：`createFileRoute` の全ルートに `staticData: { featureId, title, allowedRoles, seedScenario }` を型必須・静的リテラル限定で宣言（共有レイアウト `__root` は `staticData` 対象外とし、`shell.` 接頭辞の `testId` を `featuremap.json` の `shell` へ抽出。画面側での `shell.` 使用と `testId` 重複は拒否）
   - **UI・通信（React / `@keel/ui`）**：操作可能部品に静的 `testId` を強制し、API 呼び出しを `features/<機能>/api.ts` の 1 関数 1 呼び出し（`apiGet` / `apiMutation`）に限定することで、各画面が呼ぶ API（`features[].calls`）を静的に追跡し画面と API の許可ロール整合を `keel verify` で検査
   - **API（`@keel/runtime/http`）**：Hono を外部公開しない閉じた `createKeelApp`（QA 環境は `@keel/runtime/qa` の `createKeelQaApp`）に対し、`keelPublicRoute` / `keelRoute` / `keelMutationRoute` の配列で `access` と入出力スキーマを宣言。コミット生成物 `openapi.json`（`openapi:print`、更新系は必須 `Idempotency-Key` ヘッダー付き）と `featuremap.json` の一致を `keel verify` で検証
2. **`keel featuremap` が AST 解析（`ts-morph`）で決定論的 JSON を 1 秒未満で出力**
3. **責務の境界（重要）**
   - **Feature Map（`featuremap.json`）＋ OpenAPI（`openapi.json`）＝ 今アプリにある構造と API 契約の地図（As-Is）**。自動生成のため絶対に陳腐化しない。
   - **本来あるべき業務仕様（To-Be）＝ Linear Issue（Stage 1〜2 のローカル PoC では粗い `SPEC.md`）＋ Figma**。仕様乖離は「独立 QA Agent による検証＋人間の非同期確認」で防ぐ。

### 隔離 QA 環境（1 コンテナ完全隔離・段階的インフラ拡張）

- **PR 単位の QA 環境では AWS RDS を立てない（追加課金 0 円）**。
- **QA 丸ごと 1 Docker コンテナ隔離**：QA プロセス全体（QA Agent / PostgreSQL 17 / アプリ / Playwright）は **1 つの隔離 Docker コンテナ** に閉じ込め、終了時にクリーン破棄する（DinD・特権不要）。Stage 1 はローカル Docker Postgres + Playwright で開始し、Stage 2 でコンテナ内ローカル Postgres QA バックエンドを組み込み、Stage 3 以降の常駐機（Mac mini / 国内 VPS + Tailscale）や AWS 東京指定案件の AWS Fargate 使い捨てタスクへ同一コンテナイメージで段階拡張する。
- **決定的な時刻とシード**：`defineSeedScenarios` は各シナリオに基準時刻 `epoch` を必須宣言し、`createKeelQaApp` の内蔵 `POST /__qa/reset`（`local` / `qa` / `fuzz` 環境のみ有効）と `@keel/e2e` の `qa.setNow`（ブラウザ Cookie と API ヘッダー双方へ伝播）で画面とサーバーの時刻を完全に同期させる。
- **暗黙エラーの自動失格**：Playwright 実行中に `console.error` / `pageerror` / 予期しない `5xx` API が 1 件でも出たら即 QA 失敗。

### 2 層 QA ＋ フィードバックループ

1. **第 1 層：実装 Agent の自己検証と中間 PR ゲート**
   - 機能スタックの中間 PR を積み進めるための必須ゲートは `keel verify`（LLM ゼロ）のみとし、独立 QA は起動しない。実装 Agent は下位 PR のコードレビューを待たず、`keel verify` を通して上位 PR を積む。
2. **第 2 層：独立 QA Agent（`ready-for-qa` 最上段 PR のみ 1 回起動・別コンテキスト）**
   - 独立 QA Agent の起動は **機能スタック最上段 PR（`ready-for-qa` ラベル）の 1 回のみ** とする（実装側からリスクヒントを連携し、既存機能の回帰確認は蓄積済み `e2e/qa/**` を `keel qa run` で LLM ゼロ実行する）。
   - 入力：仕様（Linear Issue / `SPEC.md`）+ `featuremap.json` + `openapi.json` + PR diff ＋ リスクヒント（実装会話履歴は見せない）
   - 正常系・異常系・権限（BFLA）・マルチテナント越え（IDOR）・冪等性・境界値・発散ケース（連打、ブラウザバック、途中リロード、楽観ロック競合）を設計・実行
   - 失敗時は再現手順＋失敗テスト＋スクショ/ログを実装 Agent へ差し戻し（**QA テストの assert 改変は禁止**、最大 3 回リトライ、超過時は人間へエスカレーション）
   - 見つかったニッチなバグは **恒久 Playwright 回帰テスト（`e2e/qa/**`）** または **Property-Based Test（`fast-check`）** として資産化。
   - 証跡は GitHub Release に残す：`keel qa report --post-pr` は、実行の証跡を 1 つのファイルにまとめて PR のリポジトリの Release（月ごとのタグ `qa-evidence-YYYY-MM`）に上げ、上がったことを確かめてからコメントする。コメントの 1 行目の印（`v=2`）に、検証したコミット・判定・試行の回数・証跡の SHA-256 を書き、後から照合できるようにする。非公開でないリポジトリでは、公開を認める設定が無い限り、上げず、投稿もしない。
3. **レビュー・QA 合格後の自動マージと人間判断ゲート**
   - PoC（`keel-poc` 等）でも Backend PR を含め、機能スタックの全段がコードレビュー（`mergable`）を通過し、かつ最上段 PR（`ready-for-qa`）の独立 QA の判定（`keel qa report --json` の `verdict`）が `passed` になった後に、人間の個別レビュー待ちにせずスタックを底から順に自動マージして先へ進める（中間 PR を単独で先にマージしない）。
   - `@pending:<ID>`（`A<n>` または `<接頭辞>-A<n>`。金額・権限・テナント・不可逆削除に関する仮決定）や `ASSUMPTION_MISSING` / `ESCALATE` が残る場合は、人間の判断ゲートで止める。
   - それ以外の理由（権限マトリクスの判定不能・未実施・必須 0 件・観測不能）で `passed_with_pending` になった場合はスタックを自動マージせず、独立 QA へ差し戻して検証の穴を埋める。

### Fuzz Swarm QA とタイミング制御（ECS 入れ替え問題への対策）

- **普段のスタックマージ**：スタック全段がコードレビュー（`mergable`）を通過 → 最上段 PR（`ready-for-qa`）を 1 コンテナ隔離環境で独立 QA → `verdict` が `passed` ならスタックを底から順に自動マージ → Staging 自動デプロイ
- **Fuzz Swarm QA**：
  - **夜間バッチ / RC 作成時**：特定 commit SHA を固定し、各 Fuzz Agent の隔離コンテナ内でアプリ＋ローカル Postgres を起動して並列実行（ECS 影響ゼロ）
  - **本番リリースゲート時**：Staging 自動デプロイを一時ロックし、固定状態の AWS Staging 上で最終検証を実施

---

## 5. セキュリティ検証・負荷テスト設計（Enterprise なし・4 層防御）

**「定番攻撃・ファジング＝ガードレールなしの専用 OSS ツール」「認可・業務ロジック破綻＝AI ホワイトボックス防御テスト」** で分業する。

- **第 1 層：静的スキャン（PR ごと）**：Semgrep / Gitleaks / Trivy（依存関係・Terraform IaC）/ `@keel/eslint-plugin` / CI ワークフロー安全境界検査
- **第 2 層：動的スキャン / DAST（リリースゲート）**：Schemathesis（OpenAPI ベース Property-Based ファジング）/ OWASP ZAP / Nuclei
- **第 3 層：AI ホワイトボックス監査＆認可防御テスト**：Claude Security プラグイン ＋ 独立セキュリティ検証 Agent（IDOR / BFLA / レースコンディション / エラー情報漏洩の防御回帰テスト生成）
- **第 4 層：負荷テスト（Staging＝本番ミラー）**：k6（`p95 < 500ms`・エラー率 `< 0.1%`・RDS CPU `< 70%` 等の SLO 閾値固定、VU/RPS 上限ハードコード、実行後に Staging DB を決定論的シードへ復元）

---

## 6. 4 段階 PoC ロードマップ ＋ Staging リリースゲート

「1 週間で MVP をクライアントへデモ → 2 週間で納品」の実案件ペースに向け、Stage 1〜2 はミニ請求書管理アプリ（`keel-poc`）、Stage 3〜4 は隔離コンテナ／常駐機検証用の新規ベンチマーク題材（Stage 3・Stage 4 で同一題材）に切り替え、**1 ステージにつき変数を 1 つだけ増やして**品質・自律性・介入回数を切り分け検証したうえで、実案件投入前に Stage 5 の Staging リリースゲートを通す。

| Stage | 題材 | 新たに増やす変数 | 実行構成 | 主な検証ポイント |
|---|---|---|---|---|
| **Stage 1** | ミニ請求書管理アプリ（`keel-poc`） | 業務機能実装＋独立 QA ループ（ローカル 1 並列） | T3 Code ＋ Antigravity（手元 MacBook Pro、実装 1 / 独立 QA 1）→ 安定後にローカル Orchestrator 自動化 | 本番ログイン認証等は後回しにし、型・Lint・`keel verify`・`ready-for-qa` 独立 QA ループ上で中心業務機能（取引先管理 → 請求書管理）の自律収束、`Assumptions` 記録、QA assert 改変なしでの修正収束、介入ログのラチェット還元を確認。レビュー・QA 合格 PR は人間レビュー待ちにせず自動マージして進行 |
| **Stage 2** | ミニ請求書管理アプリ（`keel-poc` 継続） | MVP デモ・本番運用準備の優先部品組み込み（ローカル継続・1 並列） | T3 Code ＋ Antigravity（手元 MacBook Pro・QA 1 コンテナ隔離、1 並列） | Stage 1 完了直後の優先部品として、Day 1 の箱上げ＋Staging 自動デプロイ、本番ログイン認証、デモ用 Seed、コンテナ内ローカル Postgres QA バックエンド、`../keel` ローカルリンクに依存しない配布方式を順次組み込んで検証 |
| **Stage 3** | 新規ベンチマーク題材 | 常駐機／隔離コンテナ実行環境＋課題連携（1 並列） | T3 Code ＋ Antigravity（常駐機［Mac mini / 国内 VPS ＋ Tailscale］または Fargate 上の QA 1 コンテナ隔離、実装 1 / 独立 QA 1） | 複数 Agent の競合を入れず、常駐機／隔離コンテナ実行環境固有の要因（環境構築・コンテナ内 Postgres 17 起動・クリーン破棄・Linear 等の課題連携）だけを切り分けて検証 |
| **Stage 4** | Stage 3 と同一の新規題材 | 複数 Agent 並列実行（実装 3〜4 並列 ＋ 独立 QA 2〜3 並列） | T3 Code ＋ Antigravity 複数並列（実装 3〜4［Hydrogen 等］/ 独立 QA 2〜3［Neon / Opus 5.5 等］、各 QA を 1 コンテナ隔離） | タスクの取り合い・ジョブキュー／排他管理・マージ競合（GitHub Merge Queue 等の要否）だけを切り分けて検証（最初から自前 Dispatcher は作らず Linear のステータス遷移等で開始し、競合観測後に薄い排他制御を追加） |
| **Stage 5** | Staging リリース候補 | 本番ミラー AWS Staging リリースゲート | AWS Staging（S3 + CloudFront / ECS Fargate / RDS） | 実案件投入前の最終検証として、Fuzz Swarm・DAST（Schemathesis / OWASP ZAP / Nuclei）・AI ホワイトボックス認可監査・k6 負荷テストを実施 |
