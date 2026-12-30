# keel Review 観点カタログ

全 PR で共通の観点 ID を使ってレビュー指摘を行うための一覧。各項目は「何を疑うか」「なぜ壊れるか」「どこへラチェットするか」を定義している。

- 「ラチェット候補」は検討の出発点である。レビュー時点の Lint・型設定を確認し、既に機械強制されている項目については抜け道の有無だけを確認する（`SKILL.md` Step 2）。
- 機械強制が完全に完了した項目は、このファイルから削除する。

## TS — 型安全の抜け穴

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TS-01 | `any` の混入（明示的な `any`、`JSON.parse`、`Response.json()`、`catch (e)`、型定義のない外部パッケージ、`Function` 型、`any[]` の rest 引数、手書き型ガード `x is T` / `asserts x`） | `any` や誤った型述語が伝播し、関わる値すべての型チェックが無効化される | `no-explicit-any`、`@keel/no-handwritten-type-guards`（`recommended`）、横断プリセットの `z.coerce` / `z.preprocess` / 検証関数なし `z.custom()` 禁止。外部境界は `unknown` で受けて `validateZodSchema` でパースする |
| TS-02 | `as` / `!` / `<T>x` / `as unknown as T` | コンパイラの型チェックを人間側の思い込みで強制上書きしてしまう | `consistent-type-assertions`（`never`）、`no-non-null-assertion` |
| TS-03 | `@ts-ignore` / `@ts-expect-error` / `eslint-disable` | 機械的な強制そのものを局所的に無効化してしまう | `ban-ts-comment`、ESLint `linterOptions` の `noInlineConfig` と `reportUnusedDisableDirectives` |
| TS-04 | 戻り値にしか現れない型パラメータ（`const get = <T>(k: string): T`） | 呼び出し側が任意の型を指定でき、実質的に隠れた `as` キャストになる | `no-unnecessary-type-parameters`（現在 `oxlint.json` で `off` のためレビューで確認）。Zod スキーマを引数に取り `z.infer` の型を返す |
| TS-06 | プリミティブ型の取り違え（`TenantId` と `RecordId`、異なるテーブルの ID、件数とページ番号などが素の `string` / `number`） | 構造的型付けのため、同じプリミティブ型同士は取り違えてもコンパイルが通ってしまう | テーブル ID は `keelTable` と `newRecordIdSchema` のテーブル別 `RecordId<TName>` で区別済み。その他の値も Zod の `.brand()` による Branded Type（Newtype）にする |
| TS-07 | Branded Type の不正生成（パース関数を通さないブランド値の生成、検証メソッド後に `.trim()` を置く文字列スキーマ） | 生成経路が複数あるとバリデーション済みの証明にならず、`.min(1).trim()` は空白のみの入力を通して空文字を生む | ブランド値の生成入口を `parseXxx` に絞り、`@keel/no-zod-trim-after-check`（`recommended`）と検証関数なし `z.custom()` 禁止で検証抜けを防ぐ |
| TS-08 | 余剰プロパティチェックのすり抜け（一度変数に入れたオブジェクト、スプレッド構文、`Object.assign`、`.strict()` のない `z.object`、`required: true` のないリクエスト本文） | TypeScript の余剰プロパティチェックはオブジェクトリテラル直接渡しにしか効かず、想定外のキーや未検証の `{}` が混入する | `@keel/no-non-strict-zod-object`（`strict`）、`@keel/no-optional-openapi-body`（`recommended`、現行ルート定義 `keelRoute` / `keelMutationRoute` は `body` 指定時に自動で `required: true`）、および本番コードの `Object.assign` 禁止 |
| TS-09 | オプショナルプロパティの乱用（`a?: X; b?: Y` の組で状態を表す、更新用の型に `Partial<T>` を使う） | 「両方ある」「両方ない」といった不正な状態の組を表現できてしまう。`Partial<T>` は空オブジェクト `{}` も許容する | `exactOptionalPropertyTypes` はアプリ向けの `packages/config/presets/tsconfig.base.json` で有効化済み。`keel` 本体のルート `tsconfig.base.json` では `false` のため、本体の PR では `undefined` の明示代入をレビューで確認する。本番コードの `Partial<T>` と Zod `.partial()` は ESLint で禁止済み。`kind` 付きの判別可能なユニオン型を使い、非分配条件型や既定型引数での分岐漏れがないかレビューで確認する |
| TS-10 | 網羅性チェックのない分岐（`switch` の `default` で吸収する、`if / else if` の連鎖、`Record<string, T>` での参照） | ユニオン型に新しいケースを追加した際、分岐の追加漏れがコンパイルエラーにならない | `@keel/no-wide-record-lookup`（`strict`、静的対応表の `Record<string, T>` 拡大変換を禁止し `as const satisfies Readonly<Record<Union, T>>` を強制）。`switch-exhaustiveness-check` は現在 `oxlint.json` で `off` のため、`switch` や別ファイル経由の対応表をレビューで確認する |
| TS-11 | 緩いインデックスアクセス（`Record<string, T>`、インデックスシグネチャ、`process.env[key]` の無ガード参照、`Object.keys` の戻り値をそのままキー型として扱う） | 存在しないキーや `Object.prototype` 由来のキーを参照し、`undefined` や意図しない関数値を見落とす | `noUncheckedIndexedAccess` の維持（`keel` 本体・アプリとも有効）、`noPropertyAccessFromIndexSignature` の維持（アプリ向けの `packages/config/presets/tsconfig.base.json` のみ有効。本体のルート `tsconfig.base.json` は未設定のためレビューで確認する）、`@keel/no-dynamic-env-lookup`（`strict`、`Object.hasOwn` なしの環境変数動的参照を禁止）、`Map` または判別可能なユニオン型の利用 |
| TS-12 | `readonly` の欠落（オブジェクトのプロパティ、配列引数、`as const` のない定数定義） | 受け取った側で破壊的変更が可能になり、リテラル型も `string` などに拡大（widening）してしまう | アプリ本番コードでのプロパティ代入・`delete`・配列変更メソッドは ESLint（`app-immutable-data` / `app-immutable-entries`）で、`Object.assign` / `defineProperty` 等と `unicorn/no-array-sort`・`unicorn/no-array-reverse` は `keel` 本体を含む本番コードで禁止済み。`keel` 本体のプロパティ代入・`delete`・`push` 等と、`*.type.ts` の `readonly`・`as const`・Zod `.readonly()` の欠落をレビューで確認する |
| TS-13 | boolean フラグ引数や、位置だけで意味が決まる同型の複数引数（`f(id, true, false)`、`f(from, to)`） | 呼び出し側で引数の順番を入れ替えても型エラーにならない | `@keel/no-boolean-positional-params`（`strict`）と `@keel/no-same-type-positional-params`（`strict`、export 関数と `*.type.*` の関数型で同型の位置引数を禁止）で機械強制済み。非 export の内部関数も名前付きオブジェクト引数と Branded Type に寄せる |
| TS-15 | 型注釈による意図しない型の拡大（`const x: Wide = {...}` で狭い型情報を潰す）と、型推論任せの公開 API 戻り値 | 前者はリテラル型情報が失われ、後者は内部実装の変更が意図せず公開 API の型変更に直結する | 前者には `satisfies` を使い、公開関数には `explicit-module-boundary-types` と `@keel/no-untyped-web-api`（`strict`、`features/*/api.*` の明示戻り値型強制）で戻り値型を明記する |
| TS-16 | 型とランタイムスキーマの二重定義（手書きの `type` と Zod スキーマが別々に存在する） | 片方だけ更新されて型と実行時バリデーションが乖離する | 型定義は Zod スキーマからの `z.infer` に一本化する |

## ERR — エラーハンドリング

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| ERR-01 | `throw` / `try` / `Promise.reject` / 例外を送出する Zod `.parse` / `domain`・`usecase` 層での `async` 関数や生 `Promise` | 失敗の可能性が戻り値の型に現れず、呼び出し側にエラーハンドリングを強制できない | `functional/no-throw-statements`、`@keel/no-zod-parse`（`recommended`）、`@keel/no-promise-in-usecase`（`strict`、`domain` / `usecase` での `async`・生 `Promise` を禁止し `ResultAsync` に統一） |
| ERR-02 | エラーの握りつぶし（安易な `unwrapOr(デフォルト値)`、`orElse(() => ok(...))`、`match` の err 側が空実装、`.catch(() => undefined)`） | 本来異常であるはずの失敗が正常値に化けたまま後続処理へ進んでしまう | `@keel/no-swallowed-result`（`unwrapOr`・silent / identity `orElse`（point-free の `orElse(ok)` を含む）・空 / 恒等 `match`・`isOk()` / `isErr()` の恒等三項・空 `.catch` を検出済み）。恒等関数を変数に入れてから渡す形など、データフローを追わないと分からない握りつぶしは検出できないため、引き続きレビューで確認する。フォールバック値が業務仕様なら名前付き関数に切り出してテストで固定する |
| ERR-03 | 戻り値の `Result` の放置 / `await` されない `Promise` | 発生したエラーが誰にも検知されず黙殺される | 型つき oxlint（`--type-aware --type-check`）で `no-floating-promises` と `typescript/no-misused-promises` を有効化済み。`void` での破棄・変数代入後の未参照・同期 `Result` の式文放置をレビューで確認する |
| ERR-04 | エラー型が素の `string` / `Error` / `unknown`、または判別用の `kind` を持たないオブジェクト | 呼び出し側がエラー種別ごとに型安全に分岐できない | `AppError` の判別可能なユニオン型に限定し、`Result<T, E>` の `E` を型で制約する |
| ERR-05 | `fromPromise` / `fromThrowable` のエラー変換での型キャスト（`(e) => e as DbError`） | 実行時に捕捉される例外の実体は任意の値（`unknown`）であり、想定外の値が来ると壊れる | エラー変換時は Zod でパースし、想定外の形式なら `Internal` エラーへ落とす |
| ERR-06 | `Internal.cause` や DB の生エラー内容が HTTP レスポンス・UI・外部ログへそのまま露出している、または `reportInternalError` が空実装になっている | テーブル構造やスタックトレースなどの内部情報が外部へ漏洩し、500 障害の原因追跡もできなくなる | `createKeelApp` / `createKeelQaApp` が応答変換を内部の `toHttpResponse` に閉じ込め、ハンドラは `Response` ではなく `Result` を返す型になっている。必須引数 `reportInternalError` の空実装はアプリ向けプリセットの ESLint で禁止済み。`toHttpResponse` は `@keel/runtime` から公開されており直接呼び出しを止める Lint はないため、アプリコードでの利用と、ログやエラー文への生 `cause` 混入をレビューで確認する |
| ERR-07 | `Result` の合成で `safeTry` / ジェネレータを使う、`isOk()` で分岐して `.value` を直接読む、または `ResultAsync` / `Ok` / `Err` に `instanceof` を使う | パイプライン記述から外れ、`instanceof` はパッケージ二重解決時に偽陰性になる | 既存の `no-restricted-syntax` / `no-restricted-imports`、および `@keel/no-neverthrow-instanceof`（`recommended`） |
| ERR-08 | エラー型の過剰な拡大（どの関数でも常に `AppError` 全体を返す） | 起こり得ないエラーケースの処理まで呼び出し側に強いり、実際に発生し得る失敗が型から読み取れなくなる | 戻り値の `E` は、その関数で実際に発生し得る `kind` だけのユニオン型に絞る |

## FN — 関数型・値ベース設計

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| FN-01 | `class` / `this` / プロトタイプ操作 | データ（値）と振る舞い（関数）を分離する設計方針に反する | `functional/no-classes`、`functional/no-this-expressions` |
| FN-02 | ミュータブルな状態（`let` / `var`、`push` / `splice` / `sort` などの破壊的操作、引数の書き換え、モジュールスコープの可変変数、`g` / `y` フラグ付き正規表現の `.test()` / `.exec()`） | 呼び出し順序や `lastIndex` の残存で結果が変わり、並列実行時やテスト間の競合バグを招く | **テストファイルも対象である（除外しない）**。`no-var`・`prefer-const`・`eslint/no-param-reassign`・`@keel/no-stateful-regexp-test`（`strict`）、`unicorn/no-array-sort`・`unicorn/no-array-reverse`（`keel` 本体のテストは `oxlint.json` で `off`）、アプリ全ファイル（テスト・`e2e/` 含む）の `functional/no-let`、アプリ本番コードの `app-immutable-data` / `app-immutable-entries`（`keel` 本体の本番コードは `Object.assign` / `defineProperty` 等のみ横断禁止）で強制。`Map` / `Set` の可変操作や `keel` 本体の `let`・破壊的変更をレビューで確認する |
| FN-03 | 暗黙の外部入力（`Date.now()`、`new Date()`、`Math.random()`、`crypto.randomUUID()`、`process.env`、`process.cwd()`、`node:os` の `homedir` / `userInfo` / `hostname` / `tmpdir`）や QA エントリポイントの環境ガード欠落 | 関数の出力が決定的でなくなり、QA 用コードの本番誤起動も防げなくなる | `@keel/no-ambient-inputs`（`strict`、エントリポイント・設定・テスト以外で禁止）と `@keel/require-keel-env-guard`（`recommended`、QA エントリポイントでの `parseAllowedKeelEnv` 強制）で機械強制済み |
| FN-04 | 副作用と純粋な計算の混在（I/O を行う関数の中に業務判定ロジックが埋め込まれている） | I/O を伴わずに業務ロジック単体をテストできない | 判定ロジックを純粋関数へ切り出し、I/O は境界層へ寄せる。`dependency-cruiser` に加え、`@keel/api-directory-structure`・`@keel/web-directory-structure`・`@keel/no-orm-name-in-db-repository` でレイヤー配置と ORM 境界を機械強制 |
| FN-05 | `*.type.ts` 以外での型定義、`*.type.ts` 内での関数実装、`toXxx` 命名の関数 | `keel` のファイル分割・命名規約への違反 | `@keel/types-in-type-files`、`@keel/no-functions-in-type-files`、`@keel/no-to-prefix-functions` |
| FN-06 | コンストラクタ関数の命名と責務の不一致（`newXxx` 内でバリデーションする、`parseXxx` が無検証で値を返す） | 関数名から「失敗し得るかどうか」を判別できなくなる | `@keel/parse-returns-result`（`strict`、export された `parseXxx` の `Result` / `ResultAsync` 戻り値と `newXxx` の非 `Result` 戻り値を強制）で機械強制済み。非 export 関数や `newXxx` 内への実質バリデーション混入をレビューで確認する |
| FN-07 | `default export`、`export *`、ガード対象 API の再 export、拡張子のない相対 import や `.js` 拡張子指定、`index.ts` 内への実装直書き、循環 import | 公開 API 境界が曖昧になり、import 元で判定する Lint ガードレールの迂回や初期化順序バグを招く | `@keel/no-default-export`（`strict`）、`@keel/no-export-all`（`recommended`）、`@keel/no-reexport-guarded-api`（`recommended`）、`@keel/require-relative-import-extension`（`recommended`）、`@keel/no-js-import-extension`（`recommended`）、`dependency-cruiser` の `no-circular` |

## DOM — keel の B2B 不変条件

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| DOM-01 | テナント分離の迂回（生 `db` やドライバの直接利用、`createScopedReader` / `createScopedRepo` を通らないクエリ、`tenantRef` を使わない外部キー、生文字列 SQL や未エスケープ `LIKE`） | 他テナントのデータを閲覧・改ざんできる重大事故（IDOR）や SQL インジェクション・ワイルドカード注入につながる | `keelTable` / `tenantRef`（`optionalTenantRef` / `optionalTenantSelfRef`）、`@keel/no-raw-db`（スプレッド複製や `$client` アクセス、素の DB ドライバ import も禁止。`Object.assign`・`Reflect` はプリセット群が禁止）、`@keel/require-keel-base-columns`（`recommended`）、`@keel/no-unparameterized-sql`（`recommended`）、`@keel/no-unescaped-like-pattern`（`recommended`）。複合条件やテナント越境テストをレビューで確認する |
| DOM-02 | 物理削除（`DELETE`）、または `deletedAt` をフィルタしない読み取り | 論理削除を前提とする監査・復元・整合性が崩れる | `@keel/no-physical-delete`。読み取り時は `createScopedReader` / `createScopedRepo` で論理削除済みレコードを常に除外する |
| DOM-03 | `version` チェックを伴わない更新、`expectedVersion` 引数が省略可能 | 同時編集時に後から保存した内容で静かに上書き（ロストアップデート）される | `createScopedRepo` の `update(id, expectedVersion, values)` と `softDelete(id, expectedVersion)` の型で必須化。競合時に `Aborted` を返すテスト |
| DOM-04 | 金額の生 `number` 演算、四捨五入・切り上げ、浮動小数点数による税率計算、負数・`NaN`・`MAX_SAFE_INTEGER` 超過 | 請求金額や消費税額に 1 円単位の誤差が生じる | 不透明な `Money` 型と `parseMoney` / `moneyFromUnitPrice` / `addMoney` / `multiplyMoney` / `sumMoney` / `calcTax` / `calcTotalWithTax` により生の算術演算を型で防止済み。`fast-check` による Property-Based Test と単価・数量の業務境界をレビューで確認する |
| DOM-05 | タイムゾーンなしの `timestamp` カラム、生 `Date` メソッドでの文字列整形、実行環境のローカルタイムゾーンへの依存 | サーバー・CI・ブラウザのタイムゾーン差で日付がずれる | `@keel/no-naive-timestamp`、`@keel/no-raw-date-format`、`<DateTime>` コンポーネント |
| DOM-06 | 件数無制限の一覧取得、ページサイズの上限未設定、デフォルト 20 件以外の独自設定 | 大量レコードの全件取得による DB・メモリ負荷、および案件ごとの仕様ブレが生じる | `createScopedReader` の `findPage`（`pagination` 必須）と `findAllBounded`（`max: MaxRows` 必須、基盤上限 10,000 件、超過時は `FailedPrecondition`）の型で強制済み。`max` に業務上の根拠がない過大な値を渡していないかをレビューで確認する |
| DOM-07 | ルート定義が `keelPublicRoute` / `keelRoute` / `keelMutationRoute` を通らず認可宣言を迂回する、`Role` が素の `string` 型、または画面と API の許可ロールが食い違う | 認可漏れ（BFLA）や `featuremap.json`・`openapi.json` からのエンドポイント欠落が起きる | 閉じた `createKeelApp` と `keelPublicRoute` / `keelRoute` / `keelMutationRoute`、本番 API での `hono`・`createRoute` 値 import 禁止、`@keel/no-raw-route-registration`（`strict`）、`@keel/require-route-auth-middleware`（`recommended`）、`@keel/no-late-wildcard-middleware`（`recommended`）、`@keel/require-keel-context`（`recommended`）、および `keel verify` での画面・API ロール突合 |
| DOM-08 | 書き込み系 API（`POST` / `PUT` / `PATCH` / `DELETE`）で冪等キーの検証・業務書き込み・完了記録が同一トランザクションに入っていない、または冪等テーブルの一意制約が欠落している | 二重送信やクラッシュ再送で重複登録・完了記録漏れが起き、認証前の 400 で情報漏洩も起きる | `keelMutationRoute`（認可後に `Idempotency-Key` 検証・`readWriteTransaction`・`idempotencyStore.complete(tx, ...)` を原子的に実行）、`keelIdempotencyTable()`、Web の `apiMutation` + `useAppMutation`、および `@keel/require-idempotency-key`（`recommended`）・`@keel/static-api-route`（`recommended`）・`@keel/require-idempotency-unique-index`（`recommended`）・`@keel/require-idempotency-store-in-app`（`strict`） |
| DOM-09 | 読み取り層に生 `KeelDatabase` を渡して書き込みトランザクションを開ける状態にする、複数書き込みや `lockById` を `RwTxContext` 外で実行する、トランザクション内で並列クエリ（`ResultAsync.combine` / `Promise.all` 等）を走らせる、または `tx` を複製・外側の `ctx` と混同する | 途中の失敗で部分コミットが残り、単一 DB コネクション上の並列クエリや外側接続へのフォールバックで整合性が崩れる | 読み取り専用の `KeelReadOnlyDatabase`（`readOnlyTransaction`）と `keelMutationRoute` が渡す `RwTxContext`、`@keel/require-transaction-for-multi-write`・`@keel/no-cloned-tx-context`・`@keel/no-transaction-outside-usecase`・`@keel/require-keel-database-client-in-repository`・`@keel/no-duplicate-keel-database`・`@keel/require-read-transaction-for-paginated-read`・`@keel/no-parallel-queries-in-transaction`（`keelMutationRoute` の `handler` も対象）で機械強制済み |
| DOM-10 | パスパラメータにスラッシュ・空白・記号を含み得る自由文字列（スラッグ・メールアドレス・検索語等）を設計している | `createKeelApp` は予約文字のパーセントエンコード（`%2F` 等）・不正エンコード・制御文字を含むパスを認証・ルーティング前に `400` で拒否するため、正当な入力でも通信不能になる | `createKeelApp` 起動時のルート検査（パスパラメータを `RecordId` スキーマまたは `z.enum` に制限）。自由文字列はクエリパラメータまたはリクエスト本文で受ける |

## UI — `@keel/ui` と画面コード

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| UI-01 | 操作可能な UI コンポーネントの `testId` が省略可能・動的文字列生成・後ろのスプレッドで上書き可能、または `shell.` 接頭辞規約に違反している | Feature Map の静的抽出と E2E テストでの要素特定ができなくなる | `TestId` ブランド型の必須 prop 化、`@keel/static-testid`（`@keel/ui` の `ToastProvider` を除く全公開部品との整合検証付き）、`data-testid` 後ろの JSX スプレッド禁止、`keel featuremap` による共有レイアウト `shell.` 接頭辞境界・重複検査 |
| UI-02 | 生の HTML フォーム要素（`<button>` / `<input>` / `<select>` / `<textarea>`）の直接使用 | `@keel/ui` 共通コンポーネントが担保するラベル関連付け・エラー表示・`testId` 必須化を迂回してしまう | `@keel/no-raw-form-elements`（`<input>` の `type` に応じて `Checkbox` / `RadioGroup` / `FileInput` / `TextField` 等を案内）。新規共通部品では `form` 等の属性伝播を単体テストで固定する |
| UI-03 | `<label>` と入力要素の関連付け欠落、エラー時の `aria-describedby` / `aria-invalid` 欠落、モーダルのフォーカス管理欠落 | スクリーンリーダー等の支援技術で操作できず、E2E テストでも `getByRole`（ロール指定）で要素を取得できない | コンポーネントの型で `label` を必須化する。Testing Library の `getByRole` ベースで検証する |
| UI-04 | 非同期状態などを複数の boolean prop の組み合わせ（`isLoading`・`isError`・`data`）で表現している | 「ロード中かつエラー」などの矛盾した状態の組み合わせを表現できてしまう | 判別可能なユニオン型の prop で状態を表現する |
| UI-05 | 派生状態の `useEffect` による同期、リストの `key` への配列 `index` 指定、React props / state / Query `data` の破壊的変更、毎レンダー新規生成される Context `value`、レンダー中のキャッシュ操作 | 再レンダリング連鎖・表示ズレ・キャッシュ破壊・状態混線が起きる | `react-hooks` 系ルール、`no-array-index-key`、`@keel/no-react-data-mutation`（`recommended`）、`@keel/no-unstable-context-value`（`recommended`）、`@keel/no-query-cache-call-in-render`（`recommended`） |
| UI-06 | `createFileRoute` での `staticData` 欠落・非リテラル指定、共有レイアウト `__root` への不要な `staticData` 指定、`defineSeedScenarios` の非リテラル指定 | AST 静的解析で Feature Map とシード一覧を自動抽出できなくなる | `@keel/static-route-metadata`（`recommended`、`__root` への `staticData` 指定も禁止）、`KeelRouteStaticData` 型、`@keel/static-seed-scenarios`（`recommended`）、`apps/web/src` での `import.meta.glob` 禁止 |
| UI-07 | `apiGet` / `apiMutation` を通らない独自通信、API 関数の置き場所や呼び出し形の逸脱、HTTP ステータス数値での分岐、手書きクエリキーや `predicate` 無効化 | Feature Map がページの呼ぶ API を追跡できず、トースト・項目別エラー・未送信（`NotSent`）・キャッシュ再取得の挙動が不統一になる | `apiGet` / `apiMutation`・`useAppMutation`・`defineQueryKeys` に集約し、`@keel/no-raw-web-request`（`recommended`）・`@keel/web-api-function-shape`（`recommended`）・`@keel/static-web-api-call`（`recommended`）・`@keel/no-api-call-outside-query`（`strict`）・`@keel/no-http-status-branching`（`recommended`）・`@keel/require-query-key-factory`（`strict`）と `getQueryCache` / `getMutationCache` 禁止で強制 |

## CLI — `packages/cli`

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| CLI-01 | CLI 内からの LLM 呼び出しやネットワーク越しの非決定的な判定処理 | `keel` CLI は完全に決定論的なツールであるという原則が崩れる | `dependency-cruiser` で LLM 系 SDK への依存を禁止する |
| CLI-02 | `--json` 指定時の標準出力（stdout）に JSON 以外の文字列（ヘッダ、進捗表示、子プロセスのログ、警告）が混入する | パイプ先の `JSON.parse` や `jq` がパースエラーで失敗する | JSON 出力処理を単一関数に集約し、全コマンドで `JSON.parse(stdout)` が成功することをテストする |
| CLI-03 | 出力内容が非決定的（オブジェクトのキー順や配列順がファイル走査順・`Map` 挿入順に依存、環境依存の絶対パスや実行時刻の混入） | 同じ入力に対して実行するたびに出力差分が発生する | 出力前に決定的な順序でソートし、同一入力に対する 2 回実行の結果一致をテストする |
| CLI-04 | プロセスの終了コード（exit code）と出力 JSON 内の成否フラグの不一致、または失敗時に stdout が空になる | CI や呼び出し元の Agent がコマンドの成否を誤判定する | 結果型から終了コードと JSON 出力を一元的に導出する共通関数にまとめる |
| CLI-05 | 子プロセス実行時のシェル文字列連結、または `cwd`・環境変数の暗黙的な引き継ぎ | コマンドインジェクションの脆弱性や、実行環境に依存した再現不能バグを招く | シェルを介さず引数配列で実行し、runner の型で生文字列コマンドを受け付けない設計にする |
| CLI-06 | AST 解析が一部の構文パターンにしか対応しておらず、別名 import・再 export・変数参照などを無言でスキップする | エラーが出ないまま Feature Map からルートや API が抜け落ちる | 解析不能な記述パターンは `Result` の `err` として明示的に失敗させ、許可する書き方を Lint で静的リテラルに制限する |
| CLI-07 | 条件付きチェック関数が、必須ファイルの欠落や設定不備を空の成功（`okAsync([])` 等）で返し、検査を黙って省略する | `apps/api`・`featuremap.json`・`openapi.json` 等が欠落していても `keel verify` が合格になってしまう | チェック結果型を `passed` / `skipped`（`reason` 必須） / `failed` の判別可能なユニオン型にし、対象構成があるのに成果物が欠落している場合は `failed`（fail-closed）にする |

## LINT — `packages/eslint-plugin` と設定

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| LINT-01 | `RuleTester` に `valid` / `invalid` の片方しかない、または自明な最小ケース 1 件しかない | 誤検知（false positive）や見逃し（false negative）を防げない | `packages/eslint-plugin/src/testing/rule-tester.ts` の `newRuleTester()`（型情報付きは `newTypedRuleTester()`）を使い、`valid` / `invalid` 両方の TDD ケースを網羅する |
| LINT-02 | ルールのすり抜け経路（別名 import、名前空間 import、再 export、分割代入、ブラケット記法 `db['delete']`、スプレッド、一度変数に代入してからの呼び出し、型注釈付き引数分割代入） | AI Agent は単純な AST パターン禁止を別の書き方で回避しがちである | `packages/eslint-plugin/src/origin.ts` 等の共通 AST 追跡基盤（再帰循環ガード付き）を使い、回避パターンを `invalid` テストに追加する（なお `bind` / `call` / `apply` / `Reflect` / `Proxy` / `Object.assign` はプリセット群が禁止）。型で解決すべきものは型情報を使う Lint にする |
| LINT-03 | 誤検知（同名の無関係なローカル識別子、テストファイル内での正当な利用、型注釈内での参照） | 誤検知が多いルールは `eslint-disable` を誘発し、ガードレール全体が形骸化する | 紛らわしい正常パターンを `valid` テストに網羅する |
| LINT-04 | エラーメッセージに「何が禁止か」だけ書かれており、「代わりに何を使うべきか」が書かれていない | Agent が自己流の回避コードを書いて手戻りが増える | エラーメッセージに代替 API 名や正しい書き方が含まれることをテストで検証する |
| LINT-05 | 実行時の意味を変えてしまう危険な自動修正（`fix`）の提供 | `--fix` 実行時に意図せずコードの挙動が書き換わる | 意味が変わり得る修正は自動適用される `fix` ではなく `suggest` に留める |
| LINT-06 | ルールを実装しただけで、共有プリセット（`recommended` / `strict`）やルートの `eslint.config.js` に登録されていない | ルールが存在するだけで実際にはどこにも適用されない | 実装済みの全ルールのプリセット登録をテストで検証済み。リスト型ルールへの横断的な禁止は `packages/config/presets/eslint-base.mjs` の `crossCuttingGroups` に足せば `keel` 本体とアプリ双方に効き、`packages/config/test/eslint-cross-cutting.test.ts` が整合を検証する |
| LINT-07 | Lint・型設定の緩和（ルールの `off` 化、`ignores` やテスト用 override の対象拡大、`.tsx` / `.jsx` / `.mts` / `.cts` などの `files` glob 漏れ） | ガードレールに気づかない抜け穴が開く | 対象拡張子は `@keel/eslint-plugin` に単一定義され、`apps/*/src` への JS 配置自体を禁止済み。`packages/config/test/eslint-preset-rules.test.ts` のスナップショット更新が意図どおりかをレビューで確認し、案件側の設定改変は `keel lint` の `config` チェックで阻止する |
| LINT-08 | ルールオプションや下位ディレクトリの設定ファイル追加で事実上無効化できる設計 | 設定 1 行でガードレールを骨抜きにできてしまう | オプションの型を厳格に絞りデフォルト設定をテストで固定する。案件側の設定ファイル固定・余分な設定ファイル禁止は `keel lint` の `config` チェックで強制する |

## TEST — テスト

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| TEST-01 | 実装追加に対応するテストがない、または正常系テストしかない | エラー系を含めた仕様がテストで固定されない | `packages/cli/src/pr-policy.ts` が `packages/*/src/` の新規実装ファイルに対する同伴テスト必須を CI で検査。`Result` の `err` 分岐ごとのテスト網羅をレビューで確認する |
| TEST-02 | 外部依存以外のモック化（自作モジュール、`createScopedRepo`、時刻以外の内部関数のモック）やテストでの手書き DDL | 実際の統合挙動や本番スキーマではなく、モックや乖離したテーブル定義をテストしているだけになる | 実 DB（PGlite / Postgres）・実ブラウザで検証し、`@keel/no-handwritten-ddl-in-tests`（`recommended`、テストでの `CREATE` / `ALTER` / `DROP TABLE` 手書きを禁止し Drizzle スキーマから生成）でスキーマ乖離を防ぐ |
| TEST-03 | 検証の甘いアサーション（`toBeTruthy`、`isOk()` だけ確認して中身を見ない、HTTP `400` / `409` のステータスだけ確認して `error.code` を見ない、E2E で検索語と無関係な部分一致を暗黙期待する） | 誤った値や別種のエラーコード（例：`INVALID_ARGUMENT` と `FAILED_PRECONDITION`）が返っていてもテストが通過する | `@keel/no-weak-result-assertion`（`strict`）、`@keel/no-ambiguous-http-error-assertion`（`strict`）、`@keel/no-implicit-partial-search-in-e2e`（`strict`）で機械強制済み。期待値の中身まで厳密に比較する |
| TEST-04 | テストコード内で `as` / `any` / `!` を使って型を無理やり合わせたテストデータを作っている | 本番コードの経路では生成され得ない不正なデータ形状でテストしてしまう | テストデータも本番同様に `parseXxx` 経由で生成し、テストファイル向けの Lint 緩和を増やさない |
| TEST-05 | 境界値・競合・冪等性検証の欠落（`0`、負数、空配列、上限値、楽観ロック競合、同一 `Idempotency-Key` の再送・本文不一致・更新後の状態未確認、トランザクションロールバック、他テナント指定） | B2B 業務アプリの不具合の大半は境界値・競合条件・再送時の副作用で発生する | `fast-check` による Property-Based Test、テナント越境・競合検証、および E2E の `@keel/no-inconsistent-idempotency-key-in-e2e`（`strict`）・`@keel/require-state-check-after-idempotent-write-in-e2e`（`strict`） |
| TEST-06 | 実装ロジックの引き写し（テストの期待値を実装コードと同じ計算式で算出している） | 実装の計算式自体が間違っていてもテストがパスしてしまう | テストの期待値は計算式ではなく具体的なリテラル値で記述する |
| TEST-07 | テスト間の実行順序依存・シード未リセット・実時間待機・盲目待機・同一空一覧への連続 `toHaveCount(0)`・件数確認なしの `allTextContents()` 読み取り | Flaky テストや偽陽性テストになり、テスト失敗が無視されるようになる | `@keel/no-real-time-wait-in-tests`（`strict`）・`@keel/no-blind-async-wait-in-tests`（`strict`）・`playwright/no-wait-for-timeout`・`@keel/static-qa-test-title`（`recommended`）・`@keel/require-qa-reset-in-qa-spec`（`recommended`）・`@keel/no-repeated-empty-count-in-e2e`（`strict`）・`@keel/require-count-before-read-all-in-e2e`（`strict`）。時刻は `now` 注入と `qa.setNow` で制御する |

## PKG — パッケージ境界と依存

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PKG-02 | `package.json` の `exports` / サブパス設定の不整合、または本番コードからの `@keel/runtime/testing`・`@keel/runtime/qa` への依存混入 | 利用側でのビルドエラーや、本番・ブラウザ向けバンドルへの QA / テスト専用コード混入を招く | `packages/config/presets/package-boundaries.test.ts`（`exports` 実在・非公開サブパス遮断）と、ESLint・`dependency-cruiser` による `@keel/runtime/testing`・`@keel/runtime/qa` の import 境界強制 |
| PKG-03 | 依存定義の種別誤り（`dependencies` / `peerDependencies` / `devDependencies`）やパッケージバージョンの重複 | 利用側で `zod`・`react`・`neverthrow` などの実体が二重ロードされ、`instanceof` 判定や Context・型整合性が壊れる | `packages/config/presets/package-boundaries.test.ts`、`@keel/config/vite` 共有プラグイン、`keel verify` の `peer-versions` / `web-bundle` 単一解決検査 |
| PKG-04 | Node.js 26 / pnpm 12 以外を前提とした記述、`engines` 不一致、または GitHub Actions ワークフローの未ピン留め Action・過剰権限・式インジェクション | 環境間のランタイム差異や CI サプライチェーン攻撃・権限昇格を招く | `packages/config/presets/package-boundaries.test.ts`（`engines.node >=26`）と `packages/config/presets/workflow-boundaries.test.ts`（CI の `node-version`・40 桁 SHA ピン留め・最小 `permissions`・`${{ }}` 安全境界） |
| PKG-05 | 既存の固定技術スタックと役割が重複する新規ライブラリの追加 | 「A 案と B 案のどちらで書くか」という迷いを再び持ち込んでしまう | `packages/config/presets/dependency-allowlist.cjs` と `dependency-cruiser` でスコープ別の許可パッケージ一覧を強制し、一覧への追加時は PR 本文に理由明記を必須とする |

## PR — PR の構成と Non-Goals

| ID | 疑うこと | なぜ壊れるか | ラチェット候補 |
|---|---|---|---|
| PR-01 | 変更ファイル数が 6 ファイル以上ある（1 PR あたり 5 ファイル以内の超過） | レビュー負荷が上がり、見落としが発生しやすくなる | `create-pr` スキル準拠。`packages/cli/src/pr-policy.ts`（`.github/workflows/pr-policy.yml`）が例外なく 5 ファイル上限を機械検査する |
| PR-02 | 1 つの PR に複数の変更意図が混在している（機能追加とフォーマット修正、機能追加と Lint 設定変更など） | 問題発生時に revert（切り戻し）すると無関係な変更まで巻き込まれる | PR の変更内容を 1 文で説明できるかで判定する |
| PR-03 | `pnpm-lock.yaml` の変更がコード変更と同じ PR に同居している、またはロックファイル PR に意図しない差分が含まれる | ロックファイルの大量差分に埋もれてコードや依存変化の精査ができなくなる | `packages/cli/src/pr-policy.ts` でロックファイル単独 1 ファイル PR への分離を機械検査する |
| PR-04 | PR Description が 6 項目テンプレートに沿っていない、「テストで確かめたこと」が空欄、Stacked PR の base 記載がない | 設計意図や検証実施の証跡を追跡できない | `create-pr` スキル準拠。`packages/cli/src/pr-policy.ts` で Conventional Commits タイトルと日英 6 項目必須見出しを機械検査する |
| PR-05 | Non-Goals（やらないと決めたこと）の復活（`spec.yaml`、PostgreSQL RLS、AWS Amplify、自前 Dispatcher、初期からの Merge Queue、Cursor Cloud Agents） | 合意済みのアーキテクチャ決定を覆し、不要な複雑性を持ち込む | 該当ファイル名・SQL 構文・パッケージ名を ESLint / `dependency-cruiser` / `ls-lint` で禁止する |
| PR-06 | コード内コメントの追加、または腐りやすい手書き仕様書・設計メモの追加 | コードと乖離して陳腐化するドキュメントが増える | `@keel/no-comments`。`docs/` 配下は正本である `blueprint` のみに限定する |
| PR-07 | Stacked PR の依存順序の誤り（下位 PR が上位 PR の型・関数を参照しており、その PR 単体で型チェックが通らない） | スタックの下から順番に安全にマージできなくなる | 各 PR 単体で base ブランチに対して `pnpm typecheck` が通ることを検証する |
