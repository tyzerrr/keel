# keel Independent QA テンプレート集

`SKILL.md` から参照する起動プロンプト・計画表・spec 雛形・判定案 notes・QA スイート PR 本文・返却形式の置き場。

| § | 内容 | 使う人 |
|---|---|---|
| 1 | QA ワーカー起動プロンプト | オーケストレーター → QA ワーカー |
| 2 | 計画表の形式と記入例（`clients.list`） | QA ワーカー（Step 1） |
| 3 | spec ファイルの雛形（`H`・`R`・`T`・`C`） | QA ワーカー（Step 2） |
| 4 | 判定案 notes（`.keel/qa-notes.md`）の雛形 | QA ワーカー（Step 4・Step 7） |
| 5 | QA スイート PR の本文テンプレートとコミットメッセージ | QA ワーカーまたはオーケストレーター（Step 5・Step 7） |
| 6 | 返却形式 | QA ワーカー → オーケストレーター（Step 8） |

---

## 1. QA ワーカー起動プロンプト（オーケストレーター用）

オーケストレーターが守る前提:

- **実装の会話は一切渡さない**: 実装ワーカーとの会話履歴、PR 本文の実装方針・技術解説、レビューコメントをプロンプトに含めない（ブラインド検証を成立させるため）。
- **QA ワーカーを使い回さない**: 新しい対象（新しい `headRefOid`・別 PR・別 `featureId`）や修正後の再検証は、必ず**新しい委譲（新規セッション）**として起動する。過去の QA ワーカーにメッセージを送って再利用しない。
- `<...>` のプレースホルダーはすべて確定値で埋めてから渡す。

```text
あなたは独立 QA ワーカーである。実装の会話や意図は一切知らない状態で、対象 PR の head をブラインド検証する。

最初に <スキルの場所>/SKILL.md と <スキルの場所>/qa-templates.md を読み、Step 0〜8 とブラインド規則を厳守して実行せよ。

## 入力
- スキルの場所: <keel-qa スキルのディレクトリの絶対パス（keel のチェックアウト内。案件リポジトリへ未追跡のままコピーしない）>
- リポジトリ: <owner>/<repo>
- 作業ディレクトリ（QA レーン）: <QA 用 worktree の絶対パス（チェックアウト済み・クリーン）>
- QA ブランチ: <qa/feature-name など>
- 対象 PR: #<PR番号>（head ブランチ: <headRefName> / headRefOid: <40桁のコミットSHA>）
- 開始コミット: <40桁のコミットSHA（初回は対象 PR の headRefOid と同じ値、スイートの改訂や未公開の版への追加では指定された QA ブランチの head）>
- 差分の基準点: <stage1-baseline | origin/main など>（`GH_PAGER=cat PAGER=cat git --no-pager diff <基準点>...HEAD --stat` のみに使用し、`--stat` より詳しい差分は見ない）
- 対象の featureId: <clients.list など（複数ならカンマ区切り）。機能テストはこの範囲だけを扱い、権限マトリクスの未実施（coverage.untested）はアプリ全体を扱う>
- 投稿の扱い: <QA ワーカーが投稿まで行う | 凍結と検証実行まで行って返却し、投稿はオーケストレーターが行う>

## 仕様の正本
<SPEC.md のパス、または Linear Issue の本文をここにそのまま貼る>

## Assumptions（実装側が記録した仮決定）
<`- A1 [...] ...` や `- W3-A1 [...] ...` の一覧をそのまま貼る（ID の接頭辞を変えない）。無ければ「なし」>

## 厳守事項
- 変更してよい追跡ファイルは `e2e/qa/**` のみ（`apps/**`・`packages/**`・設定ファイル・既存 `e2e/*.spec.ts`・`e2e/fixtures.ts` は変更禁止）。
- `SKILL.md` §2 で許可された型ファイル（`routes/*.type.ts` とそこから import されている `*.type.ts`、`__qa/*.type.ts`）以外の `apps/**` ソースコード、PR 本文の実装説明、レビューコメントを読まない。型ファイルの制約値を oracle にしない。
- `keel qa seed`（任意。`SKILL.md` §5）の観測値を oracle にしない。`.keel/qa-seed.json` をコミットしない。
- assert を観測挙動に合わせて弱めない。`@pending:<ID>`（`A<n>` / `<接頭辞>-A<n>`）を自分で外さない。
- `git rebase`・`git commit --amend`・`git push --force`・Approve・マージ・クローズをしない。
- すべての `gh`・`git` の先頭に `GH_PAGER=cat PAGER=cat` を付け、`git` には `--no-pager` を渡す。
- 完了時は `qa-templates.md` §6 の返却形式で報告せよ。
```

---

## 2. 計画表の形式と記入例（Step 1）

ファイルは作成せず、作業メモとして以下の 4 列で整理する。1 つの `featureId` あたり 1 回の執筆は **15 ケースまで**とする（`coverage.untested` に指定外の `featureId` の API が含まれる場合はその `featureId` ごとに分けて計画し、1 つの `featureId` で 15 ケースを超える分は Step 3 の実行を挟んで次の回に分けて書く）。

### 記入例（`keel-poc` の `clients.list`）

| ID | 期待挙動 | oracle | 操作者（tenant / role） |
|---|---|---|---|
| `QA-clients.list-H01` | 取引先を新規登録すると一覧に表示され詳細モーダルで会社名・担当者名・メールアドレスを確認できる | `SPEC:"取引先を新しく登録・編集・削除できること"` | `tenant-a / admin` |
| `QA-clients.list-V01` | 会社名を空欄または空白のみで送信すると `400 INVALID_ARGUMENT` となり項目エラーが表示される | `B2B:toast-field-error` | `tenant-a / accounting` |
| `QA-clients.list-B01` | 取引先が 21 件あるとき 1 ページ目に 20 件、次ページに 1 件表示される | `B2B:pagination-20` | `tenant-a / viewer` |
| `QA-clients.list-R01` | `accounting` が作成・取得できる取引先に対し `viewer` の `DELETE /api/clients/{id}` は `403 PERMISSION_DENIED` となる | `B2B:error-order-401-403-400-404` | `tenant-a / accounting` → `tenant-a / viewer` |
| `QA-clients.list-R02` | 未認証セッションでの `GET /api/clients` は `401 UNAUTHENTICATED` となる | `B2B:error-order-401-403-400-404` | 未認証（`session: null`） |
| `QA-clients.list-T01` | `tenant-a` で作成・取得（`2xx`）した取引先 ID に同一テスト内で `tenant-b / admin` がアクセスすると `404 NOT_FOUND` となり一覧にも現れない | `B2B:tenant-isolation` | `tenant-a / admin` → `tenant-b / admin` |
| `QA-clients.list-C01` | 同一取引先を古い `version` で更新すると `409 ABORTED` が返り競合表示が出る | `B2B:optimistic-lock` | `tenant-a / admin` × 2 セッション |
| `QA-clients.list-C02` | 同じ `Idempotency-Key` と同じ本文で `POST /api/clients` を再送すると同じ応答が返り、取引先は 1 件だけ作成される | `B2B:idempotency` | `tenant-a / accounting` |
| `QA-clients.list-H02` | 会社名の部分一致で取引先一覧を絞り込める | `A1` | `tenant-a / accounting` |
| `QA-clients.list-R03` | 請求書が紐づく取引先の論理削除可否が仮決定どおりに制御される `@pending:A2` | `A2` | `tenant-a / admin` |

仕様が空白で Assumption も無い項目を見つけた場合はテストを書かず、以下のように控えて Step 7（notes 前文）と Step 8（返却）に転記する（権限マトリクスの必須ケースが該当する場合は §4 の「未実施の申告」も書く）。

- 仕様の空白（Assumption 未記録）: 同一テナント内で同じメールアドレスを持つ取引先の重複登録を許可するか拒否するかが `SPEC.md` にも Assumptions にも記載されていない。

---

## 3. spec ファイルの雛形（Step 2）

配置先: `e2e/qa/<featureId>.qa.spec.ts`（例: `e2e/qa/clients.list.qa.spec.ts`）

執筆上の注意:

- `@keel/no-comments` ルールにより、`.ts` ファイル内のコメント（`//`・`/* */`）はすべて Lint エラーになる。**テストコード内にコメントを書かないこと**。
- 下の雛形の `<companyNameField>`・`<contactNameField>`・`<emailField>`・`<idField>` は、`apps/api/src/adapter/presentation/routes/*.type.ts` とそこから import されている `*.type.ts` のスキーマで確認した実際のリクエスト／レスポンスのプロパティ名（ネストしている場合はそのパス）に置き換える。
- **クエリパラメータの確認**: API を呼ぶ前に、`apps/api/src/adapter/presentation/routes/*.type.ts` のクエリのスキーマを確認する。実例として `keel-poc` の `DELETE /api/clients/{id}` は楽観ロックのために `?version=<n>` が必須であり、付けないとすべて `400` になる（`qa.expectResponse` の `route` はクエリ無しの `/api/clients/{id}` のままにし、`parseQaApiPath` に渡す実パスに `?version=...` を付ける）。
- **シードの件数の読み方**: `qa.resetAndSeed()` の結果の `counts` はエンティティ名側がインデックスシグネチャの型（`Record<string, { active, softDeleted }>`）であるため、`counts['tenant-a']?.['clients']?.active` のようにブラケットで読む（`counts['tenant-a'].clients` のようなドット記法は型検査で落ちる）。値は `expect(seed.counts['tenant-a']?.['clients']?.active).toBe(21)` のように固定値と突き合わせ、テストの中で件数に応じて分岐しない（テスト内の条件分岐は Lint で落ちる）。執筆前に件数を知りたいときは、`keel qa seed` の `manifests`（`SKILL.md` §5）で同じ `counts` を読める。

```ts
import { expect, parseQaApiPath, parseQaScenario, parseQaSession, test } from '../fixtures';

test('[QA-clients.list-H01][SPEC:"取引先を新しく登録・編集・削除できること"] 管理者が取引先を新規登録すると取引先一覧に表示される', async ({
  page,
  qa,
}) => {
  const scenario = parseQaScenario('default')._unsafeUnwrap();
  const adminSession = parseQaSession({ tenantId: 'tenant-a', role: 'admin' })._unsafeUnwrap();

  expect((await qa.resetAndSeed(scenario))._unsafeUnwrap().scenario).toBe('default');
  expect((await qa.loginAs(adminSession))._unsafeUnwrap()).toBeUndefined();

  await page.goto('/clients/');
  await page.getByTestId('clients.create-btn').click();
  await page.getByTestId('clients.form-company-name').fill('株式会社サンプル商事');
  await page.getByTestId('clients.form-contact-name').fill('山田太郎');
  await page.getByTestId('clients.form-email').fill('yamada@example.com');
  await page.getByTestId('clients.form-submit-btn').click();

  await page.getByTestId('clients.search-input').fill('株式会社サンプル商事');
  await page.getByTestId('clients.search-btn').click();
  await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
});

test('[QA-clients.list-R01][B2B:error-order-401-403-400-404] accounting が作成・取得できる取引先に対し viewer の削除要求は 403 PERMISSION_DENIED で拒否される', async ({
  qa,
}) => {
  const scenario = parseQaScenario('default')._unsafeUnwrap();
  const accountingSession = parseQaSession({
    tenantId: 'tenant-a',
    role: 'accounting',
  })._unsafeUnwrap();
  const viewerSession = parseQaSession({
    tenantId: 'tenant-a',
    role: 'viewer',
  })._unsafeUnwrap();
  const collectionPath = parseQaApiPath('/api/clients')._unsafeUnwrap();

  expect((await qa.resetAndSeed(scenario))._unsafeUnwrap().scenario).toBe('default');

  const createRes = (
    await qa.apiRequest('POST', collectionPath, {
      session: accountingSession,
      data: {
        <companyNameField>: '株式会社認可検証',
        <contactNameField>: '佐藤花子',
        <emailField>: 'sato@example.com',
      },
    })
  )._unsafeUnwrap();
  expect(createRes.status()).toBe(201);
  const createdBody = await createRes.json();
  const targetPath = parseQaApiPath(`/api/clients/${String(createdBody.<idField>)}`)._unsafeUnwrap();

  const readByAllowedRes = (
    await qa.apiRequest('GET', targetPath, { session: accountingSession })
  )._unsafeUnwrap();
  expect(readByAllowedRes.status()).toBe(200);

  qa.expectResponse({
    method: 'DELETE',
    route: '/api/clients/{id}',
    status: 403,
    code: 'PERMISSION_DENIED',
    count: { exactly: 1 },
  });

  const deniedRes = (
    await qa.apiRequest('DELETE', targetPath, { session: viewerSession })
  )._unsafeUnwrap();
  expect(deniedRes.status()).toBe(403);
  const deniedBody = await deniedRes.json();
  expect(deniedBody.error.code).toBe('PERMISSION_DENIED');
});

test('[QA-clients.list-T01][B2B:tenant-isolation] tenant-a で作成した取引先に別セッションの tenant-b がアクセスすると 404 NOT_FOUND となり一覧にも現れない', async ({
  page,
  qa,
}) => {
  const scenario = parseQaScenario('default')._unsafeUnwrap();
  const tenantAAdmin = parseQaSession({ tenantId: 'tenant-a', role: 'admin' })._unsafeUnwrap();
  const tenantBAdmin = parseQaSession({ tenantId: 'tenant-b', role: 'admin' })._unsafeUnwrap();
  const collectionPath = parseQaApiPath('/api/clients')._unsafeUnwrap();

  expect((await qa.resetAndSeed(scenario))._unsafeUnwrap().scenario).toBe('default');
  expect((await qa.loginAs(tenantAAdmin))._unsafeUnwrap()).toBeUndefined();

  const createRes = (
    await qa.apiRequest('POST', collectionPath, {
      data: {
        <companyNameField>: '株式会社テナントA専用',
        <contactNameField>: '高橋健一',
        <emailField>: 'takahashi@example.com',
      },
    })
  )._unsafeUnwrap();
  expect(createRes.status()).toBe(201);
  const createdBody = await createRes.json();
  const targetPath = parseQaApiPath(`/api/clients/${String(createdBody.<idField>)}`)._unsafeUnwrap();

  const ownerReadRes = (await qa.apiRequest('GET', targetPath))._unsafeUnwrap();
  expect(ownerReadRes.status()).toBe(200);

  const tenantBSession = (await qa.newSession(tenantBAdmin))._unsafeUnwrap();

  qa.expectResponse({
    method: 'GET',
    route: '/api/clients/{id}',
    status: 404,
    code: 'NOT_FOUND',
    count: { exactly: 1 },
  });

  const crossTenantRes = (await tenantBSession.apiRequest('GET', targetPath))._unsafeUnwrap();
  expect(crossTenantRes.status()).toBe(404);
  const crossTenantBody = await crossTenantRes.json();
  expect(crossTenantBody.error.code).toBe('NOT_FOUND');

  await page.goto('/clients/');
  await page.getByTestId('clients.search-input').fill('株式会社テナントA専用');
  await page.getByTestId('clients.search-btn').click();
  await expect(page.getByTestId('clients.table.row')).toHaveCount(1);

  await tenantBSession.page.goto('/clients/');
  await tenantBSession.page.getByTestId('clients.search-input').fill('株式会社テナントA専用');
  await tenantBSession.page.getByTestId('clients.search-btn').click();
  await expect(tenantBSession.page.getByTestId('clients.table.row')).toHaveCount(0);
});

test('[QA-clients.list-C02][B2B:idempotency] 同じ Idempotency-Key と同じ本文で POST /api/clients を再送すると同一レスポンスが返り重複作成されない', async ({
  page,
  qa,
}) => {
  const scenario = parseQaScenario('default')._unsafeUnwrap();
  const accountingSession = parseQaSession({
    tenantId: 'tenant-a',
    role: 'accounting',
  })._unsafeUnwrap();
  const collectionPath = parseQaApiPath('/api/clients')._unsafeUnwrap();
  const key = qa.newIdempotencyKey();
  const payload = {
    <companyNameField>: '株式会社冪等再送検証',
    <contactNameField>: '経理窓口',
    <emailField>: 'repost@example.com',
  };

  expect((await qa.resetAndSeed(scenario))._unsafeUnwrap().scenario).toBe('default');
  expect((await qa.loginAs(accountingSession))._unsafeUnwrap()).toBeUndefined();

  const firstRes = (
    await qa.apiRequest('POST', collectionPath, {
      session: accountingSession,
      idempotencyKey: key,
      data: payload,
    })
  )._unsafeUnwrap();
  expect(firstRes.status()).toBe(201);
  const firstBody = await firstRes.json();

  const secondRes = (
    await qa.apiRequest('POST', collectionPath, {
      session: accountingSession,
      idempotencyKey: key,
      data: payload,
    })
  )._unsafeUnwrap();
  expect(secondRes.status()).toBe(201);
  const secondBody = await secondRes.json();
  expect(secondBody).toEqual(firstBody);

  await page.goto('/clients/');
  await page.getByTestId('clients.search-input').fill('株式会社冪等再送検証');
  await page.getByTestId('clients.search-btn').click();
  await expect(page.getByTestId('clients.table.row')).toHaveCount(1);
});
```

---

## 4. 判定案 notes（`.keel/qa-notes.md`）の雛形（Step 4・Step 7）

`pnpm exec keel qa report --notes .keel/qa-notes.md [--post-pr <N>]` に渡すファイル。`.keel/` 配下に置くため git の追跡対象には入らない。

記述ルール:

- 最初の `### ` 見出しより前の文章は、PR コメントの `### QA Agent 所見` セクションに引用（各行の頭に `> `）として出力される（そのとき、`<` は全角の `＜` に、`@` は全角の `＠` に置き換わる）。総評・QA スイート PR 番号（公開すべきコミットが無い場合は `変更なし`、公開すべきコミットがありオーケストレーター投稿指定時は `未作成`）・仕様の空白（Assumption 未記録やサーバー時刻依存で検証不能な項目）・仕様と Feature Map 宣言の食い違い（対応するテストが合格しているのに `coverage.mismatched` に出た項目）・Step 0 の既存失敗（あれば）を簡潔に書く。
- **失敗の判定案**: 失敗がある場合は、`tests.failedIds` の**全件**に対して `### <testId>` 見出しを 1 つずつ書く。失敗していない `testId` を書くと `triage_unknown_test`、同じ `testId` を 2 回書くと `triage_duplicate`、失敗が漏れると投稿時に `triage_missing`（いずれも終了コード `2`）になる。失敗が 0 件のときは `### <testId>` 見出しを 1 つも書かない。
  - 各 `### <testId>` 節には `- 判定案: <BUG|ASSUMPTION_MISSING|ESCALATE|ENV>` の行が 1 行必須（語彙外や欠落は `triage_invalid`）。
    - `BUG`: 仕様の正本（`SPEC`）または B2B 既定（`B2B`）に反する実装の誤り
    - `ASSUMPTION_MISSING`: 仕様が空白で、対応する Assumption も無い
    - `ESCALATE`: 人間の判断が必要（仕様の矛盾、金額・権限・テナント・不可逆削除に関わる仮決定）
    - `ENV`: 環境やハーネスが原因で、アプリの不具合ではない
- **未実施の申告**: 仕様が空白で意図してテストを書かない権限マトリクスの必須ケースがある場合は、`### 未実施: <必須ケースの id>`（`id` は `coverage.untested[].id` をそのまま写す）の見出しを書き、`- 判定案: ASSUMPTION_MISSING` または `- 判定案: ESCALATE` を 1 行入れる（`BUG`・`ENV`・語彙外・欠落は `triage_invalid`、重複は `triage_duplicate`）。`coverage.untested` に無い `id`（すでに試したケースや `mismatched` のケース）の古い申告があると、投稿の有無によらず `triage_unknown_obligation`（終了コード `2`）になる。失敗も未実施の申告も 0 件なら前文だけを書く。

```markdown
QA スイート PR: <#<QAスイートPR番号> | 未作成 | 変更なし>（`QA_SHA`: `<40桁SHA>`）
`clients.list` の全 14 ケースを検証し、12 件合格・2 件失敗。

仕様の空白（Assumption 未記録）:
- 同一テナント内での取引先メールアドレス重複の可否が SPEC・Assumptions の双方に未記載のためテスト未作成。

### QA-clients.list-R01
- 判定案: BUG
- 期待: viewer の DELETE /api/clients/{id} は 403 PERMISSION_DENIED で拒否されデータが保持される
- 実際: 204 が返り取引先が論理削除された
- 再現: tenant-a/accounting で POST /api/clients 作成 → tenant-a/viewer で DELETE /api/clients/{id}?version=1

### QA-clients.list-R03
- 判定案: ESCALATE
- 期待: A2 に従い請求書が紐づく取引先の削除は 409 STATE_CONFLICT で拒否される
- 実際: 200 が返り取引先が削除された（A2 自体が不可逆・業務制約に関わる仮決定のため人間の仕様確定も必要）
- 再現: tenant-a/admin で取引先と紐づく請求書を作成 → 取引先詳細モーダル → 削除 → 削除する

### 未実施: role_allow:DELETE /api/clients/{id}:accounting
- 判定案: ASSUMPTION_MISSING
- 理由: SPEC は経理担当の権限を「作成・編集・ステータス更新など日常業務」としか書いておらず、取引先削除の可否が決まっていない。
```

---

## 5. QA スイート PR の本文テンプレートとコミットメッセージ（Step 5・Step 7）

### 凍結コミット（Step 5）

```text
qa(<scope>): suite v<k>
```

例: `qa(clients.list): suite v1`（修正して再凍結する場合は `amend` せず `qa(clients.list): suite v2` を積む。追加・修正するテストが 1 つも無い場合はコミットせず、開始コミットをそのまま `QA_SHA` とする。QA スイート PR を作るかどうかは `SKILL.md` Step 5 の表で決まる。開始コミットが公開済みなら作らない。未公開なら、QA ワーカーが投稿まで行う指定のときは作り、投稿はオーケストレーターが行う指定のときは作らずに `未作成` と返す）。

### QA スイート PR 作成コマンドと本文（Step 7）

- **base ブランチ**: 対象 PR の head ブランチ（`<headRefName>`）
- **タイトル**: `test(e2e): <featureId> の独立 QA スイート v<k>`
- **粒度**: 1 PR あたり **5 ファイル以内**（`e2e/qa/**` のみ）

```bash
GH_PAGER=cat PAGER=cat gh pr create \
  --base <対象PRのheadRefName> \
  --head <QAブランチ名> \
  --title "test(e2e): <featureId> の独立 QA スイート v<k>" \
  --body-file .keel/qa-pr-body.md
```

`.keel/qa-pr-body.md` のテンプレート（`create-pr` 準拠の日本語＋折りたたみ英語 6 項目。該当なしの項目も削らず `なし` / `None.` と書く）:

```markdown
## 何を変更する PR か？
対象 PR #<対象PR番号>（head: `<対象PRの40桁headRefOid>`）に対する `<featureId>` の独立 QA E2E テストスイート（`e2e/qa/<featureId>.qa.spec.ts`、`QA_SHA`: `<40桁QA_SHA>`）を追加する。

## 変更前の挙動
`<featureId>` に対する独立 QA スイートが存在せず、権限（`R`）・テナント分離（`T`）・境界値（`B`）・競合（`C`）の自動回帰検証が未固定だった。

## 変更後の挙動
`e2e/qa/<featureId>.qa.spec.ts` に計 <N> 件（H:<n> / V:<n> / B:<n> / R:<n> / T:<n> / S:<n> / C:<n> / G:<n>）のブラインド E2E テストが追加され、`--qa-sha <40桁QA_SHA>` で改ざん防止ガード付き検証を再現できる。

## Follow up するべきこと
- <失敗がある場合は対象 PR #<対象PR番号> 側でのアプリ修正と `--qa-sha <40桁QA_SHA>` での再検証 / `@pending:<ID>` がある場合は人間の承認後にタグ除去コミット作成 / なければ「なし」>

## テストで確かめたこと
- `pnpm lint` / `pnpm typecheck`: 成功
- `pnpm exec keel qa run --json --qa-sha <40桁QA_SHA>`: `runId=<runId>`, `exitCode=<exitCode>`（listed <N> / executed <N> / passed <P> / failed <F> / skipped 0, `guard.ok=true`）

## メモ
- base ブランチは対象 PR #<対象PR番号> の head ブランチ（`<対象PRのheadRefName>`）。
- 人間承認待ちの Assumption（`@pending`）: <`A2`、`W3-A12` など / なし>

<details>
<summary>English</summary>

## What does this PR change?
Adds the independent blind QA Playwright E2E suite (`e2e/qa/<featureId>.qa.spec.ts`, `QA_SHA`: `<40桁QA_SHA>`) for `<featureId>` targeting PR #<対象PR番号> (head: `<対象PRの40桁headRefOid>`).

## Behavior before this change
No independent QA E2E suite existed for `<featureId>`, leaving role authorization (`R`), tenant isolation (`T`), boundary values (`B`), and concurrency (`C`) checks unpinned.

## Behavior after this change
Adds <N> blind E2E test cases (H:<n> / V:<n> / B:<n> / R:<n> / T:<n> / S:<n> / C:<n> / G:<n>) in `e2e/qa/<featureId>.qa.spec.ts`, reproducible under tamper-evident guard via `--qa-sha <40桁QA_SHA>`.

## Follow-ups
- <Fix reported failures on PR #<対象PR番号> and re-verify with `--qa-sha <40桁QA_SHA>` / Human approval for `@pending:<ID>` / None.>

## Verification / Tests
- `pnpm lint` / `pnpm typecheck`: passed
- `pnpm exec keel qa run --json --qa-sha <40桁QA_SHA>`: `runId=<runId>`, `exitCode=<exitCode>` (listed <N> / executed <N> / passed <P> / failed <F> / skipped 0, `guard.ok=true`)

## Notes
- Base branch is `<対象PRのheadRefName>` (PR #<対象PR番号>).
- Pending human-approval Assumptions (`@pending`): <`A2`, `W3-A12`, etc. / None.>

</details>
```

---

## 6. Step 8 の返却形式

QA ワーカーがオーケストレーターへ返す最終報告の固定フォーマット。該当がない項目も省略せず `なし`（未実行・委譲時はその理由）と記載する。

```text
対象: <owner>/<repo> PR #<対象PR番号>（head: <対象PRのheadRefName>, headRefOid: <40桁SHA>, featureId: <対象featureId一覧>）
基準実行（Step 0）: <exit 0（既存スイート合格） | exit 1（既存失敗: runId=<runId>, failedIds=<一覧>） | exit 6（e2e/qa/** 内の既存ガード違反: runId=<runId>, titleWarnings=<file:line:reason 一覧>） | exit 6 停止（e2e/qa/** 外のガード違反: runId=<runId>, 違反=<file:line:reason 一覧>） | coverage unavailable 停止（reason=<reason>: <message>） | ENV 停止（理由）>
QA ブランチ: <QAブランチ名>
開始コミット: <40桁SHA（初回は headRefOid と同じ値、改訂・追加時は指定された QA ブランチの head）>
QA_SHA: <40桁SHA（追加・修正するテストが無く Step 5 でコミットしなかった場合は開始コミット、Step 0 停止時は「未作成」）>
QA スイート PR: <#<PR番号> <URL> | 未作成（公開すべきコミットがありオーケストレーター投稿指定 / Step 0 停止 / 未 push のコミットに QA の成果物があり push 停止） | 変更なし（公開すべきコミットが無い［Step 5 でコミットしておらず、開始コミットが公開済み］。QA_SHA は開始コミット）>
QA の成果物（.keel/qa-seed.json）を含むコミット: <未 push（push せず停止。扱いは人間が決める）: <40桁SHA 一覧> | push 済み: <40桁SHA 一覧> | なし>
検証実行: runId=<runId> / exitCode=<0|1|2|3|4|5|6|130>（<category>） / listed=<n> executed=<n> passed=<n> failed=<n> skipped=<n>
権限マトリクス網羅: <必須=<total> / 宣言どおり=<covered> / 不一致=<mismatched> / 未実施=<untested>（未実施の申告=<n>） / 読めない観測=<n> | unavailable（reason=<reason>）>
判定: <passed | passed_with_pending | failed | guard_violation | not_run>（keel qa report --notes .keel/qa-notes.md --json の verdict を転記。Step 0 停止時は guard_violation または not_run）
失敗ごとの判定案:
- <testId>: <BUG | ASSUMPTION_MISSING | ESCALATE | ENV> — <1行要約>
（失敗 0 件なら「なし」）
人間承認待ちの Assumption（`@pending`）: <A3, W3-A12 など | なし>
QA コメント URL: <<URL> | 未投稿（オーケストレーター投稿指定: notes=.keel/qa-notes.md, report --json exit 0・markdown に書き漏れの（未記入）なし確認済み / 停止理由）>
QA 側の修正履歴:
- <testId またはファイル>: <何をなぜ直したかの1行記録>
（なければ「なし」）
仕様の空白（Assumption 未記録）:
- <仕様にも Assumptions にも無くテストを書かなかった論点>
（なければ「なし」）
ハーネス・スキルへの改善提案:
- <作業中に迷った・詰まった点> → 還元先: <型 | Lint | CLI | フィクスチャ>（<構造的に防ぐ具体案を1行で>）
（なければ「なし」）
```
