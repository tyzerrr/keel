import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from '../testing/bypass-matrix.ts';
import { newRuleTester } from '../testing/rule-tester.ts';
import { noEventReadInDeferredCallbackRule } from './no-event-read-in-deferred-callback.ts';

const ruleTester = newRuleTester();

const PAGE = '/repo/apps/web/src/features/members/pages/MembersPage.tsx';
const REACT = "import { startTransition, useCallback, useState, useTransition } from 'react';";
const STATE = "const [draft, setDraft] = useState({ name: '' });";

const inUpdater = [{ messageId: 'noEventReadInStateUpdater' }] as const;
const afterAwait = [{ messageId: 'noEventReadAfterAwait' }] as const;

const page = (body: string): string =>
  `${REACT} export const MembersPage = (props) => { ${STATE} const [isPending, startSaving] = useTransition(); ${body} };`;

const withAttribute = (attribute: string): string => page(`return <input ${attribute} />;`);

const withHandler = (body: string): string => withAttribute(`onChange={(event) => { ${body} }}`);

const withAsyncHandler = (body: string): string =>
  withAttribute(`onChange={async (event) => { ${body} }}`);

const TRANSITION_CALLS = ['startTransition', 'React.startTransition', 'startSaving'] as const;
const withTransition = (body: string): string =>
  `import * as React from 'react'; ${withHandler(body)}`;

const HANDLER_PRELUDE = `${REACT} export const MembersPage = () => { ${STATE} return <input onChange={(event) => {`;
const HANDLER_END = '}} />; };';
const setNameTo = (expression: string): string =>
  `setDraft((prev) => ({ ...prev, name: ${expression} })); ${HANDLER_END}`;

ruleTester.run('no-event-read-in-deferred-callback', noEventReadInDeferredCallbackRule, {
  valid: [
    {
      name: '同期の部分で取り出した値を更新関数で使える',
      filename: PAGE,
      code: withHandler(
        'const value = event.currentTarget.value; setDraft((prev) => ({ ...prev, name: value }));',
      ),
    },
    {
      name: '同期の部分で取り出した値を await の後で使える',
      filename: PAGE,
      code: withAsyncHandler(
        'const value = event.currentTarget.value; await save(); setDraft({ name: value });',
      ),
    },
    {
      name: '同期の部分で分割代入した要素を更新関数で読める',
      filename: PAGE,
      code: withHandler(
        'const { currentTarget, target: el } = event; setDraft((prev) => ({ ...prev, name: currentTarget.value + el.value }));',
      ),
    },
    {
      name: '引数の位置で分割代入した要素を更新関数で読める',
      filename: PAGE,
      code: withAttribute(
        'onChange={({ currentTarget }) => { setDraft((prev) => ({ ...prev, name: currentTarget.value })); }}',
      ),
    },
    {
      name: '引数の位置で分割代入した要素を await の後で読める',
      filename: PAGE,
      code: withAttribute(
        'onChange={async ({ target }) => { await save(); setDraft({ name: target.value }); }}',
      ),
    },
    ...newBypassSnippets({
      target: 'event.currentTarget',
      prelude: HANDLER_PRELUDE,
      use: (expression) =>
        `const value = ${expression}.value; setDraft((prev) => ({ ...prev, name: value })); ${HANDLER_END}`,
      filename: PAGE,
      covers: ['wrapper', 'branch', 'alias', 'member', 'container'],
    }),
    {
      name: '更新関数ではない値を setX に渡すときは同期の読み取りなので対象外',
      filename: PAGE,
      code: withHandler('setDraft({ ...draft, name: event.currentTarget.value });'),
    },
    {
      name: 'イベントを読まない更新関数は対象外',
      filename: PAGE,
      code: withHandler('setDraft(() => INITIAL_DRAFT);'),
    },
    {
      name: '更新関数の中でイベントと関係のないオブジェクトの target を読める (options.target)',
      filename: PAGE,
      code: withHandler('setDraft((prev) => ({ ...prev, name: props.options.target }));'),
    },
    {
      name: '更新関数と、その中のコールバックの引数の target / currentTarget を読める',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => ({ ...prev, name: prev.target + prev.currentTarget + links.map((link) => link.target) }));',
      ),
    },
    {
      name: 'イベントハンドラではない関数の引数の target は await の後でも読める',
      filename: PAGE,
      code: page(
        'const open = async (link) => { await save(); setDraft((prev) => ({ ...prev, name: link.target })); }; return <Links open={open} />;',
      ),
    },
    {
      name: '独自の on 属性に渡した関数の引数はイベントとは限らないので target を読める',
      filename: PAGE,
      code: page(
        'return <LinkTable onRowOpen={(link) => { setDraft((prev) => ({ ...prev, name: link.target })); }} />;',
      ),
    },
    {
      name: 'イベントではない型を注釈した引数の target は読める',
      filename: PAGE,
      code: page(
        'return <LinkPicker onChange={(link: LinkRow) => { setDraft((prev) => ({ ...prev, name: link.target })); }} />;',
      ),
    },
    {
      name: 'react 以外から import した同名の型は React のイベント型とみなさない',
      filename: PAGE,
      code: `import type { ChangeEvent } from './change-event.type.ts'; ${page(
        'const apply = (change: ChangeEvent) => { setDraft((prev) => ({ ...prev, name: change.target })); }; return apply;',
      )}`,
    },
    {
      name: 'on で始まる小文字の属性はイベントハンドラとみなさない',
      filename: PAGE,
      code: page(
        'return <Lamp once={(link) => { setDraft((prev) => ({ ...prev, name: link.target })); }} />;',
      ),
    },
    {
      name: 'イベントの currentTarget / target 以外のプロパティは対象外',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => ({ ...prev, name: event.type, at: event.nativeEvent.target }));',
      ),
    },
    {
      name: 'react 以外の useState に渡した関数は対象外',
      filename: PAGE,
      code: "import { useState } from './sync-state.ts'; export const View = () => { const [v, setV] = useState(''); return <input onChange={(event) => { setV(() => event.currentTarget.value); }} />; };",
    },
    {
      name: 'useState の値の側を呼び出しても更新関数とはみなさない',
      filename: PAGE,
      code: page(
        'const [format] = useState(() => apply); return <input onChange={(event) => { format(() => event.currentTarget.value); }} />;',
      ),
    },
    {
      name: '同期で実行される配列メソッドのコールバックでは読める',
      filename: PAGE,
      code: withHandler('fields.forEach((field) => { apply(field, event.currentTarget.value); });'),
    },
    {
      name: '最初の await より前と、await の引数の中では読める',
      filename: PAGE,
      code: withAsyncHandler(
        'const first = event.target.value; await save(event.currentTarget.value, first);',
      ),
    },
    {
      name: 'await した分岐が return で終わっていれば、その後ろでは読める',
      filename: PAGE,
      code: withAsyncHandler(
        'if (props.isRemote) { await save(); return; } setDraft({ name: event.currentTarget.value });',
      ),
    },
    {
      name: 'await がもう片方の分岐にあるだけなら読める',
      filename: PAGE,
      code: withAsyncHandler(
        'if (props.isRemote) { await save(); } else { setDraft({ name: event.currentTarget.value }); }',
      ),
    },
    {
      name: '入れ子の関数の中の await は外側のハンドラを中断しない',
      filename: PAGE,
      code: withHandler(
        'const run = async () => { await save(); }; void run(); setDraft({ name: event.currentTarget.value });',
      ),
    },
    {
      name: 'for await の反復する対象は最初の await より前に評価されるので読める',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const row of loadRows(event.currentTarget.value)) { apply(row); }',
      ),
    },
    {
      name: 'for await の反復する対象の片方の分岐でも読める',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const row of props.isRemote ? loadRows(event.currentTarget.value) : rows) { apply(row); }',
      ),
    },
    {
      name: 'for await より前に取り出した値を本体で使える',
      filename: PAGE,
      code: withAsyncHandler(
        'const name = event.currentTarget.value; for await (const row of rows) { apply(row, name); }',
      ),
    },
    {
      name: '外側のループが for await の後で必ず終わるなら、for await より前では読める',
      filename: PAGE,
      code: withAsyncHandler(
        'for (const group of groups) { apply(event.currentTarget.value); for await (const row of group) { apply(row); } return; }',
      ),
    },
    {
      name: 'for await を通る経路が finally の後に続かないなら、その後ろでは読める',
      filename: PAGE,
      code: withAsyncHandler(
        'if (props.isRemote) { try { for await (const row of rows) { apply(row); break; } } finally { close(); } return; } apply(event.currentTarget.value);',
      ),
    },
    {
      name: 'for await より前にラベル付きの break で抜けた先では読める',
      filename: PAGE,
      code: withAsyncHandler(
        'load: { if (props.isLocal) { break load; } for await (const row of rows) { apply(row); } return; } apply(event.currentTarget.value);',
      ),
    },
    {
      name: 'テストファイルは対象外',
      filename: '/repo/apps/web/src/features/members/pages/MembersPage.test.tsx',
      code: withHandler('setDraft((prev) => ({ ...prev, name: event.currentTarget.value }));'),
    },
    {
      name: '意図した制限: props で受け取った setX は useState の戻り値だと静的に分からない',
      filename: PAGE,
      code: withHandler(
        'props.setDraft((prev) => ({ ...prev, name: event.currentTarget.value }));',
      ),
    },
    {
      name: '意図した制限: 自作フックが返す setX は useState の戻り値だと静的に分からない',
      filename: PAGE,
      code: page(
        'const [form, setForm] = useMemberForm(); return <input onChange={(event) => { setForm((prev) => ({ ...prev, name: event.currentTarget.value })); }} />;',
      ),
    },
    {
      name: '意図した制限: 分割代入せずに添字で取り出した setX は、値の側 ([0]) と区別して追わない',
      filename: PAGE,
      code: page(
        "const state = useState(''); return <input onChange={(event) => { state[1](() => event.currentTarget.value); }} />;",
      ),
    },
    {
      name: '意図した制限: イベントを丸ごと別の関数に渡し、その関数の中で読む形は追わない',
      filename: PAGE,
      code: `import { readName } from '../read-name.ts'; ${withHandler('setDraft((prev) => ({ ...prev, name: readName(event) }));')}`,
    },
    {
      name: '意図した制限: 同期の部分で作った関数を更新関数や await の後で呼び出す形は追わない',
      filename: PAGE,
      code: withAsyncHandler(
        'const readName = () => event.currentTarget.value; setDraft((prev) => ({ ...prev, name: readName() })); await save(); readName();',
      ),
    },
    {
      name: '意図した制限: 更新関数を返す関数の戻り値を setX に渡す形は追わない',
      filename: PAGE,
      code: withHandler(
        'const rename = () => (prev) => ({ ...prev, name: event.currentTarget.value }); setDraft(rename());',
      ),
    },
    {
      name: '意図した制限: setTimeout / queueMicrotask / Promise.then の中は、決めた場所に入っていない',
      filename: PAGE,
      code: withHandler(
        'setTimeout(() => event.currentTarget.value, 0); queueMicrotask(() => event.currentTarget.value); void save().then(() => event.currentTarget.value);',
      ),
    },
    {
      name: '意図した制限: useReducer の dispatch に渡したイベントを reducer が読む形は追わない',
      filename: PAGE,
      code: `import { useReducer } from 'react'; ${page(
        "const [form, dispatch] = useReducer((state, action) => ({ ...state, name: action.event.currentTarget.value }), {}); return <input onChange={(event) => { dispatch({ kind: 'renamed', event }); }} />;",
      )}`,
    },
    {
      name: '意図した制限: useOptimistic の更新関数は、決めた場所に入っていない',
      filename: PAGE,
      code: `import { useOptimistic } from 'react'; ${page(
        'const [view, addView] = useOptimistic(draft); return <input onChange={(event) => { addView((prev) => ({ ...prev, name: event.currentTarget.value })); }} />;',
      )}`,
    },
    {
      name: '意図した制限: スプレッド属性や createElement の props で渡したハンドラは、型注釈がなければイベントとみなさない',
      filename: PAGE,
      code: page(
        'const bindings = { onChange: (event) => { setDraft((prev) => ({ ...prev, name: event.currentTarget.value })); } }; return <input {...bindings} />;',
      ),
    },
    {
      name: '意図した制限: 独自の on 属性の target は、イベントではない値と区別できないので報告しない',
      filename: PAGE,
      code: page(
        'return <SearchBox onQueryInput={(event) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }} />;',
      ),
    },
    {
      name: '意図した制限: try の途中の await で失敗した後の catch は、try が return で終わると追わない',
      filename: PAGE,
      code: withAsyncHandler(
        'try { await save(); return; } catch { setDraft({ name: event.currentTarget.value }); }',
      ),
    },
    ...TRANSITION_CALLS.map((call) => ({
      name: `意図した対象外: ${call} に渡した関数の同期の部分（React がその場で同期に呼ぶので currentTarget は null にならない。React 19.3.1 で実測）`,
      filename: PAGE,
      code: withTransition(
        `${call}(() => { setDraft({ name: event.currentTarget.value, on: event.target.checked }); });`,
      ),
    })),
    {
      name: '意図した対象外: startTransition に渡した関数の同期の部分で、イベントの別名から読む形（React 19.3.1 で実測）',
      filename: PAGE,
      code: withTransition(
        'const e = event; startTransition(() => { setDraft({ name: e.currentTarget.value }); });',
      ),
    },
    {
      name: '意図した対象外: useTransition の関数の同期の部分で分割代入し、await の後で要素を使う形（React 19.3.1 で実測）',
      filename: PAGE,
      code: withTransition(
        'startSaving(async () => { const { currentTarget } = event; await save(currentTarget.value); setDraft({ name: currentTarget.value }); });',
      ),
    },
  ],
  invalid: [
    {
      name: 'PoC #2 の実例: 更新関数の中で event.currentTarget.value を読むと報告する',
      filename: PAGE,
      code: page(
        'return <TextField testId="members.name-input" onChange={(event) => { inviteMutation.clearFieldErrors(); setDraft((prev) => ({ ...prev, displayName: newMemberDraftText(event.currentTarget.value) })); }} />;',
      ),
      errors: [
        {
          messageId: 'noEventReadInStateUpdater',
          line: 1,
          column: 387,
          endColumn: 406,
        },
      ],
    },
    {
      name: 'target も報告する (event.target.checked)',
      filename: PAGE,
      code: withHandler('setDraft((prev) => ({ ...prev, on: event.target.checked }));'),
      errors: inUpdater,
    },
    {
      name: '1 つの更新関数の中の読み取りを 1 件ずつ報告する',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => ({ ...prev, [event.target.name]: event.currentTarget.value }));',
      ),
      errors: [...inUpdater, ...inUpdater],
    },
    ...newBypassCases({
      target: 'event',
      prelude: HANDLER_PRELUDE,
      use: (expression) => setNameTo(`${expression}.currentTarget.value`),
      filename: PAGE,
      covers: ['wrapper', 'branch', 'alias', 'cycle', 'container'],
      except: ['nullishSelf'],
      errors: inUpdater,
    }),
    ...newBypassCases({
      target: 'event.currentTarget',
      prelude: HANDLER_PRELUDE,
      use: (expression) => setNameTo(`${expression}.value`),
      filename: PAGE,
      covers: ['wrapper', 'member'],
      except: ['destructured', 'destructuredLiteralKey', 'destructuredDefault'],
      errors: inUpdater,
    }),
    ...newBypassCases({
      target: 'setDraft',
      args: '(prev) => ({ ...prev, name: event.currentTarget.value })',
      prelude: HANDLER_PRELUDE,
      use: (call) => `${call}; ${HANDLER_END}`,
      filename: PAGE,
      covers: ['wrapper', 'branch', 'alias', 'container', 'invocation'],
      errors: inUpdater,
    }),
    {
      name: '別名: 引数の名前は event に限らない',
      filename: PAGE,
      code: withAttribute(
        'onChange={(ev) => { const e = ev; setDraft((prev) => ({ ...prev, name: e.currentTarget.value })); }}',
      ),
      errors: inUpdater,
    },
    {
      name: '別名: 更新関数の中で作った別名からの読み取りも報告する',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => { const e = event; return { ...prev, name: e.target.value }; });',
      ),
      errors: inUpdater,
    },
    {
      name: '分割代入: 更新関数の中での const { currentTarget } = event を報告する',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => { const { currentTarget } = event; return { ...prev, name: currentTarget.value }; });',
      ),
      errors: inUpdater,
    },
    {
      name: '分割代入: 更新関数の中での const { target: el } = event と入れ子の分割代入を報告する',
      filename: PAGE,
      code: withHandler(
        'const e = event; setDraft((prev) => { const { target: el } = e; const { currentTarget: { value } } = e; return { ...prev, name: el.value + value }; });',
      ),
      errors: [...inUpdater, ...inUpdater],
    },
    {
      name: '分割代入: await の後での const { currentTarget } = event を報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'await save(); const { currentTarget } = event; setDraft({ name: currentTarget.value });',
      ),
      errors: afterAwait,
    },
    {
      name: '変数に入れた更新関数・関数宣言の更新関数・条件式で選んだ更新関数も報告する',
      filename: PAGE,
      code: withHandler(
        'const rename = (prev) => ({ ...prev, name: event.currentTarget.value }); function reset(prev) { return { ...prev, name: event.target.value }; } setDraft(rename); setDraft(props.isReset ? reset : rename);',
      ),
      errors: [...inUpdater, ...inUpdater],
    },
    {
      name: '更新関数の中の配列メソッドのコールバックでの読み取りも報告する',
      filename: PAGE,
      code: withHandler(
        'setDraft((prev) => prev.map((row) => ({ ...row, name: event.currentTarget.value })));',
      ),
      errors: inUpdater,
    },
    {
      name: 'import の別名・名前空間 import・default import の useState でも報告する',
      filename: PAGE,
      code: "import React, { useState as useValue } from 'react'; import * as R from 'react'; export const View = () => { const [a, setA] = useValue(''); const [b, setB] = R.useState(''); const [c, setC] = React.useState(''); return <input onChange={(event) => { setA(() => event.currentTarget.value); setB(() => event.currentTarget.value); setC(() => event.currentTarget.value); }} />; };",
      errors: [...inUpdater, ...inUpdater, ...inUpdater],
    },
    {
      name: 'useState のタプルを変数に入れてから分割代入しても報告する',
      filename: PAGE,
      code: page(
        "const state = useState(''); const [, setName] = state; return <input onChange={(event) => { setName(() => event.currentTarget.value); }} />;",
      ),
      errors: inUpdater,
    },
    {
      name: '名前で渡したハンドラ (変数・関数宣言・useCallback・条件式) の引数もイベントとみなす',
      filename: PAGE,
      code: page(
        'const a = (event) => { setDraft((prev) => ({ ...prev, name: event.currentTarget.value })); }; function b(event) { setDraft((prev) => ({ ...prev, name: event.target.value })); } const c = useCallback((event) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }, []); return <input onChange={a} onBlur={b} onInput={props.isLive ? c : undefined} />;',
      ),
      errors: [...inUpdater, ...inUpdater, ...inUpdater],
    },
    {
      name: '既定値つきの引数もイベントとみなす',
      filename: PAGE,
      code: withAttribute(
        'onChange={(event = fallback) => { setDraft((prev) => ({ ...prev, name: event.currentTarget.value })); }}',
      ),
      errors: inUpdater,
    },
    {
      name: '独自の on 属性でも currentTarget はイベントにしかないので報告する',
      filename: PAGE,
      code: page(
        'return <SearchBox onQueryInput={(event) => { setDraft((prev) => ({ ...prev, name: event.currentTarget.value })); }} />;',
      ),
      errors: inUpdater,
    },
    {
      name: 'React のイベント型を注釈した引数は、属性に渡していなくても何番目でもイベントとみなす',
      filename: PAGE,
      code: `import type { ChangeEvent, FormEvent as Submitted } from 'react'; ${page(
        'const rename = (id: string, event: ChangeEvent<HTMLInputElement> | null) => { setDraft((prev) => ({ ...prev, [id]: event?.target.value })); }; const submit = async (e: Submitted) => { await save(); reset(e.currentTarget); }; return { rename, submit };',
      )}`,
      errors: [...inUpdater, ...afterAwait],
    },
    {
      name: 'import していない React.ChangeEvent (型の位置で使えるグローバルの名前空間) もイベント型とみなす',
      filename: PAGE,
      code: page(
        'const rename = (event: React.ChangeEvent<HTMLInputElement>) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }; return rename;',
      ),
      errors: inUpdater,
    },
    {
      name: 'import した React 名前空間のイベント型もイベント型とみなす',
      filename: PAGE,
      code: `import type * as React from 'react'; ${page(
        'const rename = (event: React.ChangeEvent<HTMLInputElement>) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }; return rename;',
      )}`,
      errors: inUpdater,
    },
    {
      name: 'ChangeEventHandler を注釈した変数・satisfies した関数の引数もイベントとみなす',
      filename: PAGE,
      code: `import type { ChangeEventHandler } from 'react'; ${page(
        'const a: ChangeEventHandler<HTMLInputElement> = (event) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }; const b = ((event) => { setDraft((prev) => ({ ...prev, name: event.target.value })); }) satisfies ChangeEventHandler<HTMLInputElement>; return { a, b };',
      )}`,
      errors: [...inUpdater, ...inUpdater],
    },
    {
      name: '最初の await より後での読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler('await save(); setDraft({ name: event.currentTarget.value });'),
      errors: afterAwait,
    },
    {
      name: '同じ式の中でも await の後に評価される読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler('apply(await load(), event.currentTarget.value);'),
      errors: afterAwait,
    },
    {
      name: '片方の分岐だけで await しても、合流した後の読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'if (props.isRemote) { await save(); } setDraft({ name: event.target.value });',
      ),
      errors: afterAwait,
    },
    {
      name: 'ループの 2 周目に await の後になる読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for (const field of fields) { apply(field, event.currentTarget.value); await save(field); }',
      ),
      errors: afterAwait,
    },
    {
      name: 'for await の本体と、その後ろでの読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const row of rows) { apply(row, event.currentTarget.value); } apply(event.target.value);',
      ),
      errors: [...afterAwait, ...afterAwait],
    },
    {
      name: 'for await の本体が return で終わっていても、ループの後ろでの読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const row of rows) { apply(row); return; } apply(event.currentTarget.value);',
      ),
      errors: afterAwait,
    },
    {
      name: 'for await の本体が throw で終わっていても、ループの後ろでの読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const row of rows) { throw new Error(row.name); } apply(event.currentTarget.value);',
      ),
      errors: afterAwait,
    },
    {
      name: 'for await の本体が break で終わっていても、束縛の既定値での読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for await (const [name = event.currentTarget.value] of rows) { apply(name); break; }',
      ),
      errors: afterAwait,
    },
    {
      name: '外側のループの 2 周目に for await の後になる読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'for (const group of groups) { apply(event.currentTarget.value); for await (const row of group) { apply(row); return; } }',
      ),
      errors: afterAwait,
    },
    {
      name: '本体が return で終わる for await の後の finally での読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'try { for await (const row of rows) { apply(row); return; } } finally { apply(event.currentTarget.value); }',
      ),
      errors: afterAwait,
    },
    {
      name: 'for await からラベル付きの continue で外側のループへ抜けた後の読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'outer: for (const group of groups) { for await (const row of group) { apply(row); continue outer; } return; } apply(event.currentTarget.value);',
      ),
      errors: afterAwait,
    },
    {
      name: 'for await からラベル付きの break で外側のブロックを抜けた後の読み取りを報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'load: { for await (const row of rows) { apply(row); break load; } return; } apply(event.currentTarget.value);',
      ),
      errors: afterAwait,
    },
    {
      name: 'await の後で作った同期のコールバックの中での読み取りも報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'await save(); fields.forEach((field) => { apply(field, event.currentTarget.value); });',
      ),
      errors: afterAwait,
    },
    {
      name: '同期のハンドラの中の async 関数でも、await の後の読み取りを報告する',
      filename: PAGE,
      code: withHandler(
        'void (async () => { await save(); setDraft({ name: event.currentTarget.value }); })();',
      ),
      errors: afterAwait,
    },
    {
      name: 'await の後でも更新関数の中なら更新関数として報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'await save(); setDraft((prev) => ({ ...prev, name: event.currentTarget.value }));',
      ),
      errors: inUpdater,
    },
    ...TRANSITION_CALLS.map((call) => ({
      name: `${call} に渡した関数の中でも、await の後の読み取りは報告する`,
      filename: PAGE,
      code: withTransition(
        `${call}(async () => { await save(); setDraft({ name: event.currentTarget.value }); });`,
      ),
      errors: afterAwait,
    })),
    ...TRANSITION_CALLS.map((call) => ({
      name: `${call} に渡した関数の中でも、更新関数の中の読み取りは報告する`,
      filename: PAGE,
      code: withTransition(
        `${call}(() => { setDraft((prev) => ({ ...prev, name: event.currentTarget.value })); });`,
      ),
      errors: inUpdater,
    })),
    {
      name: 'await の後で呼んだ startTransition の関数は、同期の部分の読み取りも報告する',
      filename: PAGE,
      code: withAsyncHandler(
        'await save(); startTransition(() => { setDraft({ name: event.currentTarget.value }); });',
      ),
      errors: afterAwait,
    },
    {
      name: 'packages/ui のハンドラも対象にする',
      filename: '/repo/packages/ui/src/search-field.tsx',
      code: withHandler('setDraft((prev) => ({ ...prev, name: event.currentTarget.value }));'),
      errors: inUpdater,
    },
  ],
});

describe('no-event-read-in-deferred-callback の案内文', () => {
  it.each(Object.entries(noEventReadInDeferredCallbackRule.meta.messages))(
    '%s は、同期の部分で先に取り出す直し方を具体的なコードで示す',
    (_messageId, message) => {
      expect(message).toContain('const value = event.currentTarget.value');
    },
  );
});
