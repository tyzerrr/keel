# keel QA Convergence Loop テンプレート集

`SKILL.md` から参照する起動プロンプト・確認コマンド・修正 PR 本文・notes 書き直し例・最終報告フォーマットの置き場。

- **L1 の QA ワーカー起動プロンプトはここには置かない**: 初回 QA ラウンドおよびスイート改訂ラウンド（L1）では `.claude/skills/keel-qa/qa-templates.md` §1 のプロンプトを使い、返却は同 §6 の形式で受け取る（スイート改訂時にレビュー指摘を渡す場合は、`SKILL.md` §6 に従いアプリ実装の説明を除いたテストの書き方に関する指摘だけを添える）。
- プロンプトテンプレート内の `<...>` はすべてオーケストレーターが確定値で埋めてから新しいワーカーへ渡す。ただし、「すべてのエラーを読むコマンド」の `<testId>`・`<runId>` と、「同じ失敗」の定義の中の `<runId>`・`<testId>`・`<種類>`・`<UUID-1>` などは、ワーカーが読み替えるものなので、埋めずにそのまま残す。過去のワーカーセッションへ追加送信して使い回さない。

| § | 内容 | 使う人 |
|---|---|---|
| 1 | 修正ワーカー起動プロンプト（L5） | オーケストレーター → 修正ワーカー |
| 2 | 裁定 QA ワーカー起動プロンプト（L5 異議発生時） | オーケストレーター → 裁定 QA ワーカー |
| 3 | 再判定 QA ワーカー起動プロンプト（L7） | オーケストレーター → 再判定 QA ワーカー |
| 4 | L0・L2・L6・L7 の確認コマンド | オーケストレーター |
| 5 | 修正の PR 作成コマンドと本文テンプレート（L6） | オーケストレーター |
| 6 | `.keel/qa-notes.md` の書き直し方の例（L6・L7） | オーケストレーター / 再判定 QA ワーカー |
| 7 | 最終報告の固定形式（人間向け） | オーケストレーター → 人間 |

---

## 1. 修正ワーカー起動プロンプト（L5）

オーケストレーターが守る前提:

- 修正ラウンド開始前に、QA レーンで**直前のラウンドのブランチの head**（QA スイートブランチ、直前の修正ブランチ、または公開すべきコミットが無い「変更なし」時の取り込み／ハーネス整合／対象 PR head ブランチ）から `fix/<scope>-qa-r<n>`（スイートの版をまたぐ通し番号）を作成してチェックアウトし、`GH_PAGER=cat PAGER=cat git --no-pager status --porcelain` が空であることを確かめる（同一ラウンド内で異議棄却後に再開する場合は、同じ修正ブランチの現在の head 上で残り試行回数を明示して新しい修正ワーカーを起動する）。
- 「テストを書き換えてよい」と絶対に伝えない。また、同一マシンで別の `keel qa run`・`keel qa seed` や参照先 `keel` 本体の再ビルドを並行させない。
- 失敗の一覧は QA コメントの Markdown からは写さず（`@` の全角化や記号エスケープが含まれるため）、**比較の基準にする実行（対象 PR の最新の QA コメント［1 行目が `<!-- keel-qa ... -->` のコメント。§4.4 で取得］の `run`。修正ラウンドの途中の試行は基準にしない）**の `.keel/qa-runs/<runId>/report.json`（および 2 件目以降のエラーがある失敗では `playwright-test.log`。いずれも §4.6 のコマンド）と `.keel/qa-notes.md` から写す。渡す情報には、**今回直すべき `BUG` の `testId`・失敗の種類（`kind`）・`fingerprint`・すべてのエラー（2 件目以降を含む）の失敗の中身を表す行（各エラーの 1 行目、`Locator` / `Expected` / `Received`、自動失格なら `[<種類>]` で始まる検出内容の行、待っていた要素を表す `waiting for <ロケーター>` の行）**、**手をつけずに残してよい `BUG` 以外（`ASSUMPTION_MISSING` / `ESCALATE`）の `testId`・失敗の種類（`kind`）・`fingerprint`・すべてのエラー（2 件目以降を含む）の失敗の中身を表す行**、および**比較の基準にする実行で合格していたテストの範囲**が判別できるよう揃える（`fingerprint` は `testId`・`kind`・1 件目のエラーの 1 行目だけから作られる手がかりにすぎないため、終了コード `1` の 3 通りの分岐を失敗の中身を表す行から実行ごとに変わる値を除いて一意に判断させるため）。

```text
あなたは案件リポジトリの修正ワーカーである。独立 QA が検出した `BUG` をアプリ側のコード修正と単体・結合テスト追加（TDD）によって解消せよ。この時点で QA レーンに書き込んでよいのはあなただけである。

## 入力
- リポジトリ: <owner>/<repo>
- 作業ディレクトリ（QA レーン）: <QA 用 worktree のパス>
- 作業ブランチ: <fix/<scope>-qa-r<n>（チェックアウト済み）>
- 直前の土台ブランチ（PR の base）: <qa/<scope>-suite-v<k>・fix/<scope>-qa-r<n-1>・chore/<scope>-sync-target・chore/<scope>-e2e-harness など直前の公開済みブランチ>
- 凍結済み QA_SHA（40 桁）: <40桁のQA_SHA>
- 比較の基準にする実行 runId: <対象 PR の最新の QA コメント（1 行目が `<!-- keel-qa ... -->` のコメント。§4.4 で取得）の run。修正ラウンドの途中の試行は基準にしない>
- 直前のラウンドを止めた失敗: <category / error.code / error.message / error.logPath（guard_violation では guard・tests も） | なし>
- このラウンドの試行上限: <3（異議棄却後の再開時は残り回数 1 または 2）> 回
- 異議（DISPUTE）棄却済みの testId（再異議不可）: <testId 一覧 | なし>

## 修正対象の失敗（判定案: BUG — 対象の失敗をすべて解消すること）
<QA コメントの Markdown からは写さず、比較の基準にする実行（最新 QA コメントの run）の .keel/qa-runs/<runId>/report.json から §4.6 のコマンドで取り出した、判定案が BUG の各失敗の情報（testId・kind・oracle・expectation・reproduce・artifacts・fingerprint・message）、2 件目以降のエラーがある失敗では §4.6 の playwright-test.log 抽出コマンドの出力（待っていた要素を表す行や 2 件目以降の失敗の中身を表す行を含む）、および .keel/qa-notes.md の該当する ### <testId> の節（判定案・期待・実際・再現）をそのまま貼る>

## 修正対象外の既存失敗（判定案: ASSUMPTION_MISSING / ESCALATE — 人間の判断待ち）
<QA コメントの Markdown からは写さず、比較の基準にする実行の .keel/qa-runs/<runId>/report.json から §4.6 のコマンドで取り出した、判定案が ASSUMPTION_MISSING / ESCALATE の各失敗の情報（testId・kind・oracle・expectation・reproduce・artifacts・fingerprint・message）、2 件目以降のエラーがある失敗では §4.6 の playwright-test.log 抽出コマンドの出力（待っていた要素を表す行や 2 件目以降の失敗の中身を表す行を含む）、および .keel/qa-notes.md の該当する ### <testId> の節をそのまま貼る。無ければ「なし」>

## 仕様の正本と Assumptions
<SPEC.md のパスまたは Linear Issue 本文、および Assumptions 一覧をそのまま貼る>

## 変更範囲と保護対象（厳守）
- 変更してよいのはアプリのコードとアプリ側の単体・結合テスト（`apps/**`・`packages/**` など）のみである。失敗している E2E テストや `.keel/qa-runs/<runId>/` 配下の証跡（trace・screenshot・log）を読むことは構わない。
- 以下のパス・設定は `keel qa run --qa-sha` が改ざんとして検知するため一切変更・追加・削除しない:
  - `e2e/**`（未追跡ファイルの作成や git インデックス操作も含む）
  - `pnpm-workspace.yaml`、`.npmrc`（`node_modules` の外なら、どの階層でも）、`.pnpmfile.cjs`、`.pnpmfile.mjs`、`patches`、`keel.config.json`、`.keel-sha`、ルートの `tsconfig.json`・`tsconfig.base.json`・`jsconfig.json`
  - 案件の中のファイルのうち、上の `tsconfig.json`・`jsconfig.json` か `e2e/` の tsconfig から `extends`・`references` でたどれるもの（`extends` がパッケージ名のときは、tsconfig と同じ場所に同じ名前のファイルを足すことも含む）
  - ルート `package.json` の `scripts`・`pnpm`・`resolutions`、および `@keel/*`・`@playwright/test`・`playwright`・`eslint-plugin-playwright` の依存指定
- `apps/api/src/__qa/**`（QA のシード・リセット・QA 用サーバー。`*.test.ts` は除く）も一切変更・追加・削除しない（`keel qa run` はこのパスの変更を検知しないため、オーケストレーターが `git diff --name-only <40桁のQA_SHA>..HEAD` で確かめる）。ここに原因があると分かったら、変更せずに返却すること（オーケストレーターがハーネス整合 PR として扱う）。
- 5 ファイルを超える修正になる場合は、1 PR = 1 変更意図・5 ファイル以内で分割できるよう、意図ごとにコミットを分けること。`pnpm-lock.yaml` は変更しない。
- `pnpm-lock.yaml` と上記保護対象の依存指定は変更できない。依存の追加・更新が必要だと分かった修正は行わず（`pnpm-lock.yaml` は独立した PR にする決まりのため）、必要な依存と理由を返却に書いて止まること（人間の判断待ちになる）。

## すべてのエラーを読むコマンド（「同じ失敗」を比べるときに使う）
次のコマンドは、1 つのテストのすべてのエラーを、1 件目から順に出力する。`<testId>` は調べるテストの ID（`QA-clients.list-H01` の形。角括弧なし）に、`<runId>` は調べる実行の ID に、あなたが置き換える。出力の後に `jq: parse error` が出ても、出力された内容はそのまま使ってよい（ログの JSON の後ろに、別の出力が続いている場合に出る）。
jq -r --arg id '<testId>' '
  [ .. | objects | select(has("specs")) | .specs[]
    | select(.title | startswith("[" + $id + "]"))
    | .tests[].results[] | (.errors // [])[] | (.message // "")
    | gsub("\u001b\\[[0-9;]*m"; "") ]
  | to_entries[] | "--- エラー \(.key + 1)\n\(.value)"
' .keel/qa-runs/<runId>/playwright-test.log

## 修正と試行の規則
1. 根本原因を直す。「直前のラウンドを止めた失敗」が `なし` でない場合は、その失敗（スキーマ反映・Web ビルド・アプリ起動の失敗、またはガード違反）も今回直す対象に含める。テストを通すためだけの特別分岐（特定の入力値やテスト用ヘッダーのハードコード）やエラーの握りつぶしを入れない。直した不具合を再現・防止する単体または結合テストをアプリ側に追加する。
2. リポジトリの AGENTS.md と既存のコーディング規約（関数型・`Result` ベース・`class` / `this` / 本番 `throw` / `as` キャスト / コード内コメント禁止）を守る。
3. 1 回の試行は以下の順で行う（最大 <試行上限> 回）:
   (a) 変更をコミットする（`git rebase`・`git commit --amend`・`git reset --hard` は禁止）。
   (b) `pnpm exec keel verify --json` を実行し、`ok: true` であることを確認する。マシンの混雑で変更していない単体テストが時間切れになった場合は、該当テストファイルだけを単独で再実行して合格する裏付けを取ったうえで再度 `keel verify --json` を通し、その事実を返却に書く。
   (c) 絞り込みなしの全体実行を行う（`--spec`・`--grep` は `--qa-sha` と併用不可）:
       `pnpm exec keel qa run --json --qa-sha <40桁のQA_SHA>`
4. `keel qa run` の終了コードに応じた扱い:
   - `0`（`ok`）: 全件合格。試行は消費せず作業を終了して返却する。
   - `1`（`check_failed`）: `tests.failures` の `testId`・`kind`・`message` と、今回の実行の `playwright-test.log` の 2 件目以降のエラー（および手がかりとしての `fingerprint`）を比較の基準にする実行（`<比較の基準にする実行 runId>`）と突き合わせ、下の「同じ失敗」の定義に従って次の 3 通りで扱う:
     - **同じ失敗の定義**: 2 つの実行の失敗を比べて、次の 3 つが**すべて同じ**ものを「同じ失敗」とし、1 つでも違えば「別の失敗」とする（「別の失敗」は試行を消費せず、L7 で判定し直す）。
       1. `testId`
       2. 失敗の種類（`tests.failures[].kind`）
       3. エラーメッセージのうち、**失敗の中身を表す行**。そのテストの**すべてのエラー**について比べる:
          - 1 件目のエラーは `tests.failures[].message` で読む。2 件目以降のエラーは、`.keel/qa-runs/<runId>/playwright-test.log`（Playwright の JSON レポート。入れ子の `suites[]` → `specs[]`［`title` が `[<testId>]` で始まる要素］→ `tests[].results[].errors[].message`）から読む（`tests.failures[].message` には 1 件目しか入っていない。取り出すコマンドは `loop-templates.md` §4.6 の 2 にある。ワーカーへ渡すプロンプトには、同じコマンドを「すべてのエラーを読むコマンド」として載せてある）。
          - 失敗の中身を表す行は、次の 4 種類である:
            - 各エラーの 1 行目
            - `Locator`・`Expected`・`Received` の各行（差分で表示される場合は、その差分の行）
            - 自動失格の、`[<種類>]` で始まる検出内容の行。**同じ内容の行が重なる数と、行の順序は比べない**
            - 待っていた要素を表す行（`waiting for getByTestId('...')` のように、`waiting for` の後ろにロケーターが続く行）
       - **3 を比べるときの決まり**:
         - **実行ごとに変わる値は除いて比べる**。実行ごとに変わる値とは、UUID などの生成された ID、日時、所要時間である。URL は、ID の部分を `{id}` に置き換えて比べる（`404 GET /api/clients/<UUID-1>` と `404 GET /api/clients/<UUID-2>` は同じ失敗）。
         - **比べない行**: `Call log` とそれ以降の行のうち、上の「待っていた要素を表す行」以外（`2 × waiting for element to be visible, enabled and stable` のように再試行の回数を表す行を含む）、コードの抜粋、スタックトレース。
         - ステータス・エラーコード・メソッド・ルート・画面の文言のどれかが違えば、「別の失敗」である。
         - **どちらかの実行で、`.keel/qa-runs/<runId>/playwright-test.log` が無い、またはそのテストが見つからない場合**は、「別の失敗」として扱う（L7 で判定し直すことになり、試行は消費しない）。
         - **どちらかの実行で、`Test timeout of ...ms exceeded.` のエラーがあり、どのエラーにも待っていた要素を表す行が無い場合**も、「別の失敗」として扱う（要素は有るが操作できないまま時間切れになると、止まった要素がログに出ないことがある）。
       - **`fingerprint` との関係**:
         - `fingerprint` は、上の 1・2 と、1 件目のエラーの 1 行目だけから作られる。「同じ失敗」かどうかを決めるものではなく、手がかりである。
         - `fingerprint` が同じでも、`Locator`・`Expected`・`Received`・検出内容の行・待っていた要素を表す行・2 件目以降のエラーが違えば「別の失敗」である（テスト全体の時間切れでは、待っていた要素が違っても、`fingerprint` は同じになる）。
         - `fingerprint` が違っても、違いが 1 行目に含まれる「実行ごとに変わる値」だけなら「同じ失敗」である。
     1. 修正対象の失敗と上の定義の**同じ失敗**が 1 件でも残っている → まだ直っていない。試行を 1 回消費して次の試行へ進む。
     2. 比較の基準にする実行で**合格していたテストが新たに失敗した** → 自分の変更による退行である。試行を 1 回消費して次の試行で直す。
     3. 修正対象の失敗がすべて消えて退行も無く、残った失敗が**別の失敗**（修正によりテストが先へ進んで別の理由で落ちたもの）または既存の修正対象外だけになった → このラウンドの目的は達成とし、**試行を消費せずに**作業を終了して返却する（別の失敗がテスト側の誤りか別の不具合かは QA 側が L7 で判定し直すため、自分で判断して直しにいかない）。
   - `6`（`guard_violation`）: 試行を 1 回消費し、`error.code` と `guard.protectedDiff` で原因を分ける（無条件に `git revert HEAD` しない）。`error.message` の「綴りだけが違う名前」に並ぶパスは先に 8 のとおりに、「.git という名前のもの」に並ぶパスは先に 10 のとおりにし、「リンク越しに読むファイルの数が上限」と出たときは 1〜10 を行わずに 11 のとおりにする:
     1. 未追跡・無視ファイルが原因のとき
        - `error.code === "protected_e2e_modified"`（`e2e/**`）→ そのファイルだけを削除する（コミットは打ち消さない）。
        - `error.code === "protected_config_modified"`（`keel.config.json`・`.keel-sha`・`pnpm-workspace.yaml`・`.npmrc`（どの階層でも）・`.pnpmfile.*`・`patches`・ルートの `tsconfig.json`・`tsconfig.base.json`・`jsconfig.json`・案件の中のファイルのうち、ルートの `tsconfig.json`・`jsconfig.json` か `e2e/` の tsconfig から `extends`・`references` でたどれるもの）→ **削除しない**（Git に入っていないので戻せず、消すとガードが通って既定の設定のまま QA が動く）。Git へ入れることも自分ではしない（`.npmrc` などは認証情報を含みうる）。`error.message` と `guard.protectedDiff` を添えて返却する（ファイルの中身は写さない）。`error.message` に「Git から外されています」と出たときも同じ。
     2. コミットが原因のとき → `GH_PAGER=cat PAGER=cat git --no-pager log --format=%H <40桁のQA_SHA>..HEAD -- <protectedDiff のパス>`（`package.json#<key>` の形の項目は `package.json` として調べる）で該当するコミットを特定し、新しい順に `GH_PAGER=cat PAGER=cat git --no-pager revert --no-edit <SHA>` する。ただし `error.code` が `forbidden_qa_artifact_tracked`・`tracked_link_or_submodule`・`project_not_at_git_root`・`qa_sha_not_ancestor` のときは打ち消さず、次の 3〜6 のとおりにする。
        - `error.code === "protected_config_modified"` のときは、打ち消す前に、`guard.protectedDiff` のパスごとに `GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only <40桁のQA_SHA> -- <パス>` を動かす（`package.json#<key>` の形の項目は除く）。
          - 出力が空のパスが 1 つでもあれば、`QA_SHA` に無かった保護対象の設定を後から Git へ足している。**どのコミットも `git revert` しない**（打ち消すとファイルごと消え、ガードが通って既定の設定のまま QA が動く）。そのパスについて、上の `git log` に `--diff-filter=A` を付けて出た SHA を添えて返却する。
          - どのパスにも出力があれば、`QA_SHA` にあった設定の変更である（消してから入れ直した場合も含む）。上のとおり、新しい順に打ち消す。`error.message` に「意図した変更なら……凍結し直してください」と出ても、自分では凍結し直さない（修正ワーカーは保護対象を変えないため。必要な変更だと考えるときは、打ち消した後に理由を返却に書く）。
     3. `forbidden_qa_artifact_tracked`（`.keel/qa-seed.json` が Git に入っている）のとき → 次の順に直す:
        - `GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only <40桁のQA_SHA> -- .keel/qa-seed.json` に出力があれば、`QA_SHA` 自体に入っているので、直さずに返却する。
        - `GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only HEAD -- .keel/qa-seed.json` の出力を控えてから、`GH_PAGER=cat PAGER=cat git --no-pager rm --cached -f --ignore-unmatch .keel/qa-seed.json` で外す（手元のファイルは消えない。既に外してある状態からやり直しても失敗しない）。控えた出力があったとき（コミットに入っていたとき）だけコミットする。出力が空だったとき（ステージしただけ）は、コミットするものが無いのでコミットしない。
        - 外した後に `GH_PAGER=cat PAGER=cat git --no-pager check-ignore -q .keel/qa-seed.json` が終了コード `0` 以外なら、`.keel/` が無視されておらず、作業ツリーがクリーンにならない。`.gitignore` は自分では足さず、その旨を添えて返却する。
        - 外しても、入れたコミットには中身が残り、`git show <入れたコミット>:.keel/qa-seed.json` で読める。`GH_PAGER=cat PAGER=cat git --no-pager log -s --format=%H --full-history --diff-merges=first-parent --diff-filter=d <40桁のQA_SHA>..HEAD -- .keel/qa-seed.json` で出た SHA を返却に書く（中身は写さない。履歴の扱いは人間が決める）。
     4. `tracked_link_or_submodule`（保護対象か、その中に、シンボリックリンクかサブモジュールが Git に入っている）のとき → `error.message` の文面で分ける:
        - 「凍結したコミット」が出ていれば、`QA_SHA` 自体に入っている。打ち消しも置き換えもせずに、`error.message` と `guard.protectedDiff` を添えて返却する。
        - 「以降に」だけなら、`guard.protectedDiff` のパスごとに、凍結の時の状態に戻す。`git revert` は使わない（同じコミットに入った修正まで消えるため）。`GH_PAGER=cat PAGER=cat git --no-pager rm -r -f -- <パス>` で外し、`GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only <40桁のQA_SHA> -- <パス>` に出力があれば、`GH_PAGER=cat PAGER=cat git --no-pager restore --source=<40桁のQA_SHA> --staged --worktree -- <パス>` で戻す。その後、`GH_PAGER=cat PAGER=cat git --no-pager diff --cached --quiet` が終了コード `1` なら、戻した変更をコミットする。
        - 新しく要るものでも、通常のファイルとして足さない（次の実行が保護対象の変更として止まる）。理由を添えて返却する。
     5. `project_not_at_git_root`（実行した場所が Git のリポジトリのルートではないか、作業ツリーが別の場所を向いている）のとき → 案件のルートで実行していなかったなら、案件のルートで実行し直す。それ以外は、案件の置き場所も Git の設定も変えずに、`error.message` を添えて返却する。
     6. `qa_sha_not_ancestor`（`QA_SHA` が `HEAD` の祖先ではない）のとき → `--qa-sha` の値が渡された `QA_SHA` と違っていたなら、正しい値で実行し直す。同じなら、履歴を直そうとせず、凍結し直しもせずに、`error.message` を添えて返却する。
     7. 実行後の違反（`error.code === "post_run_guard_failed"`。件数の不一致・タイトル規約など）のとき → 打ち消さず、`error.message`・`guard`・`tests` を添えて返却する。
     8. `error.message` に「綴りだけが違う名前」（`E2E/`・`.NPMRC` など、大文字と小文字の違いなどで保護対象と同じファイルを指す名前）と出たとき → `git revert` は使わない（大文字小文字を区別しないファイルシステムでは、保護対象のファイルまで消えることがある）。
        - 「凍結したコミット」にあるものは、`QA_SHA` 自体に入っている。直さずに、`error.message` と `guard.protectedDiff` を添えて返却する。
        - 「以降に」足されたものは、出てきた綴りのまま `GH_PAGER=cat PAGER=cat git --no-pager ls-files -- <パス>` を動かす。出力があれば、`GH_PAGER=cat PAGER=cat git --no-pager rm -r -f --sparse --cached -- <パス>` で Git からだけ外し（`--cached` を外さない。保護対象のファイルが手元から消える）、`GH_PAGER=cat PAGER=cat git --no-pager diff --cached --quiet` が終了コード `1` なら、外した変更をコミットする。ステージされただけの名前は、外すとコミットするものが残らない。外した後に、正しい綴りのファイルが未追跡として次の実行で止まったら、1 のとおりにする。
        - 出力が無ければ、Git に入っていない名前である。消さずに、`error.message` と `guard.protectedDiff` を添えて返却する。
     9. `protected_e2e_modified` か `protected_config_modified` で、未追跡・無視ファイルでもなく、2 の `git log` に該当するコミットも無いとき → 手元の中身か実行権限が、凍結の時と違っている（`git status` が空でも、索引や Git の設定のために出ていないことがある）。
        - `git restore` だけでは戻らないことがある。`guard.protectedDiff` のパスごとに（`package.json#<key>` の形の項目は除く）、`GH_PAGER=cat PAGER=cat git --no-pager rm -r -f --sparse -- <パス>` で外してから、`GH_PAGER=cat PAGER=cat git --no-pager restore --source=<40桁のQA_SHA> --staged --worktree -- <パス>` で戻す。
        - 戻しても同じパスで止まるときは、Git の属性（`filter`・`ident`・`working-tree-encoding`）か、改行の変換（`core.autocrlf`・`eol=crlf`）で、手元の中身がコミットと違う形になっている。属性も設定も変えずに、`error.message` と `guard.protectedDiff` を添えて返却する。
        - 残った項目が `package.json#<key>` の形だけなら、自分では戻さずに（`package.json` ごと戻すと、修正で足した変更まで消える）、`error.message` と `guard.protectedDiff` を添えて返却する。
     10. `error.message` に「.git という名前のもの」（`e2e/` などの中の `.git` か、読めないディレクトリ。Git は中身を答えず、`git status` にも出ない）と出たとき → 消さずに（Git に残っていないので、消すと戻せない）、`error.message` と `guard.protectedDiff` を添えて返却する。
     11. `error.message` に「リンク越しに読むファイルの数が上限」（tsconfig の `extends`・`references` をたどって読むファイルが多すぎて、守る設定を調べ切れていない）と出たとき → `guard.protectedDiff` は、リンク越しに読んだファイルの一覧で、変更されたとは限らない。どのコミットも打ち消さず、tsconfig もリンクも変えず、凍結し直しもせずに、`error.message` と `guard.protectedDiff` を添えて返却する。
   - `4`（`app_setup_error`）: スキーマ反映・Web ビルド・起動の破壊。試行を 1 回消費して次の試行で直す。
   - `3`・`5`・`130`（環境・ロック・中断）: 試行回数は消費せず最大 2 回まで再実行し、解消しなければ返却する。`5` は、同じ作業ディレクトリか、同じ DB・ポートを使うこの機械の別の QA が実行中なので、再実行に `--wait <秒>`（`0` から `86400` まで）を付けて空くのを待つ。ロックのファイルは消さない。
   - `2`（`usage_error`）: 引数の誤り。試行回数は消費せず正しい引数で実行し直す。
5. 上の定義の**同じ失敗**が、異なる修正を 2 回試しても残った場合は、3 回目を試さずに返却する。
6. 異議（DISPUTE）: テストの期待が仕様の正本・B2B 既定・Assumptions と矛盾すると判断した場合は、アプリもテストも書き換えず、下の形式で異議を返却する。「現状の実装がそうなっていない」は根拠にならない（棄却済み testId への再異議も不可）。
7. `git push`・PR 作成・コメント投稿・ラベル操作はしない。すべての `gh`・`git` に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。

## 返却形式
作業ブランチ: <fix/<scope>-qa-r<n>>
消費した試行回数: <n> / <試行上限>
コミット一覧（古い順）:
- <40桁SHA> <コミットメッセージ>（変更ファイル数: <n>）
（コミット 0 件なら「なし」）
QA の成果物（.keel/qa-seed.json）を含むコミット: <40桁SHA 一覧 | なし>
keel verify --json: <ok: true（時間切れ単独再確認があればそのファイルと結果も付記） | ok: false（失敗した check 名） | 未実行（理由）>
最後の検証実行（--qa-sha 付き）:
- runId: <runId | 未実行>
- exitCode: <0|1|3|4|5|6|130>（<category>）
- guard.ok: <true | false>（guard_violation のときは protectedDiff=<一覧> / executedEqualsListed=<bool> / allExpectedPassed=<bool> / skipped=<n> / titleWarnings=<一覧> も付記）
- error（exitCode が 0・1 以外のとき。0・1 なら「なし」）: code=<code> / phase=<phase> / message=<message> / logPath=<logPath | なし>
- tests: listed=<n> executed=<n> passed=<n> failed=<n> skipped=<n>
- 残った失敗（0 件なら「なし」）:
  - <testId> / <kind> / <fingerprint>: <すべてのエラー（2 件目以降を含む）の 1 行目、Locator / Expected / Received、自動失格なら検出内容、待っていた要素を表す行を含む数行>
異議（DISPUTE）:
- DISPUTE: <testId>
  矛盾する仕様・oracle の逐語引用: "<仕様の正本・B2B 既定・Assumptions からの逐語引用>"
  理由: <テストの期待と引用箇所がどう矛盾するかを仕様の言葉だけで 1〜3 文>
（異議が無ければ「なし」）
依存変更が必要なため停止:
- <testId>: 必要な依存=<パッケージ名と変更内容> / 理由=<既存の依存だけでは直せない理由を1〜2文>
（該当が無ければ「なし」）
QA シード・リセット（apps/api/src/__qa/**）に原因があるため停止:
- <testId>: 該当パス=<パス> / 理由=<apps/api/src/__qa/** 側に原因がある理由を1〜2文>
（該当が無ければ「なし」）
再発防止の提案（1 ミス = 1 ルール）:
- <testId>: 根本原因=<1行> / 既存検査で見つからなかった理由=<1行> → keel 還元先=<型 | Lint | ランタイム | UI 部品 | テスト>（<構造的に再発を防ぐ具体案を1行>）
（修正した BUG が無ければ「なし」）
```

---

## 2. 裁定 QA ワーカー起動プロンプト（L5 異議発生時）

オーケストレーターが守る前提:

- **ブラインド境界を破らない**: 修正ワーカーが返した実装の説明・コード差分・スタックトレース解説は一切削ぎ落とし、**異議が引用した仕様／oracle の原文と、仕様上の矛盾理由だけ**を転記する。
- 裁定は **1 つの `testId` につき 1 回だけ**行い、起動前に QA レーンの `git status --porcelain` が空であることを確かめる。

```text
あなたは独立した裁定 QA ワーカーである。実装の会話やアプリ内部の実装方針は一切知らない状態で、修正側から申し立てられたテスト期待値への異議（DISPUTE）を、仕様の正本・B2B 既定・Assumptions だけを根拠に裁定せよ。

最初に <スキルの場所>/SKILL.md §2（ブラインド規則）と §3 Step 2（執筆規約）を読み、情報境界を厳守すること。

## 入力
- スキルの場所: <keel-qa スキルのディレクトリの絶対パス（keel のチェックアウト内。案件リポジトリへ未追跡のままコピーしない）>
- リポジトリ: <owner>/<repo>
- 作業ディレクトリ（QA レーン）: <QA 用 worktree のパス（クリーン）>
- 現在の HEAD: <ブランチ名>（SHA: <40桁SHA>）
- 現在の QA_SHA: <40桁の旧QA_SHA>
- 認容時に作成する改訂ブランチ名: <qa/<scope>-suite-v<k+1>>
- 裁定対象の testId: <QA-featureId-CATnn>
- 裁定対象のテストタイトル: <[QA-...][...] ...>
- 該当テストの位置: <e2e/qa/<featureId>.qa.spec.ts>:<line>

## 申し立てられた異議（仕様上の論点のみ）
- 引用された仕様・oracle の原文: "<異議が引用した逐語テキスト>"
- 主張の要旨（仕様上の矛盾点）: <実装説明を除いた仕様上の主張>

## 仕様の正本
<SPEC.md のパス、または Linear Issue 本文をそのまま貼る>

## Assumptions（実装側が記録した仮決定）
<`- A1 [...] ...` や `- W3-A1 [...] ...` の一覧をそのまま貼る（ID の接頭辞を変えない）。無ければ「なし」>

## 裁定手順と 3 択の処置
1. `e2e/qa/<featureId>.qa.spec.ts` の該当テストと、仕様の正本・`featuremap.json`・B2B 既定（10 種）・Assumptions だけを突き合わせる（`<スキルの場所>/SKILL.md` §2 で許可された型ファイル以外の `apps/**` ソースコードは読まない）。
2. 次の 3 択のいずれか 1 つに裁定し、指定された処置だけを行う:

   A. **棄却**（テストの期待が仕様・B2B 既定・Assumptions に照らして正しい）
      - ブランチ・ファイル・`.keel/qa-notes.md` は一切変更しない。

   B. **認容**（テストの期待が仕様・B2B 既定・Assumptions と矛盾している）
      - 現在の HEAD から改訂ブランチを切る:
        `GH_PAGER=cat PAGER=cat git --no-pager switch -c <qa/<scope>-suite-v<k+1>>`
      - `e2e/qa/<featureId>.qa.spec.ts` の**該当テストだけ**を oracle に沿って修正する（無関係なテストや既存 `e2e/*.spec.ts`・`e2e/fixtures.ts` は触らない。`.ts` ファイル内のコメントは禁止）。
      - `pnpm lint && pnpm typecheck` を実行し、両方成功することを確認する。
      - `e2e/qa/<featureId>.qa.spec.ts` だけをステージしてコミットする:
        `GH_PAGER=cat PAGER=cat git --no-pager add e2e/qa/<featureId>.qa.spec.ts`
        `GH_PAGER=cat PAGER=cat git --no-pager commit -m "qa(<scope>): suite v<k+1> (<testId> 異議認容)"`
      - `GH_PAGER=cat PAGER=cat git --no-pager rev-parse HEAD` の 40 桁 SHA を新しい `QA_SHA` として控える。
      - `.keel/qa-notes.md` の前文（最初の `### ` より前）に、`DISPUTE 認容: <testId> — <理由>（新 QA_SHA: <40桁SHA>）` を 1 行追記する。

   C. **仕様の空白**（仕様の正本・B2B 既定・Assumptions のいずれからも一意に決まらない）
      - ブランチと追跡ファイルは一切変更しない。
      - `.keel/qa-notes.md` の `### <testId>` 節にある `- 判定案:` の行を `- 判定案: ASSUMPTION_MISSING` に改め、前文に `DISPUTE 裁定（仕様の空白）: <testId> — <理由>` を 1 行追記する。

3. `git push`・PR 作成・コメント投稿・`git rebase`・`git commit --amend` はしない。すべての `gh`・`git` に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。

## 返却形式
裁定対象: <testId>（<e2e/qa/<featureId>.qa.spec.ts>:<line>）
裁定結果: <棄却 | 認容 | 仕様の空白>
根拠とする oracle: <SPEC:"..." | B2B:<id> | A<n> / <接頭辞>-A<n> | 該当なし（仕様の空白）>
裁定理由: <仕様・B2B 既定・Assumptions に基づく理由を 2〜4 文で>
変更したブランチ: <なし | qa/<scope>-suite-v<k+1>>
新しい QA_SHA: <なし | 40桁SHA>
静的検証（認容時のみ）: <pnpm lint 成功・pnpm typecheck 成功 | 該当なし>
notes 更新内容: <変更なし | 前文追記 | 判定案を ASSUMPTION_MISSING に変更＋前文追記>
```

---

## 3. 再判定 QA ワーカー起動プロンプト（L7）

オーケストレーターが守る前提:

- 起動前に、既存の `.keel/qa-notes.md` を**リポジトリの外**（`mktemp -d` で作った一時ディレクトリなど）へ控え、QA レーンの `git status --porcelain` が空であることを確かめる。
- **ブラインド境界を破らない**: 修正ワーカーが何をどう直したかの実装説明やコード差分は渡さず、「どの `testId` の失敗が解消し、どの `testId`／失敗の種類（`kind`）／`fingerprint`／エラーメッセージ（または未実施の必須ケース `id`）が残ったか」という結果の事実だけを渡す。

```text
あなたは独立した再判定 QA ワーカーである。実装の会話やアプリ内部の実装は一切知らない状態で、既存の QA スイート（編集禁止）による検証実行の証跡と oracle だけから、(a) 新たに現れた失敗の判定、または (b) 権限マトリクス未実施ケースの仕分けと申告を行え。

最初に <スキルの場所>/SKILL.md §2（ブラインド規則）と §3 Step 4（判定・未実施の申告）、および <スキルの場所>/qa-templates.md §4（notes の形式）を読むこと。

## 入力
- スキルの場所: <keel-qa スキルのディレクトリの絶対パス（keel のチェックアウト内。案件リポジトリへ未追跡のままコピーしない）>
- リポジトリ: <owner>/<repo>
- 作業ディレクトリ（QA レーン）: <QA 用 worktree のパス（クリーン）>
- 対象 PR: #<対象PR番号> / QA スイート PR: <#<QAスイートPR番号> | 変更なし>（`QA_SHA`: <40桁のQA_SHA>）
- 判定対象の実行 runId: <runId>（証跡: `.keel/qa-runs/<runId>/`）
- 比較の基準にする実行 runId: <対象 PR の最新の QA コメントの run（この再判定の結果を投稿する前のもの）。修正ラウンドの途中の試行は基準にしない | (b) のときは「なし」>（証跡: `.keel/qa-runs/<その runId>/`）
- 再判定の目的: <(a) 修正後に残った別の失敗（または単独再実行でも落ちた ENV 失敗）の再判定 | (b) 全件合格後の未申告 coverage.untested の仕分けと未実施の申告>
- これまでの経緯（結果の事実のみ）: <初回と直前ラウンドで何が合格に変わり、何が残ったかを 2〜4 行で>
- 再判定の対象一覧:
  - 残存失敗（(a) のとき）: <report.json（および 2 件目以降のエラーがある場合は §4.6 の playwright-test.log）から写した testId / failure kind / fingerprint / 全エラーの失敗の中身を表す行の一覧 | なし>
  - 未申告の未実施（(b) のとき）: <coverage.untested[].id の一覧 | なし>

## 仕様の正本と Assumptions
<SPEC.md のパスまたは Linear Issue 本文、および Assumptions 一覧をそのまま貼る>

## すべてのエラーを読むコマンド（「同じ失敗」を比べるときに使う）
次のコマンドは、1 つのテストのすべてのエラーを、1 件目から順に出力する。`<testId>` は調べるテストの ID（`QA-clients.list-H01` の形。角括弧なし）に、`<runId>` は調べる実行の ID に、あなたが置き換える。出力の後に `jq: parse error` が出ても、出力された内容はそのまま使ってよい（ログの JSON の後ろに、別の出力が続いている場合に出る）。
jq -r --arg id '<testId>' '
  [ .. | objects | select(has("specs")) | .specs[]
    | select(.title | startswith("[" + $id + "]"))
    | .tests[].results[] | (.errors // [])[] | (.message // "")
    | gsub("\u001b\\[[0-9;]*m"; "") ]
  | to_entries[] | "--- エラー \(.key + 1)\n\(.value)"
' .keel/qa-runs/<runId>/playwright-test.log

## やること
1. 読んでよいのは `<スキルの場所>/SKILL.md` §2 が許すもの（仕様の正本・`featuremap.json`・B2B 既定・Assumptions・許可された `*.type.ts`・`e2e/**`）と、判定対象の実行と比較の基準にする実行の証跡（`report.json`・`tests.json`・`playwright-test.log`・trace・screenshot）だけである。アプリの実装コードは読まない。`playwright-test.log` 内の添付 `keel-api-observations`（base64 の JSON 配列）を復号すると API 呼び出しの時系列を確認できる。
2. 再判定の目的に応じて次を決める:
   - **(a) 残存失敗がある場合**: 各失敗を証跡と oracle に照らし、`BUG` / `ASSUMPTION_MISSING` / `ESCALATE` / `ENV`、または「テスト側の誤り」と判定する。「テスト側の誤り」と判断した場合はスイートを編集せず、どのテストをどう直すべきかを返却に書く（スイートの変更は凍結し直しが要るため別の QA ラウンドで行う）。時間切れ等で `ENV` と判定案を付けた場合は、オーケストレーターによる該当 spec の単独再実行での合格確認が必要である旨を返却に添える。
   - **(b) 未申告の `coverage.untested` がある場合**: 各 `id` について、「期待挙動が `SPEC`・`B2B` 既定・`Assumptions` で裏付けられる → **テストを足すべき**（スイートの次の版が必要）」か、「仕様が空白で人間の判断が必要 → **未実施の申告を書く**（`ASSUMPTION_MISSING` または `ESCALATE`）」かを 1 件ずつ決める。
3. `.keel/qa-notes.md` を今回の `<runId>` に合わせて書き直す:
   - 1 行目（QA スイート PR と `QA_SHA` の参照）は残し、前文の要約を今回の実行の事実に書き換える。
   - `### <testId>` の節は今回の `tests.failedIds` の全件について揃える。比較の基準にする実行と比べて、下の定義の**同じ失敗**のまま残っている既存の `ASSUMPTION_MISSING` / `ESCALATE` があればその節は維持し、「別の失敗」に変わったものは今回の証跡から判定し直し、合格に変わった節は削除する（「テスト側の誤り」と判断した `testId` には語彙外の判定案を書くと `triage_invalid` になるため節を省き、前文にその旨を記す）。
     - **同じ失敗の定義**: 2 つの実行の失敗を比べて、次の 3 つが**すべて同じ**ものを「同じ失敗」とし、1 つでも違えば「別の失敗」とする（「別の失敗」は試行を消費せず、L7 で判定し直す）。
       1. `testId`
       2. 失敗の種類（`tests.failures[].kind`）
       3. エラーメッセージのうち、**失敗の中身を表す行**。そのテストの**すべてのエラー**について比べる:
          - 1 件目のエラーは `tests.failures[].message` で読む。2 件目以降のエラーは、`.keel/qa-runs/<runId>/playwright-test.log`（Playwright の JSON レポート。入れ子の `suites[]` → `specs[]`［`title` が `[<testId>]` で始まる要素］→ `tests[].results[].errors[].message`）から読む（`tests.failures[].message` には 1 件目しか入っていない。取り出すコマンドは `loop-templates.md` §4.6 の 2 にある。ワーカーへ渡すプロンプトには、同じコマンドを「すべてのエラーを読むコマンド」として載せてある）。
          - 失敗の中身を表す行は、次の 4 種類である:
            - 各エラーの 1 行目
            - `Locator`・`Expected`・`Received` の各行（差分で表示される場合は、その差分の行）
            - 自動失格の、`[<種類>]` で始まる検出内容の行。**同じ内容の行が重なる数と、行の順序は比べない**
            - 待っていた要素を表す行（`waiting for getByTestId('...')` のように、`waiting for` の後ろにロケーターが続く行）
       - **3 を比べるときの決まり**:
         - **実行ごとに変わる値は除いて比べる**。実行ごとに変わる値とは、UUID などの生成された ID、日時、所要時間である。URL は、ID の部分を `{id}` に置き換えて比べる（`404 GET /api/clients/<UUID-1>` と `404 GET /api/clients/<UUID-2>` は同じ失敗）。
         - **比べない行**: `Call log` とそれ以降の行のうち、上の「待っていた要素を表す行」以外（`2 × waiting for element to be visible, enabled and stable` のように再試行の回数を表す行を含む）、コードの抜粋、スタックトレース。
         - ステータス・エラーコード・メソッド・ルート・画面の文言のどれかが違えば、「別の失敗」である。
         - **どちらかの実行で、`.keel/qa-runs/<runId>/playwright-test.log` が無い、またはそのテストが見つからない場合**は、「別の失敗」として扱う（L7 で判定し直すことになり、試行は消費しない）。
         - **どちらかの実行で、`Test timeout of ...ms exceeded.` のエラーがあり、どのエラーにも待っていた要素を表す行が無い場合**も、「別の失敗」として扱う（要素は有るが操作できないまま時間切れになると、止まった要素がログに出ないことがある）。
       - **`fingerprint` との関係**:
         - `fingerprint` は、上の 1・2 と、1 件目のエラーの 1 行目だけから作られる。「同じ失敗」かどうかを決めるものではなく、手がかりである。
         - `fingerprint` が同じでも、`Locator`・`Expected`・`Received`・検出内容の行・待っていた要素を表す行・2 件目以降のエラーが違えば「別の失敗」である（テスト全体の時間切れでは、待っていた要素が違っても、`fingerprint` は同じになる）。
         - `fingerprint` が違っても、違いが 1 行目に含まれる「実行ごとに変わる値」だけなら「同じ失敗」である。
   - `### 未実施: <id>` の節は今回の `coverage.untested` のうち仕様の空白と判定した分（既存の妥当な申告を含む）だけにし、解消済みの古い申告は削除する（テストを足すべきケースに偽の申告を書かない）。
4. `pnpm exec keel qa report --run <runId> --notes .keel/qa-notes.md --json` を実行し、`ok: true`（終了コード `0`）で描画できることと、「テスト側の誤り」「テストを足すべき」として節を省いた項目が無い場合は出力 JSON の `markdown` に `（未記入）` が残っていないこと（ただし `check_failed` の実行では、失敗によって到達できなかった必須ケースが未実施の表で `（未記入）` になることは投稿を止めないため、失敗の節に `- 判定案: （未記入）` が残っていないこと）を確かめる（`--post-pr` は付けない。投稿はオーケストレーターが行う）。

## 禁止事項
- `keel qa run` の実行（このラウンドは判定のみ）、`e2e/qa/**` を含む一切の追跡ファイルの変更、コミット、`git push`、PR 作成、コメント投稿、ラベル操作、アプリ側の修正方法の提案。

## 返却形式
判定対象の runId: <runId>
再判定の目的: <(a) 残存失敗の再判定 | (b) 未実施の仕分けと申告>
判定結果:
- <testId または必須ケース id>: <BUG | ASSUMPTION_MISSING | ESCALATE | ENV | テスト側の誤り | テストを足すべき>
  証跡から確かめた事実（時系列）: <1〜3 行>
  根拠とした oracle: <SPEC:"..." | B2B:<id> | A<n> / <接頭辞>-A<n> | 仕様の空白>
  テスト修正・追加の具体案（該当するときのみ）: <どの spec に何をどう書く・直すか>
keel qa report --json 描画確認: ok=<true|false> / exitCode=<0|2|3> / verdict=<verdict> / 未記入確認=<書き漏れの（未記入）なし | 省いた項目のみ（未記入） | 書き漏れの（未記入）あり>
```

---

## 4. L0・L2・L6・L7 の確認コマンド

ワーカーの返却テキストだけを信用せず、以下のコマンド出力で機械的に事実を確認する。

### 4.1 L0 — 対象 PR の確定と事前 `keel verify`

```bash
GH_PAGER=cat PAGER=cat gh pr view <対象PR番号> --repo <owner>/<repo> \
  --json number,state,baseRefName,headRefName,headRefOid,body

GH_PAGER=cat PAGER=cat git --no-pager status --porcelain
pnpm exec keel verify --json | jq '{ ok, failedChecks: [.checks[] | select(.ok == false) | .name] }'
```

### 4.2 L6・L7 — ワーカー返却直後のオーケストレーター事実確認

修正ワーカー（L5）や再判定 QA ワーカー（L7）が返却するたびに、push・投稿・次遷移の前に QA レーンで次を実行する。

```bash
# 1. 作業ツリーがクリーンで、想定のブランチ・HEAD にいること（L7 では起動前から HEAD が不変であること）
GH_PAGER=cat PAGER=cat git --no-pager status --porcelain
GH_PAGER=cat PAGER=cat git --no-pager branch --show-current
GH_PAGER=cat PAGER=cat git --no-pager rev-parse HEAD

# 2. QA_SHA 以降の差分に保護対象（e2e/**・設定ファイル）・apps/api/src/__qa/**（*.test.ts を除く）・pnpm-lock.yaml が含まれていないこと
GH_PAGER=cat PAGER=cat git --no-pager diff --name-only <QA_SHA>..HEAD

# 3. 最後の検証実行 report.json が現在のクリーンな HEAD と QA_SHA に対するもので、件数が返却と一致すること（usage_error・lock_unavailable では保存されないため省略）
jq '{
  runId,
  exitCode,
  category,
  git,
  error,
  guard: { ok: .guard.ok, qaSha: .guard.qaSha, protectedDiff: .guard.protectedDiff },
  counts: {
    listed: .tests.listed,
    executed: .tests.executed,
    passed: .tests.passed,
    failed: .tests.failed,
    skipped: .tests.skipped
  },
  failedFailures: [.tests.failures[] | { testId, kind, fingerprint, message }],
  coverage: (
    if .coverage.status == "evaluated" then {
      status: .coverage.status,
      total: .coverage.total,
      covered: (.coverage.covered | length),
      mismatched: (.coverage.mismatched | length),
      untestedIds: [.coverage.untested[].id],
      unreadable: .coverage.unreadable
    } else .coverage end
  )
}' .keel/qa-runs/<runId>/report.json

# 4. （L6 のみ）修正差分そのものを読み、テスト通過用の特別分岐やエラーの握りつぶしが無いことを確かめる
GH_PAGER=cat PAGER=cat git --no-pager diff <直前のラウンドのブランチ>..HEAD
```

確認基準: `git status --porcelain` が空、`diff --name-only <QA_SHA>..HEAD` に `e2e/`・`pnpm-workspace.yaml`・`.npmrc`（どの階層でも）・`.pnpmfile.*`・`patches/`・`keel.config.json`・`.keel-sha`・ルートの `tsconfig.json`・`tsconfig.base.json`・`jsconfig.json`・案件の中のファイルのうち、ルートの `tsconfig.json`・`jsconfig.json` か `e2e/` の tsconfig から `extends`・`references` でたどれるもの・`apps/api/src/__qa/`（`*.test.ts` を除く）・`pnpm-lock.yaml` が無いこと（`apps/api/src/__qa/` は `keel qa run` が検知しないためオーケストレーターがこの出力で確かめる。ルート `package.json` が含まれる場合は保護キー不変を確認）、`report.json` の `git.sha == HEAD`・`git.dirty == false`・`guard.ok == true`（`guard_violation` を除く）・`guard.qaSha == <QA_SHA>`（ただし最後の検証実行が `usage_error` または `lock_unavailable` で終わった場合は `report.json` が保存されないので 3 の確認を行わず、返却された `category` で L6 の 3 へ進む）。

### 4.3 L2 — QA スイート PR の確認（`e2e/qa/**` のみ・5 ファイル以内・正しい base）

L1 で公開すべきコミットが無かった場合（返却が `変更なし` で、開始コミットが公開済みであり、スイートを直すためではない L1 の 1 だった場合）は、新しいスイート PR を作らないためこの確認は行わない。

```bash
GH_PAGER=cat PAGER=cat gh pr view <QAスイートPR番号> --repo <owner>/<repo> \
  --json number,state,baseRefName,headRefName,headRefOid,files \
  | jq '{
      number,
      state,
      baseRefName,
      headRefName,
      headRefOid,
      fileCount: (.files | length),
      withinFiveFiles: ((.files | length) >= 1 and (.files | length) <= 5),
      allUnderE2eQa: ((.files | length) >= 1 and ([.files[].path | startswith("e2e/qa/")] | all)),
      paths: [.files[].path]
    }'
```

確認基準: `state == "OPEN"`、`baseRefName` が直前の土台ブランチ（初回は対象 PR の head ブランチ［`headRefName`］。取り込み PR やハーネス整合 PR を挟んだ場合はそのブランチ。改訂版は直前のブランチ［コミットが 0 件の修正ブランチや未作成の QA ブランチは飛ばし、その 1 つ下の公開済みブランチ］）、`withinFiveFiles == true`、`allUnderE2eQa == true`。

### 4.4 L2・L6・L7 — 対象 PR の最新 QA コメント先頭行の突き合わせ

コメント 1 行目の印から `run`・`tested`・`qa-sha`・`pr-head` を取り出し、検証実行したブランチの head と突き合わせる。印には次の 2 つの形式があり、下のコマンドはどちらも項目の名前で読む。

- 今の形式（`v=2`）: `<!-- keel-qa v=2 run=<runId> tested=<sha> qa-sha=<qaSha> pr=<対象PR番号> pr-head=<headRefOid> delta=... verdict=... attempts=... flaky=... first-fail=... evidence=... dropped=... -->`
- 以前の形式（`v=2` より前の CLI が書いたコメント）: `<!-- keel-qa run=<runId> tested=<sha> qa-sha=<qaSha> pr-head=<headRefOid> -->`

```bash
TESTED_BRANCH_HEAD="$(GH_PAGER=cat PAGER=cat gh pr view <検証実行したブランチのPR番号> --repo <owner>/<repo> --json headRefOid --jq .headRefOid)"
GH_PAGER=cat PAGER=cat gh pr view <対象PR番号> --repo <owner>/<repo> \
  --json number,headRefName,headRefOid,comments \
  | jq --arg expectedTested "$TESTED_BRANCH_HEAD" '
    def parseMark:
      ( ltrimstr("<!-- keel-qa ") | rtrimstr(" -->") | split(" ")
        | map(split("=") | { key: (.[0] // ""), value: (.[1:] | join("=")) }) ) as $items
      | ($items | map(.key)) as $names
      | ($items | from_entries) as $mark
      | if endswith(" -->")
          and ($items | all(.value | test("^\\S+$")))
          and ( $names == ["run", "tested", "qa-sha", "pr-head"]
                or ( $mark.v == "2"
                     and $names == ["v", "run", "tested", "qa-sha", "pr", "pr-head", "delta", "verdict",
                                    "attempts", "flaky", "first-fail", "evidence", "dropped"] ) )
        then { run: $mark.run, tested: $mark.tested, qaSha: $mark["qa-sha"], prHead: $mark["pr-head"] }
        else null
        end;
    {
      pr: .number,
      prHeadRefOid: .headRefOid,
      expectedTestedBranchHead: $expectedTested,
      latestQaComment: (
        [ .comments[]
          | (.body | split("\n")[0] | sub("\r$"; "")) as $first
          | select($first | contains("<!-- keel-qa "))
          | {
              url,
              createdAt,
              rawMarker: $first,
              parsed: ($first | parseMark)
            }
        ] | last
      )
    }'
```

確認基準:

- `latestQaComment` が `null` でないこと。
- `latestQaComment.parsed` が `null` でないこと。`null` は、最新の QA コメントの印が壊れているか（印の前に文字がある場合を含む）、知らない版であることを表す。突き合わせは不合格とし、前の QA コメントの印や、`rawMarker` の一部だけを読んだ値で代用しない。
- `parsed.run` == 検証実行の `<runId>`。
- `parsed.tested` == `expectedTestedBranchHead`（**その検証実行をしたブランチの head** = `report.git.sha`。初回 L2 では QA スイート PR の `headRefOid`、修正ラウンド後はその修正 PR の `headRefOid`、スイート改訂後は改訂スイート PR の `headRefOid`。L1 で公開すべきコミットが無く「変更なし」［開始コミットが公開済み］だった場合は `<検証実行したブランチのPR番号>` に取り込み PR・ハーネス整合 PR・初回なら対象 PR の番号を指定し、`parsed.tested` と `parsed.qaSha` の両方がその開始コミットと一致すること）。
- `parsed.qaSha` == 現在の `<QA_SHA>`（40 桁）。
- `parsed.prHead` == `prHeadRefOid`（対象 PR の `headRefOid`）。
- コメント数が多い PR で `gh pr view --json comments` が切り詰められる場合は、`GH_PAGER=cat PAGER=cat gh api --paginate repos/<owner>/<repo>/issues/<対象PR番号>/comments` を使って同じ `<!-- keel-qa ` 先頭行の末尾要素を取得し、印は上の `parseMark` で読む。

### 4.5 L2・L6・L7 — `keel qa report --json` による `verdict` の取得と投稿

```bash
# プレビューと verdict・未記入行の読み取り
pnpm exec keel qa report --run <runId> --notes .keel/qa-notes.md --json \
  | jq '{ ok, exitCode, runId, verdict, markdownPath, error,
          unfilled: ((.markdown // "") | split("\n") | map(select(contains("（未記入）")))) }'

# 対象 PR へのコメント投稿（PR head より先のコミット一覧が自動でコメントに明示される）
pnpm exec keel qa report --run <runId> --notes .keel/qa-notes.md --post-pr <対象PR番号> --repo <owner>/<repo> --json \
  | jq '{ ok, exitCode, runId, verdict, posted, mark, evidence, error }'

# 最上段の PR への投稿（上の mark が delta=other のときだけ。SKILL.md §4 L3）
pnpm exec keel qa report --run <runId> --notes .keel/qa-notes.md --post-pr <最上段のPR番号> --repo <owner>/<repo> --json \
  | jq --arg first "<対象PRへの投稿で返った evidence.sha256>" '{ ok, exitCode, posted, mark, evidence, error,
          headIsTested: ((.mark // "") | test(" tested=(?<sha>[0-9a-f]+) .*pr-head=\\k<sha> delta=none ")),
          sameEvidence: (.evidence.method == "reused" and .evidence.sha256 == $first) }'
```

確認基準（投稿へ進む前のプレビュー）: `ok == true`（`exitCode == 0`）であり、`unfilled` が空配列 `[]` であること（`check_failed` の実行では、失敗によって到達できなかった必須ケースが未実施の表で `（未記入）` になることは投稿を止めないため、`unfilled` に `- 判定案: （未記入）` の行が無いこと）。

確認基準（対象 PR への投稿）: `ok == true` であり、`evidence.status` が `published`（`--no-evidence` を付けたときは `omitted`）であること。`mark` は、投稿したコメントの 1 行目と同じ文字列である。`ok == false` のときは、`error.code` を見て `SKILL.md` §4 L2 の表に従う。

確認基準（最上段の PR への投稿）: `ok`・`headIsTested`・`sameEvidence` がすべて `true` であること。

### 4.6 L5・L6・L7 — 失敗の一覧と 2 件目以降のエラーの取得

QA コメントの Markdown は人が GitHub の画面で読むための形式（`@` の全角 `＠` 化や記号のエスケープ、引用化）であるため、ワーカーへのプロンプトや「同じ失敗」の比較には使わず、以下のコマンドで `report.json` と `playwright-test.log`（および `.keel/qa-notes.md`）から取り出す。

1. 失敗ごとの情報の一覧（比較の基準にする実行＝対象 PR の最新 QA コメントの `run` の `report.json` から取得）:

```bash
jq '[ .tests.failures[] as $f
      | { testId: $f.testId, kind: $f.kind, oracle: $f.oracle,
          expectation: ([ .tests.cases[] | select(.testId == $f.testId) | .expectation ] | first),
          reproduce: $f.reproduce, artifacts: $f.artifacts,
          fingerprint: $f.fingerprint, message: $f.message } ]' .keel/qa-runs/<runId>/report.json
```

2. 該当テストのすべてのエラー（2 件目以降のエラーを含む。`<testId>` は `QA-clients.list-H01` のように角括弧なしで指定。出力の後に `jq: parse error` が出ても、出力された内容はそのまま使ってよい［ログの JSON の後ろに、別の出力が続いている場合に出る］）:

```bash
jq -r --arg id '<testId>' '
  [ .. | objects | select(has("specs")) | .specs[]
    | select(.title | startswith("[" + $id + "]"))
    | .tests[].results[] | (.errors // [])[] | (.message // "")
    | gsub("\u001b\\[[0-9;]*m"; "") ]
  | to_entries[] | "--- エラー \(.key + 1)\n\(.value)"
' .keel/qa-runs/<runId>/playwright-test.log
```

---

## 5. 修正の PR 作成コマンドと本文テンプレート（L6）

- **base ブランチ**: **直前のラウンドのブランチ**（例: `fix/<scope>-qa-r1` なら `qa/<scope>-suite-v1`、`fix/<scope>-qa-r2` なら `fix/<scope>-qa-r1`、`suite-v2` の直後の `fix/<scope>-qa-r3` なら `qa/<scope>-suite-v2`。L1 で公開すべきコミットが無く「変更なし」［開始コミットが公開済み］だった直後は `chore/<scope>-sync-target`・`chore/<scope>-e2e-harness`・または対象 PR の head ブランチ。コミットが 0 件や未公開で飛ばしたブランチがある場合はその 1 つ下の公開済みブランチ、1 ラウンド内で 5 ファイルを超えて分割した 2 本目以降は 1 つ下の分割ブランチ）。
- **粒度**: 1 修正ラウンド = 1 ブランチ = 1 PR（**5 ファイル以内**、**1 PR = 1 変更意図**、`create-pr` 準拠）。
- **push の前の確認**: 下の `git push` の前に、`SKILL.md` §7 の「push の前の確認」を行う（通らなければ、`git push` 以降を流さない）。

```bash
GH_PAGER=cat PAGER=cat git --no-pager diff --stat <直前のラウンドのブランチ>..HEAD
GH_PAGER=cat PAGER=cat git --no-pager push -u origin <修正ブランチ名>
GH_PAGER=cat PAGER=cat gh pr create \
  --repo <owner>/<repo> \
  --base <直前のラウンドのブランチ> \
  --head <修正ブランチ名> \
  --title "fix(<scope>): <解消した不具合の1行要約>" \
  --body-file .keel/qa-fix-pr-body.md
```

`.keel/qa-fix-pr-body.md` のテンプレート（日本語＋折りたたみ英語の 6 項目。該当なしの項目も削らず `なし` / `None.` と記載し、「直した `testId`」「最後の検証実行 `runId`」「再発防止の提案」を必ず含める）:

```markdown
## 何を変更する PR か？
対象 PR #<対象PR番号> の独立 QA（スイート PR #<QAスイートPR番号>、`QA_SHA`: `<40桁QA_SHA>`）で検出された不具合 `<直したtestIdのカンマ区切り>` を修正し、対応する単体・結合テストを追加する。

## 変更前の挙動
- `<testId>`: <oracle（例: `B2B:error-order-401-403-400-404`）> に対し、<変更前の誤った挙動を1文で>。

## 変更後の挙動
- `<testId>`: <修正後の正しい挙動を1文で>。

## Follow up するべきこと
- **keel 再発防止提案（1 ミス = 1 ルール）**: `<testId>` — <keel 側の 型 / Lint / ランタイム / UI 部品 / テスト のどこで構造的に防げるかの提案1行>
- <残存する人間判断待ち項目（`@pending:<ID>` / `ASSUMPTION_MISSING` / `ESCALATE`）または再判定待ちの残存失敗があれば記載。無ければ上記のみ、提案も無ければ「なし」>

## テストで確かめたこと
- 解消した `testId`: `<直したtestIdのカンマ区切り>`
- `pnpm exec keel verify --json`: `ok: true`
- `pnpm exec keel qa run --json --qa-sha <40桁QA_SHA>`: `runId=<runId>`, `exitCode=<exitCode>`（listed <N> / executed <N> / passed <P> / failed <F> / skipped 0, `guard.ok=true`）

## メモ
- Stacked PR: base は `#<直前PR番号>`（`<直前のラウンドのブランチ>`）。`e2e/**`・保護対象設定・`apps/api/src/__qa/**`（`*.test.ts` を除く）の変更は 0 件。

<details>
<summary>English</summary>

## What does this PR change?
Fixes `<comma-separated testIds>` detected by independent QA (suite PR #<QAスイートPR番号>, `QA_SHA`: `<40桁QA_SHA>`) on target PR #<対象PR番号>, and adds corresponding unit/integration tests.

## Behavior before this change
- `<testId>`: Violated `<oracle>` — <1-sentence description of previous defective behavior>.

## Behavior after this change
- `<testId>`: <1-sentence description of fixed behavior>.

## Follow-ups
- **keel Ratchet Proposal (1 mistake = 1 rule)**: `<testId>` — <1-line proposal for Type / Lint / Runtime / UI component / Test prevention in keel>
- <Remaining human-decision items or re-triage items, or `None.`>

## Verification / Tests
- Resolved `testId`: `<comma-separated testIds>`
- `pnpm exec keel verify --json`: `ok: true`
- `pnpm exec keel qa run --json --qa-sha <40桁QA_SHA>`: `runId=<runId>`, `exitCode=<exitCode>` (listed <N> / executed <N> / passed <P> / failed <F> / skipped 0, `guard.ok=true`)

## Notes
- Stacked PR on `#<直前PR番号>` (`<直前のラウンドのブランチ>`). Zero changes to `e2e/**`, protected config files, or `apps/api/src/__qa/**` (excluding `*.test.ts`).

</details>
```

---

## 6. `.keel/qa-notes.md` の書き直し方の例（L6・L7）

notes は累積ログではなく、**ラウンドごとに今回の検証実行に合わせて書き直す**（過去のラウンドの正式な記録は、対象 PR に投稿済みの各 QA コメントである）。

1. **リポジトリ外への退避**: 書き直す前に、直前の `.keel/qa-notes.md` をリポジトリ外の一時ディレクトリへコピーして控える（リポジトリ内にバックアップを置くと未追跡ファイルになるため）。
2. **先頭行と前文の更新**: 1 行目（QA スイート PR と `QA_SHA` の参照）を残し、前文を今回のラウンドの事実（修正 PR・`runId`・件数・仕様の空白）に書き換える。
3. **見出しの整理**: 今回の `tests.failedIds` に無い `### <testId>` が残ると `triage_unknown_test`、今回の `coverage.untested` に無い `### 未実施: <id>` が残ると `triage_unknown_obligation`（いずれも終了コード `2`）で拒否される。**合格に変わった `### <testId>` と解消済みの `### 未実施: <id>` は丸ごと削除する**。オーケストレーターは残存失敗の `- 判定案:` を書き換えない。

### 書き直し例 1（修正後に既存の人間判断待ち 1 件だけが残った場合 — L6 Step 4）

```markdown
QA スイート PR: #<QAスイートPR番号>（`QA_SHA`: `<40桁QA_SHA>`）
修正ラウンド 1（修正 PR: #<修正PR1番号>、検証 `runId`: `<runId>`）: 全 14 件中 13 件合格・1 件失敗（解消: `QA-clients.list-R01` / 残存: `QA-clients.list-R03`）。

仕様の空白（Assumption 未記録）:
- 同一テナント内での取引先メールアドレス重複の可否が SPEC・Assumptions の双方に未記載のためテスト未作成。

### QA-clients.list-R03
- 判定案: ESCALATE
- 期待: A2 に従い請求書が紐づく取引先の削除は 409 STATE_CONFLICT で拒否される
- 実際: 200 が返り取引先が削除された（A2 自体が不可逆・業務制約に関わる仮決定のため人間の仕様確定も必要）
- 再現: tenant-a/admin で取引先と紐づく請求書を作成 → 取引先詳細モーダル → 削除 → 削除する
```

### 書き直し例 2（全テスト合格後、再判定ラウンドで仕様空白の未実施を申告する場合 — L7(b)）

```markdown
QA スイート PR: #<QAスイートPR番号>（`QA_SHA`: `<40桁QA_SHA>`）
修正ラウンド 2（修正 PR: #<修正PR2番号>、検証 `runId`: `<runId>`）: 全 18 件合格。権限マトリクス必須 27 件のうち 26 件が宣言どおり、1 件は仕様の空白のため未実施として申告する。

### 未実施: role_allow:DELETE /api/clients/{id}:accounting
- 判定案: ASSUMPTION_MISSING
- 理由: SPEC は経理担当の権限を「作成・編集・ステータス更新など日常業務」としか書いておらず、取引先削除の可否が決まっていない。
```

---

## 7. 最終報告の固定形式（人間向け）

ループ終了時（`passed` / `passed_with_pending` / `人間の判断待ち` / `行き詰まり`）にオーケストレーターが人間へ出力する固定形式。該当がない項目も省略せず `なし` と明記する。

```markdown
## keel QA Loop 最終報告

### 1. 対象と最終判定
- リポジトリ: `<owner>/<repo>`
- 対象 PR: #<対象PR番号>（head ブランチ: `<headRefName>` / `headRefOid`: `<40桁SHA>`）
- 対象 `featureId`: `<featureId 一覧>`
- 最終判定: `<passed | passed_with_pending | 人間の判断待ち | 行き詰まり>`
- 最終検証実行: `runId=<runId>` / `exitCode=<0|1|2|3|4|5|6|130>`（`<category>`） / `verdict=<verdict>` / listed=<N> executed=<N> passed=<P> failed=<F> skipped=<S>
- 権限マトリクス網羅: `<必須=<total> / 宣言どおり=<covered> / 不一致=<mismatched> / 未実施=<untested>（未実施の申告=<n>） / 読めない観測=<n> | unavailable（reason=<reason>）>`
- **取り込み単位（重要）**: 合格（または最終検証）したのは**スタック最上段**（`#<最上段PR番号>`、コミット `<40桁SHA>`）であり、対象 PR `#<対象PR番号>` 単体ではない（初回 L1 が「変更なし」で以後の PR も 0 本のまま合格した場合を除く）。対象 PR 単体をマージすると積まれた修正が入らない状態で出荷されるため、必ず `#<対象PR番号>` → `#<QAスイートPR等>` → … → `#<最上段PR>`（途中で挟んだ対象 PR の head 取り込み PR・保護対象の整合 PR を含む）を底から順にまとめて取り込むこと。
- **取り込み順の依存（未マージの `keel` 本体 PR）**: <QA の結果が、まだ `main` に入っていない `keel` 本体の変更（ハーネスの PR）に依存している場合は、案件リポジトリのスタックより先にその PR を取り込む必要がある旨と PR 一覧（`#<PR番号> <URL>`）を明記 | なし（すべて `main` 取り込み済み）>

### 2. PR・QA_SHA・QA コメント一覧（スタック順・時系列）
- 先に取り込む必要がある `keel` 本体の PR（ハーネス依存がある場合。無ければ `なし`）:
  1. `<owner>/keel` #<PR番号> `<URL>`（ブランチ: `<headRefName>` — <役割の1行要約。案件側スタックより先に `main` へ取り込む必要がある>）
- 取り込み対象スタック（底 → 最上段）:
  1. 対象 PR: #<対象PR番号> `<URL>`（ブランチ: `<headRefName>`, head: `<40桁SHA>`）
  2. QA スイート v1 PR: #<PR番号> `<URL>`（ブランチ: `qa/<scope>-suite-v1`, base: `<base>`, `QA_SHA`: `<40桁SHA>`, レビュー状態: `<mergable 等>`）
  3. <修正 PR `fix/<scope>-qa-r1`, `r2`...、必要時に挟んだ対象 PR の head 取り込み PR `chore/<scope>-sync-target`...、保護対象の整合 PR `chore/<scope>-e2e-harness`...、および改訂スイート PR `qa/<scope>-suite-v2`... をスタック順に全件列挙>
- 対象 PR #<対象PR番号> の QA コメント（古い順）:
  1. `<コメントURL>`（`run=<runId>`, `tested=<40桁SHA>`, `qa-sha=<40桁SHA>`, `verdict=<verdict>`）
  2. <再投稿分を時系列で列挙>

### 3. ラウンドごとの経過
| # | 種別 | ブランチ / PR | 実行・試行 | 結果（失敗内訳・網羅 / verdict） |
|---|---|---|---|---|
| 1 | QA v1（L1〜L2） | `qa/<scope>-suite-v1` (#<PR>) | `runId=<id>` | `<verdict>`（失敗 <F> 件: BUG <n>, 他 <n>） |
| 2 | 修正 r1（L5〜L6） | `fix/<scope>-qa-r1` (#<PR>) | 試行 <n>/3 → `runId=<id>` | 解消: `<testIds>` / 別の失敗が残存: `<testIds または なし>` |
| 3 | 再判定（L7） | （スイート変更なし） | 対象 `runId=<id>` | `<BUG 等に判定 / 未実施 <n> 件を申告 / テスト追加が必要>` |

### 4. 失敗・未実施ごとの結末
| `testId` / 未実施 `id` | 初回・再判定の判定案 | 最終結末 | 詳細（修正 PR / 異議裁定 / 申告理由） |
|---|---|---|---|
| `<QA-... または obligationId>` | `<BUG / ASSUMPTION_MISSING 等>` | `<修正完了 | 人間の判断待ち（未実施申告含む） | テスト改訂で解消 | 未解消（行き詰まり）>` | <PR #N で解消 / 別の失敗を再判定→PR #M で解消 / 未実施の申告 等> |

（失敗も未実施も 0 件なら表の代わりに「なし」）

### 5. 人間にしてほしいこと
- **承認待ちの Assumption（`@pending:<ID>`）**: <`<ID>`（`A<n>` / `<接頭辞>-A<n>`）: 内容と該当 `testId` 一覧 | なし>
- **仕様の空白（`ASSUMPTION_MISSING` / 未実施の申告 / 未テストの空白論点）**: <論点と該当 `testId` または必須ケース `id` | なし>
- **エスカレーション（`ESCALATE`）**: <判断が必要な仕様矛盾・業務制約と該当 `testId` または必須ケース `id` | なし>
- **依存の追加・更新の判断**: <修正に依存の追加・更新が必要と判明して停止した `testId`・必要な依存・理由（独立した `pnpm-lock.yaml` PR の要否） | なし>
- **行き詰まりの判断**: <上限到達箇所・`coverage.unreadable` 等の `keel` 側不具合・最後の `fingerprint`・証跡パス | なし>
- **履歴に残った QA の成果物（`.keel/qa-seed.json`）の判断**: <push を止めたブランチと、未 push のコミットの SHA（履歴を書き換えるか、そのまま出すか） / push 済みのコミットの SHA（秘密が含まれていないかの確認） | なし>
- **マージの判断**: <全 PR は未マージ・QA ループ側でのラベル変更なしで待機中。取り込む場合は、（未マージの `keel` 本体 PR があれば先にそちらを `main` へ取り込んだうえで）§2 のスタック順（`#<対象PR番号>` から `#<最上段PR番号>` まで全件）でのレビュー完了確認とボトムアップ取り込みを依頼>

### 6. 見つけた不具合の分析と再発防止の提案（1 ミス = 1 ルール）
- **アプリ不具合（`BUG`）ごとの分析と `keel` への還元**:
  - `<testId>`（修正 PR: `#<PR番号>`、原因: `<1行>`）
    - **なぜ既存の検査（`keel-review`・`keel verify`・単体テスト）では見つからなかったか**: <本番ビルド固有の挙動・画面操作直後の不要通信による未宣言 4xx など、既存検査の死角を具体的に>
    - **`keel` のどこで再発を防げるか**: `<型 | Lint | ランタイム | UI 部品 | テスト>` — <構造的に再発を防ぐ具体案を 1 行>
  - （`BUG` 0 件なら「なし」）
- **QA 側の手戻り・ハーネス・スキルからの還元提案**:
  - <QA スイート改訂・裁定認容・ハーネスの詰まり> → 還元先: `<型 | Lint | ランタイム（CLI） | UI 部品 | テスト（フィクスチャ / スキル）>` — <構造的に防ぐ具体案>
  - （該当が無ければ「なし」）
```
