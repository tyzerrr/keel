import { parse } from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import { newBypassCases, newBypassSnippets } from './bypass-matrix.ts';

const readCodes = (subject: Parameters<typeof newBypassSnippets>[0]): readonly string[] =>
  newBypassSnippets(subject).map(({ code }) => code);

describe('newBypassSnippets', () => {
  it('値のラッパー・分岐・await・別名の変種を生成する', () => {
    const codes = readCodes({
      target: 'db',
      use: (x) => `${x}.select();`,
      filename: '/repo/a.ts',
      covers: ['wrapper', 'branch', 'await', 'alias'],
    });

    expect(codes).toEqual(
      expect.arrayContaining([
        '(0, db).select();',
        'db!.select();',
        '(db as unknown).select();',
        '(db satisfies unknown).select();',
        '(<unknown>db).select();',
        '(db ?? fallback).select();',
        '(enabled ? fallback : db).select();',
        '(await db).select();',
        'const alias = db; alias.select();',
        'let alias = fallback; alias = db; alias.select();',
      ]),
    );
  });

  it('owner.property 形の対象からメンバーアクセスの変種を生成する', () => {
    const codes = readCodes({
      target: 'deps.ctx.db',
      use: (x) => `${x}.select();`,
      filename: '/repo/a.ts',
      covers: ['member'],
    });

    expect(codes).toEqual(
      expect.arrayContaining([
        "deps.ctx['db'].select();",
        'deps.ctx[`db`].select();',
        'const { db: alias } = deps.ctx; alias.select();',
      ]),
    );
  });

  it('args を渡すと呼び出しの変種を生成し、値の変種も呼び出しの形になる', () => {
    const codes = readCodes({
      target: 'createRoute',
      args: '{}',
      use: (call) => `export const route = ${call};`,
      prelude: "import { createRoute } from '@hono/zod-openapi';",
      filename: '/repo/a.ts',
      covers: ['wrapper', 'container', 'invocation'],
    });
    const prelude = "import { createRoute } from '@hono/zod-openapi';";

    expect(codes).toEqual(
      expect.arrayContaining([
        `${prelude} export const route = (0, createRoute)({});`,
        `${prelude} const box = { held: createRoute }; export const route = box.held({});`,
        `${prelude} export const route = createRoute?.({});`,
        `${prelude} export const route = createRoute.call(undefined, {});`,
        `${prelude} export const route = createRoute.apply(undefined, [{}]);`,
        `${prelude} export const route = createRoute.bind(undefined)({});`,
        `${prelude} export const route = Reflect.apply(createRoute, undefined, [{}]);`,
      ]),
    );
  });

  it('変数に入れた bind で引数を先に束縛する変種を生成する', () => {
    expect(
      readCodes({
        target: 'createRoute',
        args: '{}',
        use: (call) => `export const route = ${call};`,
        filename: '/repo/a.ts',
        covers: ['invocation'],
      }),
    ).toContain('const bound = createRoute.bind(undefined, {}); export const route = bound();');
  });

  it('循環した再代入・呼び出し・算出キーの変種を生成する', () => {
    const codes = readCodes({
      target: 'db',
      use: (x) => `${x}.select();`,
      filename: '/repo/a.ts',
      covers: ['cycle'],
    });

    expect(codes).toEqual(
      expect.arrayContaining([
        'let alias = db; alias = alias(input); alias.select();',
        'let alias = db; alias = alias.with(input); alias.select();',
        'const first = second(input); const second = first(input); (first ?? db).select();',
      ]),
    );
  });

  it('this を差し替えて別のオブジェクトのメソッドを呼ぶ変種を生成する', () => {
    const codes = readCodes({
      target: 'app.use',
      args: "'*', auth",
      use: (call) => `${call};`,
      filename: '/repo/a.ts',
      covers: ['receiver'],
    });

    expect(codes).toEqual(
      expect.arrayContaining([
        "app.use.call(app, '*', auth);",
        "fallback.use.call(app, '*', auth);",
        "fallback.use.apply(app, ['*', auth]);",
        "fallback.use.bind(app)('*', auth);",
        "Reflect.apply(fallback.use, app, ['*', auth]);",
        "const bound = fallback.use.bind(app, '*', auth); bound();",
      ]),
    );
  });

  it('トランザクション文脈の複製の変種を生成できる', () => {
    const codes = readCodes({
      target: 't',
      use: (x) => `repo.create(${x});`,
      filename: '/repo/a.ts',
      covers: ['copy'],
    });
    const spreadCodes = readCodes({
      target: 't',
      use: (x) => `repo.create({ ...${x} });`,
      filename: '/repo/a.ts',
      covers: ['wrapper', 'branch'],
    });

    expect(codes).toEqual(
      expect.arrayContaining([
        'repo.create(({ ...t }));',
        'repo.create(Object.fromEntries(Object.entries(t)));',
        'repo.create(clone(t));',
      ]),
    );
    expect(spreadCodes).toEqual(
      expect.arrayContaining(['repo.create({ ...(0, t) });', 'repo.create({ ...(t ?? {}) });']),
    );
  });

  it('トランザクション呼び出しの変種を生成できる', () => {
    expect(
      readCodes({
        target: 'k.db.readWriteTransaction',
        args: 'ctx, (t) => k.aRepo.create(ctx, 1)',
        use: (call) => `${call};`,
        filename: '/repo/a.ts',
        covers: ['wrapper'],
      }),
    ).toContain('(0, k.db.readWriteTransaction)(ctx, (t) => k.aRepo.create(ctx, 1));');
  });

  it('except に書いた変種は生成しない', () => {
    expect(
      readCodes({
        target: 'db',
        use: (x) => `${x}.select();`,
        filename: '/repo/a.ts',
        covers: ['wrapper'],
        except: ['sequence'],
      }),
    ).not.toContain('(0, db).select();');
  });

  it.each([['a.tsx'], ['a.jsx'], ['a.js'], ['a.mjs']])(
    '%s では JSX と区別できない <T>x の変種を生成しない',
    (name) => {
      const codes = readCodes({
        target: 'db',
        use: (x) => `${x}.select();`,
        filename: `/repo/${name}`,
        covers: ['wrapper'],
      });
      expect(codes).not.toContain('(<unknown>db).select();');
      expect(codes).toContain('(0, db).select();');
    },
  );

  it('適用できないグループや変種を宣言すると失敗する', () => {
    const subject = {
      target: 'db',
      use: (x: string) => `${x};`,
      filename: '/repo/a.ts',
    };
    expect(() => newBypassSnippets({ ...subject, covers: ['member'] })).toThrow(/グループ/);
    expect(() => newBypassSnippets({ ...subject, covers: ['invocation'] })).toThrow(/グループ/);
    expect(() => newBypassSnippets({ ...subject, args: 'ctx', covers: ['receiver'] })).toThrow(
      /グループ/,
    );
    expect(() =>
      newBypassSnippets({ ...subject, covers: ['wrapper'], except: ['awaited'] }),
    ).toThrow(/except/);
  });

  it('生成したコードはすべて構文として正しく、重複しない', () => {
    const codes = readCodes({
      target: 'ctx.db',
      args: 'ctx',
      use: (call) => `${call}.select();`,
      filename: '/repo/a.ts',
      covers: [
        'wrapper',
        'branch',
        'await',
        'alias',
        'cycle',
        'member',
        'container',
        'invocation',
        'receiver',
        'copy',
      ],
    });

    for (const code of codes) {
      expect(() => parse(code, { ecmaVersion: 2023, sourceType: 'module' })).not.toThrow();
    }
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('newBypassCases', () => {
  it('すべての変種に同じ errors を付ける', () => {
    const cases = newBypassCases({
      target: 'db',
      use: (x) => `${x}.select();`,
      filename: '/repo/a.ts',
      covers: ['await'],
      errors: [{ messageId: 'noRawDbCall' }],
    });

    expect(cases).toEqual([
      {
        name: 'db の変種 awaited',
        filename: '/repo/a.ts',
        code: '(await db).select();',
        errors: [{ messageId: 'noRawDbCall' }],
      },
    ]);
  });
});
