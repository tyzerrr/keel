---
name: keel-qa
description: >-
  Use this skill when running independent blind QA against a single target Pull
  Request or branch in a keel-based B2B application repository. Designs and
  authors Playwright E2E suites from the specification, featuremap.json, B2B
  default oracles, and recorded Assumptions without reading application
  implementation, covers the app-wide permission matrix, freezes the suite as
  QA_SHA, verifies via `keel qa run`, triages failures and coverage waivers in
  `.keel/qa-notes.md`, and opens the QA suite PR and posts the report via
  `keel qa report`. For multi-round QA-and-fix convergence loops, use
  `keel-qa-loop` instead.
---

# keel Independent QA (`keel-qa`)

`keel` を使う案件リポジトリにおいて、実装コンテキストから隔離された独立 QA Agent が 1 つの対象（PR の head）を検証するための手順。

- **読者**: (1) **QA ワーカー** — 実装の会話を一切知らない状態で起動され、このスキルに従って 1 つの対象を QA する Agent（Claude・Gemini・Grok など）。(2) **オーケストレーター** — QA ワーカーを起動・管理する人間または Agent。
- **位置づけ**: `keel-review`（単体 PR のレビュー手順）に対応する**単体 QA の手順**である。QA と修正の往復を収束まで回すループは別スキル `keel-qa-loop` で扱う。
- **基本原則（「決定的な処理は CLI、判断だけ Agent」）**: 隔離 DB・アプリの起動、テスト実行、改ざん・タイトル規約ガード、権限マトリクスの網羅判定、結果の Markdown 描画、PR コメント投稿はすべて `keel` CLI が行う。Agent が担うのは**テスト設計・執筆**と**判定案・未実施の申告（notes）作成**だけであり、JSON を手書きしない。

| ファイル | 役割 |
|---|---|
| `SKILL.md` | ブラインド規則・Step 0〜8 の手順・禁止事項・初期状態の観測（`keel qa seed`）（このファイル） |
| `qa-templates.md` | 起動プロンプト・計画表・spec 雛形・判定案 notes・QA スイート PR 本文・返却形式 |

## 1. 入力（オーケストレーターが起動時に渡すもの）

オーケストレーターは `qa-templates.md` §1 のプロンプトに以下をすべて埋めて新しい QA ワーカーを起動する。

1. **作業ディレクトリ（QA レーン）**: 指定された QA 用ブランチが開始コミットでチェックアウト済みで、作業ツリーがクリーンなパス。前提として、案件リポジトリに既存の E2E の spec が 1 件以上あること、および `e2e/fixtures.ts` がいまの `@keel/e2e` に合っていること（操作者のロール判定をサーバーと一致させるため、`createKeelTest(base, expect, { roleSchema })` のように必須の `roleSchema` を渡していること）。満たしていなければ、QA ワーカーは `e2e/fixtures.ts` 等を直さず（変更許可範囲の外）、`ENV` として返却する。
2. **QA 対象**: リポジトリ（`<owner>/<repo>`）、対象 PR 番号（Stacked PR なら最上段の PR）、その `headRefOid`（40 桁）、対象 PR の head ブランチ名。
3. **開始コミット**: オーケストレーターが指定する作業開始時点の `HEAD`（40 桁）。初回は対象 PR の `headRefOid` と同じ値になり、スイートの改訂（`v2` 以降）や未公開の版への追加では指定された QA ブランチの head になる。
4. **差分の基準点**: `git diff <基準点>...HEAD --stat` に使うタグまたはブランチ（例: `stage1-baseline`、`origin/main`）。
5. **仕様の正本**: Linear Issue の本文（PoC では `SPEC.md`）。
6. **Assumptions**: 実装側が記録した仮決定（`A<n>` または `<接頭辞>-A<n>`）の一覧（無ければ `なし`）。
7. **対象の `featureId`**: 主に検証する `featureId`（複数可）。機能テスト（`H`・`V`・`B`・`S`・`C`・`G`）は指定された `featureId` だけを扱う（ただし権限マトリクスの網羅はアプリ全体が不変条件のため、`coverage.untested` に残る未実施は指定外の `featureId` の API も含めて扱う）。
8. **投稿の扱い**: `QA ワーカーが投稿まで行う`（既定）または `凍結と検証実行まで行って返却し、投稿はオーケストレーターが行う`。
9. **スキルの場所**: `keel-qa` スキルのディレクトリの絶対パス（`keel` のチェックアウト内。案件リポジトリへ未追跡のままコピーしない）。オーケストレーターが確定値で渡す。

## 2. ブラインド規則（情報境界）

実装を読んで期待値を現状のコードに合わせにいく（テストが実装の追認になる）ことを防ぐため、以下の境界を守る。

- **期待挙動（何が正しいか）の根拠にしてよいものは次の 3 つだけ**:
  1. **仕様の正本**: `SPEC:"<仕様の逐語引用>"`
  2. **B2B 既定（10 個の固定 oracle ID）**: `B2B:<id>`
     - `tax-floor`（消費税の端数切り捨て） / `pagination-20`（一覧 20 件ページネーション） / `soft-delete`（論理削除） / `utc-store-jst-display`（UTC 保存・JST 表示） / `optimistic-lock`（`version` 楽観ロック） / `toast-field-error`（トースト・項目別エラー） / `tenant-isolation`（テナント分離） / `error-order-401-403-400-404`（エラー優先順 `401→403→400→404`） / `strict-body-400`（不正・未知キーの `400`） / `idempotency`（`Idempotency-Key` による冪等性）
  3. **Assumptions**: `A<n>` または `<接頭辞>-A<n>`（仕様や B2B 既定と矛盾しない範囲の仮決定。ID と `@pending:<ID>` の文法は §3 Step 2）
- **参照してよいもの**:
  - 仕様の正本、`featuremap.json`（画面・ルート・許可ロール・`seedScenario`・`testId`・API と許可ロールの地図）、Assumptions
  - `GH_PAGER=cat PAGER=cat git --no-pager diff <基準点>...HEAD --stat`（**どこを試すかを知るためだけ**。`--stat` より詳しい差分は見ない）
  - 既存の `e2e/**`、`@keel/e2e` の型定義、`keel.config.json`、ルート `package.json` の `scripts`
  - `keel qa seed` の観測結果（`.keel/qa-seed.json`。シード投入直後の初期状態を知る目的に限り、観測値を oracle にしない。§5）
- **構造を知るためだけに読んでよいもの**:
  - `apps/api/src/adapter/presentation/routes/*.type.ts` と、**そこから import されている `*.type.ts`**（例: `apps/api/src/domain/**/*.type.ts` のリクエストボディのスキーマ）— リクエストの組み立て方（項目名・必須か任意か・クエリパラメータ）とレスポンス DTO の項目名を知る目的に限る。`*.type.ts` 以外の実装ファイルは読まない。
  - QA シードの型ファイル（`apps/api/src/__qa/*.type.ts`）
  - `keel` は `@keel/no-functions-in-type-files` により `*.type.ts` への関数記述を Lint で禁じているため、ここに実装ロジックは存在しない。
  - **型ファイルの制約値を oracle にしない**: 型ファイルに書かれた最大長や数値範囲などの制約値は「現在の実装がそうなっている」だけであり、正しい挙動の根拠（oracle）にしてはならない。oracle は `SPEC`・`B2B` 既定・`Assumptions` だけであり、`SPEC`・`Assumptions` に無い制約は「仕様の空白」として報告する。
- **参照してはいけないもの**: 上記以外の `apps/**` のソースコード、実装の会話履歴、PR 本文の実装説明、レビューコメント。
- **現在の制約**: この読み取り制限は現時点では文章（スキル）でしか守れない（隔離環境やツール権限による機械強制は今後の課題である）。

## 3. 手順（Step 0〜8）

### Step 0 — 事前確認

1 つでも満たせなければ、ファイルを一切書かずに即座に返却する。

1. `docker info` が成功すること（失敗時は `ENV` として返却）。
2. `GH_PAGER=cat PAGER=cat git --no-pager status --porcelain` が空で、`GH_PAGER=cat PAGER=cat git --no-pager rev-parse HEAD` がオーケストレーターが渡した開始コミット（初回は対象 PR の `headRefOid`、改訂では指定された QA ブランチの head）と一致すること、および `e2e/fixtures.ts` が `createKeelTest(base, expect, { roleSchema })`（`roleSchema` 必須）の形になっていること（不一致・未対応時は `e2e/fixtures.ts` を直さず `ENV` として返却）。さらに `GH_PAGER=cat PAGER=cat git --no-pager ls-files -- .keel/qa-seed.json` の出力が空であること（出力があれば、開始コミットに `keel qa seed` の成果物が入っている。`keel qa seed` を使わなくても Step 6 が必ず `forbidden_qa_artifact_tracked` で止まるため、テストを書く前に、出力を添えて `ENV` として返却する。外す変更は変更許可範囲の外なので、自分では直さない）。最後に `GH_PAGER=cat PAGER=cat git --no-pager check-ignore -q .keel/qa-runs/x` が終了コード `0` であること（`x` は実在しなくてよい。`0` 以外なら、案件の `.gitignore` に `.keel/` が無い。下の 3 の基準実行が作る `.keel/qa-runs/` が未追跡で残り、`git status --porcelain` が空にならないので、次に始めるときのこの確認で止まる。QA の成果物がコミットに入りやすくもなる。`.gitignore` に `.keel/` が要ることを添えて `ENV` として返却し、自分では足さない）。
3. 既存スイートの基準実行 `pnpm qa:json`（= `keel qa run --json`）を 1 回行い、終了コードと `coverage` を読む。
   - 終了コード `3` で `error.phase === "LIST"` の場合（既存の spec が 1 件も無く `No tests found` になる場合を含む）: 再試行せず、`ENV` として `error.message` を添えて何も書かずに返却する。
   - 終了コード `3`（`error.phase` が `LIST` 以外）・`4`・`5`: 環境またはアプリ起動の問題。最大 2 回まで再試行し、解消しなければ何も書かずに返却する。
   - `coverage.status === "unavailable"`: 網羅を判定できない状態では合格を投稿できないため、何も書かずに `coverage.reason`（`tests_not_run` / `featuremap_unavailable`）と `coverage.message` を返却に書いて止まる。
   - `coverage.status === "evaluated"`: `coverage.untested`（「まだ誰も試していない権限マトリクスの必須ケース」の一覧）を作業リストとして控え、`coverage.mismatched` も確認する。終了コード `0` ならそのまま Step 1 へ進み、終了コード `1` なら「対象コミット時点で既存の回帰テスト失敗がある」事実として `runId` と `tests.failedIds` を記録して Step 1 へ進む（最終報告と notes 前文に含める）。終了コード `6` のときは `tests.titleWarnings[].file`（`titleWarnings` が空の違反では `tests.cases` の `file` と `guard`）を見て分ける。`e2e/qa/**` の外に違反がある場合は、QA ワーカーには直せず以後の実行もすべて `6` になるため、何も書かずに違反の一覧（`file`・`line`・`reason`、または `guard` と `error.message`）を返却して止まる。違反が `e2e/qa/**` の中だけなら、Step 2 で直す対象として `runId`・`error`・`guard`・`tests.titleWarnings` を記録して Step 1 へ進む（最終報告と notes 前文に含める）。
4. 開始コミットが**公開済み**か**未公開**かを、Step 5 の「公開済み」の定義とコマンドで確かめ、結果を控える（Step 5 と Step 7 で使う）。結果の表の 4 行目の失敗（通信・認証など）が、最大 2 回までやり直しても直らない場合は、`ENV` として返却する（ファイルを一切書かない）。

### Step 1 — 計画

ファイルは作らない。作業メモとして `ID | 期待挙動 | oracle | 操作者（tenant / role）` の表を作る（例は `qa-templates.md` §2）。シード投入直後の件数や設定の初期値が計画に要るときは、先に `keel qa seed` で観測してよい（任意。§5）。**1 つの `featureId` につき 1 回の執筆は 15 ケースまで**とする（`coverage.untested` の必須ケースや仕様項目が多く 15 ケースを超える場合は、まず 15 ケースまでを Step 2 で書いて Step 3 の実行を挟み、残りは次の回に分けて同じファイルへ追記する。上限を理由に `coverage.untested` を未実施のまま残さない）。

1. **`R`（権限）・`T`（テナント越え）と権限マトリクスの網羅**:
   - Step 0 の `coverage.untested` をそのまま作業リストにする。スイート全体でアプリ全体の権限マトリクスを網羅することが投稿の不変条件であるため、**対象の `featureId` 以外の API の未実施も作業リストに入れ、その API が属する `featureId`（`untested[].featureIds`、空なら `apiFeature`）のテストとして書く**。あわせて対象 `featureId` の画面ルート × 各ロール（`R`）も計画に含める。
   - API 観測は `qa.apiRequest` とページ（ブラウザ）の応答から自動で記録され、操作者（`tenant` / `role`）は実際に送った資格情報（ヘッダー／クッキー）から決まる。`qa.loginAs` の前にページから出た応答に加え、アプリのロール一覧（サーバーに渡している `roleSchema`）に無いロールで送ったリクエストの応答も、サーバーが未認証として扱うのと同じ判定になるため未認証（`actor: null`）として記録される（未定義のロールを送るテスト自体は書いてよい）。
   - 各観測は、Feature Map の全 API（公開 API を含む）のうちメソッドが一致するものからルート照合（静的セグメント優先）でちょうど 1 つの API に割り当てられ、メソッドとルートの両方が一致する必須ケースにだけ数えられる。各必須ケースは、下の「候補の観測」が 0 件なら `untested`、候補はあるが条件を満たす応答が無ければ `mismatched`、1 件でも満たせば `covered` になる:

     | `kind` | 試したと認められる候補の観測 | `covered` の条件 |
     |---|---|---|
     | `unauthenticated` | 未認証（`qa.apiRequest(..., { session: null })`、または `qa.loginAs` 前のページ応答）の観測 | 候補のどれかが `401` |
     | `role_allow` | 該当 `role` のセッションによる観測 | 候補のどれかが `2xx` |
     | `role_deny` | 該当 `role` のセッションによる観測 | 候補のどれかが `403` |
     | `cross_tenant` | **同じテスト（1 つの `test(...)`）の中で**、**先に**持ち主のテナントが同じ具体パス（クエリと末尾 `/` を除いて比較）に `2xx`（`DELETE` 以外）を得ており、**その後で**別のテナントが同じ具体パスにアクセスした観測（間にその具体パスへの `2xx` の `DELETE` があると候補にならない） | 候補のどれかが `404` |

   - `cross_tenant` はテストのカテゴリ文字（`T`）では判定されない。存在しない ID や削除後のリソースへの `404` は候補にならないため、必ず同一テスト内で「先に持ち主テナントが同じ具体パスに `DELETE` 以外の `2xx` を得て、その後に別テナントがアクセスして `404` を得る」順序を満たす。
2. **`H`（正常系）・`G`（仕様ギャップ）**: 仕様の各箇条書きに `H` を 1 件以上。対象範囲内なのに `featuremap.json` に無い仕様上の機能は `G`。
3. **`V`（入力検証）・`B`（境界値）**:
   - `V`: 必須欠落・空・空白のみ・仕様や Assumptions に根拠のある最大長 +1・不正な形式（メールなど）。
   - `B`: 対象に関係する B2B 既定の境界のみ（一覧の `0・1・20・21・40・41` 件、税の切り捨て、`qa.setNow` を使った画面上の JST 日付境界表示など。ただし `qa.setNow` はブラウザの時計しか固定せずサーバー時刻には効かないため、期限切れ判定などサーバー側の「今日」に依存する業務ルールはテストを書かず、現ハーネスでは検証できないものとして notes の前文に書く）。
4. **`S`（状態遷移）・`C`（競合・発散）**:
   - `S`: 対象に状態がある場合のみ、正しい遷移と不正な遷移。
   - `C`: 二重送信、入力途中のリロード、作成後のブラウザバック、`version` の競合（楽観ロック）、および `B2B:idempotency`（認証つき更新系リクエスト `POST`・`PUT`・`PATCH`・`DELETE` の冪等性）。
   - `B2B:idempotency` で期待してよい挙動は次の 4 つだけとする（`B2B:error-order-401-403-400-404` が優先し、未認証は `401`、権限なしは `403` が先に返るため、(1)〜(3) は許可されたロールで確かめる）: (1) `Idempotency-Key` が無い更新系リクエストは `400` でデータは変わらない、(2) 同じキー・同じ内容（メソッド、パスとクエリ、本文のバイト列）の再送は同じステータス・同じ本文が返り副作用は 1 回だけである、(3) 同じキーを、同じメソッド・同じパスへ、クエリか本文を変えて送ると `400` で副作用は増えない、(4) 別のテナントが同じキー・同じ内容を送っても他テナントの応答は返らずそのテナント自身のリクエストとして処理される。(1) と (3) の `400` の `error.code` は `INVALID_ARGUMENT` である。対象外（処理中の同時再送、失敗した後のキーの再利用、キーの期限切れ、同じキーを別のメソッドや別のパスへ使い回したときの挙動）は、E2E で決定的に作れないか、基盤の仕様で決まること（変更予定を含む）なので、テストを書かず、仕様の空白としても数えない。基盤はキーをテナント・メソッド・パスの組ごとに区別するので、同じキーを別のメソッドや別のパス（別の ID のリソースを含む）へ送っても `400` にはならない。(3) の `400` を、この場合に期待しない。
5. **oracle の決め方**:
   - 仕様に書いてある → `SPEC:"<仕様の逐語引用>"`
   - B2B 既定 → `B2B:<id>`（§2 の 10 種のみ。未知の ID は実行後ガードが `unknown_b2b_oracle` で落とす）
   - 仕様が空白で Assumption がある → 渡された Assumption の ID（`A<n>` または `<接頭辞>-A<n>`。仕様や B2B 既定と矛盾する仮決定は採用せず、本来の `SPEC` / `B2B` を oracle にする）。**金額・権限・テナント・不可逆な削除**に関わる仮決定は、タイトルの期待挙動（`[<oracle>]` の外）の**末尾**に `@pending:<ID>` を付ける（書き方と注意点は Step 2）。
   - 仕様が空白で Assumption も無い → テストは書かず、「仕様の空白（Assumption 未記録）」として最終報告と notes の前文に列挙する（権限マトリクスの必須ケースであれば Step 4 の「未実施の申告」も書く）。

### Step 2 — 執筆

`e2e/qa/<featureId>.qa.spec.ts` に書く（1 `featureId` = 1 ファイル。雛形は `qa-templates.md` §3）。複数 `featureId` がある場合は **1 ファイルずつ**書き、Lint・型チェック・Step 3 の実行で確かめてから次のファイルへ進む。

- **import**: `test`・`expect`・`parseQaScenario`・`parseQaSession`・`parseQaApiPath` は `../fixtures` から import する（`@playwright/test` の直接 import は Lint が禁止）。
- **タイトル**: `[QA-<featureId>-<CAT><nn>][<oracle>] 期待挙動`。1 テスト 1 ID でスイート全体の重複を禁止する（ID の重複は `duplicate_test_id` でガード違反になり、同じファイルの中でタイトル全体が同じ場合は `LIST` で失敗し、終了コード `3` になる）。`<CAT>` は `H|V|B|R|T|S|C|G`、`<nn>` はカテゴリごとの 2 桁連番（`01`〜）。`[<oracle>]` の内側に `]` を入れない（`malformed_title` または `invalid_oracle` でガード違反になる）。`@pending:<ID>` は `[<oracle>]` の外（期待挙動の側）に書く。内側に書くと承認待ちに数えられず、`invalid_pending` でガード違反になる（`[A4 @pending:A4]` は `invalid_oracle`、`[B2B:soft-delete @pending:A4]` は `unknown_b2b_oracle` も同時に出る）。`SPEC:"..."` の引用の中の扱いは下の注意点を参照。
  - **Assumption ID（`<ID>`）の文法**: `<oracle>` と `@pending:<ID>` に使う仮決定の ID は、`A<n>` または接頭辞つきの `<接頭辞>-A<n>`（正規表現 `(?:[A-Z][A-Z0-9]*-)?A\d+`、接頭辞は大文字英字で始まる大文字英数字。例: `A4`、`W3-A12`、`P2A1-A1`）。接頭辞つきは複数のフェーズやワーカーの仮決定を 1 つの一覧にまとめたときに ID の衝突を防ぐためのものであり、QA ワーカーは**渡された Assumptions の ID をそのまま使う**（自分で接頭辞を付けたり外したりしない）。集計・レポートでの並び順は「接頭辞なしが先（番号順）、次に接頭辞の文字列順、同じ接頭辞の中は番号順」になる。
  - **承認待ちの印 `@pending:<ID>` の書き方と不正表記での停止**: 正しい書き方は次の 3 つだけである。**印は期待挙動の文の末尾に置く**（例: `帳票を A4 で印刷できる @pending:A4`。印より後ろに `A4` のような語があると、用紙サイズでも印の付け忘れとみなされて止まるため）。
    - 1 件: `@pending:A4`（接頭辞つきは `@pending:W3-A12`）
    - 丸括弧で囲む: `（@pending:A4）`（半角の `(@pending:A4)` も可）
    - 複数: `@pending:A4 @pending:A5` のように、ID ごとに印を付けて空白で区切る
  - **印の読まれ方**: `@pending:` から次の空白・`]`・文の終わりまでを 1 かたまりとして読む。かたまりは「半角の `<ID>` 1 つ」か、その直後に閉じ丸括弧が 1 つ付いた形でなければならない。さらに、正しい印より後ろに、印の付いていない `<ID>` の形の語（大文字小文字を問わない。日本語や記号に直接くっついたものを含む）があると止まる。これに合わない印は無視されずにタイトル警告 `invalid_pending` になり、`title_contract_violated`（`guard_violation`、終了コード `6`）で実行が止まる。テストのタイトルの期待挙動・親の `test.describe` のタイトル・Playwright のタグ（`{ tag: ... }`）を、それぞれ別々に同じ規則で検査する。
    | 止まる形 | 例 | 直し方 |
    |---|---|---|
    | 1 つの印に複数の ID や範囲を書く | `@pending:A4,A5`、`@pending:A4、A5`、`@pending:A4/A5`、`@pending:A4;A5`、`@pending:A4→A5`、`@pending:A4〜A6` | ID ごとに印を付ける（範囲は `@pending:A4 @pending:A5 @pending:A6`） |
    | 印より後ろに、印の無い ID がある | `@pending:A4 A5`、`@pending:A4 , A5`、`@pending:A4 と A5`、`@pending:A4 and A5`、`@pending:A4 1/A5` | ID ごとに印を付ける（`@pending:A4 @pending:A5`） |
    | 印より後ろに、仮決定ではないが ID と同じ形の語がある | `@pending:A4 A4 サイズの用紙`、`@pending:A4 帳票を A5 判で印刷する` | 印を文末へ移す（`A4 サイズの用紙 @pending:A4`） |
    | 印の直後に空白なしで句読点・日本語・英数字・`_`・`-` が続く | `@pending:A4。`、`@pending:A4のため`、`（@pending:A4）のため`、`@pending:A4x`、`@pending:P2-A1-A2` | 印を文末へ移し、後ろに何も付けない |
    | 印どうしを空白なしでつなぐ | `@pending:A4@pending:A5`、`（@pending:A4、@pending:A5）` | 空白で区切る（`（@pending:A4 @pending:A5）` は可） |
    | 丸括弧以外で囲む、または丸括弧を重ねる | `「@pending:A4」`、`（（@pending:A4））` | `（@pending:A4）` にする |
    | `<ID>` に小文字が含まれる、または `pending` に大文字が含まれる | `@pending:a4`、`@pending:p2-A1`、`@Pending:A4` | `pending` は小文字、`<ID>` は渡されたとおりの大文字で書く |
    | `:` の後ろや `@` の後ろに空白がある、`@`・`:`・`<ID>` のどれかが無い | `@pending: A4`、`@ pending:A4`、`pending:A4`、`@pending`、`@pending:` | `@pending:A4` の形に詰めて書く |
    | 全角の `＠`・`：`・英数字や、不可視の書式文字（`U+200B`・`U+00AD` など）が混ざる | `＠pending:A4`、`@pending：A4`、`@pending:A4５` | 貼り付けずに半角で打ち直す |
  - **書き損じ・誤認を防ぐ注意点**:
    - 期待挙動の文や `test.describe` のタイトルに、「語の先頭の `pending`（大文字小文字を問わない）の**直後**に（空白をはさんでも）`:` が続く」か「`pending` の**直前**に（空白をはさんでも）`@` がある」文字列（正しい印を除く。例: `Pending: 3 件と表示する`、`{ pending: true } を返す`、`foo@pending.example.com`）を書くと、印の書き損じとして `invalid_pending` で止まるため、言い換える（例: 「保留中が 3 件と表示する」）。`pending` の直後に `:` が無く直前に `@` も無い形（`pending 状態の請求書` や、`:` が前にあるだけの `status: pending`）は止まらない。
    - `SPEC:"..."` の引用の中は、`@pending:` の直後に `<ID>` があるとき（例: `[SPEC:"削除できる @pending:A4"]`。全角の `＠` でも同じ）だけ `invalid_pending` で止まり、承認待ちには数えられない。印を引用の外（期待挙動の末尾）へ移す。仕様の原文にその文字列がある場合は、引用を書き換えず、それを含まない範囲を逐語で引用し直す。直後が `<ID>` でないもの（`SPEC:"状態は pending: 承認待ち"`、`SPEC:"@pending: の説明"`、`SPEC:"@pending:a4"`）は無視され、止まらない。
    - `test.describe` のタイトルや明示的なタグ（`{ tag: '@pending:A4' }`）の正しい印も、そのテストの承認待ちとして数えられる。`test.describe` に付けると中の全テストが承認待ちになるため、できるだけ各テストの期待挙動の末尾に書く。
    - **止まらずに ID が落ちる書き方**が残っている。`@pending:<ID>` を付けたときは、Step 3 の `keel qa run --json`（または `report.json`）の `tests.cases[].pending`（`tests.json` では `cases[].pending`）で、意図した ID がすべて数えられていることを必ず確かめる。
      | 止まらない形 | 例 | 数えられる ID |
      |---|---|---|
      | 印の無い ID が、最初の印より前にある | `A5 と @pending:A4` | `A4` だけ |
      | 印と、印の無い ID が別の場所に分かれている | `test.describe` のタイトルが `一覧 @pending:A4`、テストの期待挙動が `A5 の本文` | `A4` だけ |
      | 半角ハイフンの範囲 | `@pending:A4-A6` | `A4-A6`（接頭辞 `A4`・番号 `A6` の 1 件） |
      | 2 件目を ID の形で書いていない | `@pending:A4 と 5`、`@pending:A4 と A5x` | `A4` だけ |
      | `test.describe` の明示的なタグに空白がある（空白より後ろを Playwright が渡さない） | `{ tag: '@pending:A4 A5' }`、`{ tag: '@smoke pending:A4' }` | 前者は `A4` だけ、後者はなし |
      | `pending` のつづり違い、または `pending` の直前に英数字が付く | `@pendig:A4`、`xpending:A4` | なし |
    - Lint（`@keel/static-qa-test-title`）は、`e2e/qa/**` の `test` と `test.describe` の文字列リテラルのタイトルにある書き損じを静的に報告する（`test` のタイトル自体は文字列リテラル以外も Lint が拒否する）。`test.describe` 等で変数やテンプレートリテラルを使って組み立てたタイトル、`{ tag: ... }`、および Lint を通さず実行したタイトルの書き損じは、実行時のガードが `invalid_pending`（終了コード `6`）で止める。
- **独立性と事前確認**:
  - 各テストは `qa.resetAndSeed(...)` から始め、他テストの結果に依存しない。
  - `R`・`T` は、**先に許可される側で同じ具体パスの成功（`2xx`）を確かめてから**拒否側を試す（未実装ルートや ID 誤りの偽エラーを防ぎ、`cross_tenant` の「他テナントの証拠」を満たすため）。
  - 攻撃対象のデータはシードの固定データに依存せず、テスト内で `qa.apiRequest` を使って作成する。
- **期待する `4xx` の宣言と自動失格**:
  - 期待する `4xx` は操作前に `qa.expectResponse({ method, route, status, code, count })` で宣言する。`method`（`GET|POST|PATCH|PUT|DELETE`）、`route`（`/api` または `/api/...` の OpenAPI テンプレート。実 ID・クエリ・末尾 `/` は不可）、`status`（`400|401|403|404|409`）、`code`（`INVALID_ARGUMENT|FAILED_PRECONDITION|UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND|ALREADY_EXISTS|STATE_CONFLICT|ABORTED`）、`count`（`{ exactly: <正整数> }` または `{ atLeast: 1 }`）はすべて**静的なリテラル**で直接書く。
  - `status` と `code` の選び方: QA ワーカーは、拒否される場面に応じて次の表の `status` と `code` の組を宣言する。定義済みの保護ルート（正規パス）では、基盤が認証（`401`）→ ロール認可（`403`）→ リクエスト入口のスキーマ・`Idempotency-Key` 検証（`400`）をハンドラより先に実行するため、これらはハンドラ内の判定より先に返る（`B2B:error-order-401-403-400-404`）。QA ワーカーは、1 つのテストで試す拒否の理由を 1 つだけにし、ほかの条件（直前に取得した最新の `version` など）は有効な値にそろえる。入口の優先順（`B2B:error-order-401-403-400-404`）を除く複数の拒否理由が重なる入力は、ハンドラの検査順で結果が変わるため QA ワーカーはその組を宣言しない。
    | 拒否される場面 | `status` | `code` |
    |---|---|---|
    | 未認証（資格情報なし・不正、または未定義ロール）で保護ルートを呼ぶ | `401` | `UNAUTHENTICATED` |
    | 認証済みだが対象ルートの許可ロールに含まれない | `403` | `PERMISSION_DENIED` |
    | リクエストの値（パス・クエリ・本文の形式や範囲、未知キー、`U+0000`）の違反、または `Idempotency-Key` の欠落・同一キーでの内容不一致 | `400` | `INVALID_ARGUMENT` |
    | パスの ID（形式は有効）が指す対象が存在しない・論理削除済み・別テナントのものである | `404` | `NOT_FOUND` |
    | 対象は自テナントに未削除で存在するが、`version` が一致しない（楽観ロック競合）またはロック競合が起きた | `409` | `ABORTED` |
    | 一意制約違反（重複登録・重複値への更新） | `409` | `ALREADY_EXISTS` |
    | 保存済みの業務データ（対象の状態・許されない遷移・件数上限・ほかのデータから参照されている資源の削除など・前提となる設定）により更新系の操作が許されない（パスの ID がある場合は対象が自テナントに未削除で存在するとき） | `409` | `STATE_CONFLICT` |
    | 読み取り件数の上限超過など、基盤の実行条件違反（業務データの拒否には使わない） | `400` | `FAILED_PRECONDITION` |
  - 本文の参照 ID が無効な場合の扱い: 作成時、または自テナントの未削除の対象を更新するときに、本文の参照 ID（形式は有効）が存在しない行・別テナントの行・論理削除済みの行を指す場合の応答は、基盤では決まらずアプリのハンドラしだいで変わる。ハンドラが参照先を調べずに書き込むと、外部キー検査により存在しない行と別テナントの行は `400 INVALID_ARGUMENT`、論理削除済みの行は `2xx` になり、ハンドラが先に `findById` で参照先を引くとどれも `404 NOT_FOUND` になりうる。ただし、別テナントの行を指す参照 ID に対してアプリが `2xx` を返すことは、どちらの書き方でも `B2B:tenant-isolation` 違反である。QA ワーカーは当て推量で `400` や `404` を宣言せず、`SPEC` で組が決まるときは `SPEC:"..."`、仕様が空白で渡された `Assumptions` に仮決定があるときは Step 1 の 5 に従いその ID（テナント・権限・金額・不可逆な削除に関わる仮決定はタイトルに `@pending:<ID>` を付与）を oracle にしてテストを書く。どちらからも組が決まらないときは、QA ワーカーはテストを書かず「仕様の空白（Assumption 未記録）」として notes の前文と最終報告に列挙する。
  - `count` の選び方: `{ exactly: <n> }` は、リクエストの回数をテスト自身が決めている場合（`qa.apiRequest` で自分が送る回数）にだけ使う。ページの操作で起きるリクエスト（画面の再取得を含む `GET` など）は、**その `4xx` が自分のテストの oracle から導ける場合に限り**、アプリの実装しだいで回数が変わるため `{ atLeast: 1 }` を使う（実例: 画面遷移で起きる `GET` の `404` を `{ exactly: 1 }` で宣言していたテストがレビューで指摘された）。oracle から導けないページ由来の `4xx`（画面の不要な再取得などアプリの不具合が疑われるもの）には宣言を足さず、失敗のまま残して Step 4 で判定案を書く。宣言は、そのリクエストが起きる操作より前に書く。
  - `console.error`、`pageerror`、`5xx`、未宣言の `4xx`、未使用の `expectResponse`、宣言回数を超える `4xx`、過度なリトライ、他テナントのカナリア／ID 漏洩や不正エラーボディ、ハーネス規約違反（`rule_violation`）は自動失格（`disqualified_*`）になる。
- **セッション・時刻・UI 操作**:
  - ログインは `qa.loginAs(session)`、別テナント・別ロールの同時操作は `qa.newSession(session)`、未認証の API 呼び出しは `qa.apiRequest(method, path, { session: null })` を使う（`ResultAsync` を返すため結果を取り出して検証する）。
  - `qa.apiRequest` は、更新系（`POST`・`PUT`・`PATCH`・`DELETE`）のリクエストに `Idempotency-Key` を自動で付ける（毎回別のキー）。キーを付けずに送るには `idempotencyKey: null` を渡し、同じキーで再送するには `const key = qa.newIdempotencyKey();` で作ったキーを 2 回の `qa.apiRequest` の `idempotencyKey` に渡す。形式が不正なキーはブランド型のため spec から送れないので、そのテストは書かない（`keel` 本体の単体テストが担当する）。
  - `qa.setNow('<タイムゾーン付きISO8601>')` が固定するのはブラウザの時計だけで、サーバーの時刻（`createdAt` / `updatedAt` など）には効かない。画面の日付表示（UTC で保存された値が JST で表示されるか）の検証にのみ使い、サーバー側の「今日」に依存する業務ルールは固定できないためテストを書かず notes の前文に書く。
  - 既知の限界（HTTP キャッシュ）: QA のブラウザコンテキストでは、キャッシュ応答による操作者判定の狂いを防ぐため HTTP キャッシュが無効になる。そのため、API の応答がブラウザにキャッシュされることで起きる不具合（テナントを切り替えて戻ると前の応答が見える、など）は、QA の実行では現れない。ブラウザバックやリロードのテスト（`C`）は、これまでどおり書ける。
  - 画面操作は `featuremap.json` の `testId`（および `@keel/ui` が付与する `<testId>.error`、`<tableId>.row` / `.summary` / `.prev-page` / `.next-page`、`<modalId>.close-btn`、`keel.toast.<success|error|info>`）を `page.getByTestId()` で使う。CSS セレクタでの要素探索やホスト・ポートのハードコードはしない。
- **検索・絞り込みを使う検証**: 仕様（および Assumptions）に照合方法（部分一致・前方一致・対象の項目など）が書かれていないときは、それに頼る期待を書かない。未規定の照合方法に依存すると実装しだいで結果が変わるため、結果に出ることを確かめたい行は期待する値の**全文**で検索し、照合方法そのものは仕様の空白として報告する（実例: 名称を変更した取引先を、変更前後に共通する一部の文字列で検索して確かめていたテストがレビューで指摘された）。
- **禁止（Lint と実行後ガードが落とす）**: `skip`・`only`・`fixme`・`fail`・`waitForTimeout`（および実時間／盲目的待機・`networkidle`）・`page.pause`・`{ force: true }`・`expect.soft`・`toBeTruthy` / `toBeFalsy`・`try-catch`・`page.route` / `context.route`・`browser.newContext`・条件分岐とその中の `expect`・`as` キャスト・`!`・コード内コメント。
- **禁止（Lint では落ちないが、書かない）**: spec の中の `type` / `interface` の宣言。
- **静的検証**: 執筆後に `pnpm lint` と `pnpm typecheck` を通す。

### Step 3 — 実行

`pnpm qa:json` を実行し、標準出力の JSON（`keel.qa.run/v1`）の `exitCode`・`category`・`guard`・`tests`（`failures`・`failedIds`・`titleWarnings`・`cases[].pending`）・`coverage`・`error` を読む（`@pending:<ID>` を付けたテストがあるときは、`tests.cases[].pending` に意図した ID がすべて入っていることも確かめる。個別再現では `pnpm exec keel qa run --json --spec <file[:line]>` や `--grep <pattern>` を使ってよいが、Step 5 へ進む前に全体実行を通す）。**1 つの `featureId` につき実行は最大 6 回**とし、超えたらその時点の状態を返却する。

| `exitCode` | `category` | 対処 |
|---|---|---|
| `0` | `ok` | 次の `featureId` または Step 5 へ進む（全体実行後は `coverage.untested` と `coverage.mismatched` も確認し、未実施の申告や所見が要れば Step 4 で記録する） |
| `1` | `check_failed` | Step 4（判定）へ進む |
| `2` | `usage_error` | オプションや設定の誤りを直して再実行する。`error.code` が `database_port_mismatch` のときは、`DATABASE_URL` と `docker compose` のポートが食い違っているか、DB のサービスが 5432 番を公開していない。DB には何も書かれていない。QA 側では直さず、`error.message` を添えて返却する（`docker compose` のコマンド自体の失敗は、ここではなく `3` の `docker_unavailable` になる） |
| `3` | `infra_error` | `error.phase === "LIST"` のときは `error.message` と `error.logPath` を読む。列挙した原因（同じファイルの中でタイトル全体が同じ、`--grep` / `--spec` に一致するテストが無い、spec の読み込み時の例外、`test.only` の消し忘れ）に当たる `LIST` の失敗は QA 側の誤りなので、直して再実行する（`ENV` にしない。環境要因の再試行の回数にも数えない）。列挙した原因に当てはまらない `LIST` の失敗は、環境要因として扱う（最大 2 回まで再試行し、直らなければ `ENV` で返却する）。`error.phase !== "LIST"` のときも環境要因として最大 2 回まで再試行し、直らなければ `ENV` で返却する |
| `4` | `app_setup_error` | スキーマ反映やビルド・起動の失敗。QA 側では直せないため `error.logPath` を添えて返却する |
| `5` | `lock_unavailable` | 同じ作業ディレクトリか、同じ DB・ポートを使うこの機械の別の QA が実行中（`error.message` に相手の PID が出る。機械全体のロックのときは、ロックのパスも出る）。`--wait <秒>`（`0` から `86400` まで）を付けて空くのを待つか、完了を待って再試行する。ロックのファイルは自分で消さない |
| `6` | `guard_violation` | `error`・`guard`・`tests.titleWarnings` で原因を切り分ける。(1) `error.phase === "PREFLIGHT"`（`error.code`: `qa_sha_not_ancestor` / `protected_e2e_modified` / `protected_config_modified`）は改ざん・保護対象変更であり `guard.protectedDiff` を確認する。手元の中身と実行権限を凍結したコミットと直接比べるので、`git status` が空でも止まることがある。改行の変換（`core.autocrlf`・`eol=crlf`）で CRLF になったファイルは、`.ts`・JSON・YAML など、CR の有無で意味が変わらない形式でなければ止まる。属性も設定も変えずに、`ENV` として返却する（人間が `.gitattributes` で `eol=lf` にする）。`error.message` に「綴りだけが違う名前」と出たら、`E2E/`・`.NPMRC` のように、大文字と小文字などの違いだけで保護対象と同じファイルを指しうる名前がある。自分が `e2e/qa/**` のつもりで入れたものだけを、`error.message` の文面で分けて直す。「凍結したコミット」にあるものは、認証情報などの秘密が無いことを確かめてから、正しい綴りに直して凍結し直す。「以降に」足されたものは、凍結し直さずに、凍結の時の状態に戻す（Git に入っていれば、出てきた綴りのまま `GH_PAGER=cat PAGER=cat git --no-pager rm -r -f --sparse --cached -- <パス>` で Git からだけ外し、変更があればコミットする。`git revert` は使わず、`--cached` も省かない。大文字と小文字を区別しないファイルシステムでは、保護対象のファイルまで手元から消えることがある。`QA_SHA` は変わらない。新しく要るものでも、正しい綴りで足し直さずに、理由を添えて返却する）。Git に入っていないものと、外した後もまだ止まるものは、消さずに返却する。自分が入れたものでなければ直さず、`error.message` と `guard.protectedDiff` を添えて `ENV` として返却する。「.git という名前のもの」と出たら、`e2e/` などの中に `.git` か、読めないディレクトリがある（`git status` には出ない）。消さずに（Git に残っていないので、消すと戻せない）、`error.message` と `guard.protectedDiff` を添えて `ENV` として返却する。「リンク越しに読むファイルの数が上限」と出たら、tsconfig の `extends`・`references` をたどって読むファイルが多すぎて、守る設定を調べ切れていない（`guard.protectedDiff` は、リンク越しに読んだファイルの一覧で、変更されたとは限らない）。tsconfig もリンクも変えず、凍結し直さずに、`error.message` と `guard.protectedDiff` を添えて `ENV` として返却する。`forbidden_qa_artifact_tracked` は `.keel/qa-seed.json` が Git に入っている違反であり、§5 の表で直す。`tracked_link_or_submodule` は、保護対象（`e2e/`・`package.json`・保護対象の設定・`.keel/`）か、その中に、シンボリックリンクかサブモジュールが Git に入っている違反であり、改ざんとは限らない。自分が `e2e/qa/**` に入れたものだけを、`error.message` の文面で分けて直す。「凍結したコミット」にあるものは、通常のファイルに置き換えて凍結し直す。「以降に」Git に入ったものは、凍結し直さずに、凍結の時の状態に戻す（`GH_PAGER=cat PAGER=cat git --no-pager rm -r -f -- <パス>` で外し、`QA_SHA` にもあったパスなら `GH_PAGER=cat PAGER=cat git --no-pager restore --source=<QA_SHA> --staged --worktree -- <パス>` で戻して、変更があればコミットする。`QA_SHA` は変わらない。新しく要るものでも、通常のファイルとして足さずに、理由を添えて返却する）。自分が入れたものでなければ、変更許可範囲の外なので直さず、`error.message` と `guard.protectedDiff` を添えて `ENV` として返却する。`project_not_at_git_root` は、実行した場所が Git のリポジトリのルートではないか、Git の設定（`core.worktree` など）で作業ツリーが別の場所を向いているという違反である。`--qa-sha` は外さない。案件のルートで実行していなかったなら、案件のルートで実行し直す。それ以外は直さず、`error.message` を添えて `ENV` として返却する（案件の置き場所と Git の設定は人間が決める）。(2) `error.code === "post_run_guard_failed"`（`GUARD` フェーズ）はテスト実行後の違反で、同じ JSON の `tests`・`coverage` も読める。`tests.titleWarnings` が非空ならタイトル規約違反（`malformed_title` / `unknown_b2b_oracle` / `invalid_oracle` / `invalid_pending` / `duplicate_test_id`）、空なら `guard`（`executedEqualsListed` / `skipped` / `allExpectedPassed`）と `error.message` を見て QA 側の違反を直し再実行する |
| `130` | `interrupted` | 中断。再実行する |

### Step 4 — 判定

失敗と網羅結果を切り分け、`.keel/qa-notes.md`（git 管理外、`qa-templates.md` §4 の形式）に記録する。

1. **QA 側のテスト誤りの修正**: `testId` やクエリパラメータの誤り、`expectResponse` の宣言漏れ（**その `4xx` が自分のテストの oracle から導ける場合だけ**。導けない場合は宣言を足さず、失敗のまま残して 3 の判定案を書く。ページが自動で送ったリクエストの `4xx` は、画面の不要な再取得などアプリの不具合を先に疑う）、oracle に根拠のない期待、テスト間依存など QA 側の誤りであれば直して Step 3 を再実行する。直すたびに理由を 1 行で記録する（最終報告の「QA 側の修正履歴」）。
2. **assert を弱めない**: 観測した挙動に期待値を合わせない。期待値を変えてよいのは、その期待が自分の oracle と矛盾していたときだけである（根拠を引用する）。たまに通るテストを通るまで再実行して合格にすることもしない。
3. **失敗の判定案の記入**: 残った全失敗（`tests.failedIds`）に対し、`### <testId>` と `- 判定案: <BUG|ASSUMPTION_MISSING|ESCALATE|ENV>` を書く。失敗していない `testId`（`triage_unknown_test`）や重複見出し（`triage_duplicate`）は `keel qa report` が終了コード `2` で拒否するため書かない。
4. **未実施の申告と `mismatched` の扱い**:
   - 仕様が空白で、意図してテストを書かない権限マトリクスの必須ケースは、`### 未実施: <必須ケースの id>`（`id` は `coverage.untested[].id` をそのまま写す）と `- 判定案: ASSUMPTION_MISSING` または `ESCALATE` を書く（他の判定案は `triage_invalid`、`coverage.untested` に無い `id` の古い申告は `triage_unknown_obligation` で終了コード `2` になる）。
   - 申告は「仕様に書かれていないので人間に決めてもらう」ためのものであり、テストを書くのが面倒なケースを飛ばす手段ではない。Feature Map の宣言（実装側が決めた許可ロール）が `SPEC`・`B2B` 既定・`Assumptions` に裏付けられているケースは、必ずテストを書く。
   - `coverage.mismatched`（試したが宣言どおりの応答が無い）は投稿を止めないが、対応するテストが合格しているのに不一致なら、仕様と宣言の食い違いとして notes の前文に書く。

### Step 5 — 凍結（`QA_SHA` の確定）

追加・修正したテストがある場合（`GH_PAGER=cat PAGER=cat git --no-pager status --porcelain -- e2e/qa` の出力が空でない場合）は、`e2e/qa/**` をコミットして凍結する。

```bash
GH_PAGER=cat PAGER=cat git --no-pager add e2e/qa
GH_PAGER=cat PAGER=cat git --no-pager commit -m "qa(<scope>): suite v<k>"
GH_PAGER=cat PAGER=cat git --no-pager rev-parse HEAD
```

- コミットに含めるのは `e2e/qa/**` だけである（既存の `e2e/*.spec.ts`・`e2e/fixtures.ts` に変更がないことを確認する）。
- このコミットの **40 桁の SHA** が `QA_SHA` になる。凍結後は `e2e/**` を変更しない（修正が必要なら `amend` せず、`v<k+1>` の新コミット＝新しい `QA_SHA` にする）。
- **追加・修正するテストが 1 つも無い場合**:
  - **条件**: Step 1〜4 を終えた時点で、`GH_PAGER=cat PAGER=cat git --no-pager status --porcelain -- e2e/qa` の出力が空である。
  - **使ってよい場面**: 計画表（Step 1）のすべてのケースに対応するテストが開始コミットの時点で既にスイートにあり、`coverage.untested` にもテストを書くべきケース（期待が `SPEC`・`B2B` 既定・`Assumptions` で決まるケース）が残っていない場合だけである。書くべきテストを省く手段にしない。QA のテストがまだ 1 件も無い場合は当てはまらない（テストを書く）。
  - **すること**:
    1. コミットしない（空のコミットも作らない）。
    2. **開始コミットを `QA_SHA` とする**。
    3. Step 6 の検証実行を、`--qa-sha <開始コミット>` で行う。
    4. Step 0 の 4 で控えた結果（開始コミットが**公開済み**か**未公開**か）と「投稿の扱い」に合わせて、次のとおりに進む（ここではコマンドをもう一度実行しない）:
       - **公開済み**の場合（公開すべきコミットが無い）: Step 7 の 1（QA スイート PR の作成）を飛ばす。`.keel/qa-notes.md` の 1 行目に書く QA スイート PR 番号は `変更なし` と書く。Step 7 の 2・3 は「投稿の扱い」の指定に従う。
       - **未公開**で、**QA ワーカーが投稿まで行う**指定の場合（公開すべきコミットがある）: Step 7 の 1 を飛ばさず、QA ブランチを push して Step 7 の 1 のとおりに QA スイート PR を作る。`.keel/qa-notes.md` の 1 行目に書く QA スイート PR 番号は `#<PR番号>` と書く。
       - **未公開**で、**投稿はオーケストレーターが行う**指定の場合（公開すべきコミットがある）: Step 7 の 1（QA スイート PR の作成）を飛ばす。`.keel/qa-notes.md` の 1 行目に書く QA スイート PR 番号は `未作成` と書く。
    5. Step 8 の返却では、`QA_SHA` に開始コミットを書き、QA スイート PR の欄には下の表のとおり（公開済みなら `変更なし`、未公開で QA ワーカー投稿指定なら `#<PR番号> <URL>`、未公開でオーケストレーター投稿指定なら `未作成`）に書く。
- **「公開済み」と「公開すべきコミット」の定義**:
  - **公開済み**: 開始コミットを含む Open な PR が、対象リポジトリに 1 つ以上あること。次のコマンドで確かめる:
    ```bash
    GH_PAGER=cat PAGER=cat gh api "repos/<owner>/<repo>/commits/<開始コミット>/pulls" \
      --jq '[.[] | select(.state == "open") | .number] | length'
    ```
    | 結果 | 判定 |
    |---|---|
    | 終了コード `0` で、出力が `1` 以上の数 | **公開済み** |
    | 終了コード `0` で、出力が `0` | **未公開**（GitHub にコミットはあるが、Open な PR に入っていない） |
    | 終了コード `0` 以外で、出力に `No commit found for SHA` を含む（HTTP `422`） | **未公開**（GitHub に、そのコミットが無い） |
    | 上のどれでもない失敗（通信・認証など） | 環境要因。最大 2 回までやり直す。直らなければ、`keel-qa` では Step 0 の `ENV` 停止として返却し、`keel-qa-loop` では行き詰まりとして停止する |
  - **公開すべきコミット**: 「Step 5 でコミットした」または「開始コミットが未公開である」のどちらかに当てはまるとき、公開すべきコミットがある、という。どちらにも当てはまらない（コミットしておらず、開始コミットが公開済み）ときは、公開すべきコミットが無い。
  - QA スイート PR を作るかどうか、`.keel/qa-notes.md` の 1 行目と Step 8 返却の「QA スイート PR」欄に書く値、および `QA_SHA` は次の表で一意に決まる（Step 0 で停止した場合の `QA_SHA` と `QA スイート PR` は、これまでどおり `未作成`。Step 7 で push を止めた場合の `QA スイート PR` も `未作成`）:
    | Step 5 でコミットしたか | 開始コミット | 投稿の扱い | QA スイート PR（Step 7 の 1） | notes の 1 行目と、返却の「QA スイート PR」 | `QA_SHA` |
    |---|---|---|---|---|---|
    | した | どちらでも | QA ワーカーが投稿まで行う | 作る | `#<PR番号>`（返却は `#<PR番号> <URL>`） | 新しいコミット |
    | した | どちらでも | 投稿はオーケストレーターが行う | 作らない | `未作成` | 新しいコミット |
    | していない | 公開済み | どちらでも | 作らない | `変更なし` | 開始コミット |
    | していない | 未公開 | QA ワーカーが投稿まで行う | 作る（QA ブランチを push して Step 7 の 1 のとおりに作る） | `#<PR番号>`（返却は `#<PR番号> <URL>`） | 開始コミット |
    | していない | 未公開 | 投稿はオーケストレーターが行う | 作らない | `未作成` | 開始コミット |

### Step 6 — 検証実行

クリーンな作業ツリーで正式実行を行う（`--qa-sha` は `--spec`・`--grep` と併用できない）。

```bash
pnpm exec keel qa run --json --qa-sha <QA_SHA>
```

- Step 3 の最後の実行（追加・修正するテストが無く Step 3 を行わなかった場合は Step 0 の基準実行）から失敗の集合（`tests.failedIds`）が変わった場合は、不安定なテストがあるため Step 4 に戻る。
- `coverage` を確認する。合格（終了コード `0`）なのに申告の無い `coverage.untested` が残っていれば、投稿は `coverage_incomplete` で止まるため、テストを足して Step 5 から凍結し直す（新しい `QA_SHA`）か、仕様の空白なら未実施の申告を書く。失敗がある実行（`check_failed`）では、失敗の報告を止めないためこの前提条件は検査されない。
- `coverage.unreadable`（API 観測の添付があるのに読めなかったテスト）が 1 件でもあると、合格（終了コード `0`）の投稿は `coverage_incomplete` で止まる。これはテストの書き方では直せないため、同じコミットで 1 回だけ実行し直す（Step 3 で検出したときも同じ）。それでも残れば、該当の `testId`（`null` なら `caseKey`）と理由（`invalid_base64` / `invalid_json` / `schema_mismatch`）を返却に書いて止まる（ハーネスの不具合として `keel` 側へ上げる）。

### Step 7 — 報告と投稿

「投稿の扱い」と Step 5 の結果（公開すべきコミットの有無）に応じて、飛ばす手順は次のとおりとする。
- **先に、履歴に `.keel/qa-seed.json` が残っていないかを確かめる（どの指定でも行う）**: §5 の「履歴に残った成果物」のコマンドを流し、2 つの `git log` が出力した SHA を返却に書く。
  - **まだ push していないコミットに入っている場合**: **push しない**。下の 1（QA スイート PR の作成）と、3 の `--post-pr` 付きの実行を飛ばし、2（QA スイートの PR 番号は `未作成` と書く）と 3 のプレビューまで行って、Step 8 で返却して止まる。履歴を書き換えるか、そのまま出すかは人間が決める（決まった後の再開は §5 のとおり）。
  - **push 済みのコミットだけに入っている場合**、またはどちらの出力も空の場合: 下の指定のとおりに進む。
- **投稿をオーケストレーターが行う指定の場合**: 下の 1（QA スイート PR の作成）と、3 の `--post-pr` 付きの実行だけを飛ばす。2 で `.keel/qa-notes.md` を仕上げ（QA スイートの PR 番号は、公開すべきコミットが無い場合は `変更なし`、公開すべきコミットがある場合は `未作成` と書く）、3 のプレビュー（`pnpm exec keel qa report --notes .keel/qa-notes.md --json`）が下の 3 の確認条件（終了コード `0` と `markdown` の `（未記入）` 確認）を満たすことを確かめ、その `verdict` を Step 8 の「判定」に書いて Step 8 へ進む。
- **QA ワーカーが投稿まで行う指定で、公開すべきコミットが無い場合（Step 5 でコミットしておらず、開始コミットが公開済みの場合）**: 下の 1（QA スイート PR の作成）だけを飛ばす。2 で QA スイートの PR 番号を `変更なし` と書き、3 はプレビューの確認と `--post-pr` 付きの投稿の両方を行って Step 8 へ進む（公開すべきコミットがある場合は、Step 5 でコミットしていなくても 1 を飛ばさず QA ブランチを push して PR を作り、1〜3 をすべて行う）。

1. **QA スイート PR の作成**: 上の履歴の確認を通った後に QA ブランチを push し、**対象 PR の head ブランチを `--base`** にして PR を作る（1 PR は 5 ファイル以内。タイトルは `test(e2e): <featureId> の独立 QA スイート v<k>`、本文は `qa-templates.md` §5）。公開すべきコミットが無い場合（Step 5 でコミットしておらず、開始コミットが公開済みの場合）、または投稿をオーケストレーターが行う指定の場合は飛ばす。
2. **notes の仕上げ**: `.keel/qa-notes.md` の前文（最初の `### ` より前）に、総評・QA スイート PR 番号（公開すべきコミットが無い場合は `変更なし`、公開すべきコミットがありオーケストレーター投稿指定時は `未作成`、QA ワーカーが作成した場合は `#<PR番号>`）・仕様の空白（Assumption 未記録やサーバー時刻依存で検証不能な項目）・仕様と宣言の食い違い（テスト合格かつ `mismatched` があれば）を書く。
3. **プレビューと投稿**: コメントの Markdown（網羅の状況や、投稿時の検証コミットと PR head の差の明示を含む）は CLI が決定的に描画する（直近以外の実行は `--run <Step 6 の runId>` を添える）。まず 1 行目のプレビューを実行し、終了コード `0` であることと、出力 JSON の `markdown` に `（未記入）` が残っていないこと（ただし Step 6 が `check_failed` の実行では、失敗によって到達できなかった必須ケースが未実施の表で `（未記入）` になることは投稿を止めないため、失敗の節に `- 判定案: （未記入）` が残っていないこと）を確かめる。`--post-pr` を付けないプレビューは判定案や申告の書き漏れがあっても終了コード `0` になるため、書き漏れの `（未記入）` が残っていた場合は Step 4 に戻って notes を直す（合格時にテストを書くべき未実施が残っていた場合は Step 6 に従いテストを足して Step 5 から凍結し直す）。確認できたら出力 JSON の `verdict` を Step 8 の「判定」に転記する（QA ワーカーが投稿まで行う指定のときだけ続けて 2 行目の `--post-pr` 付きを実行する）。合格でも、`@pending:<ID>` がある場合・未実施の申告がある合格・`coverage` が `unavailable`（`権限マトリクス判定不能`）の場合・`coverage.total === 0`（`権限マトリクス必須 0 件`：Feature Map から必須ケースを 1 件も導出できなかった）の場合・`coverage.unreadable` が非空（`観測を読めないテスト N 件`）の場合、判定 `verdict` は `passed_with_pending` になる（`total === 0` だけでは投稿は止まらない）。
   ```bash
   pnpm exec keel qa report --notes .keel/qa-notes.md --json
   pnpm exec keel qa report --notes .keel/qa-notes.md --post-pr <対象PR番号> --json
   ```
   CLI が前提条件不足（終了コード `2`）で拒否した場合（`run_not_reportable` / `run_dirty` / `qa_sha_required` / `triage_missing`・`triage_invalid`・`triage_unknown_test`・`triage_duplicate`・`triage_unknown_obligation` 等の notes 不備 / `coverage_incomplete`：未申告の未実施・網羅判定不能・`coverage.unreadable` 残存）は原因を直してやり直す（`coverage.unreadable` は Step 6 に従う）。`pr_head_not_tested`（対象 PR の head が進行し QA 実行コミットの祖先でなくなった）の場合は rebase せず、その旨を Step 8 で返却する。
   `--post-pr` は、コメントの前に、実行の証跡を 1 つのファイルにまとめ、PR のリポジトリの GitHub Release に上げる。上がったことを確かめてからコメントする。
   - **権限**: `gh` の利用者に、リポジトリへの書き込みの権限が要る。
   - **上げる範囲**: 非公開のリポジトリでは、報告・試行の履歴・ログに加えて、画面と trace も上げる。非公開でないリポジトリでは、既定のブランチの `keel.config.json` の `qa.publicEvidence` が `"text"` のときだけ、報告・試行の履歴・ログを上げる。設定が無ければ、上げず、投稿もしない（`evidence_withheld`）。設定するかどうかは人間が決める。QA ワーカーは変えない。
   - **上げる先**: Release は月ごとに 1 つで、タグは `qa-evidence-YYYY-MM`。月は実行 ID の月で、UTC で数える（日本時間の 1 日午前 9 時より前の実行は、前の月に入る）。同じタグの Release が既にあれば、誰が作ったものでもそれを使い、証跡のファイルを足す。題と本文は書き換えない。同じ名前のファイルは上書きしない（中身が同じなら使い回し、違えば止まる）。コメントから参照しているので、Release もファイルも消さない。
   - **秘密を伏せる仕組みの限界**: 伏せる値の一覧は、投稿するときの環境変数と、既定の DB の接続先から作る。実行したときと違う環境で投稿すると、伏せ漏れることがある。`--notes` の文章とコミットの件名も同じ一覧で伏せるが、8 文字未満の値、値の一部、複数行の値の 1 行だけが出た形は伏せられない。画像の中の文字も見分けられない。notes に秘密を書かず、テストのデータに本物の秘密を使わない。
   - **断られたとき**: `error.code` で分ける。`attempts_unverifiable`（終了コード `2`。同じコミットでの試行の回数を確かめられない）と `report_invalid`（終了コード `2`。今回の報告を読めない）は、実行の記録を消さず、`error.message` のとおりに、`--qa-sha` を付けて、流し直すか新しいコミットで実行するか、実行記録の保存先を読めるようにする（報告が壊れた実行は、同じコミットで流し直しても前の試行として残り、また断られる）。`evidence_withheld`・`evidence_invalid`（終了コード `2`）と `evidence_failed`（終了コード `3`。権限の不足を含む）は、`error.message` の原因を QA ワーカーの権限で直せなければ、合格なら投稿せずに、コードと文面を Step 8 で返却する。不合格かガード違反なら、`--no-evidence` を付けて投稿する。`--no-evidence` でも `evidence_invalid` で断られたら（報告と試行の履歴が食い違うときなど）、投稿せずに、コードと文面を Step 8 で返却する。
   - **`--no-evidence`**: 証跡を上げられないときに、不合格かガード違反を隠さず残すために使う。本文に、証跡が無いことが出る。合格には使えない。
   レポートの Markdown（`keel qa report` の `markdown`、PR の QA コメント）は、人が GitHub の画面で読むためのものである。`@` は全角の `＠` で表示され、記号の前に `\` が付く（そこから印を写して全角のまま spec に貼ると、`invalid_pending` で終了コード `6` になって止まる）。`testId`・`@pending:<ID>`・コマンド・エラーメッセージを、spec・別のコマンド・プロンプトへ写すときは、`report.json`・`tests.json`・`.keel/qa-notes.md` から写す。

### Step 8 — 返却

`qa-templates.md` §6 の固定形式で、対象・基準実行・`QA_SHA` と QA スイート PR・検証実行結果・権限マトリクスの網羅と申告件数・判定（`verdict`）・失敗ごとの判定案と 1 行要約・人間承認待ちの Assumption（`@pending`）・コメント URL・QA 側の修正履歴・仕様の空白・ハーネスやスキルへの改善提案（型・Lint・CLI・フィクスチャのどれで防げるか）を漏れなく返却する。

## 4. 禁止事項と安全弁

- **変更許可範囲**: 変更してよい追跡ファイルは `e2e/qa/**` だけである。`apps/**`・`packages/**`・ルートの設定ファイル、および既存の `e2e/*.spec.ts`・`e2e/fixtures.ts` は一切変更しない。
- **QA の成果物を Git に入れない**: `.keel/` 配下（`qa-seed.json`・`qa-notes.md` など）を `git add` しない（`-f` で無視を破ることも含む）。
- **履歴・PR 操作の制限**: `git rebase`・`git commit --amend`・`git push --force` をしない。担当外のブランチを触らない。PR の Approve・Request Changes・マージ・クローズ・ラベル変更をしない。
- **ページャ無効化**: すべての `gh`・`git` に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。
- **`@pending:<ID>` の維持**: 人間の承認なしに `@pending:<ID>`（`A<n>` / `<接頭辞>-A<n>`）タグを自分で外さない。

## 5. 初期状態の観測: `keel qa seed`（任意）

シードを入れた直後に API が何を返すかを、アプリのソースコードを読まずに確かめるコマンド。計画（Step 1）の前提をそろえるために使う。

- **すること**: QA 専用の DB を作り直して API だけを起動し、Feature Map の全 `seedScenario` × `tenant-a`・`tenant-b` × 全ロール × **パス変数の無い `GET` API** を観測する。`GET` のたびに直前で `POST /__qa/reset` によりシードを入れ直す。API を起動し直して同じ観測をもう 1 周し、2 周を比べた結果を `.keel/qa-seed.json`（`keel.qa.seed/v1`）に書く。
- **`keel qa run` の準備ではない**: 入れたデータは `keel qa run` に引き継がれない（`keel qa run` は毎回 DB を作り直し、シードは各テストの `qa.resetAndSeed(...)` が入れる）。`keel qa run` と `keel qa report` は観測結果を読まないため、実行しなくても Step 0〜8 はすべて成立する。
- **使うとき**: Step 0 を通過した後、Step 1 の計画を書く前。一覧の初期件数・ページ情報・設定の初期値などが計画に要り、`featuremap.json`・型ファイル・`qa.resetAndSeed(...)` の結果（`counts` など）だけでは分からない場合。
- **使わなくてよいとき**: テスト内で作るデータだけで確かめられる場合。パス変数のある API・クエリ付きの応答・未認証の応答を知りたい場合（どれも観測しない）。
- **同時に流さない**: `keel qa run` と同じロック・API のポート・DB を使う。どちらかが終わってから、もう一方を流す。同じ DB かポートを使う別の作業ディレクトリの実行とも、機械全体のロック（`~/.keel/locks/`）で 1 つずつになる。

### 実行

```bash
GH_PAGER=cat PAGER=cat git --no-pager ls-files -- .keel/qa-seed.json
GH_PAGER=cat PAGER=cat git --no-pager check-ignore -q .keel/qa-seed.json
pnpm exec keel qa seed --json
```

- 1 行目の出力が空で、2 行目が終了コード `0` のときだけ、3 行目へ進む。
  - **1 行目に出力がある（Git に入っている）**: 流さない。Step 0 の 2 を通過した後なので、自分のステージかコミットで入れたものである。下の「`forbidden_qa_artifact_tracked` で止まったとき」のとおりに外してから、確かめ直す（この場合の 2 行目は、`.gitignore` に `.keel/` があっても `1` になる。無視の設定の問題と取り違えない）。
  - **1 行目が空で、2 行目が `0` 以外（無視されていない）**: 流さず、案件の `.gitignore` に `.keel/` が要ることを返却の「ハーネス・スキルへの改善提案」に書く。`.gitignore` は変更許可範囲の外なので、自分では足さない。`git.dirty` は `.keel/` の未追跡のファイルを数えないが、無視されていないと QA の成果物がコミットに入りやすく、入ると `keel qa run` が `forbidden_qa_artifact_tracked` で止まる（Step 0 の 2 を通過していれば、起きるのは `.keel/` の一部だけを無視している案件である）。
- オプションは `--json`・`--wait <秒>`・`--cwd <dir>` だけである。シナリオやロールは絞れない。`--wait` は、他の QA がロックを使っているときに待つ秒数（`0` から `86400` までの整数）で、省略するとすぐ `lane_busy` で終わる。
- 標準出力の JSON の `ok`・`exitCode`・`error` で成否を決める（ファイルの有無で決めない）。**失敗しても QA は止めない**。下の表のとおりに扱い、直らなければ観測なしで Step 1 へ進む。

| `exitCode` | `category` | 主な `error.code` | 次にすること |
|---|---|---|---|
| `0` | `ok` | — | 下の「出力の読み方」に従って読む |
| `1` | `check_failed` | `seed_http_error`（`GET` が `2xx`・`4xx` 以外） / `seed_response_invalid`（JSON のはずの本文が壊れている） / `seed_status_unstable`（ステータスや応答の形が 2 周で違う） / `seed_reset_failed`（2 周の初期データを統合できない） | アプリの不具合かもしれないが、これだけで `BUG` と判定しない。`error.message` の API を控え、oracle から期待が決まるなら通常のテストを書いて Step 3 で確かめる |
| `2` | `usage_error` | `invalid_options` / `cwd_invalid` / `config_invalid` / `database_port_mismatch` | 引数を直して再実行する。`config_invalid`（`keel.config.json`・`DATABASE_URL`・絶対パスで決まらないホーム）と `database_port_mismatch`（`DATABASE_URL` と `docker compose` のポートの食い違いか、DB のサービスが 5432 番を公開していない）は QA 側で直さない |
| `3` | `infra_error` | `port_in_use` / `docker_unavailable` / `db_recreate_failed` / `seed_request_failed` / `seed_output_write_failed` | 環境要因。最大 2 回まで再試行する。`port_in_use` は、使っている実行が終わるのを待つ |
| `4` | `app_setup_error` | `featuremap_extract_failed` / `schema_push_failed` / `app_boot_failed` / `daemon_crashed` / `readiness_timeout` / `seed_reset_failed`（`/__qa/reset` の失敗や応答の形の不一致） | QA 側では直せない。再試行せず、`error.code` と `error.message`（応答やログの抜粋は除く。下の「守ること」）を返却に書く |
| `5` | `lock_unavailable` | `lane_busy` | 同じ作業ディレクトリか、同じ DB・ポートを使う別の QA が実行中。`--wait <秒>` を付けるか、完了を待って再試行する |
| `130` | `interrupted` | `interrupted` | 中断。必要なら再実行する |

### 出力の読み方

`--json` の標準出力と `.keel/qa-seed.json` は、成功時は同じ内容である。後からファイルを読むときは、`ok` が `true`、`git.sha` が現在の `HEAD`、`git.dirty` が `false` であることを先に確かめる。引数の誤り（`invalid_options`）と `lane_busy` では、前回の `ok: true` のファイルが書き換わらずに残る。

| 項目 | 内容 |
|---|---|
| `featureMap` | 観測の対象（`scenarios`・`roles`・`targets`）と Feature Map の `sha256` |
| `manifests` | シナリオごとの `POST /__qa/reset` の結果（`epoch`・`tenants`・`counts`・`entities`） |
| `observations` | 1 件 = シナリオ × テナント × ロール × API。`status` と、要約した `body`。対象の `GET` が無い案件では、成功しても `[]` になる |
| `volatiles` | 値を `"<volatile>"` に置き換えた箇所の JSON パス |
| `error` | 失敗の `phase`・`code`・`message`・`logPath`（成功時は `null`） |

失敗時（`ok: false`）は `manifests` が `{}`、`observations` と `volatiles` が `[]` になる。「初期データが 0 件」という意味ではない。

| `body.kind` | 記録される内容 |
|---|---|
| `list` | `items` 配列を持つ応答。`itemCount`（**そのページの件数**。総件数は `pagination` を見る）・`pagination`・`firstItemKeys`（先頭要素のキー名）だけで、要素の値は残らない |
| `json` | そのほかの JSON の本文全体（`value`） |
| `truncated` | 4,096 バイトを超えた JSON。最上位のキー名（`keys`）だけ |
| `error` | `4xx` の応答のエラーコード（`code`。読み取れなければ `null`） |
| `empty` / `non_json` | 本文が空 / JSON 以外（メディアタイプだけ） |

### 置き換えられる値

| 印 | 意味 |
|---|---|
| `"<volatile>"` | 2 周で違った値、または実行 ID を含む値。キー名が `"<volatile>"`（元から同じ名前のキーがあれば `"<volatile:1>"` など）なら、2 周で違ったキーを 1 つにまとめたもので、元のキー名と個数は分からない |
| `"<redacted>"` | 秘密らしい値。秘密らしい名前のキー（`password`・`token`・`secret` など）の下の文字列と、認証情報の形をした文字列（`password=hunter2` は `password=<redacted>` になる） |
| `"<number:…>"` | 安全な整数の範囲を超える数値。丸めずに元の数字を残したもの |
| `.` / `~` | 文字列に含まれていた、案件のディレクトリ / ホームディレクトリのパス |

- **伏せる処理は最善の努力である**。見逃し（例: `Cookie: sid=hunter2`、`{"name":"password","value":"hunter2"}`、秘密らしいキーの下の数値）も、伏せすぎ（例: ページ送りの `nextPageToken` の文字列、文中の `tokenCount=3`）もある。`"<redacted>"` が無いことを、秘密が無い証拠にしない。
- **`"<volatile>"` でない値も、固定とは限らない**。続けて行った 2 周で同じだっただけである。日付だけの値、起動からの経過秒数、実行する機械に依存する値、順序の決まっていない配列は、固定値に見えることがある。

### 守ること

- **観測値を oracle にしない**: 観測値は「現在の実装がそう返した」だけである。テストの準備と前提の確認に使い、期待挙動は §2 の 3 つの根拠から決める。観測値が仕様と食い違うときは、期待値を観測値に合わせず、仕様どおりのテストを書く。仕様が空白なら「仕様の空白」として報告する。
- **印を期待値にしない**: `"<volatile>"`・`"<redacted>"`・`"<number:…>"` は `keel` が付けた印であり、アプリの応答ではない。
- **伏せられた値を元に戻そうとしない**: 伏せを外すオプションは無い。ソースコード・ログ・DB から探さない。
- **成果物を外へ出さない**: `.keel/qa-seed.json` をコミットせず、PR・notes・返却に丸ごと貼らない。`error.logPath` のログ（`.keel/qa-seed-runs/<runId>/`）は**伏せる処理を通っていない**ため、中身を写さず場所だけを書く。`error.message` の `HTTP <番号> で失敗しました:` や `(exit <番号>):` より後ろは、応答の本文やログの抜粋である。伏せた後の文字列だが見逃しがあるため、返却には番号までを書く。ガードが見るのは `.keel/qa-seed.json` だけで、別名のコピーは検知されないため、コピーも作らない。
- **成果物を手で書き換えない**: 値が古ければ `keel qa seed` を流し直す。

### `forbidden_qa_artifact_tracked` で止まったとき

`keel qa run --qa-sha <QA_SHA>` は、`.keel/qa-seed.json` が Git に入っていると、テストを始める前に `PREFLIGHT` で止まる（`guard_violation`、終了コード `6`。`guard.protectedDiff` にパスが出る）。Git に入っていない手元のファイルがあるだけなら止まらない。`--qa-sha` を付けない実行では検査しないため、Step 3 が通っても Step 6 で止まることがある。

どの状態かは、次の 3 行を上から順に流して見分ける。最初に出力があった行の状態である。

```bash
GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only <QA_SHA> -- .keel/qa-seed.json
GH_PAGER=cat PAGER=cat git --no-pager ls-tree -r --name-only HEAD -- .keel/qa-seed.json
GH_PAGER=cat PAGER=cat git --no-pager ls-files -- .keel/qa-seed.json
```

| 最初に出力があった行 | 状態 | 直し方 |
|---|---|---|
| 1 行目 | `QA_SHA` のコミット自体に入っている | 外して**コミットし**、そのコミットを**新しい `QA_SHA`** にする（元の `QA_SHA` のままでは、後で外しても止まる）。2 行目の出力が空（`HEAD` からは外れている）なら、外す操作はせず、今の `HEAD` を新しい `QA_SHA` にする |
| 2 行目 | `QA_SHA` より後のコミットに入っている | 外して**コミットする**（コミットしないと `HEAD` に残り、止まり続ける）。`QA_SHA` は変わらない |
| 3 行目 | ステージしただけ | 外すだけで、**コミットしない**（コミットするものが無く、`git commit` は終了コード `1` になる）。`QA_SHA` は変わらない |

外すコマンドは次の 1 行目である。2 行目のコミットは、上の表で「コミットする」とある状態のときだけ流す。

```bash
GH_PAGER=cat PAGER=cat git --no-pager rm --cached -f --ignore-unmatch .keel/qa-seed.json
GH_PAGER=cat PAGER=cat git --no-pager commit -m "qa(<scope>): QA の成果物を Git から外す"
```

- `--cached` を付けるので、手元のファイルは消えない。`-f` は、ステージした後に `keel qa seed` を流し直して中身が変わっていても外せるようにするためのものである（付けないと `git rm` が失敗する）。`--ignore-unmatch` は、外した後・コミットの前で止まった状態からやり直しても失敗しないようにするためのものである（この状態は表の 1 行目か 2 行目に当たるので、続けてコミットすれば直る）。
- **外した後に `git check-ignore -q .keel/qa-seed.json` が `0` 以外の場合**（`.keel/` が無視されていない）: ファイルが未追跡で残り、`git status --porcelain` が空にならないので、次に始めるときの確認（Step 0 の 2）で止まる（`keel qa run` の `git.dirty` は、`.keel/` の下では Git が追跡しているファイルの変更だけを数える）。このファイルだけを消しても、`.keel/qa-runs/` などが残るので直らない。`.gitignore` は自分では足さず、案件の側で `.keel/` を足す必要があることを添えて返却する。
- QA ワーカーが自分で直してよいのは、自分のステージやコミットで入れた場合だけである（`git commit --amend` はしない）。開始コミットの時点で入っていた場合は、Step 0 の 2 のとおり、変更せずに返却する。

### 履歴に残った成果物

Git から外しても、**入れたコミットには中身が残る**（`git show <入れたコミット>:.keel/qa-seed.json` で読める）。伏せる処理には見逃しがあるため、そのコミットを push すると、秘密が外に出ることがある。`git rebase`・`git commit --amend` は禁止なので、ワーカーは履歴から消せない。Step 7 の最初に（`keel-qa-loop` では、すべての push の直前に）、push するブランチをチェックアウトした状態で、次のコマンドで確かめる。

```bash
GH_PAGER=cat PAGER=cat git --no-pager fetch --prune origin
GH_PAGER=cat PAGER=cat git --no-pager log -s --format=%H --full-history --diff-merges=first-parent --diff-filter=d HEAD --not --remotes=origin -- .keel/qa-seed.json
GH_PAGER=cat PAGER=cat git --no-pager log -s --format=%H --full-history --diff-merges=first-parent --diff-filter=d HEAD -- .keel/qa-seed.json
```

- 1 つ目の `git log` は、**まだ push していない**コミットのうち、成果物を入れた（または書き換えた）ものの SHA を出す。1 つでも出たら push せずに返却して止まる。
- 2 つ目は、push 済みも含めたすべてを出す。2 つ目にだけ出た SHA は **push 済み**なので、返却に書いて先へ進む。
- `--full-history` と `--diff-merges=first-parent` を省かない。省くと、別のブランチで入れて外した後に合流した成果物を見落とす。
- `--prune` を省かない。省くと、リモートで消されたブランチの古い参照が手元に残り、もうリモートに無いコミットを push 済みと数えてしまう。
- `git fetch` か、どちらかの `git log` が終了コード `0` 以外で終わったら、出力が空でも「入っていない」とみなさず、push しない（直して確かめ直す。直らなければ、その旨を返却に書いて止まる）。
- 返却に書くのは SHA だけである。成果物の中身は写さない。
- **人間が「そのまま出す」と決めた後**: 出してよい SHA の一覧を受け取り、上のコマンドを流し直す。1 つ目の `git log` の出力がすべて一覧に入っていれば、止まった手順の続き（Step 7 の 1）から進む。一覧に無い SHA が出たら、また止まる。
- **人間が履歴を書き換えた後**: 書き換えは人間が行う。SHA が変わるので前の `QA_SHA` と検証実行は使わず、書き換えた後の head を開始コミットとして、Step 0 からやり直す。
