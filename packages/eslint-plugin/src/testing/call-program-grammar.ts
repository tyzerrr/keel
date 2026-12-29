import type {
  AssignedValue,
  BoxKey,
  CallProgram,
  ProgramExpression,
  ProgramStatement,
  SourceText,
  UntracedSibling,
  UntracedValue,
  VariableDefinition,
} from './call-program.type.ts';

const THIS_NAMES = ['self', 'other', 'third', 'outer'];

const ARGUMENT_NAMES = ['a', 'b', 'c', 'd'];

const newName = (name: SourceText): ProgramExpression => ({ kind: 'name', name });

const FIRST = newName('f');

const SECOND = newName('g');

const newBind = (
  target: ProgramExpression,
  { step, withArgument }: { readonly step: number; readonly withArgument: boolean },
): ProgramExpression => ({
  kind: 'bind',
  target,
  thisArgument: THIS_NAMES[step] ?? 'outer',
  arguments: withArgument ? ARGUMENT_NAMES.slice(step, step + 1) : [],
});

const listBinds = (target: ProgramExpression, step: number): readonly ProgramExpression[] => [
  newBind(target, { step, withArgument: true }),
  newBind(target, { step, withArgument: false }),
];

const listOperands = (target: ProgramExpression, step: number): readonly ProgramExpression[] => [
  target,
  ...listBinds(target, step),
];

const newChoice = (
  left: ProgramExpression,
  right: ProgramExpression,
  operator: Extract<ProgramExpression, { readonly kind: 'choice' }>['operator'] = '?',
): ProgramExpression => ({ kind: 'choice', operator, left, right });

const newBox = (value: ProgramExpression): ProgramExpression => ({
  kind: 'box',
  key: 'run',
  value,
  override: null,
});

const newUnbox = (box: ProgramExpression): ProgramExpression => ({
  kind: 'unbox',
  key: 'run',
  box,
});

const newReference = (name: SourceText, { isBoxed }: VariableDefinition): ProgramExpression =>
  isBoxed ? newUnbox(newName(name)) : newName(name);

const newPlain = (value: ProgramExpression): VariableDefinition => ({
  value,
  pattern: null,
  fallback: null,
  isBoxed: false,
});

const newBoxed = (value: ProgramExpression): VariableDefinition => ({
  value: newBox(value),
  pattern: null,
  fallback: null,
  isBoxed: true,
});

const newDefaulted = (
  value: ProgramExpression,
  fallback: ProgramExpression,
): VariableDefinition => ({ value, pattern: 'run', fallback, isBoxed: false });

const newStatement = (
  kind: 'const' | 'let' | 'assign',
  { name, value, pattern, fallback }: AssignedValue & Pick<ProgramStatement, 'name'>,
): ProgramStatement => ({ kind, name, value, pattern, fallback });

const listDefinitions = (
  target: ProgramExpression,
  step: number,
): readonly VariableDefinition[] => {
  const operands = listOperands(target, step);
  const partners = [SECOND, newBind(SECOND, { step, withArgument: true })];
  const pairs = operands.flatMap((operand) => partners.map((partner) => ({ operand, partner })));
  return [
    ...operands.map(newPlain),
    ...operands.map(newBoxed),
    ...pairs.flatMap(({ operand, partner }) => [
      newPlain(newChoice(operand, partner)),
      newPlain(newChoice(partner, operand)),
      newPlain(newChoice(operand, partner, '??')),
      newPlain(newChoice(operand, partner, '||')),
      newDefaulted(newBox(operand), partner),
      newDefaulted(newBox(partner), operand),
    ]),
  ];
};

export const listConstPrograms = (): readonly CallProgram[] =>
  listDefinitions(FIRST, 0).flatMap((first) =>
    listDefinitions(newReference('v0', first), 1).map((second) => ({
      statements: [
        newStatement('const', { name: 'v0', ...first }),
        newStatement('const', { name: 'v1', ...second }),
      ],
      callee: newReference('v1', second),
      form: 'direct',
    })),
  );

export const listCallFormPrograms = (): readonly CallProgram[] => {
  const forms = ['direct', 'call', 'bind', 'partial'] as const;
  return listDefinitions(FIRST, 0).flatMap((definition) =>
    forms.flatMap((form): readonly CallProgram[] => [
      {
        statements: [newStatement('const', { name: 'v0', ...definition })],
        callee: newReference('v0', definition),
        form,
      },
      ...(definition.fallback === null
        ? [
            {
              statements: [],
              callee: definition.isBoxed ? newUnbox(definition.value) : definition.value,
              form,
            },
          ]
        : []),
    ]),
  );
};

const newAliasChain = ({
  prefix,
  length,
}: {
  readonly prefix: SourceText;
  readonly length: number;
}): readonly ProgramStatement[] =>
  Array.from({ length }, (_, index) =>
    newStatement('const', {
      name: `${prefix}${index + 1}`,
      ...newPlain(newName(`${prefix}${index}`)),
    }),
  );

const listClosings = (target: ProgramExpression): readonly (readonly ProgramExpression[])[] => {
  const branch = newChoice(target, SECOND);
  return [
    [target],
    [newBind(target, { step: 3, withArgument: true })],
    [branch],
    [branch, newBind(newName('close0'), { step: 3, withArgument: true })],
  ];
};

export const listLongChainPrograms = (): readonly CallProgram[] =>
  listDefinitions(FIRST, 0).flatMap((definition) =>
    [5, 6, 7, 8, 9, 17].flatMap((length) =>
      listClosings(newReference(`v${length}`, definition)).map((closing) => ({
        statements: [
          newStatement('const', { name: 'v0', ...definition }),
          ...newAliasChain({ prefix: 'v', length }),
          ...closing.map((value, index) =>
            newStatement('const', { name: `close${index}`, ...newPlain(value) }),
          ),
        ],
        callee: newName(`close${closing.length - 1}`),
        form: 'direct' as const,
      })),
    ),
  );

const listReassignedPrograms = ({
  isFirstBoxed,
  isSecondBoxed,
  withSecondReassignment,
}: {
  readonly isFirstBoxed: boolean;
  readonly isSecondBoxed: boolean;
  readonly withSecondReassignment: boolean;
}): readonly CallProgram[] => {
  const newFirst = isFirstBoxed ? newBoxed : newPlain;
  const newSecond = isSecondBoxed ? newBoxed : newPlain;
  const first = newReference('p', newFirst(FIRST));
  const second = newReference('q', newSecond(FIRST));
  const lostPartner = newBind(SECOND, { step: 1, withArgument: true });
  const initials = [FIRST, newBind(FIRST, { step: 0, withArgument: true })].map(newFirst);
  const seconds = [
    ...[...listOperands(first, 1), newChoice(first, lostPartner)].map(newSecond),
    ...(isSecondBoxed
      ? []
      : [newDefaulted(isFirstBoxed ? newName('p') : newBox(first), lostPartner)]),
  ];
  const reassignments = [
    ...[first, second, SECOND].flatMap((target) => listOperands(target, 2)),
    newChoice(second, newBind(SECOND, { step: 2, withArgument: true })),
    newChoice(newBind(first, { step: 2, withArgument: true }), second),
  ].map(newFirst);
  const secondReassignments = withSecondReassignment
    ? [
        first,
        newBind(first, { step: 3, withArgument: true }),
        newChoice(first, newBind(second, { step: 3, withArgument: true })),
      ].map((value) => [newStatement('assign', { name: 'q', ...newSecond(value) })])
    : [[]];
  return initials.flatMap((initial) =>
    seconds.flatMap((secondDefinition) =>
      reassignments.flatMap((reassignment) =>
        secondReassignments.flatMap((secondReassignment) =>
          [first, second].map((callee) => ({
            statements: [
              newStatement('let', { name: 'p', ...initial }),
              newStatement('let', { name: 'q', ...secondDefinition }),
              newStatement('assign', { name: 'p', ...reassignment }),
              ...secondReassignment,
            ],
            callee,
            form: 'direct' as const,
          })),
        ),
      ),
    ),
  );
};

const PLAIN_VARIABLES = { isFirstBoxed: false, isSecondBoxed: false };

export const listLetPrograms = (): readonly CallProgram[] => [
  ...listReassignedPrograms({ ...PLAIN_VARIABLES, withSecondReassignment: false }),
  ...listReassignedPrograms({ ...PLAIN_VARIABLES, withSecondReassignment: true }),
  ...[
    { isFirstBoxed: true, isSecondBoxed: false },
    { isFirstBoxed: false, isSecondBoxed: true },
    { isFirstBoxed: true, isSecondBoxed: true },
  ].flatMap((boxes) => listReassignedPrograms({ ...boxes, withSecondReassignment: false })),
];

const listReceivedPrograms = (
  received: readonly ProgramStatement[],
  name: SourceText,
): readonly CallProgram[] => {
  const variable = newName(name);
  const reassignments = [
    SECOND,
    newBind(SECOND, { step: 1, withArgument: true }),
    newBind(variable, { step: 1, withArgument: true }),
    newChoice(variable, newBind(SECOND, { step: 1, withArgument: true })),
  ];
  const closings = [
    { statements: [], callee: variable },
    {
      statements: [
        newStatement('const', {
          name: 'close',
          ...newPlain(newBind(variable, { step: 3, withArgument: true })),
        }),
      ],
      callee: newName('close'),
    },
  ];
  const written = (['assign', 'guarded'] as const).flatMap((kind) =>
    reassignments.map((value): readonly ProgramStatement[] => [
      kind === 'assign' ? newStatement(kind, { name, ...newPlain(value) }) : { kind, name, value },
    ]),
  );
  return [[], ...written].flatMap((writes) =>
    closings.map(({ statements, callee }) => ({
      statements: [...received, ...writes, ...statements],
      callee,
      form: 'direct' as const,
    })),
  );
};

export const listReceivedValuePrograms = (): readonly CallProgram[] => {
  const values = [FIRST, newBind(FIRST, { step: 0, withArgument: true })];
  const assigned = values.flatMap((value) =>
    (['each', 'element', 'rest'] as const).map((kind): readonly ProgramStatement[] => [
      { kind: 'declare', name: 'p' },
      { kind, name: 'p', value },
    ]),
  );
  const opaque = (['param', 'caught'] as const).map((kind): readonly ProgramStatement[] => [
    { kind, name: 'p', value: FIRST },
  ]);
  return [...assigned, ...opaque, [{ kind: 'function' as const, name: 'p' }]].flatMap((received) =>
    listReceivedPrograms(received, 'p'),
  );
};

const KEYS: readonly BoxKey[] = ['run', '[KEY]'];

export const listKeyedPrograms = (): readonly CallProgram[] => {
  const pairs = [
    [FIRST, newBind(SECOND, { step: 0, withArgument: true })],
    [newBind(FIRST, { step: 0, withArgument: true }), SECOND],
    [newBind(FIRST, { step: 0, withArgument: true }), null],
    [FIRST, null],
  ] as const;
  const boxes = KEYS.flatMap((key) =>
    pairs.map(([value, override]): ProgramExpression => ({ kind: 'box', key, value, override })),
  );
  const unrelated: ProgramExpression = {
    kind: 'box',
    key: '[OTHER]',
    value: newBind(SECOND, { step: 0, withArgument: true }),
    override: FIRST,
  };
  return [...boxes, unrelated].flatMap((box) =>
    (['const', 'let'] as const).flatMap((kind) =>
      [0, 7].flatMap((length) => {
        const statements = [
          newStatement(kind, { name: 'v0', ...newPlain(box) }),
          ...newAliasChain({ prefix: 'v', length }),
        ];
        const source = newName(`v${length}`);
        return KEYS.flatMap((key): readonly CallProgram[] => [
          { statements, callee: { kind: 'unbox', key, box: source }, form: 'direct' },
          {
            statements: [
              ...statements,
              newStatement(kind, { name: 'q', value: source, pattern: key, fallback: null }),
            ],
            callee: newName('q'),
            form: 'direct',
          },
        ]);
      }),
    ),
  );
};

const nestTimes = (
  count: number,
  value: ProgramExpression,
  wrap: (inner: ProgramExpression) => ProgramExpression,
): ProgramExpression =>
  Array.from({ length: count }).reduce<ProgramExpression>((inner) => wrap(inner), value);

export const listDeepPrograms = (): readonly CallProgram[] => {
  const values = [
    FIRST,
    newBind(FIRST, { step: 0, withArgument: true }),
    newChoice(FIRST, newBind(SECOND, { step: 0, withArgument: true })),
  ];
  return values.flatMap((value) =>
    [2, 3, 4, 9, 11].flatMap((depth) => {
      const nested = nestTimes(depth, value, newBox);
      const chains = (['const', 'let'] as const).flatMap((kind) =>
        [0, 7, 8].map(
          (length): CallProgram => ({
            statements: [
              newStatement(kind, { name: 'v0', ...newPlain(nested) }),
              ...newAliasChain({ prefix: 'v', length }),
            ],
            callee: nestTimes(depth, newName(`v${length}`), newUnbox),
            form: 'direct',
          }),
        ),
      );
      const growing: CallProgram = {
        statements: [
          newStatement('let', { name: 'p', ...newPlain(nested) }),
          newStatement('const', {
            name: 'q',
            value: newName('p'),
            pattern: 'run',
            fallback: null,
          }),
          newStatement('assign', { name: 'p', ...newPlain(newName('q')) }),
        ],
        callee: newName('p'),
        form: 'direct',
      };
      return [...chains, growing];
    }),
  );
};

export const listPropertyPrograms = (): readonly CallProgram[] => {
  const values = [FIRST, newBind(FIRST, { step: 0, withArgument: true })];
  const property = newUnbox(newName('p'));
  const writes = [
    SECOND,
    newBind(SECOND, { step: 1, withArgument: true }),
    newBind(property, { step: 1, withArgument: true }),
  ];
  return values.flatMap((value) =>
    writes.flatMap((write) =>
      [
        { kind: 'const', writeKind: 'property' } as const,
        { kind: 'let', writeKind: 'property' } as const,
        { kind: 'const', writeKind: 'aliasedProperty' } as const,
        { kind: 'let', writeKind: 'aliasedProperty' } as const,
      ].flatMap(({ kind, writeKind }) => {
        const statements: readonly ProgramStatement[] = [
          newStatement(kind, { name: 'p', ...newBoxed(value) }),
          { kind: writeKind, name: 'p', value: write },
        ];
        return [
          { statements, callee: property, form: 'direct' as const },
          {
            statements: [
              ...statements,
              newStatement('const', { name: 'q', ...newPlain(property) }),
            ],
            callee: newName('q'),
            form: 'direct' as const,
          },
          {
            statements: [
              ...statements,
              newStatement('const', {
                name: 'q',
                ...newPlain(newBind(property, { step: 3, withArgument: true })),
              }),
            ],
            callee: newName('q'),
            form: 'direct' as const,
          },
        ];
      }),
    ),
  );
};

export const listPairPrograms = (): readonly CallProgram[] => {
  const pairs = listOperands(FIRST, 0).flatMap((run) =>
    listOperands(SECOND, 1).map((alt): ProgramExpression => ({ kind: 'pair', run, alt })),
  );
  return pairs.flatMap((pair) =>
    (['const', 'let'] as const).flatMap((kind) =>
      [0, 7].flatMap((length): readonly CallProgram[] => {
        const statements = [
          newStatement(kind, { name: 'v0', ...newPlain(pair) }),
          ...newAliasChain({ prefix: 'v', length }),
        ];
        const source = newName(`v${length}`);
        const [run, alt] = (['run', 'alt'] as const).map(
          (key): ProgramExpression => ({ kind: 'unbox', key, box: source }),
        );
        if (run === undefined || alt === undefined) {
          return [];
        }
        const probed = { kind: 'probed', name: 'v0' } as const;
        const received = { name: 'q', value: source, fallback: null };
        return [
          { statements, callee: run, form: 'direct' },
          { statements, callee: alt, form: 'direct' },
          {
            statements: [...statements, { ...probed, value: run }],
            callee: alt,
            form: 'direct',
          },
          {
            statements: [...statements, { ...probed, value: alt }],
            callee: run,
            form: 'direct',
          },
          {
            statements: [
              ...statements,
              newStatement('let', { ...received, pattern: 'run' }),
              newStatement('assign', { ...received, pattern: 'alt' }),
            ],
            callee: newName('q'),
            form: 'direct',
          },
        ];
      }),
    ),
  );
};

export const listMakerPrograms = (): readonly CallProgram[] => {
  const values = [
    FIRST,
    newBind(FIRST, { step: 0, withArgument: true }),
    newChoice(FIRST, newBind(SECOND, { step: 0, withArgument: true })),
  ];
  return values.flatMap((value) =>
    [0, 1, 2, 4, 6].flatMap((depth) =>
      (['const', 'let'] as const).flatMap((kind) =>
        [0, 8].flatMap((length): readonly CallProgram[] => {
          const maker: ProgramExpression = { kind: 'maker', value };
          const statements = [
            newStatement(kind, { name: 'v0', ...newPlain(nestTimes(depth, maker, newBox)) }),
            ...newAliasChain({ prefix: 'v', length }),
          ];
          const made: ProgramExpression = {
            kind: 'made',
            maker: nestTimes(depth, newName(`v${length}`), newUnbox),
          };
          return [
            { statements, callee: made, form: 'direct' },
            {
              statements: [...statements, newStatement('const', { name: 'q', ...newPlain(made) })],
              callee: newName('q'),
              form: 'direct',
            },
          ];
        }),
      ),
    ),
  );
};

const newLostBind = (target: ProgramExpression): ProgramExpression => ({
  kind: 'bind',
  target,
  thisArgument: 'lost',
  arguments: ['e'],
});

const newLongChainValue = (value: ProgramExpression, length: number): UntracedValue => ({
  statements: [
    newStatement('const', { name: 'long0', ...newPlain(value) }),
    ...newAliasChain({ prefix: 'long', length }),
  ],
  value: newName(`long${length}`),
});

const listUntracedValues = (): readonly UntracedValue[] => {
  const boxedLoop = newBoxed(newLostBind(SECOND));
  return [
    newLongChainValue(newLostBind(SECOND), 6),
    newLongChainValue(newLostBind(SECOND), 8),
    newLongChainValue(SECOND, 8),
    {
      statements: [
        newStatement('let', { name: 'loop', ...newPlain(SECOND) }),
        newStatement('assign', { name: 'loop', ...newPlain(newLostBind(newName('loop'))) }),
      ],
      value: newName('loop'),
    },
    {
      statements: [
        newStatement('let', { name: 'loop', ...newPlain(SECOND) }),
        newStatement('let', { name: 'back', ...newPlain(newName('loop')) }),
        newStatement('assign', { name: 'loop', ...newPlain(newName('back')) }),
      ],
      value: newName('loop'),
    },
    {
      statements: [
        newStatement('let', { name: 'loop', ...boxedLoop }),
        newStatement('const', {
          name: 'back',
          ...newDefaulted(newName('loop'), newLostBind(SECOND)),
        }),
        newStatement('assign', { name: 'loop', ...newBoxed(newLostBind(newName('back'))) }),
      ],
      value: newReference('loop', boxedLoop),
    },
    {
      statements: [
        newStatement('let', { name: 'loop', ...newPlain(SECOND) }),
        newStatement('let', { name: 'back', ...newPlain(newLostBind(newName('loop'))) }),
        newStatement('assign', { name: 'loop', ...newPlain(newName('back')) }),
      ],
      value: newName('back'),
    },
  ];
};

const newWrappedProgram = (
  statements: CallProgram['statements'],
  { callee, isRebound }: { readonly callee: ProgramExpression; readonly isRebound: boolean },
): CallProgram => ({
  statements: isRebound
    ? [
        ...statements,
        newStatement('const', { name: 'branch', ...newPlain(callee) }),
        newStatement('const', {
          name: 'rebound',
          ...newPlain(newBind(newName('branch'), { step: 3, withArgument: true })),
        }),
      ]
    : statements,
  callee: isRebound ? newName('rebound') : callee,
  form: 'direct',
});

export const listUntracedSiblings = (): readonly UntracedSibling[] => {
  const constBases = listDefinitions(FIRST, 0).map((definition) => ({
    statements: [newStatement('const', { name: 'v0', ...definition })],
    callee: newReference('v0', definition),
  }));
  const letBases = listReassignedPrograms({ ...PLAIN_VARIABLES, withSecondReassignment: false });
  const bases = [...constBases, ...letBases.filter((_, index) => index % 8 === 0)];
  return bases.flatMap(({ statements, callee }) =>
    [false, true].map((isRebound) => ({
      base: newWrappedProgram(statements, { callee, isRebound }),
      mixed: listUntracedValues().flatMap((untraced) =>
        [newChoice(callee, untraced.value), newChoice(untraced.value, callee)].map((choice) =>
          newWrappedProgram([...untraced.statements, ...statements], {
            callee: choice,
            isRebound,
          }),
        ),
      ),
    })),
  );
};
