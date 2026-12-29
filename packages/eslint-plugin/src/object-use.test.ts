import { describe, expect, it } from 'vitest';
import { readMemberPropertyName, readPropertyKeyName } from './ast.ts';
import {
  isGlobalName,
  listContainerSources,
  listObjectUses,
  listReturnedArguments,
  serializeTracePath,
} from './object-use.ts';
import { CALL_KEY, type KeyReader, type ObjectUse, type TracePathKey } from './object-use.type.ts';
import { inspectCode } from './testing/inspect-code.ts';

const describePath = (root: string, path: readonly TracePathKey[]): string =>
  [root, ...path.map((key) => (key === CALL_KEY ? '()' : (key ?? '')))].join('.');

const describeUse = (use: ObjectUse, sourceCode: KeyReader['sourceCode']): string => {
  if (use.kind === 'alias') {
    return `alias ${describePath(use.variable.name, use.path)}`;
  }
  return use.kind === 'write' || use.kind === 'value'
    ? `${use.kind} ${describePath(sourceCode.getText(use.node), use.path)}`
    : use.kind;
};

const listUses = (
  code: string,
  path: readonly TracePathKey[] = ['in', 'run'],
): readonly string[] => {
  const sourceCode = inspectCode(
    `const obj = source; ${code}`,
    code.includes('/>') || code.includes('</') ? 'tsx' : 'ts',
  );
  const variable = sourceCode.scopeManager?.scopes
    .flatMap(({ variables }) => variables)
    .find(({ name }) => name === 'obj');
  return (variable?.references ?? []).flatMap(({ identifier }) =>
    listObjectUses(
      identifier,
      { path, shared: path.length },
      { sourceCode, readMemberName: readMemberPropertyName, readPropertyKey: readPropertyKeyName },
    ).map((use) => describeUse(use, sourceCode)),
  );
};

const listBases = (
  code: string,
  path: readonly TracePathKey[] = ['inner', 'run'],
): readonly string[] => {
  const sourceCode = inspectCode(`const base = make(); const other = make(); ${code}`);
  const uses = (sourceCode.scopeManager?.scopes ?? [])
    .flatMap(({ variables }) => variables)
    .filter(({ name }) => name === 'obj')
    .flatMap((variable) =>
      listContainerSources(
        { kind: 'alias', variable, path, shared: 1, isContainer: true },
        {
          sourceCode,
          readMemberName: readMemberPropertyName,
          readPropertyKey: readPropertyKeyName,
        },
      ),
    );
  return uses.map((use) => describeUse(use, sourceCode));
};

describe('serializeTracePath', () => {
  it('呼び出し結果・「()」という名前のプロパティ・不明なキー・添字を、別の文字列にする', () => {
    const paths: readonly (readonly TracePathKey[])[] = [[CALL_KEY], ['()'], [null], ['0'], []];

    expect(new Set(paths.map(serializeTracePath)).size).toBe(paths.length);
  });
});

describe('listObjectUses', () => {
  it.each([
    ["obj['()'] = f;", ["write obj['()'].run"]],
    ["const a = obj['()'];", ['alias a.run']],
    ['obj().run = f;', []],
  ])('%s では「()」という名前のプロパティを、呼び出し結果と混同しない', (code, expected) => {
    expect(listUses(code, ['()', 'run'])).toEqual(expected);
  });

  it.each([
    ["({ '()': obj })['()'].in.run = f;", ["write ({ '()': obj })['()'].in.run"]],
    ["({ '()': obj })().in.run = f;", []],
  ])('%s では「()」という名前のプロパティに入れても、書き換えを追う', (code, expected) => {
    expect(listUses(code)).toEqual(expected);
  });

  it.each([
    'obj.in;',
    'obj.other;',
    'obj.other = f;',
    'obj.in.other = f;',
    'delete obj.other;',
    'obj.other();',
    'obj[key]();',
    'obj.in.run();',
    'obj.in.run`text`;',
    'obj();',
    'obj`text`;',
    'new obj();',
    'read(obj.in.run);',
    'read(obj.other);',
    'Object.keys(obj);',
    "Object.hasOwn(obj, 'in');",
    'Array.isArray(obj);',
    'obj === other;',
    'obj + other;',
    'typeof obj;',
    '!obj;',
    'void obj;',
    '`${obj}`;',
    '(obj, other).in.run = f;',
    '(obj ? other : another).in.run = f;',
    '(obj && other).in.run = f;',
    'total += obj;',
    'if (obj) {}',
    'while (obj) {}',
    'do {} while (obj);',
    'for (; obj; ) {}',
    'for (const key in obj) {}',
    'for (const item of obj) {}',
    'switch (obj) {}',
    'switch (other) { case obj: }',
    'import(obj);',
    'const other = { [obj]: 1 };',
    'const { other } = obj;',
    'const [other] = obj;',
    'const { [obj]: other } = source;',
    'const box = { set value(next) {}, other: obj.other };',
    'const list = [...obj];',
    'type Obj = typeof obj;',
    'type Run = typeof obj.in;',
    'const view = <obj.View></obj.View>;',
  ])('%s は無害な読み取りとする', (code) => {
    expect(listUses(code)).toEqual([]);
  });

  it.each([
    ['obj.in = f;', ['write obj.in.run']],
    ['obj.in.run = f;', ['write obj.in.run']],
    ['obj[key] = f;', ['write obj[key].run']],
    ['(obj.in).run ??= f;', ['write (obj.in).run']],
    ['obj.in.run++;', ['write obj.in.run']],
    ['[obj.in] = list;', ['write obj.in.run']],
    ['({ value: obj.in } = other);', ['write obj.in.run']],
    ['({ value: obj.in = other } = other);', ['write obj.in.run']],
    ['({ ...obj.in } = other);', ['write obj.in.run']],
    ['for (obj.in of list) {}', ['write obj.in.run']],
    ['for (obj.in in list) {}', ['write obj.in.run']],
    ['(enabled ? obj : other).in.run = f;', ['write (enabled ? obj : other).in.run']],
    ['(other ?? obj).in.run = f;', ['write (other ?? obj).in.run']],
    ['(await obj).in.run = f;', ['write (await obj).in.run']],
    ['(0, obj).in.run = f;', ['write (0, obj).in.run']],
    ['[obj][0].in.run = f;', ['write [obj][0].in.run']],
    ['({ inner: obj }).inner.in.run = f;', ['write ({ inner: obj }).inner.in.run']],
    ['obj.__proto__.in.run = f;', ['write obj.__proto__.in.run']],
    ['({ ...obj }).in.run = f;', ['write ({ ...obj }).in.run']],
    ['(() => obj)().in.run = f;', ['write (() => obj)().in.run']],
    ['(() => obj).call(self).in.run = f;', ['write (() => obj).call(self).in.run']],
    ['(() => obj).bind(self)().in.run = f;', ['write (() => obj).bind(self)().in.run']],
    ['(() => obj)`text`.in.run = f;', ['write (() => obj)`text`.in.run']],
    [
      'new (function () { return obj; })().in.run = f;',
      ['write new (function () { return obj; })().in.run'],
    ],
    ['(() => obj)[key](self).in.run = f;', ['write (() => obj)[key](self).in.run']],
    ['(() => obj)[key](self)().in.run = f;', ['write (() => obj)[key](self)().in.run']],
    ['Object.assign(obj, first, ...rest);', ['value first.in.run', 'value rest..in.run']],
    ['Object.assign(obj.in, first);', ['value first.run']],
    ['Object.freeze(obj).in.run = f;', ['write Object.freeze(obj).in.run']],
    ['Object.seal(obj).in.run = f;', ['write Object.seal(obj).in.run']],
    ['Object.preventExtensions(obj).in.run = f;', ['write Object.preventExtensions(obj).in.run']],
    ["Object.defineProperty(obj, 'in', { value: first });", ['value first.run']],
    ["Reflect.defineProperty(obj, 'in', { value: first });", ['value first.run']],
    ["Object.defineProperty(obj.in, 'run', { value: first });", ['value first']],
    ["Object.defineProperty(obj, 'other', { value: first });", []],
    [
      "Object.defineProperty(obj, 'other', { value: 1 }).in = f;",
      ["write Object.defineProperty(obj, 'other', { value: 1 }).in.run"],
    ],
    ['globalThis.Object.assign(obj, first);', ['value first.in.run']],
    ["Reflect.set(obj, 'in', first);", ['value first.run']],
    ['Reflect.set(obj, key, first);', ['value first.run']],
    ["Reflect.set(obj, 'other', first);", []],
    ['Object.setPrototypeOf(obj, first);', ['value first.in.run']],
    ['Reflect.setPrototypeOf(obj, first);', ['value first.in.run']],
  ])('%s を書き換えとする', (code, expected) => {
    expect(listUses(code)).toEqual(expected);
  });

  it.each([
    ['obj.push(first, ...rest);', ['value first.run', 'value rest..run']],
    ['obj.unshift(first);', ['value first.run']],
    ['obj.fill(first);', ['value first.run']],
    ['obj.splice(0, 1, first);', ['value first.run']],
    ['obj.at(0);', []],
    ['obj.at(0).run = f;', ['write obj.at(0).run']],
    ['obj.find(match).run = f;', ['write obj.find(match).run']],
    ['obj.slice(1)[0].run = f;', ['write obj.slice(1)[0].run']],
    ['const [a] = obj.filter(match);', ['alias a.run']],
    ['const a = obj.slice(1); a[0] = f;', ['alias a..run']],
    ['obj.sort()[0] = f;', ['write obj.sort()[0].run']],
    ['obj.slice()[0] = f;', []],
    ['for (const [, a] of obj.entries()) {}', ['alias a.run']],
    ['obj.flat();', ['unknown']],
    ['obj.join();', []],
  ])('%s で配列に入る値や、配列から取り出した値の書き換えを書き換えとする', (code, expected) => {
    expect(listUses(code, ['0', 'run'])).toEqual(expected);
  });

  it.each([
    ['const a = obj;', ['alias a.in.run']],
    ['a = obj; let a;', ['alias a.in.run']],
    ['const a = obj.in;', ['alias a.run']],
    ['const a = obj!; const b = obj as Obj;', ['alias a.in.run', 'alias b.in.run']],
    ['const a = other || obj;', ['alias a.in.run']],
    ['const { in: a } = obj;', ['alias a.run']],
    ['const { in: { run: a } } = obj;', []],
    ['const { in: a = other } = obj;', ['alias a.run']],
    ['const { [key]: a } = obj;', ['alias a.run']],
    ['const { ...a } = obj;', ['alias a.in.run']],
    ['const { __proto__: a } = obj;', ['alias a.in.run']],
    ['const a = obj.__proto__;', ['alias a.in.run']],
    ['const { a = obj } = other;', ['alias a.in.run']],
    ['const read = (a = obj) => a;', ['alias a.in.run']],
    ['const [a, , ...b] = [obj];', ['alias a.in.run', 'alias b..in.run']],
    ['for (const a of [obj]) {}', ['alias a.in.run']],
    ['let a; for (a of [obj]) {}', ['alias a.in.run']],
    ['const a = { inner: obj };', ['alias a.inner.in.run']],
    ['const a = { [key]: obj };', ['alias a..in.run']],
    ['const a = { __proto__: obj };', ['alias a.in.run']],
    ['const a = { get inner() { return obj; } };', ['alias a.inner.in.run']],
    ['const a = { inner() { return obj; } };', ['alias a.inner.().in.run']],
    ['const a = [obj];', ['alias a..in.run']],
    ['const a = [...[obj]];', ['alias a..in.run']],
    ['const box = {}; box.inner = obj;', ['alias box.inner.in.run']],
    ['const box = {}; box.__proto__.inner = obj;', ['alias box.inner.in.run']],
    ['const box = {}; box.deep.inner = obj;', ['alias box.deep.inner.in.run']],
    ['const box = {}; (box ?? {}).inner = obj;', ['alias box.inner.in.run']],
    ['const a = {}; Object.assign(a, obj);', ['alias a.in.run']],
    ['const a = Object.assign({}, obj);', ['alias a.in.run']],
    ['const a = {}; ({ deep: a }).deep.inner = obj;', ['alias a.inner.in.run']],
    ['const box = { a: {} }; ({ __proto__: box }).a.inner = obj;', ['alias box.a.inner.in.run']],
    ['const a = {}; [a][0].inner = obj;', ['alias a.inner.in.run']],
    ['const a = {}; [...[a]][0].inner = obj;', ['alias a.inner.in.run']],
    ["const a = {}; Reflect.set(a, 'inner', obj);", ['alias a.inner.in.run']],
    ["const a = {}; Object.defineProperty(a, 'inner', { value: obj });", ['alias a.inner.in.run']],
    ["const a = Object.defineProperty({}, 'inner', { value: obj });", ['alias a.inner.in.run']],
    ['const a = []; a.push(obj);', ['alias a..in.run']],
    ['const a = []; a.splice(0, 1, obj);', ['alias a..in.run']],
    ['const a = {}; Object.setPrototypeOf(a, obj);', ['alias a.in.run']],
    ['outside = obj;', ['alias outside.in.run']],
    ['outside.inner = obj;', ['alias outside.inner.in.run']],
    ['const read = () => obj;', ['alias read.().in.run']],
    ['function read() { return obj; }', ['alias read.().in.run']],
    [
      'const read = function self() { return obj; };',
      ['alias self.().in.run', 'alias read.().in.run'],
    ],
  ])('%s を別名とする', (code, expected) => {
    expect(listUses(code)).toEqual(expected);
  });

  it.each([
    'read(obj);',
    'read(obj.in);',
    'read(...obj);',
    'read({ inner: obj });',
    'read(() => obj);',
    'new Reader(obj);',
    'const a = make(); a.push(obj);',
    'let a = []; a.push(obj);',
    'const a = []; a.splice(obj);',
    'const a = []; a.at(obj);',
    'read`${obj}`;',
    '[obj].forEach(read);',
    '(async () => obj)().then(read);',
    'const view = <View value={obj} />;',
    'const view = <View {...obj} />;',
  ])(
    '%s で渡した先の書き換えは追わず（依存の許可一覧・書き換えの禁止・テストの import の禁止で囲う）、外へ渡したことだけを返す',
    (code) => {
      expect(listUses(code)).toEqual(['escape']);
    },
  );

  it.each([
    'const Object = { keys: mutate }; Object.keys(obj);',
    'const Object = { freeze: mutate }; Object.freeze(obj);',
    'const Reflect = { set: mutate }; Reflect.set(obj, key, f);',
    'const Array = { isArray: mutate }; Array.isArray(obj);',
    'const globalThis = { Object: { freeze: mutate } }; globalThis.Object.freeze(obj);',
    'const window = { Object: { freeze: mutate } }; window.Object.freeze(obj);',
    'const self = { Object: { freeze: mutate } }; self.Object.freeze(obj);',
  ])('%s はビルトインではないので、外へ渡したこととする', (code) => {
    expect(listUses(code)).toEqual(['escape']);
  });

  it.each(['export { obj };', 'export default obj;'])(
    '%s で公開した先の書き換えは追わない（依存の許可一覧・書き換えの禁止・テストの import の禁止で囲う）',
    (code) => {
      expect(listUses(code)).toEqual([]);
    },
  );

  it.each([
    'delete obj.in;',
    'delete obj.in.run;',
    'delete obj[key];',
    'obj.__proto__ = other;',
    "Object.defineProperty(obj, 'in', descriptor);",
    "Object.defineProperty(obj, 'in', { get: read });",
    "Object.defineProperty(obj, 'in', { get value() { return first; } });",
    "Object.defineProperty(obj, 'in', { set value(v) {} });",
    'Object.defineProperties(obj, descriptors);',
    "Object.defineProperty(other, 'in', { get: () => obj });",
    "Reflect.deleteProperty(obj, 'in');",
    'getBox().inner = obj;',
    'function* read() { yield obj; }',
    'function* read() { return obj; }',
    'const read = () => { throw obj; };',
    'class Box { inner = obj; }',
    'class Box { read() { return obj; } }',
    'class Box extends obj {}',
    '(() => obj).call;',
    '(() => obj)[key];',
  ])('%s は一覧にないので、不明とする', (code) => {
    expect(listUses(code)).toEqual(['unknown']);
  });

  it.each([
    'const box = {}; box.in = obj; box.in = f;',
    'const a = { ...obj }; a.in = f;',
    '({ ...obj }).in = f;',
    '({ ...obj }).other.run = f;',
  ])('%s の入れ物の差し替えは、元のオブジェクトの書き換えとしない', (code) => {
    expect(listUses(code).filter((use) => !use.startsWith('alias'))).toEqual([]);
  });
});

describe('listContainerSources', () => {
  it.each([
    ['const obj = base;', ['alias base.inner.run']],
    [
      'const obj = enabled ? base : other.in;',
      ['alias base.inner.run', 'alias other.in.inner.run'],
    ],
    ['let obj; obj = base; other = obj;', ['alias base.inner.run']],
    ['const obj = {};', []],
    ['const obj = null;', []],
    ['const obj = new Box();', ['unknown']],
    ['const obj = make();', ['unknown']],
    ['const read = (obj) => obj;', ['unknown']],
    ['const { obj } = base;', ['alias base.obj.inner.run']],
    ['const { obj = other } = base;', ['alias other.inner.run', 'alias base.obj.inner.run']],
    ['const { deep: [obj] } = base;', ['alias base.deep..inner.run']],
    ['const { ...obj } = base;', []],
    ['let obj; ({ obj } = base);', ['alias base.obj.inner.run']],
    ['for (const obj of base) {}', ['alias base..inner.run']],
    ['let obj; for (obj of base) {}', ['alias base..inner.run']],
    ['const obj = Object.freeze(base);', ['alias base.inner.run']],
    ['const obj = Object.assign(base, other);', ['alias base.inner.run']],
    ['const obj = { deep: base }.deep;', ['alias base.inner.run']],
    ['const obj = [base][0];', ['alias base.inner.run']],
    [
      'const obj = { ...other, deep: base }.deep;',
      ['alias other.deep.inner.run', 'alias base.inner.run'],
    ],
    ['const obj = { inner: base };', []],
    ['const obj = { get deep() { return base; } }.deep;', ['unknown']],
    ['const obj = () => base;', []],
    ['const obj = (() => base).deep;', ['unknown']],
    ['let obj;', []],
    ['for (const obj in base) {}', []],
    ['let obj; obj++;', []],
    ['try {} catch (obj) {}', ['unknown']],
    ['class Box { constructor(private obj: Obj) {} }', ['unknown']],
    ['const obj = outside;', ['alias outside.inner.run']],
    ['const obj = make().inner;', ['unknown']],
  ])('%s の初期化元を、入れ物の別名とする', (code, expected) => {
    expect(listBases(code)).toEqual(expected);
  });

  it.each([
    ['const obj = Object.assign({}, other);', ['alias other.sub.inner.run']],
    ['const { a, ...obj } = base;', ['alias base.sub.inner.run']],
  ])('%s で写したプロパティの値は、元と共有した入れ物の別名とする', (code, expected) => {
    expect(listBases(code, ['sub', 'inner', 'run'])).toEqual(expected);
  });

  it.each([
    ['const [, ...obj] = base;', ['0', 'inner', 'run'], ['alias base..inner.run']],
    ['const { __proto__: obj } = base;', ['inner', 'run'], ['alias base.inner.run']],
  ])('%s では、読み替わる前のキーで元の入れ物をたどる', (code, path, expected) => {
    expect(listBases(code, path)).toEqual(expected);
  });
});

describe('listReturnedArguments', () => {
  const listReturned = (code: string, path: readonly TracePathKey[]): readonly string[] => {
    const sourceCode = inspectCode(code);
    const statement = sourceCode.ast.body.at(-1);
    if (
      statement?.type !== 'ExpressionStatement' ||
      statement.expression.type !== 'CallExpression'
    ) {
      throw new Error('前提条件: 最後の文が関数呼び出しのはず');
    }
    return listReturnedArguments(statement.expression, path, sourceCode).map(
      ({ kind, node, path: rest }) => `${kind} ${describePath(sourceCode.getText(node), rest)}`,
    );
  };

  it.each([
    ['Object.freeze(a);', ['run'], ['value a.run']],
    ['Object.seal(a);', ['run'], ['value a.run']],
    ['Object.preventExtensions(a);', ['run'], ['value a.run']],
    ['Object.assign(a, b);', [], ['value a']],
    ['Object.assign(a, ...b);', ['run'], ['value a.run', 'value b..run']],
    ['Object.setPrototypeOf(a, b);', [], ['value a']],
    ['Object.setPrototypeOf(a, b);', ['run'], ['value a.run', 'value b.run']],
    ["Object.defineProperty(a, 'run', { value: b });", ['run'], ['value a.run', 'value b']],
    ["Object.defineProperty(a, 'other', { value: b });", ['run'], ['value a.run']],
    ['Object.defineProperties(a, b);', [], ['value a']],
    [
      'Object.defineProperties(a, b);',
      ['run'],
      ['value a.run', 'cut Object.defineProperties(a, b).run'],
    ],
    ['Object.create(a);', [], ['value a']],
    ['Object.create(a);', ['run'], ['value a.run']],
    ['Object.create(a, b);', [], ['value a']],
    ['Object.create(a, b);', ['run'], ['value a.run', 'cut Object.create(a, b).run']],
    ['Object.values(a);', ['0', 'run'], ['value a..run']],
    ['Object.values(a);', ['length'], []],
    ['Array.from(a);', ['0', 'run'], ['value a..run']],
    ['Array.from(a);', ['length'], []],
    ['Array.from(a, map);', ['0', 'run'], []],
    ['Array.of(a, ...b);', ['0', 'run'], ['value a.run', 'value b..run']],
    ['Array.of(a);', ['length'], []],
    ['make(a);', ['run'], []],
    ['const Object = { freeze }; Object.freeze(a);', ['run'], []],
    [
      "import type { Object } from './t.ts'; Object.assign({}, src);",
      ['run'],
      ['value {}.run', 'value src.run'],
    ],
    [
      "import { type Object } from './t.ts'; Object.assign({}, src);",
      ['run'],
      ['value {}.run', 'value src.run'],
    ],
    [
      "import type Object from './t.ts'; Object.assign({}, src);",
      ['run'],
      ['value {}.run', 'value src.run'],
    ],
    [
      'declare const Object: ObjectConstructor; Object.assign({}, src);',
      ['run'],
      ['value {}.run', 'value src.run'],
    ],
    ['declare class Array {} Array.of(src);', ['0', 'run'], ['value src.run']],
    ['const Object = fake; { type Object = string; } Object.assign({}, src);', ['run'], []],
  ])('%s の戻り値の %j は、引数の値から %j を返す', (code, path, expected) => {
    expect(listReturned(code, path)).toEqual(expected);
  });

  it.each(['{ get value() { return b; } }', '{ set value(v) {} }', '{ get: read }', 'descriptor'])(
    'Object.defineProperty の記述子 %s の値は読めないので、追跡を打ち切る',
    (descriptor) => {
      const call = `Object.defineProperty(a, 'run', ${descriptor})`;

      expect(listReturned(`${call};`, ['run'])).toEqual(['value a.run', `cut ${call}.run`]);
    },
  );
});

describe('isGlobalName', () => {
  it.each([
    ['Object;', true],
    ['type Object = string; Object;', true],
    ['interface Object {} Object;', true],
    ['const Object = {}; Object;', false],
    ['const run = (Object) => Object;', false],
    ["import { Object } from './custom.ts'; Object;", false],
  ])('%s の Object がグローバルかどうかの判定は %s になる', (code, expected) => {
    const sourceCode = inspectCode(code);
    const identifiers = (sourceCode.scopeManager?.scopes ?? [])
      .flatMap(({ references }) => references)
      .map(({ identifier }) => identifier)
      .filter((identifier) => identifier.type === 'Identifier')
      .filter(({ parent }) => parent.type !== 'VariableDeclarator');

    expect(identifiers.map((identifier) => isGlobalName(identifier, sourceCode))).toEqual([
      expected,
    ]);
  });

  it.each([
    ['Object', "import type { Object } from './t.ts'; Object;", true],
    ['Object', "import { type Object } from './t.ts'; Object;", true],
    ['Object', "import type Object from './t.ts'; Object;", true],
    ['Object', "import type * as Object from './t.ts'; Object;", true],
    ['Object', "import type Object = require('./t.ts'); Object;", true],
    ['Object', 'declare const Object: ObjectConstructor; Object;', true],
    ['Array', 'declare class Array {} Array;', true],
    ['Reflect', 'declare function Reflect(): void; Reflect;', true],
    ['Reflect', 'declare namespace Reflect { const x: number; } Reflect;', true],
    ['Reflect', 'declare enum Reflect { A } Reflect;', true],
    ['Object', 'const Object = { assign: noop }; { type Object = string; Object; }', false],
    ['Object', 'const Object = { assign: noop }; const run = <Object,>() => Object;', false],
    ['Object', "import { Object } from './t.ts'; { type Object = string; Object; }", false],
    ['Array', 'class Array {} Array;', false],
    ['Reflect', 'enum Reflect { A } Reflect;', false],
    ['Reflect', 'namespace Reflect { export const x = 1; } Reflect;', false],
    ['Reflect', 'function Reflect() {} Reflect;', false],
  ])('最後の %s が、%s でグローバルかどうかの判定は %s になる', (name, code, expected) => {
    const sourceCode = inspectCode(code);
    const identifier = sourceCode.getNodeByRangeIndex(code.lastIndexOf(name));
    if (identifier?.type !== 'Identifier') {
      throw new Error('前提条件: 名前の位置に識別子があるはず');
    }

    expect(isGlobalName(identifier, sourceCode)).toBe(expected);
  });
});
