---
name: keel-review-loop
description: >-
  Use this skill when driving many open (stacked) Pull Requests in the keel
  repository (tyzerrr/keel) to merge-readiness autonomously: a read-only Review
  Swarm and a single-writer Worker Swarm loop through review, risk/* labeling,
  fixes, and lint ratcheting until every open PR carries exactly the `mergable`
  label (in either Autonomous Ratchet Mode, which implements proposed keel lint
  rules as PRs, or Human-Review Proposal Mode, which only writes the proposals
  into PR comments and stops without merging), then audit the final state programmatically and, only on an explicit
  user instruction, merge the stack bottom-up with `--merge --match-head-commit`.
  For reviewing a single PR, use `keel-review` instead.
---

# keel Review Loop (`keel-review-loop`)

`keel` の Open PR 群（主に Stacked PR）を、2 つの Agent Swarm の協調によって「全 PR に `mergable` ラベルが付いた状態」まで自律的に収束させるための手順。

単体 PR のレビュー基準・観点カタログ・コメント形式は `.claude/skills/keel-review/` が正本である。このスキルはそれを前提に、**複数 PR をまたいだループの回し方・役割分担・終了判定・マージ手順** だけを定める。

このスキルは以下の 2 ファイルで構成される。

| ファイル | 役割 |
|---|---|
| `SKILL.md` | Swarm 構成・収束ループ・終了条件・マージ手順・安全弁（このファイル） |
| `swarm-templates.md` | 各 Agent に渡すプロンプトテンプレート、`✅ マージ可` 根拠コメントテンプレート、監査スクリプト、マージスクリプト |

## 0. 前提と用語

- **ラベル** — レビュー中の PR には `risk/low` / `risk/mid` / `risk/high` のいずれか 1 つ、マージ可能と判定した PR には `mergable` のみを付ける。綴りは **`mergable` で固定** であり、`mergeable` というラベルは作らない（GitHub API の `mergeable` フィールド値 `MERGEABLE` / `CONFLICTING` / `UNKNOWN` とは別物）。
- **マーカー** — レビューコメントの 1 行目は必ず `<!-- keel-review sha=<40文字headRefOid> -->` とする。7 桁の短縮 SHA は使わない。終了判定は「最新マーカーの SHA == 現在の `headRefOid`」で行う。
- **スタック** — 対象の Open PR は `main` から 1 本の線で連なる（`baseRefName` が 1 つ下の PR の `headRefName`）。単独運用ではリポジトリの全 Open PR を対象とする。複数のオーケストレータが並走する場合は、オーケストレータごとに重ならないブランチ接頭辞（例: `improve/`・`qa/`）をループ開始時に決め、`headRefName` がその接頭辞で始まる Open PR だけを対象とする（「一本線」は接頭辞ごとに `main` から成り立てばよく、対象外のスタックの上に積むことはできない）。同じ対象範囲の中で分岐したスタックはこのスキルの対象外であり、先に一本化する。
- **ページャ** — 全 Agent はすべての `gh` / `git` 呼び出しの先頭に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。ページャ待ちで Agent が停止するのを防ぐためである。
- **ラチェット運用モード** — ループを起動する呼び出し元（人間またはオーケストレータ）が、§3.1 の **自律ラチェットモード** と **人間レビュー提案モード** のどちらで回すかを必ず指定する。未指定のまま起動しない。

## 1. Swarm 構成とモデル指定

| Swarm | オーケストレータ | ワーカー | 作業ツリー |
|---|---|---|---|
| Review Agent Swarm | Claude Fable（`claude-fable-5-2`）または Gemini Carbon（`gemini-4-carbon`） | Gemini Neon（`gemini-4-neon`）または Claude Opus（`claude-opus-5-5`） | 完全 read-only |
| Worker Agent Swarm | Claude Fable（`claude-fable-5-2`）または Gemini Carbon（`gemini-4-carbon`） | Claude Opus（`claude-opus-5-5`）または Gemini Neon（`gemini-4-neon`） | 単一ライター直列 |

### 1.1 Review Agent Swarm

- 1 ワーカー = 1 PR とし、オーケストレータが PR 番号と `headRefOid` を割り当てる（プロンプトは `swarm-templates.md` §1・§2）。
- 作業ツリーは **完全 read-only** である。使ってよいのは以下だけとする。

  ```bash
  GH_PAGER=cat PAGER=cat gh pr view <PR番号> --json number,title,body,baseRefName,headRefName,headRefOid,files,labels,mergeable,comments
  GH_PAGER=cat PAGER=cat gh pr diff <PR番号>
  GH_PAGER=cat PAGER=cat git --no-pager show <headRefOid>:<path>
  ```

- `git show` の対象オブジェクトが手元にない場合に限り、`GH_PAGER=cat PAGER=cat git --no-pager fetch origin <headRefName>` で取得してよい（`keel-review` Step 1 と同じ扱い。作業ツリーもローカルブランチも変わらない）。
- `git checkout` / `git switch` / `git rebase` / `git push`、ファイル編集、`pnpm install` は行わない。ビルドやテストの実行が必要な場合は、**Worker Swarm が停止している間に限り**、隔離した `/tmp` worktree で検証してよい。

  ```bash
  GH_PAGER=cat PAGER=cat git --no-pager worktree add --detach /tmp/keel-review-<PR番号>-<headRefOidの先頭7桁> <headRefOid>
  # 検証後
  GH_PAGER=cat PAGER=cat git --no-pager worktree remove --force /tmp/keel-review-<PR番号>-<headRefOidの先頭7桁>
  ```

- GitHub への書き込みは、担当 PR へのコメント投稿とラベル付け替えだけである。

### 1.2 Worker Agent Swarm

- リポジトリへの書き込み（commit・rebase・push・PR 作成）は **単一ライターで直列に** 行う。同時に 2 つのワーカーがブランチを書き換えると、スタック伝播のリベースが衝突して SHA の追跡が崩れるためである（プロンプトは `swarm-templates.md` §3〜§5）。
- 1 PR あたり **`<= 5` ファイル**、**1 PR = 1 意図**（`keel-review` の `PR-01` / `PR-02`）。
- `pnpm-lock.yaml` の変更は、スタック最上段の **ロックファイル 1 ファイルだけの専用 PR** に分離する（`PR-03`）。
- `origin/main` の取り込みは `git merge --no-ff origin/main` で行い、既存のマージコミットはリベースで潰さない。上位スタックへの伝播は `git rebase --rebase-merges --onto <親の新しい head> <親の旧 head> <子ブランチ>` で行う。
- push は `git push --force-with-lease=<ブランチ>:<旧headRefOid> origin <ブランチ>` とし、Review Swarm が見ている SHA 以外を上書きしない。
- 実装時は必ず `node packages/cli/dist/bin.js lint --json` でドッグフーディングし、全チェックが `"ok": true` であることを確認する（`dist` が古い場合は先に `pnpm build`）。

## 2. 自律収束ループ（5 ステップ）

Step 2 → Step 3 → Step 4（または Step 5）を、§4 の終了条件を満たすまで繰り返す。各ラウンドの開始時に、オーケストレータは対象の全 Open PR の `headRefOid` を取得し直す。

### Step 1 — 準備

```bash
GH_PAGER=cat PAGER=cat gh label create mergable --color 0e8a16 --description "Mergeable: passed AI review" || true
GH_PAGER=cat PAGER=cat gh label create risk/low --color 0e8a16 --description "Merge risk: low (AI review)" || true
GH_PAGER=cat PAGER=cat gh label create risk/mid --color fbca04 --description "Merge risk: mid (AI review)" || true
GH_PAGER=cat PAGER=cat gh label create risk/high --color d73a4a --description "Merge risk: high (AI review)" || true
GH_PAGER=cat PAGER=cat gh pr list --state open --limit 1000 --json number,title,baseRefName,headRefName,headRefOid,labels,mergeable
```

- 複数のオーケストレータが並走する場合は、ループ開始時にブランチ接頭辞を決め、`headRefName` がその接頭辞で始まる Open PR だけを対象とする（対象外の Open PR の番号と `headRefName` も把握しておく）。単独運用では接頭辞を指定せず全 Open PR を対象とする。
- 対象 Open PR について `baseRefName` ← `headRefName` の連鎖を `main` から辿り、スタック順（底 → 最上段）の一覧を作る。対象内で base が `main` の PR がちょうど 1 件であり、対象外のスタックの上に積まれた PR・分岐・孤立・循環がないことを確認する（`swarm-templates.md` §7 の監査スクリプトに、並走時は `--head-prefix <接頭辞>` を渡すことでそのまま検査できる）。
- 一本線になっていない場合は、ループを始める前に人間へ報告する。

### Step 2 — 対応（Worker Swarm）

- 差し戻された PR（`risk/*` 付き）のレビュー指摘を修正し、その PR より上のスタックすべてへ変更を伝播（リベース）する。
- 修正対象より **下位の PR は SHA が変わらない**。そのため、下位 PR に対する Wave 1 の Review Swarm と、上位 PR を書き換える Worker Swarm は並列に実行してよい。
- 終了時に、書き換えたすべての PR について旧 SHA → 新 SHA の対応表をオーケストレータへ返す（返却形式は `swarm-templates.md` §4）。

### Step 3 — レビュー＆リスク判定（Review Swarm）

- `.claude/skills/keel-review/SKILL.md` / `antipatterns.md` / `review-template.md` に従ってレビューする。
- 最新マーカーの SHA と現在の `headRefOid` が一致しない PR は、レビュー前に `mergable` を外す（新しいコミットは未レビューであるため）。

  ```bash
  GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --remove-label mergable 2>/dev/null || true
  ```

- **過剰レビューをしない**。`keel-review` Step 5 の 6 要素を満たせない指摘や、収束を遅らせるためだけの nit を捏造しない。
- `PR-03` に従ってロックファイルが最上段に分離されている場合、中間 PR で `pnpm install --frozen-lockfile` が単体で通らないことは欠陥として扱わない。検証はスタック最上段で行う。
- 下位 PR の `should` が上位 PR で解消済みと判断する場合は、解消した PR 番号と commit SHA を明記し、実地で検証する。解消 commit の差分と、上位 PR の head 時点で修正後の内容になっていることの両方を `git show` で確かめる。

  ```bash
  GH_PAGER=cat PAGER=cat git --no-pager show <解消commitのSHA> -- <path>
  GH_PAGER=cat PAGER=cat git --no-pager show <上位PRのheadRefOid>:<path>
  ```

### Step 4 — 未達成時の差し戻し

`must > 0`、未解消の `should > 0`、`mergeable == "CONFLICTING"` のいずれかに該当する場合は差し戻す。

- 判定は `review-template.md` の基準に従う。`must > 0` または検証失敗は `⛔ 要修正`、それ以外（未解消の `should`・`CONFLICTING`・検証未実行）は `⚠️ 修正後マージ可` とする。
- コメントは `review-template.md` の完全形で、1 行目に `<!-- keel-review sha=<40文字headRefOid> -->` を付けて投稿する。
- `risk/*` は 1 つだけ付ける。`mergable` が付いていれば外す。

```bash
GH_PAGER=cat PAGER=cat gh pr comment <PR番号> --body-file <埋めたテンプレート>
GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --remove-label mergable --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null || true
GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --add-label risk/<low|mid|high>
```

その後、Worker Swarm へ差し戻す（Step 2 へ）。

### Step 5 — マージ可能時

`must == 0`、未解消の `should == 0`、`mergeable == "MERGEABLE"` をすべて満たす場合にのみ実行する。

1. 直前に `headRefOid` を取り直し、レビューした SHA と一致することを確認する。一致しなければ何もせず Step 3 からやり直す。
2. 付いている `risk/*` をすべて外し、`mergable` を付ける。

   ```bash
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null || true
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --add-label mergable
   ```

3. **マージ可能と判断した根拠コメント** を投稿する。1 行目は `<!-- keel-review sha=<40文字headRefOid> -->`、2 行目は `## keel Review — ✅ マージ可` とし、以下を必ず含める（テンプレートは `swarm-templates.md` §6）。
   - 観点チェック結果（`must 0 / should 0`）
   - 前回指摘・下位 PR 指摘の解消を `git show` で検証した結果（PR 番号と SHA）
   - `baseRefName` に対する `MERGEABLE` の確認結果
   - スタック最上段での検証結果
   - **`### keel lint 追加ルール提案`** — `must 0 / should 0` でも省略しない。`keel-review` Step 6 の評価結果を `R1`、`R2`、… の表と `RuleTester` の `invalid` / `valid` を含む仕様案として書くか、`なし — <確認した範囲と既存ルールで十分な理由>` と書く（§3）。

`gh pr review --approve`、`gh pr merge`、`gh pr close` は、ユーザーの明示的な指示がない限り **絶対に実行しない**。

## 3. Linter ラチェット原則（`1 ミス = 1 ルール`）

レビュー中に、`keel lint` で機械的に検出できる再発パターン（`keel-review` Step 6 の 1〜5）を見つけたら、レビューコメントでの指摘に留めずルール化する。指摘が 0 件の PR でも、作者が手作業で安全に書いたパターンや、まだ機械強制されていない不変条件を `keel lint` のルール候補として評価する（`keel-review` Step 6「`keel lint` 追加ルール提案」）。

Review Swarm は、差し戻しコメント（`review-template.md`）と `✅ マージ可` 根拠コメント（`swarm-templates.md` §6）の **両方** に、必ず **`### keel lint 追加ルール提案`** を記載する。

- 提案がある場合 — `R1`、`R2`、… の表（`# | 種別 | ルール名 / 設定 | 対象パターン・元の指摘 | 追加先`）と、`<details><summary>R1 <ルール名> の仕様案</summary>` に禁止する形・エラーメッセージ・`RuleTester` の `invalid` / `valid`・既知のすり抜けパターン・設定変更の要否を書く。
- 提案がない場合 — `なし — <確認した範囲と既存ルールで十分な理由>` と書く。見出しは削除しない。

提案をどう扱うかは、§3.1 のラチェット運用モードで決まる。

### 3.1 ラチェット運用モード

呼び出し元（人間、または Review / Worker Swarm オーケストレータを起動するオーケストレータ）が、ループ開始時にどちらかを指定する。指定は `swarm-templates.md` §1・§2・§3 の `ラチェット運用モード:` 欄に書いて全 Agent へ伝える。

| | 自律ラチェットモード（Autonomous Ratchet Mode） | 人間レビュー提案モード（Human-Review Proposal Mode） |
|---|---|---|
| `ラチェット運用モード:` の値 | `自律ラチェット（Worker Swarm でルール PR 実装）` | `コメント提案のみ（PR コメントに提案を記載し人間レビュー待ち）` |
| `### keel lint 追加ルール提案` | 全レビューコメントに記載する | 全レビューコメントに記載する（最終の `## keel Review — ✅ マージ可` コメントを含む） |
| ルールの実装 | Worker Swarm が新しい stacked PR として実装する | 実装しない。提案は PR コメントに残すだけ |
| 終了状態 | 実装したルール PR を含む全 PR が `mergable`。ユーザーの事前許可がある場合のみ §5 でマージし、`dist/` を再ビルドする | 全 PR が `mergable` になった時点で **マージせずに停止** し、人間へ報告する |

#### 自律ラチェットモード（Autonomous Ratchet Mode）

1. Review Swarm が、`### keel lint 追加ルール提案` に書いた各 `R` 番号を、ラチェット候補（観点 ID・検出条件・元の PR 番号・コメント URL）としてオーケストレータへ返す。
2. Worker Swarm が、`tyzerrr/keel` 上の `<= 5` ファイルの新しい stacked PR として実装する（プロンプトは `swarm-templates.md` §5）。
   - `@keel/eslint-plugin` の新ルール — `RuleTester` で `invalid` → `valid` の順に TDD で書く（`LINT-01`〜`LINT-06`）。
   - `dependency-cruiser` / `ls-lint` のルール、既存 ESLint / oxlint ルールの有効化、またはパッケージ境界テスト。
3. `node packages/cli/dist/bin.js lint --json` でスタック全体をドッグフーディングし、新ルールが既存コードに誤検知を出さないことを確認する。
4. 同じ PR で `.claude/skills/keel-review/antipatterns.md` を更新する（機械強制が完了した項目は削除、ラチェット候補欄の更新）。
5. 新しい PR も他の PR と同じく、このループで `mergable` まで収束させる。
6. ユーザーがマージを **事前に明示的に許可している場合に限り**、§4 の監査通過後に §5 の手順で `tyzerrr/keel` の `main` へマージし、`main` で `pnpm build` を実行して `dist/`（`packages/cli/dist/bin.js` など）を再ビルドする。許可がなければ `mergable` で停止する。

#### 人間レビュー提案モード（Human-Review Proposal Mode）

1. Review Swarm は、各 PR のレビューコメント（差し戻しコメントと、最終の `## keel Review — ✅ マージ可` コメントの両方）に、`### keel lint 追加ルール提案` として `R1`、`R2`、… と `RuleTester` の `invalid` / `valid` を含む仕様案、または `なし — <確認した範囲と既存ルールで十分な理由>` を直接書き込む。
2. Worker Swarm は、コード PR の指摘修正だけを行い、ルール PR（`swarm-templates.md` §5）は起動しない。
3. コード PR のスタックを `mergable` まで収束させ、§4 の監査で終了コード 0 を確認する。
4. **マージせずに停止する**。人間のレビュアーがコード PR と `keel lint` ルール提案を同時に確認できるよう、PR 番号・`headRefOid`・各 PR の `R` 番号一覧を人間へ報告する。§5 のマージは、人間がレビューしたうえで改めて明示的に指示した場合にのみ実行する。採用された提案のルール PR 化は、次回のループを自律ラチェットモードで起動して行う。

## 4. 終了条件とプログラム監査

以下をすべて満たしたときにループを終了する。目視ではなく `swarm-templates.md` §7 の監査スクリプト（並走時は `--head-prefix <接頭辞>` 付き、単独運用は指定なし）で判定し、終了コード 0 を確認する。並走時は対象外の Open PR の件数・番号・`headRefName` が判定とは別に表示されることも確認する。上段がレビュー・修正中でも、`main` から下から連続して `mergable` になった先頭区間を先に段階的マージしたい場合は、`--through <PR番号>` を渡すことで鎖全体の一本線検査を行ったうえで底から `#<PR番号>` までの区間だけを監査できる（ただし、`✅ マージ可` の根拠が上の修正 PR にある組や、依存追加 PR と直上の `pnpm-lock.yaml` 更新 PR の組など、単独で `main` に入れると不整合になる組の途中で `--through` を切ってはならない。組の上端まで含めるか、組の手前で止める）。

- 対象の全 Open PR（`--through` 指定時は先頭区間）のラベルが `["mergable"]` と完全一致する（`risk/*` は 0 件）。
- 対象区間内に `mergeable == "CONFLICTING"` の PR が 0 件（`UNKNOWN` は未確定として扱い、時間をおいて再監査する）。
- 対象区間の全 PR に、現在の `headRefOid` と完全一致するマーカーを持つ `✅ マージ可` コメントがあり、それがその PR の最新の keel-review コメントである。
- 対象の Open PR 全体が `main` から一本線のスタックを成している（対象外のスタックの上に積まれていない）。
- スタック最上段（`--through` 指定時は対象区間の最上段）の隔離 worktree で以下がすべて成功している。

  ```bash
  pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm lint && pnpm test
  node packages/cli/dist/bin.js lint --json
  ```

スクリプトはリポジトリ外（`mktemp -d` で作ったディレクトリ）に保存して実行し、終了後に削除する。

## 5. ボトムアップ・スタックマージ手順

**ユーザーから明示的なマージ指示があった場合のみ** 実行する。§4 の監査が通っていることが前提である。`swarm-templates.md` §8 のスクリプトを使い（並走時は §4 と同じ `--head-prefix <接頭辞>` を付け、先頭区間だけを段階的にマージする場合は §4 の監査に通したのと同じ `--through <PR番号>` を付ける。組でマージする PR の途中で `--through` を切らない）、まず `--execute` なし（dry-run）で計画と対象外 Open PR を確認してから `--execute` を付ける。

スタックの底から 1 PR ずつ、以下を順に行う。

1. 親 PR のマージ後、`baseRefName == "main"` になるまで待つ。GitHub が子 PR の base を自動で付け替えるのは親の head ブランチが削除されたとき（リポジトリ設定の自動削除を含む）だけであり、`--delete-branch` を使わないこの手順では通常付け替わらない。その場合は `gh pr edit <PR番号> --base main` で付け替える。
2. `mergeable == "MERGEABLE"` になるまで待つ。付け替え直後はしばらく `UNKNOWN` になる。`CONFLICTING` なら停止する。
3. `headRefOid` を取り直し、ラベルが `["mergable"]` であること、最新の `✅ マージ可` マーカーの SHA と一致することを確認する。不一致なら停止する（未レビューのコミットを取り込まないため）。
4. `--squash` ではなく **`--merge --match-head-commit <headRefOid>`** でマージする。`--delete-branch` は付けない。

```bash
GH_PAGER=cat PAGER=cat gh pr merge <PR番号> --merge --match-head-commit <headRefOid>
```

マージコミット方式を使うのは、各 PR のコミット SHA をそのまま `main` に残すためである。squash すると上位 PR から見た親コミットが `main` に存在しなくなり、付け替えのたびにコンフリクトが起きる。

1 件でもマージできない PR があればその時点で停止し、上位 PR へ進まない。複数のオーケストレータが並走しており、一方のスタックが先に `main` へマージされた場合は、もう一方の Worker Swarm がスタック底のブランチで `git merge --no-ff origin/main` を実行し、§1.2 の手順で上位へ伝播する。

## 6. 運用上の禁止事項と安全弁

- **無限ループを防ぐ**。以下のいずれかに該当したらループを止め、状況（PR 番号・SHA・指摘 ID・直近 3 ラウンドの経緯）をまとめて人間へエスカレーションする。
  - 同じ指摘（同じ PR・同じ観点 ID）が 3 ラウンド続けて解消しない。
  - 指摘同士、または指摘と設計原則・Non-Goals が衝突している。
  - 認証・権限エラー（`gh auth`、push 拒否、ブランチ保護）。
  - モデルのレート制限・コンテキスト上限で作業を継続できない。
- **レビューを使い回さない**。新しい SHA のレビューや再チェックは、必ず新しい委譲として起動する。`t3_thread_send` で過去のレビュースレッドに追加依頼して再利用しない。前回の文脈に引きずられて、新しい差分を見落とすためである。
- **Review Swarm は作業ツリーに書き込まない**。Worker Swarm は同じスタックに対して 2 つ以上のライターを同時に動かさない。複数のオーケストレータが並走する場合は、別々の worktree と重ならないブランチ接頭辞を使い、互いのスタックの上に積まず、対象外の PR・ブランチには一切書き込まない。
- **`mergable` 以外のゴールを作らない**。ラベル付けはこのループの判定結果の表明であり、Approve・マージ・クローズはユーザーの明示的な指示があるときだけ行う。
- **ページャで止めない**。すべての `gh` / `git` に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。
