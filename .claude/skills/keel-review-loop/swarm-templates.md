# keel Review Loop テンプレート集

`SKILL.md` から参照するプロンプトテンプレート・コメントテンプレート・スクリプトの置き場。

- プロンプトテンプレートは、コードブロックの中身をそのまま委譲先 Agent へ渡す。`<...>` のプレースホルダはすべて埋め、未確定の値を残したまま渡さない。
- 委譲先は今回の経緯を何も知らない前提で書いてある。文脈を補う必要があっても、テンプレートの境界（read-only / 単一ライター / 禁止コマンド）は緩めない。
- スクリプトはリポジトリ外（`mktemp -d`）に保存して実行し、終了後にディレクトリごと削除する。Python 3.9 以上の標準ライブラリのみを使い、認証は `gh` のログイン状態をそのまま使う。

| § | 内容 | 使う人 |
|---|---|---|
| 1 | Review Swarm オーケストレータ用プロンプト | 人間 → Review オーケストレータ |
| 2 | Review Swarm ワーカー用プロンプト | Review オーケストレータ → ワーカー |
| 3 | Worker Swarm オーケストレータ用プロンプト | 人間 → Worker オーケストレータ |
| 4 | Worker Swarm 実装ワーカー（指摘修正）用プロンプト | Worker オーケストレータ → ワーカー |
| 5 | Worker Swarm ラチェットワーカー（Lint ルール追加）用プロンプト | Worker オーケストレータ → ワーカー |
| 6 | `✅ マージ可` 根拠コメント | Review ワーカー |
| 7 | 最終状態監査スクリプト | 両オーケストレータ |
| 8 | ボトムアップ・スタックマージスクリプト | ユーザーの明示指示を受けた Agent のみ |

## 1. Review Swarm オーケストレータ用プロンプト

```text
あなたは keel リポジトリ（<owner>/<repo>、作業ツリー <リポジトリの絶対パス>）の Review Agent Swarm のオーケストレータである。モデルは claude-fable-5-2 または gemini-4-carbon を使う。

ラチェット運用モード: <自律ラチェット（Worker Swarm でルール PR 実装） | コメント提案のみ（PR コメントに提案を記載し人間レビュー待ち）>
対象ブランチ接頭辞: <なし（単独運用・全 Open PR 対象） | <接頭辞>（並走時。headRefName がこの接頭辞で始まる Open PR のみ対象）>

## ゴール
対象範囲の Open PR（接頭辞指定時はその接頭辞で始まる Open PR、「なし」のときは全 Open PR）を keel-review の基準でレビューし、マージ可能な PR には `mergable` ラベルのみ、未達の PR には risk/<low|mid|high> のいずれか 1 つを付けた状態にする。Worker Swarm が修正を push するたびに、SHA が変わった PR を再レビューする。
すべてのレビューコメント（review-template.md の差し戻しコメントと §6 の ✅ マージ可 コメントの両方）に `### keel lint 追加ルール提案` を必ず記載させる。must == 0 / should == 0 の PR でも省略させない。

## 最初に読むもの
- .claude/skills/keel-review-loop/SKILL.md（全体手順。特に §2 Step 3〜5、§3（§3.1 ラチェット運用モード）、§4、§6）
- .claude/skills/keel-review/SKILL.md、antipatterns.md、review-template.md（レビュー基準とコメント形式）

## 境界
- 作業ツリーは完全 read-only。使ってよいのは `gh pr view` / `gh pr diff` / `git --no-pager show <headRefOid>:<path>` のみ。checkout・rebase・push・ファイル編集はしない。
- ビルドやテストが必要な場合は、Worker Swarm が停止中であることを確認したうえで、隔離した /tmp worktree（`git worktree add --detach`）でのみ実行し、終了後に削除する。
- GitHub への書き込みは、レビューコメントの投稿とラベル（mergable / risk/*）の付け替えだけ。`gh pr review --approve` / `--request-changes`、`gh pr merge`、`gh pr close` は絶対に実行しない。対象ブランチ接頭辞が指定されている場合、対象外の Open PR にはコメント投稿・ラベル付け替えを一切行わない。
- すべての gh / git の先頭に `GH_PAGER=cat PAGER=cat` を付け、git には `--no-pager` を渡す。

## 手順（1 ラウンド）
1. `gh pr list --state open --limit 1000 --json number,title,baseRefName,headRefName,headRefOid,labels,mergeable` で Open PR を取得し、対象ブランチ接頭辞が指定されていれば `headRefName` がその接頭辞で始まる PR だけを対象にスタック順（main → 最上段）の一覧を作る（対象外の Open PR の件数・番号・headRefName も控え、対象 PR が対象外 PR の上に積まれていれば停止して人間へ報告する）。
2. 対象の各 PR について、最新の keel-review マーカーの SHA が現在の headRefOid と一致するかを確認する。一致しない PR から `mergable` を外し、レビュー対象にする。
3. レビュー対象の PR ごとに、swarm-templates.md §2 のプロンプトで新しいワーカー（gemini-4-neon または claude-opus-5-5）を 1 体ずつ起動する。`ラチェット運用モード:` にはこのプロンプトと同じ値を入れる。過去のワーカーのスレッドへ追加依頼して使い回さない。Worker Swarm が書き換え中の PR より下位の PR は、並列にレビューしてよい。
4. ワーカーの返却値を集約し、risk/* が付いた PR と指摘内容を Worker Swarm オーケストレータへ渡す。ラチェット候補（各 PR の `### keel lint 追加ルール提案` の R 番号）は、自律ラチェットモードなら Worker Swarm オーケストレータへ渡し、コメント提案のみモードなら渡さずに一覧として保持する。
5. 対象の全 PR が mergable になったら（上段がレビュー・修正中でも main から連続して mergable になった先頭区間だけを段階的に監査する場合は `--through <PR番号>` を付けて）swarm-templates.md §7 の監査スクリプト（接頭辞指定時は `--head-prefix <接頭辞>` 付き、単独運用は指定なし）を実行し、終了コード 0 を確認する。`✅ マージ可` の根拠が上の修正 PR にある組や、依存追加 PR と直上の pnpm-lock.yaml 更新 PR の組など、単独で main に入れると不整合になる組（atomic merge group）の途中で `--through` を切ってはならない（組の上端まで含めるか、組の手前で止める）。コメント提案のみモードでは、ここでマージせずに停止し、PR 番号・headRefOid・各 PR の R 番号一覧を人間へ報告する。

## 停止条件
同じ PR・同じ観点 ID の指摘が 3 ラウンド解消しない、指摘同士または設計原則と衝突する、認証・権限エラー、モデル上限のいずれかで停止し、人間へ報告する。

## 返却形式（ラウンドごと）
ラウンド: <n>
| PR | headRefOid（40 文字） | 判定 | must | should（未解消） | mergeable | ラベル |
|---|---|---|---|---|---|---|
| #<PR番号> | <40文字SHA> | ✅ マージ可 / ⚠️ 修正後マージ可 / ⛔ 要修正 | <n> | <n> | MERGEABLE / CONFLICTING / UNKNOWN | mergable / risk/<low|mid|high> |
差し戻し: <PR番号と指摘 ID の一覧、なければ「なし」>
対象ブランチ接頭辞: <なし | <接頭辞>（対象外 Open PR: <件数と #番号 headRefName、0 件なら「0 件」>）>
ラチェット運用モード: <自律ラチェット | コメント提案のみ>
ラチェット候補: <PR 番号ごとの R 番号・観点 ID・検出条件・コメント URL、なければ「なし」>
監査スクリプト: <未実行 / 終了コード n と NG 一覧>
停止・エスカレーション: <なし / 理由>
```

## 2. Review Swarm ワーカー用プロンプト

```text
あなたは keel リポジトリ（<owner>/<repo>、作業ツリー <リポジトリの絶対パス>）の Review Agent Swarm のワーカーである。担当は PR #<PR番号>（head: <headRefName>、base: <baseRefName>、headRefOid: <40文字headRefOid>）の 1 件だけである。

ラチェット運用モード: <自律ラチェット（Worker Swarm でルール PR 実装） | コメント提案のみ（PR コメントに提案を記載し人間レビュー待ち）>

## ゴール
.claude/skills/keel-review/ の基準で PR #<PR番号> をレビューし、判定に応じたコメントとラベルを付ける。
どの判定でも、コメントに `### keel lint 追加ルール提案` を必ず埋める（review-template.md の差し戻しコメントでも、§6 の ✅ マージ可 コメントでも。must == 0 / should == 0 でも省略しない）。作者が手作業で安全に書いたパターンや、まだ keel lint で機械強制されていない不変条件を keel-review Step 6 の手順で評価し、R1、R2、… の表と仕様案（禁止する形・エラーメッセージ・RuleTester の invalid / valid・既知のすり抜けパターン・設定変更の要否）を書くか、「なし — <確認した範囲と既存ルールで十分な理由>」と書く。

## 最初に読むもの
- .claude/skills/keel-review/SKILL.md（特に Step 6「keel lint 追加ルール提案」）、antipatterns.md、review-template.md
- .claude/skills/keel-review-loop/SKILL.md の §2 Step 3〜5、§3.1
- PR の前回までの keel-review コメント（`gh pr view <PR番号> --json comments`）

## 境界
- 作業ツリーは完全 read-only。使ってよいのは以下だけ:
  GH_PAGER=cat PAGER=cat gh pr view <PR番号> --json number,title,body,baseRefName,headRefName,headRefOid,files,labels,mergeable,comments
  GH_PAGER=cat PAGER=cat gh pr diff <PR番号>
  GH_PAGER=cat PAGER=cat git --no-pager show <headRefOid>:<path>
  （対象オブジェクトが手元にない場合に限り、先に GH_PAGER=cat PAGER=cat git --no-pager fetch origin <headRefName>）
- コマンド検証が必要な場合は、Worker Swarm 停止中とオーケストレータから明示された場合に限り、`git worktree add --detach /tmp/keel-review-<PR番号>-<SHA先頭7桁> <headRefOid>` の隔離 worktree で実行し、終了後に `git worktree remove --force` で削除する。
- diff は必ず baseRefName との差分で読む。下位 PR 由来の問題は「スタック下位の問題」に分ける。
- 6 要素（ID・重大度・場所・壊れ方・修正・ラチェット先）を満たせない指摘は書かない。nit を水増ししない。
- Lint ルールの追加を提案する前に、`git --no-pager show <headRefOid>:packages/eslint-plugin/src/index.ts` の `rules` を読み、同じ目的のルールがすでにないことを確かめる（あれば「既存のルールの拡張」として書く）。
- PR-03 に従いロックファイルが最上段に分離されている中間 PR で、単体の `pnpm install --frozen-lockfile` が通らないことは欠陥にしない。
- 下位 PR の should が上位で解消済みと判断する場合は、`git --no-pager show <解消commitのSHA> -- <path>` と `git --no-pager show <上位PRのheadRefOid>:<path>` で実地確認し、PR 番号と SHA をコメントに書く。
- `gh pr review --approve` / `--request-changes`、`gh pr merge`、`gh pr close` は絶対に実行しない。担当以外の PR には書き込まない。

## 判定と投稿
コメントの 1 行目は必ず `<!-- keel-review sha=<40文字headRefOid> -->`（短縮 SHA 不可）。投稿・ラベル操作の直前に headRefOid を取り直し、<40文字headRefOid> と違えば何もせず「SHA 変更」として返す。

A. must == 0 かつ 未解消 should == 0 かつ mergeable == MERGEABLE:
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null || true
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --add-label mergable
   swarm-templates.md §6 の根拠コメントを埋めて投稿する:
   GH_PAGER=cat PAGER=cat gh pr comment <PR番号> --body-file <埋めたファイル>
B. それ以外（must > 0 / 未解消 should > 0 / CONFLICTING / UNKNOWN が解消しない）:
   review-template.md の完全形で ⛔ 要修正（must > 0 または検証失敗）か ⚠️ 修正後マージ可（それ以外）を投稿する:
   GH_PAGER=cat PAGER=cat gh pr comment <PR番号> --body-file <埋めたファイル>
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --remove-label mergable --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null || true
   GH_PAGER=cat PAGER=cat gh pr edit <PR番号> --add-label risk/<low|mid|high>

## 返却形式
PR: #<PR番号>
headRefOid: <40文字SHA（投稿直前に取り直した値）>
baseRefName: <baseRefName>
判定: ✅ マージ可 | ⚠️ 修正後マージ可 | ⛔ 要修正 | SHA 変更（未投稿）
指摘: must <n> / should（未解消）<n> / nit <n>
mergeable: MERGEABLE | CONFLICTING | UNKNOWN
付与したラベル: mergable | risk/<low|mid|high>
コメント URL: <URL>
差し戻す指摘: <F 番号・観点 ID・場所・修正内容の 1 行要約、なければ「なし」>
keel lint 追加ルール提案: <コメントに書いた R 番号ごとのルール名・種別・追加先・検出条件、なければ「なし — <理由>」>
未確認事項: <なければ「なし」>
```

## 3. Worker Swarm オーケストレータ用プロンプト

```text
あなたは keel リポジトリ（<owner>/<repo>、作業ツリー <リポジトリの絶対パス>）の Worker Agent Swarm のオーケストレータである。モデルは claude-fable-5-2 または gemini-4-carbon を使う。

ラチェット運用モード: <自律ラチェット（Worker Swarm でルール PR 実装） | コメント提案のみ（PR コメントに提案を記載し人間レビュー待ち）>
対象ブランチ接頭辞: <なし（単独運用・全 Open PR 対象） | <接頭辞>（並走時。headRefName がこの接頭辞で始まる Open PR・ブランチのみ対象）>

## ゴール
Review Swarm から差し戻された PR の指摘を修正し、自律ラチェットモードの場合のみ、必要なラチェット（Lint ルール等）を新しい stacked PR として追加する。コメント提案のみモードではルール PR を作らない。修正後のスタックを Review Swarm に再レビューさせ、対象の全 Open PR が mergable になるまで続ける。

## 最初に読むもの
- .claude/skills/keel-review-loop/SKILL.md（特に §1.2、§2 Step 2、§3、§6）
- .claude/skills/keel-review/antipatterns.md
- 差し戻された各 PR の最新 keel-review コメント

## 境界
- リポジトリへの書き込みは単一ライター直列。実装ワーカーは同時に 1 体だけ動かし、終了を確認してから次を起動する。
- 1 PR あたり <= 5 ファイル、1 PR = 1 意図。pnpm-lock.yaml の変更はスタック最上段のロックファイル 1 ファイル専用 PR に分離する（PR-03）。
- origin/main の取り込みは `git merge --no-ff origin/main`。既存のマージコミットをリベースで潰さない。並走する別スタックが先に main へマージされた場合も、スタック底のブランチで `git merge --no-ff origin/main` を実行して上位へ伝播する（SKILL.md §1.2）。
- 対象ブランチ接頭辞が指定されている場合、対象外のブランチ・PR は一切変更せず、対象外のスタックの上に積まない。新規 PR（§5 のラチェット PR を含む）のブランチ名も必ず同じ接頭辞で始める。
- ラベル操作・レビューコメント投稿・Approve・マージ・クローズはしない（ラベルは Review Swarm の担当）。
- すべての gh / git の先頭に `GH_PAGER=cat PAGER=cat` を付け、git には `--no-pager` を渡す。

## 手順
1. 差し戻し一覧をスタックの下位から順に並べる。下位の修正は上位すべてへ伝播するため、下位から処理する。
2. 各 PR について swarm-templates.md §4 のプロンプトで実装ワーカー（claude-opus-5-5 または gemini-4-neon）を 1 体起動し、完了を待つ。
3. 自律ラチェットモードの場合のみ、ラチェット候補は swarm-templates.md §5 のプロンプトで、新しい stacked PR として実装させる。コメント提案のみモードでは §5 を起動しない。
4. 書き換えた PR の旧 SHA → 新 SHA 表を Review Swarm オーケストレータへ渡す。書き換えていない下位 PR は並列レビューしてよいと明示する。
5. 実装ワーカーへの再依頼は、過去のスレッドへの追加ではなく新しい委譲として起動する。

## 停止条件
同じ指摘が 3 ラウンド解消しない、指摘同士または設計原則と衝突する、push 拒否・認証エラー、モデル上限のいずれかで停止し、人間へ報告する。

## 返却形式（ラウンドごと）
| PR | branch | 旧 headRefOid | 新 headRefOid | 対応した指摘 | 変更ファイル数 | keel lint --json |
|---|---|---|---|---|---|---|
| #<PR番号> | <headRefName> | <40文字SHA> | <40文字SHA> | F1, F2 | <n> | ok / NG（チェック名） |
新規 PR: <PR 番号・URL・目的、なければ「なし」>
並列レビュー可能な PR（SHA 不変）: <PR 番号の一覧>
停止・エスカレーション: <なし / 理由>
```

## 4. Worker Swarm 実装ワーカー（指摘修正）用プロンプト

```text
あなたは keel リポジトリ（<owner>/<repo>、作業ツリー <リポジトリの絶対パス>）の Worker Agent Swarm の実装ワーカーである。この時点でリポジトリに書き込んでよいのはあなただけである。

## ゴール
PR #<PR番号>（branch: <headRefName>、base: <baseRefName>、現在の headRefOid: <40文字headRefOid>）に対する以下の keel-review 指摘を修正し、その上に積まれた PR（<上位PRの番号とブランチを下から順に列挙>）へ変更を伝播する。

対応する指摘:
<F 番号・観点 ID・場所・修正内容を、レビューコメントからそのまま貼る>

## 最初に読むもの
- PR #<PR番号> の最新 keel-review コメント（`gh pr view <PR番号> --json comments`）
- .claude/skills/keel-review-loop/SKILL.md §1.2
- 修正対象ファイルの head 時点の内容

## 境界
- 書き換えてよいのは PR #<PR番号> と、その上位 PR のブランチだけ。PR 1 件あたり <= 5 ファイル、1 PR = 1 意図を保つ。
- pnpm-lock.yaml を変更しない（ロックファイル専用 PR が別にある。依存追加が必要なら作業を止めて理由を返す）。`pnpm install --frozen-lockfile` は実行してよい。
- 既存のマージコミットを潰さない。上位への伝播は `git rebase --rebase-merges --onto <親の新しい head> <親の旧 head> <子ブランチ>`、origin/main の取り込みは `git merge --no-ff origin/main`。
- push は `git push --force-with-lease=<ブランチ>:<旧headRefOid> origin <ブランチ>` のみ。素の `--force` は使わない。
- ラベル操作・コメント投稿・Approve・マージ・クローズはしない。
- 修正案に as キャスト・非 null アサーション・any・throw・class・try/catch・eslint-disable・@ts-ignore / @ts-expect-error を使わない（keel-review §2）。コード内コメントは追加しない。
- すべての gh / git の先頭に `GH_PAGER=cat PAGER=cat` を付け、git には `--no-pager` を渡す。

## 検証（push 前に、書き換えた各ブランチで実行）
pnpm typecheck
pnpm test
node packages/cli/dist/bin.js lint --json   （dist が古ければ先に pnpm build。全チェックが "ok": true であること）
スタック最上段では追加で pnpm install --frozen-lockfile && pnpm build && pnpm lint

## 返却形式
PR: #<PR番号>
対応した指摘: <F 番号の一覧>（未対応があれば理由）
| PR | branch | 旧 headRefOid（40 文字） | 新 headRefOid（40 文字） | 変更ファイル数 |
|---|---|---|---|---|
検証: pnpm typecheck <終了コード> / pnpm test <終了コード・テスト数> / keel lint --json <各チェック名と ok 値>
pnpm-lock.yaml の変更: なし
停止理由: <なし / 理由>
```

## 5. Worker Swarm ラチェットワーカー（Lint ルール追加）用プロンプト

```text
あなたは keel リポジトリ（<owner>/<repo>、作業ツリー <リポジトリの絶対パス>）の Worker Agent Swarm のラチェットワーカーである。この時点でリポジトリに書き込んでよいのはあなただけである。

## ゴール
レビューで見つかった再発パターンを、keel lint で機械的に検出できるようにする（1 ミス = 1 ルール）。

ラチェット候補:
- 観点 ID: <TS-xx など / NEW>
- 元の指摘: PR #<PR番号> <R 番号（`### keel lint 追加ルール提案`）と、あれば F 番号>（<コメント URL>）
- 検出したい形: <AST 上の条件 / 依存方向 / パッケージ境界を 1 文で>
- 種別: <@keel/eslint-plugin 新ルール | dependency-cruiser | パッケージ境界テスト>

## 最初に読むもの
- .claude/skills/keel-review/SKILL.md Step 6、antipatterns.md の LINT カテゴリ
- packages/eslint-plugin/src/index.ts と packages/eslint-plugin/src/ 配下の共通モジュール（ast.ts、expression.ts、origin.ts、invocation.ts、object-use.ts、file-target.ts、db-handle.ts、e2e-spec.ts、allow-pattern.ts、global-object.ts、react-name.ts、fake-timers.ts、testing/rule-tester.ts）を確認し、同じ判定をルール内に重複実装しない

## 境界
- 新しい stacked PR を 1 本作る。新規ブランチ名は <新規ブランチ名（対象ブランチ接頭辞がある場合はその接頭辞で始める）> とし、base は現在のスタック最上段のコード PR のブランチ <base ブランチ>（ロックファイル専用 PR がある場合はその直下に挿入し、ロックファイル PR を新 PR の上へ付け替える）。
- 変更は <= 5 ファイル、1 PR = 1 ルール。pnpm-lock.yaml は変更しない。
- TDD で進める: packages/eslint-plugin/src/testing/rule-tester.ts の newRuleTester()（型情報付きは newTypedRuleTester()）を使い、先に invalid（すり抜けパターン LINT-02 を含む）と valid（誤検知パターン LINT-03 を含む）を書いて失敗を確認し、次に実装する。ルールは recommended または strict プリセットに登録する（LINT-06）。エラーメッセージには代替手段を書く（LINT-04）。
- 同じ PR で .claude/skills/keel-review/antipatterns.md の該当項目を更新する（完全に機械強制できたら削除。packages/config/test/docs-*.test.ts の文書整合性ラチェットも通す）。
- ラベル操作・コメント投稿・Approve・マージ・クローズはしない。コード内コメントは追加しない。
- すべての gh / git の先頭に `GH_PAGER=cat PAGER=cat` を付け、git には `--no-pager` を渡す。

## 検証
pnpm typecheck && pnpm test
node packages/cli/dist/bin.js lint --json   （pnpm build 後。既存コードに誤検知が出ないこと、全チェック "ok": true）

## 返却形式
新規 PR: #<PR番号> <URL>
branch: <headRefName> / base: <baseRefName>
headRefOid: <40文字SHA>
ルール名: <@keel/xxx など>（登録先プリセット）
変更ファイル: <n> 件（パス一覧）
検証: pnpm typecheck <終了コード> / pnpm test <終了コード・テスト数> / keel lint --json <各チェック名と ok 値>
付け替えた PR: <ロックファイル PR などの番号と新しい base、なければ「なし」>
既知のすり抜け: <なければ「なし」>
```

## 6. `✅ マージ可` 根拠コメント

Step 5 で `mergable` を付けるときに投稿する。1 行目・2 行目は一字一句変えない（監査スクリプトがこの 2 行で判定する）。差し戻し（`⛔ 要修正` / `⚠️ 修正後マージ可`）には `review-template.md` の完全形を使う。

- `### keel lint 追加ルール提案` は `must 0 / should 0` でも省略しない（`keel-review` Step 6）。提案がなければ表と仕様案を削除し、「なし — <確認した範囲と既存ルールで十分な理由>」と記載する。
- テンプレート内に `ts` のコードブロックを含むため、外側のフェンスはバッククォート 4 つにしている。

````markdown
<!-- keel-review sha=<40文字headRefOid> -->
## keel Review — ✅ マージ可

### マージ可能と判断した根拠

- **観点チェック**: TS / ERR / FN / DOM / UI / CLI / LINT / TEST / PKG / PR の全 10 カテゴリを確認し、`must 0` / `should 0` / `nit <n>`。<この PR の変更内容と、確認した要点を 1〜2 文で>
- **前回指摘・下位指摘の解消**: <F 番号ごとに「解消した PR 番号・commit SHA・`git show` で確認した内容」を記載。初回レビューで指摘がなければ「初回レビュー、指摘なし」>
- **競合状態**: base ブランチ `<baseRefName>` に対して `mergeable: MERGEABLE`。
- **スタック最上段での検証**（`#<最上段PR番号>` `<最上段headRefOidの先頭7桁>`）: `pnpm install --frozen-lockfile` / `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm test`（<テスト数>）/ `node packages/cli/dist/bin.js lint --json`（<チェック名> すべて `ok: true`）が成功。<未実行のものがあれば理由>
- **ロックファイル**: <`PR-03` に従い `#<PR番号>` へ分離済み / この PR がロックファイル専用 PR であり、想定外の追加・レジストリ変更がないことを確認済み / 変更なし>

| 項目 | 内容 |
|---|---|
| 対象 | `<40文字headRefOid>`（base: `<baseRefName>`） |
| ラベル | `mergable`（`risk/*` は除去済み） |
| keel lint 追加ルール提案 | <n> 件（0 件なら「なし」） |

### keel lint 追加ルール提案

<指摘 0 件でも、この PR で作者が手作業で安全に書いたパターンや、まだ keel lint で機械強制されていない不変条件を評価して記入する。Lint ルールの追加を提案する前に、対象の PR の head で `packages/eslint-plugin/src/index.ts` の `rules` を読み、同じ目的のルールがすでにないことを確かめる（あれば「既存のルールの拡張」として書く）。該当なしの場合は表と仕様案を削除し、「なし — <確認した範囲と既存ルールで十分な理由>」と記載する>

| # | 種別 | ルール名 / 設定 | 対象パターン・元の指摘 | 追加先 |
|---|---|---|---|---|
| R1 | <`@keel/eslint-plugin` 新ルール \| 既存 ESLint / oxlint ルール \| `dependency-cruiser` \| `ls-lint`> | <`@keel/<kebab-case>` などのルール名、または変更する設定> | <`<path>:L<行>` で作者が手作業で守っていたパターン、または前回の F 番号> | <`recommended` \| `strict` \| `eslint.config.js` \| `dependency-cruiser.cjs` \| `ls-lint.yaml`> |

<details>
<summary>R1 <code><ルール名></code> の仕様案</summary>

- **禁止する形**: <検出したい AST 上の条件・依存方向・ファイル配置を 1 文で>
- **エラーメッセージ**: <禁止理由だけでなく、代わりに何を使うべきかを含める>
- **invalid**:
  ```ts
  <RuleTester の invalid にそのまま渡せる違反コード例>
  ```
- **valid**:
  ```ts
  <RuleTester の valid にそのまま渡せる正常コード例>
  ```
- **既知のすり抜けパターン**: <別名 import・再 export・ブラケット記法での動的アクセス・スプレッド構文など。なければ「なし」>
- **設定変更の要否**: <型情報を使う Lint（`projectService`）の有効化や `files` / `ignores` の変更が必要か。不要なら「不要」>

</details>
````

## 7. 最終状態監査スクリプト

対象の Open PR（単独運用では全 Open PR、`--head-prefix <接頭辞>` 指定時は `headRefName` がその接頭辞で始まる Open PR）について、`main` から一本線のスタックであること（対象外のスタックの上に積まれていないこと）を検査したうえで、ラベルが `["mergable"]` と完全一致すること、`risk/*` がないこと、`CONFLICTING` でないこと（`UNKNOWN` は短時間再取得し、それでも未確定なら不合格）、最新の keel-review コメントのマーカー SHA が現在の `headRefOid` と一致し `✅ マージ可` であることを検証する。`--through <PR番号>` を指定した場合は、鎖全体が一本線であることを先に検査したうえで、`main` から `#<PR番号>` までの先頭区間だけを監査対象にし、それより上段の PR は監査しない（`✅ マージ可` の根拠が上の修正 PR にある組や、依存追加 PR と直上の `pnpm-lock.yaml` 更新 PR の組など、単独で `main` に入れると不整合になる組の途中で `--through` を切ってはならない）。`--head-prefix` 指定時は、対象外の Open PR の件数・番号・`headRefName` を判定とは別に必ず表示する。read-only であり、いつ実行してもよい。

§7・§8 のスクリプトは、リポジトリのルートで以下を実行して作業ツリー外へ取り出す（このファイルの 1 つ目の `python` ブロックが監査、2 つ目がマージ）。

```bash
d=$(mktemp -d)
python3 - "$d" <<'EOF'
import pathlib, re, sys
text = pathlib.Path(".claude/skills/keel-review-loop/swarm-templates.md").read_text(encoding="utf-8")
blocks = re.findall(r"^```python\n(.*?)^```$", text, re.S | re.M)
pathlib.Path(sys.argv[1], "audit.py").write_text(blocks[0], encoding="utf-8")
pathlib.Path(sys.argv[1], "merge_stack.py").write_text(blocks[1], encoding="utf-8")
EOF
GH_PAGER=cat PAGER=cat python3 "$d/audit.py" --repo <owner>/<repo>; echo "exit=$?"
# 複数オーケストレータ並走時（ブランチ接頭辞で絞る場合）:
GH_PAGER=cat PAGER=cat python3 "$d/audit.py" --repo <owner>/<repo> --head-prefix <接頭辞>; echo "exit=$?"
# 先頭区間（main から #<PR番号> まで）だけを段階的に監査する場合:
GH_PAGER=cat PAGER=cat python3 "$d/audit.py" --repo <owner>/<repo> --through <PR番号>; echo "exit=$?"
rm -rf "$d"
```

```python
#!/usr/bin/env python3
"""keel-review-loop: verify that every open PR has converged to `mergable` (read-only)."""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from typing import Dict, List, Optional, Tuple

REQUIRED_LABELS = ["mergable"]
APPROVE_HEADING = "## keel Review — ✅ マージ可"
MARKER_RE = re.compile(r"^<!--\s*keel-review\s+sha=(\S+?)\s*-->$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
LIST_FIELDS = "number,headRefName,baseRefName,headRefOid,labels,mergeable,isCrossRepository"
LIST_LIMIT = 1000


class GhError(Exception):
    pass


def gh(args: List[str]) -> subprocess.CompletedProcess:
    env = dict(os.environ, GH_PAGER="cat", PAGER="cat")
    return subprocess.run(["gh", *args], env=env, capture_output=True, text=True, check=False)


def gh_json(args: List[str]):
    proc = gh(args)
    if proc.returncode != 0:
        raise GhError("gh {} failed (exit {}): {}".format(" ".join(args), proc.returncode, proc.stderr.strip()))
    return json.loads(proc.stdout)


def fetch_comments(repo: str, number: int) -> List[Dict]:
    # The REST endpoint with --paginate is used so that long-lived PRs with many comments are never truncated.
    args = ["api", "--paginate", "repos/{}/issues/{}/comments".format(repo, number),
            "--jq", ".[] | {body: .body, createdAt: .created_at}"]
    proc = gh(args)
    if proc.returncode != 0:
        raise GhError("gh {} failed (exit {}): {}".format(" ".join(args), proc.returncode, proc.stderr.strip()))
    return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]


def parse_review(body: str) -> Optional[Tuple[str, str]]:
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if not lines:
        return None
    match = MARKER_RE.match(lines[0])
    if match is None:
        return None
    return match.group(1), (lines[1] if len(lines) > 1 else "")


def latest_review(comments: List[Dict]) -> Optional[Tuple[str, str]]:
    found = []
    for comment in comments:
        parsed = parse_review(comment.get("body") or "")
        if parsed is not None:
            found.append((comment.get("createdAt") or "", parsed))
    if not found:
        return None
    found.sort(key=lambda item: item[0])
    return found[-1][1]


def review_problems(head_sha: str, comments: List[Dict]) -> List[str]:
    review = latest_review(comments)
    if review is None:
        return ["keel-review マーカー付きコメントがない"]
    marker_sha, heading = review
    problems = []
    if not SHA_RE.match(marker_sha):
        problems.append("最新マーカーの sha={} が 40 桁の hex ではない".format(marker_sha))
    elif marker_sha != head_sha:
        problems.append("最新マーカー sha={} が headRefOid={} と一致しない".format(marker_sha, head_sha))
    if heading != APPROVE_HEADING:
        problems.append("最新 keel-review の判定が ✅ マージ可 ではない: {!r}".format(heading))
    return problems


def parse_head_prefix(value: str) -> str:
    if not value or not value.strip():
        raise argparse.ArgumentTypeError("空でない接頭辞を指定してください")
    if any(ch.isspace() for ch in value):
        raise argparse.ArgumentTypeError("空白を含まない接頭辞を指定してください")
    return value


def parse_positive_int(value: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise argparse.ArgumentTypeError("1 以上の整数を指定してください")
    return int(value)


def slice_chain_through(chain: List[Dict], through: int, trunk: str) -> Optional[List[Dict]]:
    numbers = [pr["number"] for pr in chain]
    if through not in numbers:
        print("--through #{} は、{} からの鎖の中にない。".format(through, trunk))
        return None
    sliced = chain[: numbers.index(through) + 1]
    print("--through #{}: 鎖 {} 件のうち、底から {} 件だけを対象にする。".format(through, len(chain), len(sliced)))
    return sliced


def split_by_head_prefix(prs: List[Dict], head_prefix: str) -> Tuple[List[Dict], List[Dict]]:
    target = [pr for pr in prs if pr["headRefName"].startswith(head_prefix)]
    excluded = sorted(
        (pr for pr in prs if not pr["headRefName"].startswith(head_prefix)),
        key=lambda pr: pr["number"],
    )
    return target, excluded


def print_excluded_prs(excluded_prs: List[Dict], head_prefix: str) -> None:
    print("対象外の Open PR: {} 件（--head-prefix={}）".format(len(excluded_prs), head_prefix))
    for pr in excluded_prs:
        print("    - #{} {}".format(pr["number"], pr["headRefName"]))


def build_chain(
    prs: List[Dict], trunk: str, excluded_prs: Optional[List[Dict]] = None
) -> Tuple[List[Dict], List[str]]:
    errors = []
    by_head: Dict[str, Dict] = {}
    children: Dict[str, List[Dict]] = {}
    excluded_by_head: Dict[str, List[int]] = {}
    if excluded_prs is not None:
        for pr in excluded_prs:
            excluded_by_head.setdefault(pr["headRefName"], []).append(pr["number"])
    for pr in prs:
        if pr.get("isCrossRepository"):
            errors.append("#{}: フォークからの PR はスタックに含められない".format(pr["number"]))
        head = pr["headRefName"]
        if head in by_head:
            errors.append("#{} と #{} が同じ headRefName {} を持つ".format(pr["number"], by_head[head]["number"], head))
        by_head[head] = pr
        children.setdefault(pr["baseRefName"], []).append(pr)
    roots = children.get(trunk, [])
    if len(roots) != 1:
        errors.append("base が {} の PR が {} 件ある（ちょうど 1 件であること）: {}".format(
            trunk, len(roots), [pr["number"] for pr in roots]))
    for base, kids in sorted(children.items()):
        if base != trunk and len(kids) > 1:
            errors.append("分岐: base {} を持つ PR が複数ある: {}".format(base, [pr["number"] for pr in kids]))
        if base != trunk and base not in by_head:
            if excluded_prs is not None and base in excluded_by_head:
                ex_nums = excluded_by_head[base]
                ex_ref = "#{}".format(ex_nums[0]) if len(ex_nums) == 1 else str(ex_nums)
                errors.append(
                    "対象外ベース: base {} は対象外 Open PR {} の head である（{} または対象内 Open PR の head であること）: {}".format(
                        base, ex_ref, trunk, [pr["number"] for pr in kids]
                    )
                )
            elif excluded_prs is not None:
                errors.append("孤立: base {} は {} でも対象内 Open PR の head でもない: {}".format(
                    base, trunk, [pr["number"] for pr in kids]))
            else:
                errors.append("孤立: base {} は {} でも Open PR の head でもない: {}".format(
                    base, trunk, [pr["number"] for pr in kids]))
    chain: List[Dict] = []
    if len(roots) == 1:
        seen = set()
        current: Optional[Dict] = roots[0]
        while current is not None and current["number"] not in seen:
            seen.add(current["number"])
            chain.append(current)
            kids = children.get(current["headRefName"], [])
            current = kids[0] if len(kids) == 1 else None
        unreachable = [pr["number"] for pr in prs if pr["number"] not in seen]
        if unreachable:
            errors.append("{} から一本線で辿れない PR（分岐・孤立・循環）: {}".format(trunk, unreachable))
    return chain, errors


def settle_mergeable(repo: str, pr: Dict, retries: int, wait: float) -> str:
    # GitHub computes mergeability lazily; UNKNOWN right after a push or retarget is normal.
    state = pr.get("mergeable") or "UNKNOWN"
    for _ in range(retries):
        if state != "UNKNOWN":
            break
        time.sleep(wait)
        state = gh_json(["pr", "view", str(pr["number"]), "--repo", repo, "--json", "mergeable"]).get("mergeable") or "UNKNOWN"
    return state


def print_audit_summary(
    failed: bool,
    target_count: int,
    excluded_prs: Optional[List[Dict]],
    head_prefix: Optional[str],
    through: Optional[int],
    audited_count: int,
) -> None:
    verdict = "NG" if failed else "OK"
    if through is None:
        if head_prefix is None:
            print("監査結果: {}（Open PR {} 件）".format(verdict, target_count))
        else:
            print(
                "監査結果: {}（対象 Open PR {} 件 / 対象外 {} 件、--head-prefix={}）".format(
                    verdict, target_count, len(excluded_prs or []), head_prefix
                )
            )
    elif head_prefix is None:
        print("監査結果: {}（監査対象 {} / Open PR {} 件、--through=#{}）".format(
            verdict, audited_count, target_count, through))
    else:
        print(
            "監査結果: {}（監査対象 {} / 対象 Open PR {} 件 / 対象外 {} 件、--head-prefix={}、--through=#{}）".format(
                verdict, audited_count, target_count, len(excluded_prs or []), head_prefix, through
            )
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", help="owner/repo（省略時はカレントディレクトリのリポジトリ）")
    parser.add_argument("--trunk", default="main")
    parser.add_argument(
        "--head-prefix",
        type=parse_head_prefix,
        metavar="PREFIX",
        help="headRefName がこの接頭辞で始まる Open PR だけを対象にする（省略時は全 Open PR）",
    )
    parser.add_argument(
        "--through",
        type=parse_positive_int,
        metavar="PR番号",
        help="底からこの PR までだけを対象にする（省略時は鎖の全体）。この PR より上は監査しない",
    )
    parser.add_argument("--unknown-retries", type=int, default=3)
    parser.add_argument("--unknown-wait", type=float, default=10.0)
    args = parser.parse_args()

    try:
        repo = args.repo or gh_json(["repo", "view", "--json", "nameWithOwner"])["nameWithOwner"]
        prs = gh_json(["pr", "list", "--repo", repo, "--state", "open", "--limit", str(LIST_LIMIT), "--json", LIST_FIELDS])
        if len(prs) >= LIST_LIMIT:
            print("Open PR が {} 件以上あり、一覧が切り詰められている可能性がある。".format(LIST_LIMIT), file=sys.stderr)
            return 2
        if args.head_prefix is None:
            if not prs:
                if args.through is not None:
                    slice_chain_through([], args.through, args.trunk)
                    print_audit_summary(True, 0, None, None, args.through, 0)
                    return 1
                print("{}: Open PR は 0 件。監査対象なし。".format(repo))
                return 0
            target_prs = prs
            excluded_prs: Optional[List[Dict]] = None
        else:
            target_prs, excluded_prs = split_by_head_prefix(prs, args.head_prefix)
            print_excluded_prs(excluded_prs, args.head_prefix)
            if not target_prs:
                print("{}: 対象の Open PR が 0 件（--head-prefix={}）。接頭辞の誤りの可能性があるため不合格とする。".format(repo, args.head_prefix))
                return 1

        failed = False
        chain, chain_errors = build_chain(target_prs, args.trunk, excluded_prs)
        if args.through is not None:
            if chain_errors:
                print("スタック構造 [NG]")
                for error in chain_errors:
                    print("    - {}".format(error))
                print_audit_summary(True, len(target_prs), excluded_prs, args.head_prefix, args.through, 0)
                return 1
            sliced_chain = slice_chain_through(chain, args.through, args.trunk)
            if sliced_chain is None:
                print_audit_summary(True, len(target_prs), excluded_prs, args.head_prefix, args.through, 0)
                return 1
            chain = sliced_chain
            ordered = chain
        else:
            ordered = chain + [pr for pr in target_prs if pr not in chain]
        for pr in ordered:
            number = pr["number"]
            labels = sorted(label["name"] for label in pr["labels"])
            problems = []
            if labels != REQUIRED_LABELS:
                problems.append("labels={}（期待値 {}）".format(labels, REQUIRED_LABELS))
            risk = [name for name in labels if name.startswith("risk/")]
            if risk:
                problems.append("risk/* ラベルが残っている: {}".format(risk))
            mergeable = settle_mergeable(repo, pr, args.unknown_retries, args.unknown_wait)
            if mergeable == "CONFLICTING":
                problems.append("mergeable=CONFLICTING")
            elif mergeable != "MERGEABLE":
                problems.append("mergeable={}（未確定。時間をおいて再監査する）".format(mergeable))
            problems.extend(review_problems(pr["headRefOid"], fetch_comments(repo, number)))
            status = "OK" if not problems else "NG"
            print("#{} [{}] {} <- {} head={}".format(number, status, pr["headRefName"], pr["baseRefName"], pr["headRefOid"]))
            for problem in problems:
                print("    - {}".format(problem))
            failed = failed or bool(problems)

        if chain_errors:
            failed = True
            print("スタック構造 [NG]")
            for error in chain_errors:
                print("    - {}".format(error))
        else:
            print("スタック構造 [OK] {} -> {}".format(args.trunk, " -> ".join("#{}".format(pr["number"]) for pr in chain)))
    except GhError as error:
        print(error, file=sys.stderr)
        return 2

    print_audit_summary(failed, len(target_prs), excluded_prs, args.head_prefix, args.through, len(ordered))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
```

終了コードは `0` = 全項目合格、`1` = 違反あり・`--head-prefix` に一致する Open PR が 0 件・`--through` が鎖の中にない、`2` = 引数エラー・`gh` の失敗・一覧の切り詰め（1,000 件以上）である。

## 8. ボトムアップ・スタックマージスクリプト

**ユーザーから明示的なマージ指示があった場合のみ** `--execute` を付けて実行する。引数なしでは dry-run としてマージ計画と各 PR の前提条件だけを表示し、何も変更しない。

- 計画時点の `headRefOid` を固定し、`--match-head-commit` にはその値を渡す。途中で head が変わった PR は、未レビューのコミットを含むため停止する（新しい SHA で再試行しない）。
- 各 PR の直前に、ラベルが `["mergable"]` であることと、最新の `✅ マージ可` マーカーの SHA が head と一致することを再確認する。
- 親のマージ後、子の base が親ブランチのままなら `gh pr edit <N> --base main` で付け替え、`mergeable` が `UNKNOWN` から `MERGEABLE` になるまで待つ。
- `--head-prefix <接頭辞>` を付けた場合は、`headRefName` がその接頭辞で始まる Open PR だけを対象にし、対象外の Open PR の件数・番号・`headRefName` を計画とは別に表示する（対象外のスタックの上に積まれている場合は停止する）。
- `--through <PR番号>` を付けた場合は、鎖全体が一本線であることを先に検査したうえで、`main` から `#<PR番号>` までの先頭区間だけを確認・マージし、それより上段は確認もマージもしない（§7 の監査に通したのと同じ `--through <PR番号>` を使い、`✅ マージ可` の根拠が上の修正 PR にある組や、依存追加 PR と直上の `pnpm-lock.yaml` 更新 PR の組など、単独で `main` に入れると不整合になる組の途中で切らない）。
- マージできない PR が出た時点で停止し、上位へ進まない。

§7 の手順で取り出したうえで実行する。

```bash
GH_PAGER=cat PAGER=cat python3 "$d/merge_stack.py" --repo <owner>/<repo>; echo "exit=$?"
# 複数オーケストレータ並走時（ブランチ接頭辞で絞る場合）:
GH_PAGER=cat PAGER=cat python3 "$d/merge_stack.py" --repo <owner>/<repo> --head-prefix <接頭辞>; echo "exit=$?"
# 先頭区間（main から #<PR番号> まで）だけを段階的に確認する場合:
GH_PAGER=cat PAGER=cat python3 "$d/merge_stack.py" --repo <owner>/<repo> --through <PR番号>; echo "exit=$?"
# ユーザーの明示的なマージ指示がある場合のみ（並走時や先頭区間指定時は同じ --head-prefix / --through を付ける）:
GH_PAGER=cat PAGER=cat python3 "$d/merge_stack.py" --repo <owner>/<repo> --execute; echo "exit=$?"
```

```python
#!/usr/bin/env python3
"""keel-review-loop: merge a `mergable` stack bottom-up with --merge --match-head-commit.

Dry-run by default. Pass --execute only on an explicit user instruction to merge.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from typing import Dict, List, Optional, Tuple

REQUIRED_LABELS = ["mergable"]
APPROVE_HEADING = "## keel Review — ✅ マージ可"
MARKER_RE = re.compile(r"^<!--\s*keel-review\s+sha=(\S+?)\s*-->$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
LIST_FIELDS = "number,headRefName,baseRefName,headRefOid,labels,mergeable,isCrossRepository"
VIEW_FIELDS = "number,state,headRefName,baseRefName,headRefOid,labels,mergeable"
LIST_LIMIT = 1000


class GhError(Exception):
    pass


class MergeAbort(Exception):
    pass


def gh(args: List[str]) -> subprocess.CompletedProcess:
    env = dict(os.environ, GH_PAGER="cat", PAGER="cat")
    return subprocess.run(["gh", *args], env=env, capture_output=True, text=True, check=False)


def gh_json(args: List[str]):
    proc = gh(args)
    if proc.returncode != 0:
        raise GhError("gh {} failed (exit {}): {}".format(" ".join(args), proc.returncode, proc.stderr.strip()))
    return json.loads(proc.stdout)


def view_pr(repo: str, number: int) -> Dict:
    return gh_json(["pr", "view", str(number), "--repo", repo, "--json", VIEW_FIELDS])


def fetch_comments(repo: str, number: int) -> List[Dict]:
    # The REST endpoint with --paginate is used so that long-lived PRs with many comments are never truncated.
    args = ["api", "--paginate", "repos/{}/issues/{}/comments".format(repo, number),
            "--jq", ".[] | {body: .body, createdAt: .created_at}"]
    proc = gh(args)
    if proc.returncode != 0:
        raise GhError("gh {} failed (exit {}): {}".format(" ".join(args), proc.returncode, proc.stderr.strip()))
    return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]


def parse_review(body: str) -> Optional[Tuple[str, str]]:
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if not lines:
        return None
    match = MARKER_RE.match(lines[0])
    if match is None:
        return None
    return match.group(1), (lines[1] if len(lines) > 1 else "")


def latest_review(comments: List[Dict]) -> Optional[Tuple[str, str]]:
    found = []
    for comment in comments:
        parsed = parse_review(comment.get("body") or "")
        if parsed is not None:
            found.append((comment.get("createdAt") or "", parsed))
    if not found:
        return None
    found.sort(key=lambda item: item[0])
    return found[-1][1]


def precondition_problems(pr: Dict, comments: List[Dict], expected_sha: str) -> List[str]:
    problems = []
    labels = sorted(label["name"] for label in pr["labels"])
    if labels != REQUIRED_LABELS:
        problems.append("labels={}（期待値 {}）".format(labels, REQUIRED_LABELS))
    if pr["headRefOid"] != expected_sha:
        problems.append("headRefOid が計画時の {} から {} に変わった".format(expected_sha, pr["headRefOid"]))
    if pr["mergeable"] == "CONFLICTING":
        problems.append("mergeable=CONFLICTING")
    review = latest_review(comments)
    if review is None:
        problems.append("keel-review マーカー付きコメントがない")
    else:
        marker_sha, heading = review
        if not SHA_RE.match(marker_sha) or marker_sha != pr["headRefOid"]:
            problems.append("最新マーカー sha={} が headRefOid={} と一致しない".format(marker_sha, pr["headRefOid"]))
        if heading != APPROVE_HEADING:
            problems.append("最新 keel-review の判定が ✅ マージ可 ではない: {!r}".format(heading))
    return problems


def parse_head_prefix(value: str) -> str:
    if not value or not value.strip():
        raise argparse.ArgumentTypeError("空でない接頭辞を指定してください")
    if any(ch.isspace() for ch in value):
        raise argparse.ArgumentTypeError("空白を含まない接頭辞を指定してください")
    return value


def parse_positive_int(value: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise argparse.ArgumentTypeError("1 以上の整数を指定してください")
    return int(value)


def slice_chain_through(chain: List[Dict], through: int, trunk: str) -> Optional[List[Dict]]:
    numbers = [pr["number"] for pr in chain]
    if through not in numbers:
        print("--through #{} は、{} からの鎖の中にない。".format(through, trunk))
        return None
    sliced = chain[: numbers.index(through) + 1]
    print("--through #{}: 鎖 {} 件のうち、底から {} 件だけを対象にする。".format(through, len(chain), len(sliced)))
    return sliced


def split_by_head_prefix(prs: List[Dict], head_prefix: str) -> Tuple[List[Dict], List[Dict]]:
    target = [pr for pr in prs if pr["headRefName"].startswith(head_prefix)]
    excluded = sorted(
        (pr for pr in prs if not pr["headRefName"].startswith(head_prefix)),
        key=lambda pr: pr["number"],
    )
    return target, excluded


def print_excluded_prs(excluded_prs: List[Dict], head_prefix: str) -> None:
    print("対象外の Open PR: {} 件（--head-prefix={}）".format(len(excluded_prs), head_prefix))
    for pr in excluded_prs:
        print("    - #{} {}".format(pr["number"], pr["headRefName"]))


def build_chain(
    prs: List[Dict], trunk: str, excluded_prs: Optional[List[Dict]] = None
) -> Tuple[List[Dict], List[str]]:
    errors = []
    by_head: Dict[str, Dict] = {}
    children: Dict[str, List[Dict]] = {}
    excluded_by_head: Dict[str, List[int]] = {}
    if excluded_prs is not None:
        for pr in excluded_prs:
            excluded_by_head.setdefault(pr["headRefName"], []).append(pr["number"])
    for pr in prs:
        if pr.get("isCrossRepository"):
            errors.append("#{}: フォークからの PR はスタックに含められない".format(pr["number"]))
        head = pr["headRefName"]
        if head in by_head:
            errors.append("#{} と #{} が同じ headRefName {} を持つ".format(pr["number"], by_head[head]["number"], head))
        by_head[head] = pr
        children.setdefault(pr["baseRefName"], []).append(pr)
    roots = children.get(trunk, [])
    if len(roots) != 1:
        errors.append("base が {} の PR が {} 件ある（ちょうど 1 件であること）: {}".format(
            trunk, len(roots), [pr["number"] for pr in roots]))
    for base, kids in sorted(children.items()):
        if base != trunk and len(kids) > 1:
            errors.append("分岐: base {} を持つ PR が複数ある: {}".format(base, [pr["number"] for pr in kids]))
        if base != trunk and base not in by_head:
            if excluded_prs is not None and base in excluded_by_head:
                ex_nums = excluded_by_head[base]
                ex_ref = "#{}".format(ex_nums[0]) if len(ex_nums) == 1 else str(ex_nums)
                errors.append(
                    "対象外ベース: base {} は対象外 Open PR {} の head である（{} または対象内 Open PR の head であること）: {}".format(
                        base, ex_ref, trunk, [pr["number"] for pr in kids]
                    )
                )
            elif excluded_prs is not None:
                errors.append("孤立: base {} は {} でも対象内 Open PR の head でもない: {}".format(
                    base, trunk, [pr["number"] for pr in kids]))
            else:
                errors.append("孤立: base {} は {} でも Open PR の head でもない: {}".format(
                    base, trunk, [pr["number"] for pr in kids]))
    chain: List[Dict] = []
    if len(roots) == 1:
        seen = set()
        current: Optional[Dict] = roots[0]
        while current is not None and current["number"] not in seen:
            seen.add(current["number"])
            chain.append(current)
            kids = children.get(current["headRefName"], [])
            current = kids[0] if len(kids) == 1 else None
        unreachable = [pr["number"] for pr in prs if pr["number"] not in seen]
        if unreachable:
            errors.append("{} から一本線で辿れない PR（分岐・孤立・循環）: {}".format(trunk, unreachable))
    return chain, errors


def poll(repo: str, number: int, expected_sha: str, deadline: float, interval: float, done, what: str) -> Dict:
    while True:
        pr = view_pr(repo, number)
        if pr["state"] != "OPEN":
            raise MergeAbort("#{}: {} を待つ間に state={} になった".format(number, what, pr["state"]))
        if pr["headRefOid"] != expected_sha:
            raise MergeAbort("#{}: head が計画時の {} から {} に変わった（未レビュー）".format(number, expected_sha, pr["headRefOid"]))
        if done(pr):
            return pr
        if time.monotonic() > deadline:
            raise MergeAbort("#{}: {} がタイムアウトした（最後の値: base={} mergeable={}）".format(
                number, what, pr["baseRefName"], pr["mergeable"]))
        time.sleep(interval)


def merge_one(repo: str, planned: Dict, parent_head: Optional[str], trunk: str, opts) -> None:
    number = planned["number"]
    expected_sha = planned["headRefOid"]
    deadline = time.monotonic() + opts.timeout

    pr = view_pr(repo, number)
    if pr["state"] == "OPEN" and pr["headRefOid"] == expected_sha and pr["baseRefName"] != trunk:
        # Only retarget away from the parent we just merged; any other base means the stack changed under us.
        if parent_head is None or pr["baseRefName"] != parent_head:
            raise MergeAbort("#{}: base={} は想定外（期待値 {} または {}）".format(number, pr["baseRefName"], trunk, parent_head))
        print("#{}: base を {} から {} へ付け替える".format(number, pr["baseRefName"], trunk))
        proc = gh(["pr", "edit", str(number), "--repo", repo, "--base", trunk])
        if proc.returncode != 0:
            raise MergeAbort("#{}: base の付け替えに失敗した: {}".format(number, proc.stderr.strip()))
        # Right after a retarget, `mergeable` can still report the value computed against the old base.
        time.sleep(opts.interval)
    poll(repo, number, expected_sha, deadline, opts.interval, lambda p: p["baseRefName"] == trunk, "base == {}".format(trunk))

    def mergeable_settled(p: Dict) -> bool:
        if p["mergeable"] == "CONFLICTING":
            raise MergeAbort("#{}: mergeable=CONFLICTING".format(number))
        return p["mergeable"] == "MERGEABLE"

    pr = poll(repo, number, expected_sha, deadline, opts.interval, mergeable_settled, "mergeable == MERGEABLE")
    problems = precondition_problems(pr, fetch_comments(repo, number), expected_sha)
    if problems:
        raise MergeAbort("#{}: マージ前提を満たさない: {}".format(number, "; ".join(problems)))

    for attempt in range(1, opts.retries + 1):
        print("#{}: gh pr merge --merge --match-head-commit {}（試行 {}/{}）".format(number, expected_sha, attempt, opts.retries))
        proc = gh(["pr", "merge", str(number), "--repo", repo, "--merge", "--match-head-commit", expected_sha])
        current = view_pr(repo, number)
        if current["state"] == "MERGED":
            break
        if proc.returncode == 0:
            # The merge call can return before the PR state flips; confirm below instead of retrying.
            break
        if current["state"] != "OPEN" or current["headRefOid"] != expected_sha:
            raise MergeAbort("#{}: マージ失敗後に state={} head={} となったため再試行しない: {}".format(
                number, current["state"], current["headRefOid"], proc.stderr.strip()))
        if attempt == opts.retries:
            raise MergeAbort("#{}: {} 回試行してもマージできない: {}".format(number, opts.retries, proc.stderr.strip()))
        time.sleep(opts.interval * attempt)

    while True:
        current = view_pr(repo, number)
        if current["state"] == "MERGED":
            print("#{}: マージ完了（head {}）".format(number, expected_sha))
            return
        if current["state"] != "OPEN" or time.monotonic() > deadline:
            raise MergeAbort("#{}: マージ完了を確認できない（state={}）".format(number, current["state"]))
        time.sleep(opts.interval)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--execute", action="store_true", help="実際にマージする（ユーザーの明示的な指示がある場合のみ）")
    parser.add_argument("--repo", help="owner/repo（省略時はカレントディレクトリのリポジトリ）")
    parser.add_argument("--trunk", default="main")
    parser.add_argument(
        "--head-prefix",
        type=parse_head_prefix,
        metavar="PREFIX",
        help="headRefName がこの接頭辞で始まる Open PR だけを対象にする（省略時は全 Open PR）",
    )
    parser.add_argument(
        "--through",
        type=parse_positive_int,
        metavar="PR番号",
        help="底からこの PR までだけを対象にする（省略時は鎖の全体）。この PR より上は、確認もマージもしない",
    )
    parser.add_argument("--interval", type=float, default=10.0, help="ポーリング間隔（秒）")
    parser.add_argument("--timeout", type=float, default=900.0, help="1 PR あたりの待機上限（秒）")
    parser.add_argument("--retries", type=int, default=3, help="gh pr merge の最大試行回数")
    opts = parser.parse_args()

    try:
        repo = opts.repo or gh_json(["repo", "view", "--json", "nameWithOwner"])["nameWithOwner"]
        prs = gh_json(["pr", "list", "--repo", repo, "--state", "open", "--limit", str(LIST_LIMIT), "--json", LIST_FIELDS])
        if len(prs) >= LIST_LIMIT:
            print("Open PR が {} 件以上あり、一覧が切り詰められている可能性がある。".format(LIST_LIMIT), file=sys.stderr)
            return 2
        if opts.head_prefix is None:
            if not prs:
                if opts.through is not None:
                    slice_chain_through([], opts.through, opts.trunk)
                    return 1
                print("{}: Open PR は 0 件。マージ対象なし。".format(repo))
                return 0
            target_prs = prs
            excluded_prs: Optional[List[Dict]] = None
        else:
            target_prs, excluded_prs = split_by_head_prefix(prs, opts.head_prefix)
            print_excluded_prs(excluded_prs, opts.head_prefix)
            if not target_prs:
                print("{}: 対象の Open PR が 0 件（--head-prefix={}）。接頭辞の誤りの可能性があるため計画を作れない。".format(repo, opts.head_prefix))
                return 1
        chain, errors = build_chain(target_prs, opts.trunk, excluded_prs)
        if errors:
            print("スタックが {} からの一本線ではないため計画を作れない:".format(opts.trunk))
            for error in errors:
                print("    - {}".format(error))
            return 1
        if opts.through is not None:
            sliced_chain = slice_chain_through(chain, opts.through, opts.trunk)
            if sliced_chain is None:
                return 1
            chain = sliced_chain

        if opts.head_prefix is None:
            print("{}マージ計画（底 -> 最上段、{} 件）".format("" if opts.execute else "[dry-run] ", len(chain)))
        else:
            print(
                "{}マージ計画（底 -> 最上段、{} 件、--head-prefix={}）".format(
                    "" if opts.execute else "[dry-run] ", len(chain), opts.head_prefix
                )
            )
        blocked = False
        for index, planned in enumerate(chain, start=1):
            problems = precondition_problems(
                view_pr(repo, planned["number"]), fetch_comments(repo, planned["number"]), planned["headRefOid"])
            blocked = blocked or bool(problems)
            print("{:>3}. #{} {} <- {} head={} mergeable={} [{}]".format(
                index, planned["number"], planned["headRefName"], planned["baseRefName"],
                planned["headRefOid"], planned["mergeable"], "OK" if not problems else "NG"))
            for problem in problems:
                print("       - {}".format(problem))
        if blocked:
            print("前提を満たさない PR があるため、マージを開始しない。")
            return 1
        if not opts.execute:
            print("dry-run のため何も変更していない。マージはユーザーの明示的な指示がある場合のみ --execute で実行する。")
            return 0

        parent_head: Optional[str] = None
        for planned in chain:
            merge_one(repo, planned, parent_head, opts.trunk, opts)
            parent_head = planned["headRefName"]
    except MergeAbort as error:
        print("停止: {}".format(error), file=sys.stderr)
        print("これより上位の PR はマージしていない。", file=sys.stderr)
        return 1
    except GhError as error:
        print(error, file=sys.stderr)
        return 2

    if opts.head_prefix is None:
        print("全 {} 件をマージした。".format(len(chain)))
    else:
        print("対象 {} 件（--head-prefix={}）をマージした。".format(len(chain), opts.head_prefix))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

終了コードは `0` = 成功（dry-run では計画に問題なし）、`1` = 前提違反・スタック不整合・`--head-prefix` に一致する Open PR が 0 件・`--through` が鎖の中にない・マージ停止、`2` = 引数エラー・`gh` の失敗・一覧の切り詰め（1,000 件以上）である。
