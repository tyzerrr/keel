<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
    <img alt="keel — Autonomous B2B Guardrails" src="./assets/banner-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>日本語</strong>
</p>

<p align="center">
  <img alt="Node.js 26" src="https://img.shields.io/badge/Node.js-26-339933?style=flat-square&logo=nodedotjs&logoColor=white" />
  <img alt="pnpm 12" src="https://img.shields.io/badge/pnpm-12-F69220?style=flat-square&logo=pnpm&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Nix Flake" src="https://img.shields.io/badge/Nix-Flake-5277C3?style=flat-square&logo=nixos&logoColor=white" />
  <img alt="Functional + neverthrow" src="https://img.shields.io/badge/Style-Functional%20%2F%20Result-6162F0?style=flat-square" />
</p>

<p align="center">
  <strong>B2B 業務 Web アプリの自律型 AI 開発を支える、決定的なガードレール・ランタイム・CLI 基盤</strong><br />
  <a href="./docs/blueprint.md">Architecture Blueprint</a> ·
  <a href="./AGENTS.md">Agent Guidelines</a> ·
  <a href="https://github.com/tyzerrr/keel-poc">PoC Benchmark (<code>keel-poc</code>)</a>
</p>

---

## Why `keel`?（竜骨という名前）

**keel（竜骨）** は、船底の中央を貫き、荒波の中でも船体を真っ直ぐ安定させる構造上の背骨です。

AI エージェントに自律実装を任せると、ルールを文章（Markdown）で頼むだけではすぐ品質が崩れ、Slop を量産してしまいます。`keel` は **「型・ランタイム・静的解析・実ブラウザ検証」という決定的なレール** をあらかじめ敷くことで、エージェントが迷わず高品質に Ship し続けられる基盤を提供します。

```text
  1. コード構造・型設計      ◀ 最強（コンパイル不能にする）
  2. 静的解析・Lint・CI      ◀ 機械的に 100% 弾く
  3. 実環境 QA（実DB+Chrome） ◀ 動いた証跡で証明する
  4. Playbook / Skill        ◀ 判断のガイドラインのみ
  5. 人間レビュー            ◀ 最後のゲート
```

### 設計原則
- **Trust first, then parallel** — 1 並列で完全に信頼できる仕組みを作ってから並列化する
- **1 ミス = 1 ルール（ラチェット運用）** — ミスを注意書きで済ませず、型・部品・Lint に落として二度と再発させない
- **決定的処理は CLI、判断だけ Agent** — `keel` CLI は LLM を一切呼ばず、全コマンドが純粋な `--json` 出力に対応
- **腐るドキュメントを作らない** — 要件の正本は Linear Issue、アプリの地図はコードから 1 秒未満で AST 抽出する `featuremap.json`

---

## Packages

| Package | Role |
|---|---|
| `@keel/runtime` | テナント分離 `scopedRepo`・論理削除・楽観ロック・整数円 `Money`/`calcTax`（切捨て）・20 件ページネーション・`neverthrow` Result / Newtype |
| `@keel/ui` | `testId` 必須の共通 UI（`Button`, `TextField`, `Select`, `Table`, `Modal`, JST 固定 `DateTime`）・`ToastProvider`・`useAppMutation` |
| `@keel/e2e` | Playwright フィクスチャ `createKeelTest`（`console.error` / `pageerror` / `5xx` 自動失格・テナント/ロール切替・シードリセット） |
| `@keel/eslint-plugin` | 独自 8 ルール（生 `db` 禁止・物理削除禁止・生フォーム要素禁止・静的 `testId` / `staticData`・UTC `timestamptz`・コメント禁止） |
| `@keel/config` | Biome（フォーマット専用）・oxlint・ESLint・dependency-cruiser・ls-lint・tsconfig の共有プリセット |
| `@keel/cli` | LLM 非依存の決定的 CLI（`keel lint` / `keel verify` / `keel featuremap`） |

---

## CLI at a Glance

```bash
# フォーマット + oxlint + @keel ESLint + dependency-cruiser + ls-lint を一括実行
keel lint --json

# 型チェック + keel lint + Vitest + OpenAPI 検証を一括実行（PR 必須ゲート）
keel verify --json

# TanStack Router staticData / @keel/ui testId / Hono OpenAPI から地図 JSON を静的抽出
keel featuremap --out featuremap.json
```

---

## Fixed Stack & Coding Policy

- **Runtime**: Node.js 26 + pnpm 12（Nix `flake.nix` 固定）
- **App Stack**: React 19 + Vite + TanStack (Router / Query / Table) / Hono + `@hono/zod-openapi` / PostgreSQL + Drizzle ORM（RLS なし）
- **Infra**: AWS Tokyo — **CloudFront + S3** (SPA) + **ECS Fargate** (API/Worker) + **RDS**（Terraform + ecspresso / Amplify 不採用）
- **`keel` 自身のコーディング規約**: `eslint-plugin-functional` により `class`・`this`・`throw` を禁止（テストのみ `throw` 許可）。失敗は **`neverthrow` の `Result`**＋プレーンオブジェクトのドメインエラー、型は `*.type.ts` 分離＋**Newtype（Branded Type）** で表現します。

---

## 5-Stage PoC Roadmap

ベンチマークアプリ（[`tyzerrr/keel-poc`](https://github.com/tyzerrr/keel-poc)：ミニ請求書管理）を使い、1 ステージごとに変数を 1 つずつ増やして検証を進めています。

| Stage | Scope | Status |
|---|---|---|
| **1-A** | 最小 `keel` 基盤・空シェル・粗い `SPEC.md`・Playwright 導通 | Review / Merging |
| **1-B** | Cursor Grok 4.7（実装 / 独立 QA 別チャット・手動進行・1 並列）＋ラチェット運用 | Next |
| **2** | Local Orchestrator Agent による自動ループ（1 並列） | Planned |
| **3–4** | Cursor Cloud Agent + Linear Automation（1 並列 → 複数並列） | Planned |
| **5** | AWS Staging リリースゲート（Fuzz Swarm / DAST / AI 認可監査 / k6 負荷テスト） | Planned |

---

## Development

```bash
# Nix dev shell（direnv 有効時は自動ロード）
nix develop

pnpm install
pnpm build
pnpm typecheck
pnpm test
```

## Brand Assets

| Asset | Dark | Light |
|---|---|---|
| Icon Mark | [`assets/logo-dark.svg`](./assets/logo-dark.svg) | [`assets/logo-light.svg`](./assets/logo-light.svg) |
| Hero Banner | [`assets/banner-dark.svg`](./assets/banner-dark.svg) | [`assets/banner-light.svg`](./assets/banner-light.svg) |

## Docs

- [`README.md`](./README.md) — English README
- [`AGENTS.md`](./AGENTS.md)（[`CLAUDE.md`](./CLAUDE.md) は symlink）— 全エージェント共通のコンセプト・Non-Goals・コーディングポリシー
- [`docs/blueprint.md`](./docs/blueprint.md) — 全体設計書（Markdown）
- [`docs/blueprint.html`](./docs/blueprint.html) — 全体設計書（ブラウザ閲覧用 HTML）
