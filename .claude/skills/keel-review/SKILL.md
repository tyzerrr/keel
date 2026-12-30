---
name: keel-review
description: >-
  Use this skill whenever reviewing a Pull Request, branch, or diff in the keel
  repository (tyzerrr/keel), or when asked to judge merge risk or attach a
  risk/* label. Reviews as a senior TypeScript specialist against keel's design
  principles (type safety first, Result-based errors, functional value design,
  B2B default invariants), forces every finding into a ratchet destination
  (type / lint rule / runtime / UI part / test), and posts the result in the
  fixed template `review-template.md`.
---

# keel Review (`keel-review`)

`keel` リポジトリの PR を、TypeScript に精通したシニアエンジニアの視点でレビューするための手順と基準。

`keel` は「AI Agent が迷わず正しいコードしか書けない決定的なレール」を目指す基盤である。そのため、レビューのゴールは単なる指摘の列挙にとどまらず、**同じ指摘を二度と人間や Agent が繰り返さなくて済む仕組み（型・Lint・共通部品・テスト）への還元提案**までを含めることにある。

このスキルは以下の 3 ファイルで構成される。

| ファイル | 役割 |
|---|---|
| `SKILL.md` | レビュー手順・判定基準・記述ルール（このファイル） |
| `antipatterns.md` | レビュー観点カタログ。全 PR で共通の観点 ID を使って指摘する |
| `review-template.md` | GitHub に投稿するレビューコメントの固定フォーマット |

## 0. レビュアーの基本姿勢

1. **コードレビューは強制力の最下層である**（設計原則 1）。型・Lint・テストで既に防げている事柄をコメントで繰り返さず、機械チェックをすり抜ける穴だけを指摘する。
2. **指摘には必ずラチェット先（再発防止の仕組み化先）を添える**（設計原則 3）。「今後気をつける」「コードにコメントを足す」「`AGENTS.md` に注意書きを追記する」といった対応は修正案として認めない。
3. **TypeScript は構造的型付け（Structural Typing）を採用している**。型名が異なっていても構造が同じであれば代入できてしまうため、プリミティブや同構造オブジェクトの取り違え、型チェックのすり抜け、意図しない型の拡大（widening）を最優先で疑う。
4. **推測で指摘しない**。すべての指摘に `ファイルパス:行番号` と「この入力・呼び出しでこのように壊れる」という具体的な再現条件を添える。確認できなかった事項は正直に「未確認」と記載する。
5. **実装者は AI Agent である**。解釈の余地がある曖昧な指摘は差し戻しループを長引かせる。期待する修正コードと、修正完了を判定できるコマンド（またはテスト条件）まで具体的に記載する。

## 1. レビュー手順

### Step 1 — レビュー対象と base ブランチを確定する

```bash
gh pr view <N> --json number,title,body,baseRefName,headRefName,headRefOid,files,additions,deletions,labels
gh pr diff <N>
```

- `keel` の PR は Stacked PR が基本である。**diff は必ず `baseRefName` との差分で読む**。`main` との差分で読むと、下位 PR の変更内容まで誤って指摘してしまう。
- 下位 PR に起因する問題を見つけた場合は、該当する PR 番号を明記したうえで「スタック下位の問題」セクションに分けて記載する。この PR 自体のマージリスク判定には、この PR の変更によってその問題が悪化する場合のみ反映する。
- 現在の作業ツリーのブランチは切り替えない。PR 側のファイル全体を参照したい場合は `git fetch origin <headRefName>` を実行したうえで `git show <headRefOid>:<path>` で読む。ビルドやテストなどのコマンド実行が必要な場合は `git worktree add` で別 worktree に隔離して実行する。

### Step 2 — 機械的に強制されている範囲を設定ファイルから把握する

以下の設定ファイルを **PR の head 時点の内容** で確認し、現在すでに機械強制されているルール群を把握する（設定変更のたびに記述が陳腐化するのを防ぐため、このスキル内にはルール一覧を転記しない）。

- `eslint.config.js`（`keel` 自身の免除は `exemptions`）、`packages/config/presets/eslint-base.mjs`（横断的な禁止 `crossCuttingGroups`）、`packages/config/presets/eslint.config.mjs`
- `oxlint.json`、`packages/config/presets/oxlint.json`（`--type-aware --type-check` の型つき検査を含む）、`biome.json`
- `.dependency-cruiser.cjs`、`packages/config/presets/dependency-cruiser.cjs`、`packages/config/presets/dependency-allowlist.cjs`
- `.ls-lint.yml`、`packages/config/presets/ls-lint.yaml`
- `tsconfig.base.json`、`packages/config/presets/tsconfig.base.json`
- `packages/eslint-plugin/src/index.ts`（登録済み `rules` と `recommended` / `strict` プリセット）

既に機械強制されている観点については、以下の 2 点だけを確認する。

1. そのルールが **この PR の変更ファイルに実際に適用されているか**（`ignores` や `files` の glob 漏れ、テスト用 override、`eslint-disable`、`@ts-expect-error` などによる抜け道がないか）。
2. そのチェックが **実際に実行されてパスした証跡があるか**（Step 3）。

### Step 3 — 検証コマンドの実行結果を確認する

```bash
gh pr checks <N>
```

CI の実行結果がない場合、または必要な検証コマンドが CI に含まれていない場合は、隔離した worktree 上で自ら実行する。

```bash
pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test
node packages/cli/dist/bin.js lint --json
```

- 実行できなかったコマンドがある場合は、テンプレートの「検証」欄に **未実行（理由）** を明記する。未実行のまま「問題なし」と判断してはならない。
- Stacked PR の途中にある PR は、ロックファイルの更新が上位 PR に分離されている関係で、単体では `pnpm install --frozen-lockfile` が通らない場合がある。その場合は「スタック構造上、単体検証不可」と記載し、マージリスク判定に織り込む。

### Step 4 — 観点カタログの全カテゴリと照合する

`antipatterns.md` の全カテゴリを順番に確認する。カテゴリごとに **OK / 指摘あり / 対象外** のいずれかを必ず判定し、テンプレートの「観点チェック」表に記入する。「対象外」とする場合は理由を添える（例：「UI の変更なし」）。

コードは以下の順序で読み進める。

1. `*.type.ts` — 不正な状態を型レベルで許容してしまっていないか。型定義が緩いと後続のロジックもすべて緩くなる。
2. 境界（パース・I/O・外部ライブラリとの接点） — `unknown` な外部データがバリデーションを通らずにドメイン型へ変換されていないか。
3. 本体ロジック — `Result` の合成、エラーの握りつぶし、分岐の網羅性。
4. テスト — 仕様を正しく検証・固定できているか、実装をなぞっているだけのテストになっていないか。
5. PR の構成 — 変更ファイル数・変更意図の単一性・PR Description。

### Step 5 — 指摘を構造化して記述する

各指摘には以下の 6 要素を必ず含める。1 つでも欠ける場合は指摘として投稿しない。

| 要素 | 内容 |
|---|---|
| ID | `antipatterns.md` の観点 ID（例：`TS-03`）。該当項目がない場合は `NEW` とし、カタログへの追加を提案する |
| 重大度 | `must` / `should` / `nit`（定義は下記） |
| 場所 | `path/to/file.ts:L42`（head 時点の行番号） |
| 壊れ方 | どのような入力・呼び出しによって、どのような不具合や不整合が起きるか |
| 修正 | 期待する修正内容（具体的なコード例で示す） |
| ラチェット先 | 同じ問題の再発を構造的に防ぐ手段（Step 6） |

重大度の定義は以下のとおり。

- **`must`** — マージ前に修正必須。以下のいずれかに該当するもの：実行時に誤った結果を返す／型チェックをすり抜けて不正な値がドメイン型に入る／`keel` の B2B 不変条件（テナント分離・論理削除・楽観ロック・金額の端数切捨て・UTC 保存）を破り得る／Non-Goals の復活／設計原則への明確な違反／機械強制の抜け道（`eslint-disable`、`ignores` の拡大、テスト用 override のプロダクションコードへの適用）。
- **`should`** — この PR または直後の後続 PR で修正すべきもの。現時点で直ちに誤動作はしないが、呼び出し側が誤用しやすい API 設計、型で表現できる制約を実行時チェックに頼っている箇所、必要なテストケースの欠落。
- **`nit`** — 修正しなくてもマージ可能。1 PR あたり最大 3 件まで。Biome で自動整形される範囲のスタイル指摘や、個人の好みに属する指摘は書かない。

### Step 6 — ラチェット先を決める

`must` および `should` のすべての指摘について、強制力の強い順（上から順）に検討し、**最初に実現可能な手段**をラチェット先として採用する。

1. **型で表現不能にできるか** — Branded Type（Newtype）、判別可能なユニオン型（Discriminated Union）、`readonly`、引数の必須化、`never` による網羅性チェック、関数シグネチャの絞り込み。
2. **既存の Lint 設定で禁止できるか** — `typescript-eslint` / `eslint-plugin-functional` / oxlint の既存ルール有効化、または `no-restricted-syntax` への AST セレクタ追加。
3. **`@keel/eslint-plugin` の新規ルールとして実装できるか** — Lint ルールの追加を提案する前に、対象の PR の head で `packages/eslint-plugin/src/index.ts` の `rules` を読み、同じ目的のルールがすでにないことを確かめる。あれば「既存のルールの拡張」として書く。新規ルールは AST 解析で検出可能であり、誤検知（false positive）が許容範囲に収まること。提案時は以下を含める。
   - ルール名（`@keel/<kebab-case>`。既存の命名規則に合わせ `no-*` / `require-*` / `static-*` / `*-in-*` とする）
   - `invalid` コード例と `valid` コード例を各 1 つ以上（`newRuleTester()` / `newTypedRuleTester()` にそのまま渡せる形式）
   - 既知のすり抜けパターン（別名 import・再 export・ブラケット記法での動的プロパティアクセス・スプレッド構文など）
   - 追加先プリセット（`recommended` と `strict` のどちらに含めるか）
4. **`@keel/runtime` / `@keel/ui` / `@keel/e2e` の共通 API に閉じ込められるか** — 呼び出し側が正しい使い方しかできない共通関数・コンポーネントへ寄せる。
5. **`dependency-cruiser` / `ls-lint` のルールで強制できるか** — モジュール間の依存方向・ファイル配置・ファイル命名の問題。
6. **回帰テストとして固定する** — 個別の業務ロジックの誤りであり、型や静的解析などの構造では防げない場合のみ採用する。
7. **該当なし** — 理由を必ず明記する。「次回からレビューで気をつける」「Skill やドキュメントに追記する」は理由として認めない。

`oxlint` は `--type-aware --type-check`（`oxlint-tsgolint`）で型つき検査を実行しているため、`packages/config/presets/oxlint.json` の既存型つきルールの有効化で済む場合はそちらを優先する。`@keel/eslint-plugin` 側で型情報を使う Lint ルール（`parserOptions.projectService` を必要とする typed lint）を提案する場合は、アプリ向け ESLint 設定の変更もあわせて必要になる旨を明記する。

#### `keel lint` 追加ルール提案（指摘 0 件の PR でも必須）

ラチェット先の検討は `must` / `should` の指摘に限らない。**`must == 0` かつ `should == 0`（`✅ マージ可`）の PR でも**、以下の観点で `keel lint` に追加できるルール候補を必ず評価する。指摘が出なかったのは、作者がたまたま安全に書いただけで、次の PR では機械的に防げない可能性があるためである。提案を書く前に、必ず対象の PR の head で `packages/eslint-plugin/src/index.ts` の `rules`（および `packages/config/presets/eslint-base.mjs`・`eslint.config.mjs`・`oxlint.json`）を読み、同じ目的のルールがすでにないことを確かめる（あれば新規ルールではなく「既存のルールの拡張」として書く）。

- この PR で作者が **手作業で安全に書いたパターン** のうち、別の書き方をすれば `keel lint` を素通りして壊れるもの（例：`Result` を必ず `match` で分岐している、境界で必ず `parse` してからドメイン型に渡している、テナント ID を必ず引数で受け取っている）。
- 型や既存ルールでは **まだ機械強制されていない微妙な不変条件**（例：特定ディレクトリからの import 禁止、ファイル命名規則、特定 API の呼び出し順序、`readonly` の付け忘れ）。
- 既存ルールの **適用範囲の穴**（`files` / `ignores` の glob 漏れ、プリセット未登録、テスト用 override の範囲が広すぎるなど）。

候補の追加先は `@keel/eslint-plugin` の新ルール、`dependency-cruiser`、`ls-lint`、既存 ESLint / oxlint ルールの有効化・設定変更のいずれかとする。評価結果は `review-template.md` の **`### keel lint 追加ルール提案`** に `R1`、`R2`、… として記録する（`swarm-templates.md` §6 の `✅ マージ可` 根拠コメントでも同じ見出し・形式を使う）。

- 提案がある場合は、表（`# | 種別 | ルール名 / 設定 | 対象パターン・元の指摘 | 追加先`）と `<details><summary>R1 <code><ルール名></code> の仕様案</summary>` の仕様案（禁止する形・エラーメッセージ・`RuleTester` の `invalid` / `valid`・既知のすり抜けパターン・設定変更の要否）を必ず埋める。
- 提案がない場合も見出しは削除せず、**`なし — <確認した範囲と既存ルールで十分な理由>`** と記載する（例：「なし — 変更は `packages/runtime/src/date/*.ts` のみで、手書きの日付整形・タイムゾーンなし時刻は `@keel/no-raw-date-format` と `@keel/no-naive-timestamp` が既に検出しており、変更ファイルはどちらの適用対象にも含まれている」）。理由のない「なし」は認めない。
- 誤検知（false positive）が許容範囲に収まらない候補は提案に含めず、「なし」の理由にその旨を書く。

### Step 7 — マージリスクを判定する

マージリスクは「指摘の件数」ではなく、**「そのままマージして不具合が起きた場合の影響範囲とロールバックの難しさ」** で判定する。上位の条件に 1 つでも該当すれば、その上位ラベルを付与する。

| ラベル | 条件 |
|---|---|
| `risk/high` | 未解決の `must` が 1 件以上ある／テナント分離・金額計算・論理削除・楽観ロック・認可に関わるロジックの変更／公開 API（`index.ts`・`exports`・サブパス）の破壊的変更／Lint・型設定の緩和（ルール無効化、`ignores` 拡大、`strict` 系フラグの off）／検証コマンドの失敗、または主要な検証が未実行／依存パッケージの追加・更新差分を精査しきれていない |
| `risk/mid` | `must` はないが `should` がある／新規の公開 API・Lint ルール・UI コンポーネントの追加で、呼び出し側に誤用の余地が残る／テストが正常系のみ／スタック構造上、単体でコマンド検証できない |
| `risk/low` | `must` も `should` もない／変更がパッケージ内部に閉じている（型定義の追加、ボイラープレート、設定を厳格化する方向の変更など）／すべての検証コマンドが成功している |

判定理由は 1〜2 文で簡潔に記載する。ロックファイルのみの更新 PR は、差分に想定外のパッケージ追加・レジストリ変更・不自然なバージョン変化がないことを確認できた場合のみ `risk/low` とする。

### Step 8 — レビュー結果を投稿する

1. `review-template.md` に沿って本文を作成する。**見出し・順序・表の列構成は変更しない**。該当事項がないセクションも削除せず「なし」と記載する。
2. **`### keel lint 追加ルール提案` を必ず埋める**。判定が `✅ マージ可`（`must == 0` かつ `should == 0`）であっても省略しない。Step 6 の評価結果を `R1`、`R2`、… の表と仕様案として書くか、`なし — <確認した範囲と既存ルールで十分な理由>` と書く。
3. 投稿前に「2. 禁止事項」に抵触していないかセルフチェックする。
4. コメントの投稿とリスクラベルの更新を実行する。

```bash
gh pr comment <N> --body-file <埋めたテンプレート>
gh pr edit <N> --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null
gh pr edit <N> --add-label risk/<low|mid|high>
```

- 1 行目のマーカー `<!-- keel-review sha=<headRefOid> -->` は削除しない。同一コミット SHA に対する重複レビューを防ぐ識別子として使用する。
- 同じ PR に新しいコミットが積まれて再レビューする場合は、前回の `must` / `should` 指摘が解消されたかどうかを「前回指摘の追跡」セクションに記載する。
- GitHub の Approve / Request Changes（`gh pr review --approve` / `--request-changes`）および PR のマージ操作は行わない。レビュー判定はコメントと `risk/*` ラベルのみで伝える。

## 2. 禁止事項

レビューコメントに以下の内容を含めてはならない。

- 根拠（`ファイルパス:行番号` と具体的な壊れ方）のない指摘、および検証根拠のない「問題なし」という判定。
- 修正案としての「コメントを追加する」「ドキュメントに書く」「`AGENTS.md` や Skill に注意書きを足す」。
- 修正案としての `as` キャスト、非 null アサーション `!`、`any`、`throw`、`class`、`try/catch`、`safeTry` / ジェネレータ、`eslint-disable`、`@ts-ignore` / `@ts-expect-error`。
- Non-Goals に該当する提案（`spec.yaml`、PostgreSQL RLS、AWS Amplify、自前 Dispatcher、初期段階からの Merge Queue）。
- `keel` CLI から LLM を呼び出す提案。
- Biome が自動整形する範囲のコードスタイル指摘。
- 「全体的に良い」「きれいに書けている」といった評価・感想のみの文。

## 3. カタログの保守（ラチェット運用）

- レビューで `NEW`（既存カタログにない観点）が出た場合は、別 PR で `antipatterns.md` への項目追加を提案する。
- カタログ内の項目が Lint ルールや型によって **完全に** 機械強制されたら、その項目をカタログから削除する。このカタログは項目を増やし続けるためのものではなく、機械的な強制へ移して減らしていくためのリストである。
- 同じ観点 ID の指摘が 2 件以上の PR で繰り返し発生した場合は、`keel lint` 追加ルール提案の Issue 化・実装の優先度を引き上げるべき旨をレビューコメントに明記する。

## 4. 複数 PR の自律収束ループ連携

このスキルは **1 PR を 1 回レビューする** ための基準である。多数の Open PR（Stacked PR）を、Review Swarm と Worker Swarm の協調で「全 PR に `mergable` ラベルが付いた状態」まで回し続ける場合は、`.claude/skills/keel-review-loop/SKILL.md` に従う。

| | `keel-review`（このスキル） | `keel-review-loop` |
|---|---|---|
| 対象 | 1 PR（`baseRefName` との差分） | `main` から一本線で連なる全 Open PR |
| ラベル | `risk/<low\|mid\|high>` のいずれか 1 つ | 未達は `risk/*`、達成時は `risk/*` を外して `mergable` のみ |
| 出力 | `review-template.md` のコメント | 差し戻しは `review-template.md`、達成時は `✅ マージ可` 根拠コメント、終了判定は監査スクリプト |

レビュー基準・観点 ID・重大度・コメント形式は、ループ中もこのスキルが正本である。`keel-review-loop` はループの回し方・役割分担・終了条件・マージ手順だけを定め、この 3 ファイルの基準を上書きしない。
