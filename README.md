<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
    <img alt="keel — Autonomous B2B Guardrails" src="./assets/banner-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.ja.md">日本語</a>
</p>

<p align="center">
  <img alt="Node.js 26" src="https://img.shields.io/badge/Node.js-26-339933?style=flat-square&logo=nodedotjs&logoColor=white" />
  <img alt="pnpm 12" src="https://img.shields.io/badge/pnpm-12-F69220?style=flat-square&logo=pnpm&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Nix Flake" src="https://img.shields.io/badge/Nix-Flake-5277C3?style=flat-square&logo=nixos&logoColor=white" />
  <img alt="Functional + neverthrow" src="https://img.shields.io/badge/Style-Functional%20%2F%20Result-6162F0?style=flat-square" />
</p>

<p align="center">
  <strong>Deterministic guardrails, runtime primitives, and CLI for autonomous B2B AI engineering</strong><br />
  <a href="./docs/blueprint.md">Architecture Blueprint</a> ·
  <a href="./AGENTS.md">Agent Guidelines</a> ·
  <a href="https://github.com/tyzerrr/keel-poc">PoC Benchmark (<code>keel-poc</code>)</a>
</p>

---

## Why `keel`?

A ship's **keel** (*ryūkotsu* / 竜骨 — literally "dragon's spine") is the structural backbone that keeps a vessel tracking straight through rough seas.

When AI agents ship code autonomously, prose rules in Markdown quickly erode into drift and slop. **`keel`** lays down deterministic rails — **types, runtime primitives, static lint, and real-browser QA** — so autonomous agents can ship production B2B software continuously without losing structural integrity.

```text
  1. Code Structure & Types      ◀ Strongest (make invalid states uncompilable)
  2. Static Analysis / Lint / CI ◀ Mechanically reject 100% of violations
  3. Live QA (Real DB + Chrome)  ◀ Prove it works with real runtime evidence
  4. Playbooks & Skills          ◀ Thin behavioral guidelines only
  5. Human Review                ◀ Final asynchronous gate
```

### Core Principles
- **Trust first, then parallel** — Prove rock-solid quality on a single lane before scaling agent concurrency.
- **One slip = one rule (Ratchet)** — Never patch an agent mistake with prose warnings; encode it into types, runtime helpers, or lint rules so it can never recur.
- **Deterministic CLI, agentic judgment** — The `keel` CLI never calls an LLM. Every command supports pure `--json` output and runs identically for humans, agents, and CI.
- **No rotting docs** — Requirements live in Linear Issues; the application's UI/API map is extracted statically from AST into `featuremap.json` in under a second.

---

## Packages

| Package | Responsibility |
|---|---|
| `@keel/runtime` | Tenant-scoped `scopedRepo`, soft delete, optimistic locking, integer-yen `Money`/`calcTax` (floor truncation), 20-item pagination, `neverthrow` `Result` & Newtype helpers |
| `@keel/ui` | `testId`-required UI primitives (`Button`, `TextField`, `Select`, `Table`, `Modal`, JST-fixed `DateTime`), `ToastProvider`, and `useAppMutation` |
| `@keel/e2e` | Playwright fixture `createKeelTest` with automatic `console.error` / `pageerror` / `5xx` failure guards, tenant/role switching, and deterministic DB reset |
| `@keel/eslint-plugin` | 8 custom guardrail rules (`no-raw-db`, `no-physical-delete`, `no-raw-form-elements`, `static-testid`, `static-route-metadata`, `no-naive-timestamp`, `no-raw-date-format`, `no-comments`) |
| `@keel/config` | Shared presets for Biome (formatter-only), oxlint, ESLint, dependency-cruiser, ls-lint, and strict TypeScript |
| `@keel/cli` | Zero-LLM deterministic CLI (`keel lint`, `keel verify`, `keel featuremap`) |

---

## CLI at a Glance

```bash
# Run Biome formatting, oxlint, @keel ESLint, dependency-cruiser, and ls-lint
keel lint --json

# Run typecheck, keel lint, Vitest, and OpenAPI schema verification (PR gate)
keel verify --json

# Statically extract routes, roles, testIds, and OpenAPI endpoints into featuremap.json
keel featuremap --out featuremap.json
```

---

## Fixed Stack & Coding Policy

- **Runtime**: Node.js 26 + pnpm 12 (pinned via Nix `flake.nix`)
- **Application Stack**: React 19 + Vite + TanStack (Router / Query / Table) · Hono + `@hono/zod-openapi` · PostgreSQL + Drizzle ORM (no RLS)
- **Infrastructure**: AWS Tokyo — **CloudFront + S3** (SPA) + **ECS Fargate** (API/Worker) + **RDS** via Terraform + ecspresso (no AWS Amplify)
- **`keel` Coding Policy**: Enforced via `eslint-plugin-functional` — no `class`, no `this`, and no `throw` in production code. Failures are returned explicitly as **`neverthrow` `Result`** values with plain-object domain errors; types are separated into `*.type.ts` with **Newtype (branded types)**.

---

## 5-Stage PoC Roadmap

Validated step-by-step on a fixed benchmark app ([`tyzerrr/keel-poc`](https://github.com/tyzerrr/keel-poc): Mini Invoice Manager), introducing one variable per stage:

| Stage | Variable Added | Status |
|---|---|---|
| **1-A** | Minimal `keel` packages, empty app shell, coarse `SPEC.md`, Playwright harness | Review / Merging |
| **1-B** | Cursor Grok 4.7 implementation + isolated QA chat (manual loop, concurrency 1) + ratchet rules | Next |
| **2** | Local Orchestrator Agent autonomous loop (concurrency 1) | Planned |
| **3–4** | Cursor Cloud Agent + Linear Automation (1 lane → multi-agent parallel) | Planned |
| **5** | AWS Staging release gate (Fuzz Swarm, Schemathesis/ZAP/Nuclei DAST, AI authz audit, k6 load tests) | Planned |

---

## Development

```bash
# Enter Nix dev shell (automatic when direnv is enabled)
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

## Documentation

- [`README.ja.md`](./README.ja.md) — 日本語版 README
- [`AGENTS.md`](./AGENTS.md) ([`CLAUDE.md`](./CLAUDE.md) symlink) — Shared agent principles, non-goals, and coding policy
- [`docs/blueprint.md`](./docs/blueprint.md) — Full Architecture & Operations Blueprint (Markdown)
- [`docs/blueprint.html`](./docs/blueprint.html) — Full Architecture & Operations Blueprint (standalone HTML)
