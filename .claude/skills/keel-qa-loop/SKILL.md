---
name: keel-qa-loop
description: >-
  Use this skill when driving a target Pull Request (top of an implemented and
  reviewed PR stack) in a keel-based B2B application repository to QA
  convergence through multi-round independent blind QA, failure triage and
  re-triage rounds, permission-matrix coverage and waiver handling, application
  bug fixes under tamper-evident `--qa-sha` guards, and spec-only dispute
  adjudication, stopping without merging once `keel qa report` reaches `passed`
  or `passed_with_pending` (or only human-decision items remain). For running a
  single round of independent blind QA without fix loops, use `keel-qa`
  instead.
---

# keel QA Convergence Loop (`keel-qa-loop`)

`keel` を使う案件リポジトリにおいて、実装とレビューを終えた 1 つの対象 PR を、独立 QA とアプリ修正の往復によって収束状態まで自律的に運ぶための手順。

- **読者**: このスキルだけを渡されて起動される **オーケストレーター Agent**（Claude・Gemini・Grok など）と、それを監督する **人間**。
- **位置づけ**: `keel-review`（単体レビュー）に対する `keel-review-loop` と同じく、`.claude/skills/keel-qa/`（単体 QA）に対する**ループ版の手順**である。ブラインド規則・単体 QA の Step 0〜8・QA ワーカー用プロンプトと返却形式は `.claude/skills/keel-qa/SKILL.md` および `qa-templates.md` を正本とし、本書では節番号で参照する。

| ファイル | 役割 |
|---|---|
| `SKILL.md` | 目的・役割・レーンとブランチ構造・状態遷移（L0〜L7）・上限と停止・レビューとの関係・禁止事項（このファイル） |
| `loop-templates.md` | 修正／裁定／再判定ワーカー起動プロンプト、確認コマンド、修正 PR 本文、notes 書き直し例、最終報告の固定形式 |

## 0. 前提と用語

- **対象 PR** — 案件リポジトリで実装・コードレビューが完了した PR（Stacked PR の場合はスタック最上段の PR）。このループの起点であり、対象 PR 自体のブランチは書き換えない。
- **QA レーン** — 対象リポジトリの QA 専用 git worktree。人間が作業中のチェックアウトとは分離し、1 レーンで同時に扱う対象は 1 つだけとする。
- **`QA_SHA`** — `e2e/qa/**` のみをコミットして QA スイートを凍結した 40 桁（SHA-256 リポジトリでは 64 桁）のコミット SHA。`keel qa run --qa-sha <QA_SHA>` の改ざん検知の基準点になる。
- **`oracle`** — 各 QA テストタイトル `[QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動` に埋め込む期待挙動の根拠（`SPEC:"..."`・`B2B:<id>`・`A<n>` の 3 種。詳細は `keel-qa` `SKILL.md` §2）。
- **`Assumptions` / `@pending:A<n>`** — 仕様の曖昧点に対して実装側が記録した仮決定 `A<n>` と、金額・権限・テナント・不可逆削除に関わり人間の承認を要するテストに付けるタグ。
- **判定案・未実施の申告（notes）** — QA ワーカーが `.keel/qa-notes.md`（git 管理外）に書く、失敗テストごとの原因分類（`### <testId>`：`BUG` / `ASSUMPTION_MISSING` / `ESCALATE` / `ENV`）と、仕様が空白の権限マトリクス必須ケースの申告（`### 未実施: <id>`：`ASSUMPTION_MISSING` / `ESCALATE`。詳細は `keel-qa` `SKILL.md` §3 Step 4）。notes はラウンドごとに書き直し、過去の正式記録は対象 PR の投稿済み QA コメントとする。
- **同じ失敗** — `fingerprint` が同じで、かつ `tests.failures[].message` の 2 行目以降（`Expected` / `Received` / `Locator`、自動失格なら検出内容）も同じ失敗を指す。`fingerprint` はエラーメッセージの 1 行目だけから作られるので、一致していても `message` が違えば「別の失敗」として扱う（試行は消費せず、L7 で判定し直す）。
- **再判定ラウンド（L7）** — `QA_SHA` を変えずに新しい独立 QA ワーカー（ブラインド）を起動し、修正後に残った別の失敗（または L4 の単独再実行でも落ちた `ENV` 失敗）や、全件合格後に残った未申告の `coverage.untested` を証跡と oracle だけから判定し直すラウンド。
- **異議（`DISPUTE`）** — テストの期待が仕様・B2B 既定・Assumptions と矛盾すると修正ワーカーが判断したとき、コードもテストも曲げずに仕様原文を引用して申し立てる手続き。
- **ページャ無効化** — すべての `gh`・`git` 呼び出しの先頭に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。ページャ待ちによる停止を防ぐためである。

## 1. 目的と基本原則

- **ゴール**: 対象 PR を「実装とレビューが済んだ状態」から「QA に合格し QA スイート PR のレビュー指摘も解消した状態（`passed` / `passed_with_pending`）、または人間の判断待ち項目だけが残った状態」まで運ぶ。
- **CLI による決定的判定（「決定的な処理は CLI、判断だけ Agent」）**: 合否や分岐はすべて `keel` CLI の出力（`keel verify --json` の `ok`、`keel qa run --json` の `exitCode`・`category`・`coverage`、`keel qa report --json` の `verdict`）だけで決める。推測で先へ進まない。
- **マージ・ラベル操作をしない**: 合格しても PR のマージは人間の明示的な指示があるときだけ行う。PR ラベルも一切変更しない（`risk/*` と `mergable` はレビュー側が管理するため。QA の機械可読な証跡は対象 PR コメント 1 行目の `<!-- keel-qa run=<runId> tested=<sha> qa-sha=<qaSha> pr-head=<headRefOid> -->` で残す）。

## 2. 登場する役割と情報境界

| 役割 | やること | 見てよいもの | 変えてよいもの |
|---|---|---|---|
| オーケストレーター | ブランチ準備、ワーカー起動、事実確認、push、PR 作成、コメント投稿と確認、状態管理、最終報告 | すべて | ブランチと PR のみ。テストもアプリのコードも自分では書かない |
| QA ワーカー（L1） | `keel-qa` に従って独立ブラインド QA スイートを執筆・凍結・検証実行する | `keel-qa` `SKILL.md` §2 の範囲 | `e2e/qa/**` だけ（および `.keel/qa-notes.md`） |
| 再判定 QA ワーカー（L7） | スイートを変えずに残存失敗や未申告の `coverage.untested` を判定し notes を書き直す | `keel-qa` `SKILL.md` §2 の範囲と指定 `runId` の実行証跡 | `.keel/qa-notes.md` のみ（追跡ファイル変更・`keel qa run` 実行不可） |
| 修正ワーカー（L5） | QA が見つけた `BUG` をアプリ側で修正し、単体・結合テストを追加する | 実装・テスト・QA コメント・実行証跡 | `e2e/**`・保護対象設定・`apps/api/src/__qa/**`（`*.test.ts` を除く）以外のアプリコード |
| 裁定 QA ワーカー（L5） | 修正ワーカーの `DISPUTE` を仕様・B2B 既定・Assumptions だけを根拠に裁定する | `keel-qa` `SKILL.md` §2 の範囲と異議が引用した仕様／oracle 原文 | 認容時に限り該当テスト（`e2e/qa/**`）のみ（および `.keel/qa-notes.md`） |
| 人間 | 仕様の空白・`@pending:A<n>` の承認・`ESCALATE`・行き詰まりの判断、マージの指示 | — | — |

- **毎回新規セッションで起動する**: ワーカーはラウンドごと（および異議棄却後の再開ごと）に新しく起動し、過去ラウンドのワーカーを使い回さない。
- **ブラインド境界の死守**: QA ワーカー・再判定 QA ワーカー・裁定 QA ワーカーには、実装の会話履歴・PR 本文の実装説明・修正ワーカーの実装説明を一切渡さない。
- **単一ライターと読み取り並行**: QA レーン（作業ツリー）に書き込むワーカーは常に 1 体だけとする。ただし `git show` や `gh pr diff` 等の読み取りに限るワーカー（`keel-review` のレビューなど）は並行して動かしてよい。

## 3. レーンとブランチの形

- **QA レーンの要件**: 人間が使っているチェックアウトとは別の専用 worktree で、`node_modules/@keel/*` が解決でき依存が導入済みであること。
- **ブランチの積み方（下が土台。1 修正ラウンド = 1 ブランチ = 1 PR）**:

```text
<対象 PR の head ブランチ>                QA される側（このループでは変更しない）
  └ qa/<scope>-suite-v1                   QA スイート v1 の PR（e2e/qa/** だけ。最終コミットが QA_SHA）
      └ fix/<scope>-qa-r1                 修正ラウンド 1 の PR（base: suite-v1）
          └ fix/<scope>-qa-r2             修正ラウンド 2 の PR（base: fix r1）
              └ chore/<scope>-e2e-harness （必要時のみ）ハーネス更新に伴う保護対象の整合 PR（base: fix r2。次の QA_SHA より前）
                  └ qa/<scope>-suite-v2   スイート改訂 v2 の PR（base: 直前のブランチ。新しい QA_SHA）
                      └ fix/<scope>-qa-r3 修正ラウンド 3 の PR（base: suite-v2。r<n> は版をまたぐ通し番号）
```

- **1 修正ラウンド = 1 PR とする理由**: ラウンドごとに原因も変更意図も異なるため、前のラウンドの head から `fix/<scope>-qa-r<n>`（`r<n>` はスイートの版をまたぐ通し番号）を切り、前のラウンドのブランチを `--base` にして 1 PR = 1 意図・5 ファイル以内（`create-pr` 準拠。超える場合は意図ごとに分割して積む）を保つ。
- **修正を QA スイートの上に積む理由**: `keel qa run --qa-sha <QA_SHA>` は `PREFLIGHT` で `QA_SHA` が `HEAD` の祖先であることと、`QA_SHA` 以降に `e2e/**` および保護対象設定（`pnpm-workspace.yaml`・`.npmrc`・`.pnpmfile.*`・`patches`・ルート `package.json` の `scripts` / `pnpm` / `resolutions` と QA 関連依存）が不変であることを機械的に検査し、違反時は終了コード `6`（`guard_violation`）で落とす。これにより CLI が検知する範囲（`e2e/**` と保護対象の設定）の改ざんを構造的に防ぎ、CLI が検知しない `apps/api/src/__qa/**`（QA のシード・リセット・QA 用サーバー。`*.test.ts` は除く）は本スキルの禁止規則と L6 でのオーケストレーターによる `git diff --name-only <QA_SHA>..HEAD` 確認で守る。
- **ハーネスの更新で保護対象を変える必要が出た場合**: `keel` 本体の更新（例: `createKeelTest` の必須オプション `roleSchema` の追加）に合わせて `e2e/fixtures.ts` などの保護対象や `apps/api/src/__qa/**`（`*.test.ts` を除く）を変える必要が出たら、QA スイートともアプリ修正とも別の PR（1 PR = 1 意図）として、**次の版の QA スイートのコミット（`QA_SHA`）より前**（初回の `v1` 開始前に必要なら対象 PR の head と `suite-v1` の間）に積む。`QA_SHA` より後には置けない（保護対象は `keel qa run --qa-sha` がガード違反で落とし、`apps/api/src/__qa/**` も L6 の確認基準で禁止するため）。この変更は情報境界と変更許可範囲を守るため QA ワーカーにも修正ワーカーにもさせず、オーケストレーターが実装担当に依頼し、積んだブランチの head を次の版の QA ワーカーの開始コミットとして渡す。
- **検証コミットと対象 PR head の差**: 修正やスイートを積んだ後の QA コメントは対象 PR の head より先のコミットに対する結果であり、対象 PR 単体をマージすると修正未適用の状態が出荷される。`keel qa report --post-pr` は PR head より先のコミット数と一覧をコメントに自動で明示する。

## 4. 状態と分岐（L0〜L7）

```text
L0 準備 → L1 QA ラウンド → L2 公開の確認 → L3 分岐
   passed / passed_with_pending → スイート PR に未解消のレビュー指摘があれば L1（改訂）、無ければ完了
   failed                       → L4 仕分け（BUG が 0 件なら人間の判断待ちで完了）
                                    └ BUG あり → L5 修正ラウンド → L6 事実確認・公開
                                        ├ app_setup_error / guard_violation → 上限内なら次の L5、上限到達なら行き詰まり
                                        ├ infra_error / lock_unavailable / interrupted → 環境を直して再実行（直らなければ行き詰まり）
                                        ├ 判定済み（または全件合格・申告充足）→ 投稿して L3
                                        └ 未判定の失敗 / 未申告の未実施      → L7 再判定ラウンド
                                            ├ テスト側の誤り / テスト追加が必要 → L1（次の版）
                                            ├ BUG あり               → 投稿して L5
                                            ├ すべて BUG 以外         → 投稿して完了（人間判断待ち）
                                            └ 申告だけで足りる        → 投稿して L3
   guard_violation / not_run（L1 の検証実行の場合）→ L1 をやり直す（1 回まで。直らなければ行き詰まり）
```

- **ループの途中で対象 PR の head が進んだ場合（`keel qa report --post-pr` が `pr_head_not_tested` で拒否された場合、または L2 で `pr-head` が一致しない場合）**: `git rebase` しない。直前のブランチの head から、取り込み専用のブランチ `chore/<scope>-sync-target` を切り、新しい対象 head を `git fetch` のうえで `git merge --no-ff <新しい対象headRefOid>` で取り込んで、別の PR にする（スイートの PR を `e2e/qa/**` だけに保つため）。その head から次の版の `qa/<scope>-suite-v<k+1>` を切って L1 を行う（取り込みは、新しい `QA_SHA` より前になる）。この改訂は版の上限（§5）に数える。競合した場合（`git merge --abort` で戻す）と、上限に達している場合は、**行き詰まり**として報告する。

### L0 — 準備

1. **対象の確定**: リポジトリ（`<owner>/<repo>`）、対象 PR 番号（スタック最上段）、`headRefName`、`headRefOid`（40 桁）を取得する（`loop-templates.md` §4.1）。
2. **QA レーンの用意**: 対象 PR の `headRefOid` から `qa/<scope>-suite-v1` を作成し、`git status --porcelain` が空で依存が導入済みであることを確かめる。
3. **事前ビルド検証**: 対象の head で `pnpm exec keel verify --json` が `ok: true` であることを確かめる。失敗した場合は QA を始めず実装側へ差し戻す（赤いビルドの上で QA をしないため）。
4. **入力の収集**: `keel-qa` `SKILL.md` §1 の 9 項目（作業ディレクトリ、QA 対象、開始コミット、差分の基準点、仕様の正本、スタック内各 PR 本文の `## Assumptions` 節の一覧［無ければ `なし`］、対象の `featureId`、投稿の扱い、スキルの場所［`keel` のチェックアウト内の `keel-qa` スキルディレクトリの絶対パス。案件リポジトリへ未追跡のままコピーしない］）を揃える。

### L1 — QA ラウンド

- `qa-templates.md` §1 のプロンプトを確定値で埋め、新しい QA ワーカーを 1 体起動する（手順は `keel-qa` `SKILL.md` §3 Step 0〜8。開始コミットは、初回なら対象 PR の `headRefOid`［前にハーネス整合 PR を挟んだ場合はその head］、改訂や未公開版への追加なら指定した QA ブランチの現在の head を渡す）。
- スイート改訂（`v2`・`v3`）で L1 に入る場合、または `v1` の前にハーネス整合 PR（`e2e/fixtures.ts` などの変更）を挟んだ場合は、直前の土台ブランチの head から `qa/<scope>-suite-v<k>` を切り（改訂時は書き直す前の `.keel/qa-notes.md` をリポジトリ外へ控え）、投稿の扱いを `凍結と検証実行まで行って返却し、投稿はオーケストレーターが行う` に指定する（スイート PR の `--base` は直前の土台ブランチ、コメント投稿先は元の対象 PR 番号と分かれるため）。§6 のとおり、レビュー指摘と網羅不足のテスト追加は可能な限り 1 回の改訂にまとめる。
- **未公開の版への追加**: 版（`v1`・`v2`・`v3`）は QA スイート PR として公開した単位で数える。まだ公開していない版に、公開前に増えた要件（新しい既定 oracle、ハーネスの新機能）のテストを足す場合は、その QA ブランチの現在の head を開始コミットにして新しい QA ワーカーを起動し、同じブランチに新しいコミットを積み（`git commit --amend` はしない）、最後のコミットを `QA_SHA` にして同じ版として公開してよい（このための QA ワーカーの追加の起動は版の上限には数えない）。ただし、上限を回避する手段にしないため、レビュー指摘への対応と、網羅の不足・テスト側の誤りの修正は、これまでどおり次の版として数える。
- `qa-templates.md` §6 形式の返却を受け取る。Step 0 で `ENV` 停止した場合は環境（または §3 に従い保護対象の整合 PR）を直してやり直す（ラウンド数非消費、最大 2 回）。`coverage.unreadable` が 1 回再実行後も残って停止した場合は、`keel` 側の不具合として行き詰まり報告する。

### L2 — 公開の確認

ワーカーの自己申告を信用せず、`loop-templates.md` §4 のコマンドで以下をすべて確かめる（オーケストレーター投稿指定時は先に直前の土台ブランチを `--base` にして QA スイート PR を作成し、`keel qa report --post-pr <対象PR番号> --json` を行う。投稿が `coverage_incomplete` で拒否された場合は L6 Step 3 と同じく扱い、`pr_head_not_tested` で拒否された場合［QA ワーカーが `pr_head_not_tested` で未投稿返却した場合を含む］は §4 冒頭の「ループの途中で対象 PR の head が進んだ場合」の規則に従う）。

1. **QA スイート PR の存在と純度**: Open 状態で、`baseRefName` が直前の土台ブランチ（初回は対象 PR の head ブランチ。ハーネス整合 PR を挟んだ場合はそのブランチ。改訂版は直前のブランチ［コミットが 0 件の修正ブランチは飛ばし、その 1 つ下のブランチ］）であり、変更ファイルがすべて `e2e/qa/**`（5 ファイル以内）であること。
2. **対象 PR の QA コメント**: 最新 `<!-- keel-qa ... -->` 先頭行の `run`・`tested`・`qa-sha`・`pr-head` が、それぞれ検証実行の `runId`・**その検証実行をしたブランチの head（= `report.git.sha`）**・`QA_SHA`・対象 PR の現在の `headRefOid` と完全一致すること（`pr-head` が一致しない場合は §4 冒頭の「ループの途中で対象 PR の head が進んだ場合」の規則に従う）。
3. **CLI による `verdict` 取得**: `pnpm exec keel qa report --run <runId> --notes .keel/qa-notes.md --json` の `verdict` を読む。

### L3 — 分岐

| `verdict` | 状態の意味 | 次の遷移 |
|---|---|---|
| `passed` | 全テスト合格、`@pending` なし、権限マトリクスが `evaluated` で `total > 0`・`untested` 0 件・`unreadable` 0 件 | スイート PR のレビュー未解消指摘があれば **L1（次の版）**、無ければ **完了**（§8 へ） |
| `passed_with_pending` | 全テスト合格だが、`@pending:A<n>` あり / 未実施の申告あり / 網羅判定不能 / 必須 0 件（`total === 0`） / 観測を読めないテストあり、のいずれか | スイート PR のレビュー未解消指摘があれば **L1（次の版）**、無ければ **完了**（保留理由を §8 に列挙して報告） |
| `failed` | テスト失敗あり（`category === "check_failed"`） | **L4（仕分け）** へ |
| `guard_violation` / `not_run` | **L1 の検証実行の場合**のガード違反または実行未完（修正ラウンド後の実行は L6 Step 3 で扱う） | **L1 をやり直す（1 回まで）**。解消しなければ **行き詰まり** で停止 |

### L4 — 仕分け（`failed` のとき）

`.keel/qa-notes.md` の各 `### <testId>` の判定案で失敗を振り分ける。

| 判定案 | 扱い |
|---|---|
| `BUG` | アプリの実装不具合。**修正対象として L5 へ送る** |
| `ASSUMPTION_MISSING` / `ESCALATE` | 仕様の空白または重要業務制約に関わる仮決定。**人間の判断待ち**（AI は勝手に仕様を決めて直さない） |
| `ENV` | 環境・ハーネス要因。**先に該当テスト（ファイル）だけを `keel qa run --json --spec <file[:line]>` で単独再実行して合格する裏付けを取り**（単独でも落ちるなら `ENV` ではないため L7 へ戻す）、同じ `QA_SHA` で全体実行をやり直す（2 回まで、回数非消費）。直らなければ行き詰まり |

- `ENV` の全体再実行で結果が変わった場合は L6 Step 3〜4 に従って再投稿（または再判定）する。
- **`BUG` が 1 件も無い場合**は L5 を行わず、**人間の判断待ち**として完了し §8 の最終報告を出す。

### L5 — 修正ラウンドと異議裁定

直前のラウンドのブランチの head から `fix/<scope>-qa-r<n>`（`r<n>` はスイートの版をまたぐ通し番号）を切り、`loop-templates.md` §1 のプロンプトで新しい修正ワーカーを 1 体起動する。

#### 修正ワーカーの規則

1. **変更範囲と依存変更の扱い**: アプリのコード（`apps/**`・`packages/**` 等）のみ。`e2e/**`・§3 の保護対象設定・`pnpm-lock.yaml` に加え、`apps/api/src/__qa/**`（QA のシード・リセット・QA 用サーバー。`*.test.ts` は除く）も一切変更しない（失敗テストや実行証跡の読み取りは許可する）。`apps/api/src/__qa/**` に原因があると分かったら変更せずに返却する（オーケストレーターが §3 のハーネス整合 PR として扱う）。また `pnpm-lock.yaml` は独立した PR にする決まりであり保護対象の依存指定も変更できないため、依存の追加・更新が必要だと分かった修正も行わず、必要な依存と理由を返却に書いて止まる（オーケストレーターは人間の判断待ちとして停止する）。
2. **根本修正と TDD**: 原因を直し、アプリ側に単体・結合テストを足す。テストを通すためだけの特別分岐やエラーの握りつぶしは入れない。
3. **試行手順（1 ラウンド最大 3 試行）**: 1 試行 =「修正をコミット → `pnpm exec keel verify --json` が `ok: true`（混雑で無変更の単体テストが時間切れになった場合のみ、該当テストファイルの単独再実行で合格を確かめたうえで再実行）→ `pnpm exec keel qa run --json --qa-sha <QA_SHA>`（全体実行）」。

| `keel qa run` 終了コード | `category` | 扱い | 試行消費 |
|---|---|---|---|
| `0` | `ok` | 全件合格。修正ラウンドを終えて返却する | 消費しない |
| `1` | `check_failed` | (a) 修正対象の失敗と**同じ失敗**（`fingerprint` が同じで、かつ `tests.failures[].message` の 2 行目以降［`Expected` / `Received` / `Locator`、自動失格なら検出内容］も同じもの。`fingerprint` はエラーメッセージの 1 行目だけから作られるので、一致していても `message` が違えば「別の失敗」として扱う）が残る → 未解消として次の試行へ（1 回消費）。(b) **前のラウンドで合格していたテストが新たに落ちた** → 退行として次の試行で直す（1 回消費）。(c) 修正対象の失敗がすべて消えて退行も無く、残りが**別の失敗**（および既存の修正対象外）だけになった → 目的達成として作業を終え返却する（消費しない。別の失敗は L7 で QA 側が判定し直すため） | (a)(b) 1 回 / (c) 消費しない |
| `6` | `guard_violation` | `error.code` と `guard.protectedDiff` で原因を分ける（無条件に `git revert HEAD` しない）。未追跡・無視ファイルが原因なら、そのファイルだけを削除する（コミットは打ち消さない）。コミットが原因なら、`git log --format=%H <QA_SHA>..HEAD -- <protectedDiff のパス>`（`package.json#<key>` の形の項目は `package.json` として調べる）で該当するコミットを特定し、新しい順に `git revert --no-edit <SHA>` する。実行後の違反（`post_run_guard_failed`。件数の不一致・タイトル規約など）は、打ち消さず、`error.message`・`guard`・`tests` を添えて返却する | 1 回消費 |
| `4` | `app_setup_error` | 修正がスキーマ反映・Web ビルド・アプリ起動を壊した。次の試行で直す | 1 回消費 |
| `3` / `5` / `130` | `infra_error` / `lock_unavailable` / `interrupted` | 環境・ロック・中断要因。最大 2 回まで再実行し、解消しなければ返却する | 消費しない |
| `2` | `usage_error` | CLI 引数の誤り。正しい引数で実行し直す | 消費しない |

4. **同じ失敗の早期打ち切り**: 同じ失敗（`fingerprint` が同じで、かつ `tests.failures[].message` の 2 行目以降も同じもの）が異なる修正を 2 回試しても残った場合は、3 回目を試さずに返却する。
5. **異議（`DISPUTE`）**: テストの期待が仕様・B2B 既定・Assumptions と矛盾すると考えた場合、コードもテストも曲げず、`DISPUTE: <testId>` として仕様／oracle の逐語引用と理由を返却する（「実装がそうなっていない」は根拠にならない）。
6. **返却**: 消費した試行回数、コミット一覧、最後の検証実行（`runId`・`exitCode`・`category`・残った各失敗の `testId`・`fingerprint`・エラーメッセージの `Expected` / `Received` / `Locator` を含む数行、および `ok`・`check_failed` 以外のときは `error`・`guard`・`tests`）、`DISPUTE`、依存変更や `apps/api/src/__qa/**` 側の修正が必要なため停止した項目（あれば）、および各不具合の再発防止提案（`1 ミス = 1 ルール`）。

#### 異議（`DISPUTE`）が出たときの裁定（1 `testId` につき 1 回まで）

`loop-templates.md` §2 のプロンプトで新しい **裁定 QA ワーカー** を起動する（実装説明は削ぎ落とし、仕様／oracle の原文と矛盾主張だけを渡す）。

- **棄却**（テストの期待が正しい）: ファイル不変。試行を **1 回消費**し、残り試行があれば新しい修正ワーカーで続行する（無ければ L6 へ）。
- **認容**（テストの期待が oracle と矛盾）: 現在の `HEAD` から `qa/<scope>-suite-v<k+1>` を切り該当テストだけを直してコミット（新 `QA_SHA`）。コミットが 0 件の修正ブランチは飛ばし、その 1 つ下のブランチを、次のスイートの PR の `--base` にする。残りの `BUG` 修正を続ける場合は新 `QA_SHA` の上から次の通し番号の修正ブランチ `fix/<scope>-qa-r<n+1>` を切る。
- **仕様の空白**: ファイル不変。`.keel/qa-notes.md` の該当 `testId` の判定案を `ASSUMPTION_MISSING` に改め人間の判断待ちにする。

### L6 — 事実確認・再検証と公開

1. **オーケストレーターの事実確認**: ワーカーの返却をうのみにせず、`loop-templates.md` §4.2 のコマンドで (a) 作業ツリーがクリーンで想定ブランチにいること、(b) `git diff --name-only <QA_SHA>..HEAD` に保護対象・`apps/api/src/__qa/**`（`*.test.ts` を除く）・`pnpm-lock.yaml` が無いこと（`apps/api/src/__qa/**` は `keel qa run` が検知しないためオーケストレーターが確かめる）、(c) `report.json` の `git.sha == HEAD`（`usage_error` を除く）・`git.dirty == false`・`guard.ok == true`（`guard_violation` を除く）・`guard.qaSha == QA_SHA` と件数が返却と一致すること、(d) 修正差分にテスト通過用の特別分岐やエラーの握りつぶしが無いこと、を確かめる。（依存変更が必要なため修正を行わず返却された場合は **人間の判断待ち** で完了し、`apps/api/src/__qa/**` に原因があるため返却された場合は §3 のハーネス整合 PR として扱う。）
2. **push と PR 作成**: 最後の検証実行の `category` が `ok` または `check_failed` の場合だけ行う（それ以外の `category` で終わった場合は PR の作成と 4 の投稿をせず、3 の先頭の分岐へ進む）。コミットがある修正ブランチを push し、**直前のラウンドのブランチ**（コミットが 0 件や未公開で飛ばした修正ブランチがある場合は、その 1 つ下の公開済みブランチ）を `--base` にして修正 PR を作成する（5 ファイル以内。本文は `loop-templates.md` §5）。異議認容で `qa/<scope>-suite-v<k+1>` が作られた場合は、コミットが 0 件の修正ブランチは飛ばしてその 1 つ下のブランチを `--base` にし、そのスイート PR も先に作成する。必要ならクリーンな `HEAD` 上で `keel qa run --json --qa-sha <QA_SHA>` を実行する。
3. **未判定の失敗・網羅不足の検査**: 最後の検証実行の `category` に応じて、次のうち該当する 1 つだけへ進む。
   - **`category` が `ok`・`check_failed` 以外の場合**（PR の作成と 4 の投稿をせず、L3 にも進まない）:
     - `app_setup_error` / `guard_violation`: 修正ラウンドの上限（§5）が残っていれば、次の **L5** に `error.code`・`error.message`・`error.logPath`（`guard_violation` では `guard`・`tests` も）を渡して直させる。残っていなければ **行き詰まり** とする。
     - `infra_error` / `lock_unavailable` / `interrupted`: 環境を直して、同じコミットで `pnpm exec keel qa run --json --qa-sha <QA_SHA>` をやり直し（§5 の「環境要因のやり直し」に数える）、やり直した結果でこの L6 を判定し直す。上限までやり直しても解消しなければ **行き詰まり** とする。
     - `usage_error`: CLI 引数の誤りのため、同じコミットで正しい引数 `pnpm exec keel qa run --json --qa-sha <QA_SHA>` を実行し直し、その結果でこの L6 を判定し直す（解消しなければ **行き詰まり** とする）。
   - **`category === "check_failed"` の場合**:
     - 残存失敗に、現在の失敗（`fingerprint` と `tests.failures[].message` の 2 行目以降）に対する判定案が notes に無いもの（修正対象と同じ `testId`・同じ `fingerprint` でも `message` の 2 行目以降が変わった「別の失敗」を含む）がある場合は、旧判定案を流用せず **L7 — 再判定ラウンド (a)** へ進む。
     - 残存失敗のすべてに、現在の失敗に対する判定案が既に notes にある場合は、**4** へ進む。
   - **`category === "ok"` の場合**:
     - `coverage.unreadable` が非空（または `coverage.status === "unavailable"`）の場合は、QA ワーカーでは直せないため同じコミットで **1 回だけ** `keel qa run --json --qa-sha <QA_SHA>` を再実行してこの 3 を判定し直し、それでも残れば **行き詰まり**（`keel` 側の不具合）として該当 `testId`／`caseKey` と `reason` を報告して止まる。
     - 上記に当たらず、`coverage.untested` に未申告の `id` がある（投稿が `coverage_incomplete` で拒否される）場合は **L7 — 再判定ラウンド (b)** へ進む。
     - 上記のいずれにも当たらない場合は、**4** へ進む。
4. **notes の書き直しと追加投稿**: 書き直す前の `.keel/qa-notes.md` を**リポジトリの外**に控えたうえで、今回の実行に合わせて書き直す（1 行目のスイート PR 参照を残し、合格した `### <testId>` と `coverage.untested` から消えた `### 未実施: <id>` を削除し、残存失敗の `- 判定案:` は変えない。例は `loop-templates.md` §6）。`keel qa report --run <runId> --notes .keel/qa-notes.md --post-pr <対象PR番号> --json` で元の対象 PR に新しいコメントを投稿し（`pr_head_not_tested` で拒否された場合は §4 冒頭の「ループの途中で対象 PR の head が進んだ場合」の規則に従う）、L2 の 2 と同じ先頭行の突き合わせ（`tested` == 現在の検証ブランチの head）を行って **L3** へ戻る。

### L7 — 再判定ラウンド

QA スイート（`QA_SHA`）を変えずに判定だけを行う。書き直す前の `.keel/qa-notes.md` をリポジトリ外に控え、`loop-templates.md` §3 のプロンプトで新しい **再判定 QA ワーカー**（ブラインド）を起動する。

- **場面 (a) 未判定の残存失敗**: 指定 `runId` の証跡と oracle だけから、残存失敗を `BUG` / `ASSUMPTION_MISSING` / `ESCALATE` / `ENV` または「テスト側の誤り」に判定し、`.keel/qa-notes.md` を今回の実行に合わせて書き直す。
- **場面 (b) 未申告の `coverage.untested`（`coverage_incomplete`）**: 未実施の 1 件ずつについて、「期待が `SPEC`・`B2B` 既定・`Assumptions` で決まる → テストを足すべき（次の版が必要）」か「仕様の空白 → `### 未実施: <id>` の申告を書く」かを決め、後者を `.keel/qa-notes.md` に書いて `keel qa report --run <runId> --notes .keel/qa-notes.md --json` の描画を確かめる。
- **返却後の事実確認と分岐**: オーケストレーターは `git status --porcelain` が空で `HEAD` が不変であること、および `keel qa report --json` が通ることを確かめ（`loop-templates.md` §4.2）、次のとおり分岐する:
  - **「テスト側の誤り」または「テストを足すべき未実施」がある**: 投稿せず、スイートの次の版（**L1**、`qa/<scope>-suite-v<k+1>`）へ進む（上限到達なら行き詰まり）。
  - **(a) で全残存失敗に判定案が揃った**: 対象 PR に QA コメントを投稿し先頭行を確認したうえで、`ENV` があれば L4 と同じく単独再実行の裏付けを取って再実行、`BUG` があれば次の修正ラウンド（**L5**）、すべて `BUG` 以外なら **人間の判断待ち**で完了とする。
  - **(b) で未実施の申告だけで足りた**: 対象 PR に QA コメントを投稿し先頭行を確認して **L3**（`passed_with_pending`）へ進む。

## 5. 上限と停止

| 項目 | 上限 | 備考 |
|---|---|---|
| QA ラウンド（スイートの版、L1） | 1 対象につき **3 回** | QA スイート PR として公開した単位（`v1`・`v2`・`v3`）で数える（対象 PR の head 進行に伴う取り込み後の版も含む）。未公開の版への新要件追加は非消費（下記）。異議の**認容**による改訂は別枠で数える |
| 修正ラウンド（L5） | スイートの版 1 つにつき **2 回** | ブランチ番号 `r<n>` はスイートの版をまたぐ通し番号 |
| 再判定ラウンド（L7） | 失敗は検証実行 1 回につき **1 回** / 網羅は版 1 つにつき **1 回** | (a) 失敗の再判定（L4 で `ENV` が単独再実行でも落ちた場合を含む）と (b) 網羅の再判定をそれぞれ数える |
| 修正の試行 | 1 ラウンドにつき **3 回** | 終了コード `1`（同じ失敗の残存・退行）・`4`・`6`・異議棄却で各 1 回消費。同じ失敗が別修正 2 回で残れば早期終了 |
| 異議の裁定 | 1 `testId` につき **1 回** | 棄却された `testId` への再異議は不可 |
| 環境要因のやり直し | 1 か所につき **2 回** | L1 Step 0・L4 の `ENV`、L5・L6 の終了コード `3`・`5`・`130`、`keel qa report` の終了コード `3`（`coverage.unreadable` の再実行は 1 回） |

- **版は「公開の単位」である**: 版（`v1`・`v2`・`v3`）は、QA スイート PR として公開した単位で数える。まだ公開していない版に、公開前に増えた要件（新しい既定 oracle、ハーネスの新機能）のテストを足す場合は、同じブランチに新しいコミットを積み（`amend` しない）、最後のコミットを `QA_SHA` にして、同じ版として公開してよい（このための QA ワーカーの追加の起動は版の上限には数えない）。ただし、上限を回避する手段にしないため、レビュー指摘への対応と、網羅の不足・テスト側の誤りの修正は、これまでどおり次の版として数える。

- 上限に達しても収束しない場合は **行き詰まり** として停止し、最後の検証実行（`--qa-sha` 付き）の QA コメントを対象 PR に投稿してから報告する（`coverage_incomplete` 等で投稿不能な場合のみ、`runId` と `<runDir>/qa-report.md` を最終報告に添えて理由を明記する）。落ちた状態を隠さないためである。

## 6. レビュー（`keel-review`）との関係

- **並行レビューとラベル分担**: QA スイート PR と修正 PR も、通常の PR と同じく `keel-review` のレビューを受ける（書いたワーカーとは別のモデルが望ましい）。レビューは読み取り専用（`gh pr view`・`gh pr diff`・`git show`）であるため QA と修正の往復と並行して進めてよく、PR ラベル（`risk/*`・`mergable`）はレビュー側だけが付け替える。
- **凍結済みスイートへの指摘の扱い**: 凍結済みの QA スイート PR への指摘は、凍結コミットを書き換えずに**スイートの次の版（`qa/<scope>-suite-v<k+1>`）**で直す（書き換えると `QA_SHA` が変わり検証履歴が壊れるため）。オーケストレーターはブラインド規則を保つため、レビュー指摘のうち**テストの書き方に関する部分だけ**を抽出し（アプリの実装がどう動くかの説明は除く）、QA ワーカーは自分の oracle に照らして確かめてから採用する。
- **スイート改訂の 3 理由と集約**: 改訂が起きる理由は (1) レビューの指摘、(2) 網羅の不足（L7(b) でテスト追加が必要と判定されたものおよび L7(a) のテスト側の誤り）、(3) 異議の認容、の 3 つである。(1) と (2) は版の上限を節約するため可能な限り **1 回の改訂**にまとめる。
- **完了の条件**: L3 で `passed` または `passed_with_pending` に達しても、最新の QA スイート PR のレビューに未解消の指摘（`must`・`should`）があるうちは完了にせず、次の版で直して新 `QA_SHA` で検証し直す。穴のあるスイートの合格を品質の証跡にしないためである。

## 7. 禁止事項

- **同時実行・再ビルドの禁止**: ポートは `keel.config.json` の `qa.apiPort` / `qa.webPort`（既定は `3101` / `4173`）と `DATABASE_URL` で決まるため、同一マシンで `keel qa run` を同時に 2 つ動かさない。また、案件リポジトリが `link:` 等で参照している `keel` 本体を `keel qa run` の実行中に再ビルドしない（実行中のハーネスの中身が入れ替わるため）。QA レーンへ同時に 2 体以上のワーカーで書き込まない。
- **PR・履歴操作の禁止**: PR のマージ・Approve・Request Changes・クローズ・ラベル変更を一切しない。`git rebase`・`git commit --amend`・`git push --force`（`--force-with-lease` を含む）・`git reset --hard` をせず、打ち消しは `git revert` を使う。対象 PR の head ブランチと人間の作業チェックアウトに書き込まない。
- **境界・判定の保護**: QA 系ワーカーに実装の会話や説明を渡さない。修正ワーカーにテスト改変を許さない。`--spec`・`--grep` の部分実行を合否判定や投稿に使わない。`.keel/qa-notes.md` の `- 判定案:` をオーケストレーターが勝手に書き換えない（書き直す前の notes は必ずリポジトリ外に控える）。

## 8. 最終報告

完了時（`passed` / `passed_with_pending` / `人間の判断待ち` / `行き詰まり`）は、`loop-templates.md` §7 の固定形式で人間へ報告する。「合格したのはスタックの最上段であり、対象 PR から最後の修正 PR（または最新版のスイート PR、および途中で挟んだ保護対象の整合 PR）までを底から順にまとめて取り込む必要がある」ことに加え、**QA の結果が、まだ `main` に入っていない `keel` 本体の変更（ハーネスの PR）に依存している場合は、その PR を先に取り込む必要がある**ことを PR の一覧つきで明記する。あわせて、見つけた不具合ごとに**なぜ既存の検査（レビュー・`keel verify`・単体テスト）では見つからなかったか**と **`keel` のどこ（型・Lint・ランタイム・UI 部品・テスト）で再発を防げるか**を漏れなく記載する。
