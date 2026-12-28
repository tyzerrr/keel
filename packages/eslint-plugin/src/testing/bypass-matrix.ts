import type { InvalidTestCase } from '@typescript-eslint/rule-tester';
import { expect } from 'vitest';
import type {
  BypassGroup,
  BypassSubject,
  BypassVariant,
  CallRendering,
  SourceText,
  ValueRendering,
} from './bypass-matrix.type.ts';

const MEMBER_TARGET_PATTERN = /^(?<owner>.+)\.(?<property>[A-Za-z_$][\w$]*)$/;

const JSX_FILE_PATTERN = /\.(?:[jt]sx|[cm]?js)$/;

const newValueVariant = (
  group: BypassGroup,
  render: (target: SourceText) => ValueRendering,
): BypassVariant => ({ group, render: ({ target }) => ({ kind: 'value', ...render(target) }) });

const newMemberVariant = (
  render: (owner: SourceText, property: SourceText) => ValueRendering,
): BypassVariant => ({
  group: 'member',
  render: ({ member }) =>
    member === null ? null : { kind: 'value', ...render(member.owner, member.property) },
});

const newInvocationVariant = (
  render: (target: SourceText, args: SourceText) => CallRendering,
): BypassVariant => ({
  group: 'invocation',
  render: ({ target, args }) => (args === null ? null : { kind: 'call', ...render(target, args) }),
});

const newReceiverVariant = (
  render: (owner: SourceText, property: SourceText, args: SourceText) => CallRendering,
): BypassVariant => ({
  group: 'receiver',
  render: ({ member, args }) =>
    member === null || args === null
      ? null
      : { kind: 'call', ...render(member.owner, member.property, args) },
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
  reassignedAlias: newValueVariant('alias', (x) => ({
    setup: `let alias = fallback; alias = ${x};`,
    value: 'alias',
  })),
  cyclicAlias: newValueVariant('cycle', (x) => ({
    setup: `let alias = ${x}; alias = alias ?? fallback;`,
    value: 'alias',
  })),
  cyclicCall: newValueVariant('cycle', (x) => ({
    setup: `let alias = ${x}; alias = alias(input);`,
    value: 'alias',
  })),
  cyclicMethodCall: newValueVariant('cycle', (x) => ({
    setup: `let alias = ${x}; alias = alias.with(input);`,
    value: 'alias',
  })),
  cyclicMutualCall: newValueVariant('cycle', (x) => ({
    setup: 'const first = second(input); const second = first(input);',
    value: `(first ?? ${x})`,
  })),
  cyclicCallbackParameter: newValueVariant('cycle', (x) => ({
    setup: `let alias = ${x}; alias.transaction((inner) => { alias = inner; });`,
    value: 'alias',
  })),
  cyclicKey: newValueVariant('cycle', (x) => ({
    setup: 'const KEYS = { [KEY]: input }; const KEY = KEYS.held;',
    value: `(fallback[KEY] ?? ${x})`,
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
  boundAliasArguments: newInvocationVariant((x, args) => ({
    setup: `const bound = ${x}.bind(undefined, ${args});`,
    call: 'bound()',
  })),
  ownerCall: newReceiverVariant((owner, key, args) => ({
    call: `${owner}.${key}.call(${owner}, ${args})`,
  })),
  borrowedCall: newReceiverVariant((owner, key, args) => ({
    call: `fallback.${key}.call(${owner}, ${args})`,
  })),
  borrowedApply: newReceiverVariant((owner, key, args) => ({
    call: `fallback.${key}.apply(${owner}, [${args}])`,
  })),
  borrowedBind: newReceiverVariant((owner, key, args) => ({
    call: `fallback.${key}.bind(${owner})(${args})`,
  })),
  borrowedReflectApply: newReceiverVariant((owner, key, args) => ({
    call: `Reflect.apply(fallback.${key}, ${owner}, [${args}])`,
  })),
  borrowedBoundAlias: newReceiverVariant((owner, key, args) => ({
    setup: `const bound = fallback.${key}.bind(${owner}, ${args});`,
    call: 'bound()',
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
    .map(({ name, rendering }) => {
      const callArguments = args === undefined ? '' : `(${args})`;
      const expression =
        rendering.kind === 'call' ? rendering.call : `${rendering.value}${callArguments}`;
      return {
        name: `${target} の変種 ${name}`,
        filename,
        code: [prelude, rendering.setup, use(expression)].filter(Boolean).join(' '),
      };
    });
};

export const newBypassCases = <MessageIds extends string>({
  errors,
  ...subject
}: Parameters<typeof newBypassSnippets>[0] & {
  readonly errors: InvalidTestCase<MessageIds, []>['errors'];
}): readonly Pick<InvalidTestCase<MessageIds, []>, 'name' | 'filename' | 'code' | 'errors'>[] =>
  newBypassSnippets(subject).map((snippet) => ({ ...snippet, errors }));
