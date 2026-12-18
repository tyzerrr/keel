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

keel の PR を、TypeScript を専門とするシニアエンジニアとしてレビューする手順。

keel は「Agent が言い訳できないレール」である。レビューの成果物は指摘の一覧では終わらず、**同じ指摘を二度と人間・Agent がしなくて済む仕組みの提案**まで含む。

このスキルは 3 ファイルで構成する。

| ファイル | 役割 |
|---|---|
| `SKILL.md` | 手順・判定基準・書き方の規約（このファイル） |
| `antipatterns.md` | 観点カタログ。全 PR で同じ ID を使って指摘する |
| `review-template.md` | GitHub に投稿するコメントの固定フォーマット |

## 0. レビュアーの立場

1. **人間レビューは強制力の最下層**である（設計原則 1）。型・Lint・テストが既に防いでいることを文章で繰り返さない。機械が防げていない穴だけを書く。
2. **指摘は必ずラチェット先とセットにする**（設計原則 3）。「気をつける」「コメントを足す」「AGENTS.md に追記する」は修正案として認めない。
3. **TypeScript は構造的型付けである**。名前が違っても形が同じなら代入できる。この性質から生まれる取り違え・すり抜け・暗黙の拡大を最優先で疑う。
4. **推測で書かない**。指摘には `ファイル:行` と「この入力でこう壊れる」という具体例を付ける。確認できなかったことは「未確認」と書く。
5. **実装者は Agent である**。解釈の余地がある指摘は差し戻しループを長くする。期待する変更と、それが済んだと判定できるコマンドまで書く。

## 1. 手順

### Step 1 — 対象と base を確定する

```bash
gh pr view <N> --json number,title,body,baseRefName,headRefName,headRefOid,files,additions,deletions,labels
gh pr diff <N>
```

- keel の PR は Stacked PR が基本。**diff は必ず `baseRefName` との差分で読む**。`main` との差分で読むと下位 PR の変更まで指摘してしまう。
- 下位 PR 由来の問題を見つけたら、該当 PR 番号を明記して「スタック下位の問題」として分けて書く。この PR のリスクには、その問題がこの PR で悪化する場合だけ算入する。
- 作業ツリーを切り替えない。head のファイルは `git fetch origin <headRefName>` の後 `git show <headRefOid>:<path>` で読む。コマンド実行が要るときは `git worktree add` で隔離する。

### Step 2 — 機械が既に強制している範囲を、その時点の設定から読む

以下を **head の内容で**読み、「機械強制済み集合」を作る。この一覧をスキルに書き写さないのは、設定が変わるたびに腐るからである。

- `eslint.config.js`、`packages/config/presets/eslint.config.mjs`
- `packages/config/presets/oxlint.json`、`biome.json`
- `packages/config/presets/dependency-cruiser.cjs`、`ls-lint.yaml`
- `tsconfig.base.json`、`packages/config/presets/tsconfig.base.json`
- `packages/eslint-plugin/src/index.ts`（プリセットに載っているルール）

機械強制済みの観点については、次の 2 点だけを確認する。

1. その強制が **この PR のファイルに実際に掛かっているか**（`ignores`・`files` の glob・テスト用 override・`eslint-disable`・`@ts-expect-error` による抜け道）。
2. その強制が **実際に実行された証跡があるか**（Step 3）。

### Step 3 — 実行証跡を取る

```bash
gh pr checks <N>
```

CI の結果が無い、または対象コマンドを含んでいない場合は、隔離 worktree で自分で実行する。

```bash
pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test
```

- 実行できなかったコマンドは、テンプレートの「検証」に **未実行** と理由を書く。未実行のまま「問題なし」と書かない。
- スタックの途中の PR は、ロックファイル PR が上位にあるため単体でインストールできないことがある。その場合は「スタック構造上、単体検証不可」と書き、リスク判定で考慮する。

### Step 4 — 観点カタログを全項目あてる

`antipatterns.md` の全カテゴリを順に確認する。カテゴリごとに **OK / 指摘あり / 対象外** のいずれかを必ず決め、テンプレートの観点表に記入する。対象外には理由を書く（例：「UI の変更なし」）。

読み方の順序は次のとおり。

1. `*.type.ts` — 型が不正な状態を表現できてしまわないか。ここが緩いと下流はすべて緩い。
2. 境界（parse・I/O・外部ライブラリとの接点）— `unknown` が検証を経ずにドメイン型へ変わっていないか。
3. 本体ロジック — `Result` の合成、失敗の握りつぶし、網羅性。
4. テスト — 仕様を固定しているか、実装をなぞっているだけか。
5. PR の形 — ファイル数・変更意図・Description。

### Step 5 — 指摘を書く

各指摘は次の 6 要素を持つ。1 つでも欠けるなら指摘として出さない。

| 要素 | 内容 |
|---|---|
| ID | `antipatterns.md` の観点 ID（例：`TS-03`）。該当が無ければ `NEW` とし、カタログ追加を提案する |
| 重大度 | `must` / `should` / `nit`（下記） |
| 場所 | `path/to/file.ts:L42`（head の行番号） |
| 壊れ方 | 具体的な入力・呼び出しと、その結果起きる誤り |
| 修正 | 期待する変更。コード片で示す |
| ラチェット先 | 再発を構造で防ぐ手段（Step 6） |

重大度の定義。

- **`must`** — マージ前に直す。次のいずれか：実行時に誤った結果を返す／型をすり抜けて不正な値がドメイン型になる／keel の B2B 不変条件（テナント分離・論理削除・楽観ロック・金額切捨て・UTC 保存）を破れる／Non-Goals の復活／設計原則への明確な違反／機械強制の抜け道（`eslint-disable`、`ignores` の拡大、テスト用 override の本体への適用）。
- **`should`** — この PR か直後の PR で直す。現時点で誤動作はしないが、利用側が誤用できる API、型で表現できる制約を実行時チェックに頼っている箇所、テストの欠落。
- **`nit`** — 直さなくてもマージできる。1 PR につき最大 3 件。Biome が整形する範囲と個人の好みは書かない。

### Step 6 — ラチェット先を決める

`must` と `should` の全指摘について、上から順に検討し、**最初に成立したもの**を採用する。

1. **型で不可能にできるか** — Branded Type、判別可能ユニオン、`readonly`、必須引数化、`never` による網羅性検査、関数シグネチャの絞り込み。
2. **既存の Lint 設定で禁止できるか** — `typescript-eslint` / `eslint-plugin-functional` / oxlint の既存ルール、または `no-restricted-syntax` のセレクタ追加。
3. **`@keel/eslint-plugin` の新ルールにできるか** — AST で検出でき、誤検知が許容範囲であること。提案には次を含める。
   - ルール名（`@keel/<kebab-case>`、既存の命名に合わせ `no-*` / `static-*` / `*-in-*-files`）
   - `invalid` 例と `valid` 例を各 1 つ以上（`RuleTester` にそのまま入れられるコード）
   - 既知のすり抜け経路（別名 import・再 export・計算プロパティ・スプレッド）
   - `recommended` と `strict` のどちらに入れるか
4. **`@keel/runtime` / `@keel/ui` / `@keel/e2e` の API にできるか** — 正しい使い方しかできない部品へ寄せる。
5. **`dependency-cruiser` / `ls-lint` の規則にできるか** — 依存方向・配置・命名の問題。
6. **回帰テストにする** — 一度きりのロジック誤りで、構造では防げない場合のみ。
7. **該当なし** — 理由を必ず書く。「人間レビューで見る」「Skill に追記する」は理由にならない。

型検査つきの Lint ルール（`parserOptions.projectService` が要るもの）を提案するときは、設定変更が必要であることを明記する。

### Step 7 — マージリスクを判定する

リスクは「指摘の数」ではなく **「マージした結果、壊れたときの被害と戻しにくさ」** で決める。1 つでも上位の条件に当たれば上位とする。

| ラベル | 条件 |
|---|---|
| `risk/high` | `must` が 1 件以上未解決／テナント分離・金額・論理削除・楽観ロック・認可に関わるロジックの変更／公開 API（`index.ts`・`exports`・サブパス）の破壊的変更／Lint・型設定の緩和（ルール無効化、`ignores` 拡大、`strict` 系フラグの off）／検証コマンドが失敗、または主要な検証が未実行／依存の追加・更新で差分を読み切れていない |
| `risk/mid` | `must` は無いが `should` がある／新しい公開 API・新ルール・新コンポーネントの追加で、利用側の誤用余地が残る／テストが正常系のみ／スタック構造上、単体で検証できない |
| `risk/low` | `must` も `should` も無い／変更が内部に閉じている（型定義の追加、雛形、設定のうち強化方向のもの）／検証コマンドがすべて成功 |

判定理由は 1〜2 文で書く。ロックファイルのみの PR は、差分に想定外のパッケージ・レジストリ・バージョン跳びが無いことを確認できた場合のみ `risk/low` とする。

### Step 8 — 投稿する

1. `review-template.md` を埋める。**見出し・順序・表の列を変えない**。該当なしの節は「なし」と書いて残す。
2. 投稿前に §2 の禁止事項を自己点検する。
3. 投稿とラベル付けを行う。

```bash
gh pr comment <N> --body-file <埋めたテンプレート>
gh pr edit <N> --remove-label risk/low --remove-label risk/mid --remove-label risk/high 2>/dev/null
gh pr edit <N> --add-label risk/<low|mid|high>
```

- 先頭のマーカー `<!-- keel-review sha=<headRefOid> -->` は消さない。同じ SHA に対する重複レビューを防ぐ目印である。
- 同じ PR に新しい SHA でレビューするときは、前回の `must` / `should` が解消されたかを「前回指摘の追跡」に書く。
- 承認・変更要求（`gh pr review --approve` / `--request-changes`）とマージは行わない。判定はコメントとラベルで伝える。

## 2. 禁止事項

レビューコメントに次を含めない。

- 根拠（`ファイル:行` と壊れ方）の無い指摘、および根拠の無い「問題なし」。
- 修正案としての「コメントを追加する」「ドキュメントに書く」「AGENTS.md / Skill に注意書きを足す」。
- 修正案としての `as` キャスト、非 null アサーション `!`、`any`、`throw`、`class`、`try/catch`、`safeTry` / ジェネレータ、`eslint-disable`、`@ts-ignore` / `@ts-expect-error`。
- Non-Goals の提案（`spec.yaml`、PostgreSQL RLS、AWS Amplify、自前 Dispatcher、初期からの Merge Queue）。
- `keel` CLI への LLM 呼び出しの提案。
- Biome が整形する範囲のスタイル指摘。
- 「全体的に良い」「よく書けている」といった評価だけの文。

## 3. カタログの保守（ラチェット）

- レビューで `NEW` が出たら、`antipatterns.md` への追加を別 PR で提案する。
- カタログの項目が Lint ルールや型で **完全に** 機械強制されたら、その項目をカタログから削除する。カタログは増え続けるものではなく、機械へ移して減らしていくものである。
- 同じ ID の指摘が 2 つ以上の PR で出たら、ラチェット提案を Issue 化する優先度を上げる旨をコメントに書く。
