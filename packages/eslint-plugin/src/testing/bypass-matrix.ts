import type { InvalidTestCase } from '@typescript-eslint/rule-tester';
import { expect } from 'vitest';
import type {
  BypassGroup,
  BypassRendering,
  BypassSubject,
  BypassVariant,
  SourceText,
} from './bypass-matrix.type.ts';

const MEMBER_TARGET_PATTERN = /^(?<owner>.+)\.(?<property>[A-Za-z_$][\w$]*)$/;

const JSX_FILE_PATTERN = /\.(?:[jt]sx|[cm]?js)$/;

const newValueVariant = (
  group: BypassGroup,
  render: (target: SourceText) => BypassRendering,
): BypassVariant => ({ group, render: ({ target }) => render(target) });

const newMemberVariant = (
  render: (owner: SourceText, property: SourceText) => BypassRendering,
): BypassVariant => ({
  group: 'member',
  render: ({ member }) => (member === null ? null : render(member.owner, member.property)),
});

const newInvocationVariant = (
  render: (target: SourceText, args: SourceText) => BypassRendering,
): BypassVariant => ({
  group: 'invocation',
  render: ({ target, args }) => (args === null ? null : render(target, args)),
});

const BYPASS_VARIANTS = {
  sequence: newValueVariant('wrapper', (x) => ({ value: `(0, ${x})` })),
  nonNull: newValueVariant('wrapper', (x) => ({ value: `${x}!` })),
  asExpression: newValueVariant('wrapper', (x) => ({ value: `(${x} as unknown)` })),
  satisfiesExpression: newValueVariant('wrapper', (x) => ({ value: `(${x} satisfies unknown)` })),
  typeAssertion: newValueVariant('wrapper', (x) => ({ value: `(<unknown>${x})` })),
  instantiation: newValueVariant('wrapper', (x) => ({ value: `(${x}<unknown>)` })),
  nestedWrappers: newValueVariant('wrapper', (x) => ({ value: `((0, ${x}!) as unknown)` })),
  nullishLeft: newValueVariant('branch', (x) => ({ value: `(${x} ?? fallback)` })),
  nullishRight: newValueVariant('branch', (x) => ({ value: `(fallback ?? ${x})` })),
  nullishSelf: newValueVariant('branch', (x) => ({ value: `(${x} ?? ${x})` })),
  nullishEmptyObject: newValueVariant('branch', (x) => ({ value: `(${x} ?? {})` })),
  orLeft: newValueVariant('branch', (x) => ({ value: `(${x} || fallback)` })),
  orRight: newValueVariant('branch', (x) => ({ value: `(fallback || ${x})` })),
  andRight: newValueVariant('branch', (x) => ({ value: `(enabled && ${x})` })),
  consequent: newValueVariant('branch', (x) => ({ value: `(enabled ? ${x} : fallback)` })),
  alternate: newValueVariant('branch', (x) => ({ value: `(enabled ? fallback : ${x})` })),
  assignmentResult: newValueVariant('branch', (x) => ({
    setup: 'let held;',
    value: `(held = ${x})`,
  })),
  awaited: newValueVariant('await', (x) => ({ value: `(await ${x})` })),
  constAlias: newValueVariant('alias', (x) => ({
    setup: `const alias = ${x};`,
    value: 'alias',
  })),
  chainedAlias: newValueVariant('alias', (x) => ({
    setup: `const first = ${x}; const alias = first;`,
    value: 'alias',
  })),
  wrappedAlias: newValueVariant('alias', (x) => ({
    setup: `const alias = (0, ${x})!;`,
    value: 'alias',
  })),
  branchedAlias: newValueVariant('alias', (x) => ({
    setup: `const alias = enabled ? ${x} : fallback;`,
    value: 'alias',
  })),
  bracketKey: newMemberVariant((owner, key) => ({ value: `${owner}['${key}']` })),
  templateKey: newMemberVariant((owner, key) => ({ value: `${owner}[\`${key}\`]` })),
  constKey: newMemberVariant((owner, key) => ({
    setup: `const KEY = '${key}';`,
    value: `${owner}[KEY]`,
  })),
  optionalMember: newMemberVariant((owner, key) => ({ value: `(${owner}?.${key})` })),
  destructured: newMemberVariant((owner, key) => ({
    setup: `const { ${key}: alias } = ${owner};`,
    value: 'alias',
  })),
  destructuredLiteralKey: newMemberVariant((owner, key) => ({
    setup: `const { ['${key}']: alias } = ${owner};`,
    value: 'alias',
  })),
  destructuredDefault: newMemberVariant((owner, key) => ({
    setup: `const { ${key}: alias = fallback } = ${owner};`,
    value: 'alias',
  })),
  objectProperty: newValueVariant('container', (x) => ({
    setup: `const box = { held: ${x} };`,
    value: 'box.held',
  })),
  inlineObjectProperty: newValueVariant('container', (x) => ({ value: `({ held: ${x} }).held` })),
  spreadObjectProperty: newValueVariant('container', (x) => ({
    setup: `const box = { held: ${x} }; const copied = { ...box };`,
    value: 'copied.held',
  })),
  destructuredObjectProperty: newValueVariant('container', (x) => ({
    setup: `const { held } = { held: ${x} };`,
    value: 'held',
  })),
  optionalCall: newInvocationVariant((x, args) => ({ call: `${x}?.(${args})` })),
  functionCall: newInvocationVariant((x, args) => ({ call: `${x}.call(undefined, ${args})` })),
  bracketFunctionCall: newInvocationVariant((x, args) => ({
    call: `${x}['call'](undefined, ${args})`,
  })),
  functionApply: newInvocationVariant((x, args) => ({ call: `${x}.apply(undefined, [${args}])` })),
  functionBind: newInvocationVariant((x, args) => ({ call: `${x}.bind(undefined)(${args})` })),
  functionBindArguments: newInvocationVariant((x, args) => ({
    call: `${x}.bind(undefined, ${args})()`,
  })),
  reflectApply: newInvocationVariant((x, args) => ({
    call: `Reflect.apply(${x}, undefined, [${args}])`,
  })),
  objectSpread: newValueVariant('copy', (x) => ({ value: `({ ...${x} })` })),
  objectAssign: newValueVariant('copy', (x) => ({ value: `Object.assign({}, ${x})` })),
  objectFromEntries: newValueVariant('copy', (x) => ({
    value: `Object.fromEntries(Object.entries(${x}))`,
  })),
  structuredCloneCall: newValueVariant('copy', (x) => ({ value: `structuredClone(${x})` })),
  cloneHelper: newValueVariant('copy', (x) => ({ value: `clone(${x})` })),
} satisfies Readonly<Record<string, BypassVariant>>;

const readSubject = (target: SourceText, args: SourceText | null): BypassSubject => {
  const { owner, property } = MEMBER_TARGET_PATTERN.exec(target)?.groups ?? {};
  return {
    target,
    member: owner === undefined || property === undefined ? null : { owner, property },
    args,
  };
};

export const newBypassSnippets = ({
  target,
  use,
  args,
  prelude = '',
  filename,
  covers,
  except = [],
}: {
  readonly target: string;
  readonly use: (expression: string) => string;
  readonly args?: string;
  readonly prelude?: string;
  readonly filename: string;
  readonly covers: readonly BypassGroup[];
  readonly except?: readonly (keyof typeof BYPASS_VARIANTS)[];
}): readonly { readonly name: string; readonly filename: string; readonly code: string }[] => {
  const subject = readSubject(target, args ?? null);
  const excepted: ReadonlySet<string> = new Set(except);
  const rendered = Object.entries(BYPASS_VARIANTS).flatMap(([name, { group, render }]) => {
    const rendering = covers.includes(group) ? render(subject) : null;
    return rendering === null ? [] : [{ name, group, rendering }];
  });
  expect(
    covers.filter((group) => !rendered.some((variant) => variant.group === group)),
    `${target} から 1 件も生成できないグループ`,
  ).toEqual([]);
  expect(
    except.filter((name) => !rendered.some((variant) => variant.name === name)),
    `${target} では生成されないのに except に書かれた変種`,
  ).toEqual([]);

  return rendered
    .filter(
      ({ name }) =>
        !excepted.has(name) && !(name === 'typeAssertion' && JSX_FILE_PATTERN.test(filename)),
    )
    .map(({ name, rendering: { setup, value, call } }) => {
      const expression = call ?? (args === undefined ? value : `${value}(${args})`) ?? target;
      return {
        name: `${target} の変種 ${name}`,
        filename,
        code: [prelude, setup, use(expression)].filter(Boolean).join(' '),
      };
    });
};

export const newBypassCases = <MessageIds extends string>({
  errors,
  ...subject
}: Parameters<typeof newBypassSnippets>[0] & {
  readonly errors: InvalidTestCase<MessageIds, []>['errors'];
}) => newBypassSnippets(subject).map((snippet) => ({ ...snippet, errors }));
