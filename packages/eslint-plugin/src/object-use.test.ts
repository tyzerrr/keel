import { describe, expect, it } from 'vitest';
import { readMemberPropertyName, readPropertyKeyName } from './ast.ts';
import { listContainerSources, listObjectUses } from './object-use.ts';
import type { KeyReader, ObjectUse } from './object-use.type.ts';
import { inspectCode } from './testing/inspect-code.ts';

const describeUse = (use: ObjectUse, sourceCode: KeyReader['sourceCode']): string => {
  if (use.kind === 'alias') {
    return `alias ${[use.variable.name, ...use.path].join('.')}`;
  }
  return use.kind === 'write' || use.kind === 'value'
    ? `${use.kind} ${[sourceCode.getText(use.node), ...use.path].join('.')}`
    : use.kind;
};

const listUses = (code: string, path: readonly string[] = ['in', 'run']): readonly string[] => {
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

describe('listObjectUses', () => {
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
    const sourceCode = inspectCode(`const base = make(); const other = make(); ${code}`);
    const uses = (sourceCode.scopeManager?.scopes ?? [])
      .flatMap(({ variables }) => variables)
      .filter(({ name }) => name === 'obj')
      .flatMap((variable) =>
        listContainerSources(
          { kind: 'alias', variable, path: ['inner', 'run'], shared: 1, isContainer: true },
          {
            sourceCode,
            readMemberName: readMemberPropertyName,
            readPropertyKey: readPropertyKeyName,
          },
        ),
      );
    expect(uses.map((use) => describeUse(use, sourceCode))).toEqual(expected);
  });
});
