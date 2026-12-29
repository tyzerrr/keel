import { createContext, runInContext } from 'node:vm';
import type {
  AssignedValue,
  BoxKey,
  CallProgram,
  ExecutedCall,
  KnownCall,
  ProgramExecution,
  ProgramExpression,
  ProgramStatement,
  ReachableFunction,
  SourceText,
} from './call-program.type.ts';

export const PROBE_ARGUMENT = 'x';

export const PROBE_THIS = 'receiver';

export const MADE_TRAIL = '()';

const FUNCTION_NAMES = ['f', 'g'];

const TOKEN_NAMES = [
  'self',
  'other',
  'third',
  'outer',
  'lost',
  'a',
  'b',
  'c',
  'd',
  'e',
  PROBE_THIS,
  PROBE_ARGUMENT,
];

const newName = (name: SourceText): ProgramExpression => ({ kind: 'name', name });

const listExpressions = (expression: ProgramExpression): readonly ProgramExpression[] => {
  switch (expression.kind) {
    case 'name':
      return [expression];
    case 'bind':
      return [expression, ...listExpressions(expression.target)];
    case 'choice':
      return [
        expression,
        ...listExpressions(expression.left),
        ...listExpressions(expression.right),
      ];
    case 'box':
      return [
        expression,
        ...listExpressions(expression.value),
        ...(expression.override === null ? [] : listExpressions(expression.override)),
      ];
    case 'pair':
      return [expression, ...listExpressions(expression.run), ...listExpressions(expression.alt)];
    case 'maker':
      return [expression, ...listExpressions(expression.value)];
    case 'made':
      return [expression, ...listExpressions(expression.maker)];
    case 'unbox':
      return [expression, ...listExpressions(expression.box)];
  }
};

const renderOperand = (expression: ProgramExpression): SourceText =>
  ['choice', 'box', 'pair', 'maker'].includes(expression.kind)
    ? `(${renderExpression(expression)})`
    : renderExpression(expression);

const renderExpression = (expression: ProgramExpression): SourceText => {
  switch (expression.kind) {
    case 'name':
      return expression.name;
    case 'bind':
      return `${renderOperand(expression.target)}.bind(${[expression.thisArgument, ...expression.arguments].join(', ')})`;
    case 'choice': {
      const [left, right] = [expression.left, expression.right].map(renderOperand);
      return expression.operator === '?'
        ? `enabled ? ${left} : ${right}`
        : `${left} ${expression.operator} ${right}`;
    }
    case 'box':
      return `{ ${[
        `${expression.key}: ${renderExpression(expression.value)}`,
        ...(expression.override === null
          ? []
          : [`[key]: ${renderExpression(expression.override)}`]),
      ].join(', ')} }`;
    case 'pair':
      return `{ run: ${renderExpression(expression.run)}, alt: ${renderExpression(expression.alt)} }`;
    case 'maker':
      return `() => ${renderOperand(expression.value)}`;
    case 'made':
      return `${renderOperand(expression.maker)}()`;
    case 'unbox': {
      const isPlainKey = expression.key === 'run' || expression.key === 'alt';
      return `${renderOperand(expression.box)}${isPlainKey ? '.' : ''}${expression.key}`;
    }
  }
};

const renderTarget = (name: SourceText, { pattern, fallback }: AssignedValue): SourceText => {
  if (pattern === null) {
    return name;
  }
  const received = fallback === null ? name : `${name} = ${renderExpression(fallback)}`;
  return `{ ${pattern}: ${received} }`;
};

const renderStatement = (statement: ProgramStatement, following: SourceText): SourceText => {
  const { name } = statement;
  if (statement.kind === 'declare') {
    return `let ${name}; ${following}`;
  }
  if (statement.kind === 'function') {
    return `function ${name}() {} ${following}`;
  }
  const value = renderExpression(statement.value);
  switch (statement.kind) {
    case 'const':
    case 'let':
      return `${statement.kind} ${renderTarget(name, statement)} = ${value}; ${following}`;
    case 'assign':
      return statement.pattern === null
        ? `${name} = ${value}; ${following}`
        : `(${renderTarget(name, statement)} = ${value}); ${following}`;
    case 'guarded':
      return `if (enabled) { ${name} = ${value}; } ${following}`;
    case 'each':
      return `for (${name} of [${value}]) {} ${following}`;
    case 'element':
      return `[${name}] = [${value}]; ${following}`;
    case 'rest':
      return `[...${name}] = [${value}]; ${following}`;
    case 'property':
      return `${name}.run = ${value}; ${following}`;
    case 'aliasedProperty':
      return `const held = ${name}; held.run = ${value}; ${following}`;
    case 'param':
      return `((${name}) => { ${following} })(${value});`;
    case 'probed':
      return `probe(${renderOperand(statement.value)}(${PROBE_ARGUMENT})); ${following}`;
    case 'caught':
      return `try { throw ${value}; } catch (${name}) { ${following} }`;
  }
};

const renderCall = ({ form, callee }: Pick<CallProgram, 'form' | 'callee'>): SourceText => {
  switch (form) {
    case 'direct':
      return `${renderOperand(callee)}(${PROBE_ARGUMENT})`;
    case 'call':
      return `${renderOperand(callee)}.call(${PROBE_THIS}, ${PROBE_ARGUMENT})`;
    case 'bind':
      return `${renderOperand(callee)}.bind(${PROBE_THIS}, ${PROBE_ARGUMENT})()`;
    case 'partial':
      return `${renderOperand(callee)}.bind(${PROBE_THIS}, ${PROBE_ARGUMENT})`;
  }
};

export const renderProgram = (program: CallProgram): SourceText => {
  const body = program.statements.reduceRight(
    (following, statement) => renderStatement(statement, following),
    `probe(${renderCall(program)});`,
  );
  return [
    ...(body.includes('[KEY]') ? ["const KEY = 'run';"] : []),
    ...(body.includes('[OTHER]') ? ["const OTHER = 'other';"] : []),
    body,
  ].join(' ');
};

const listOperands = (statement: ProgramStatement): readonly ProgramExpression[] => {
  if (statement.kind === 'declare' || statement.kind === 'function') {
    return [];
  }
  return 'fallback' in statement && statement.fallback !== null
    ? [statement.value, statement.fallback]
    : [statement.value];
};

const listChoicesIn = (operands: readonly ProgramExpression[]): readonly ProgramExpression[] =>
  operands
    .flatMap(listExpressions)
    .filter(
      (expression) =>
        expression.kind === 'choice' || (expression.kind === 'box' && expression.override !== null),
    );

const listChoices = (statement: ProgramStatement): readonly ProgramExpression[] =>
  listChoicesIn(listOperands(statement));

const readKeyName = (key: BoxKey | null): SourceText => (key === 'alt' ? 'alt' : 'run');

const renderExecutable = (
  expression: ProgramExpression,
  choices: readonly ProgramExpression[],
): SourceText => {
  switch (expression.kind) {
    case 'name':
      return FUNCTION_NAMES.includes(expression.name)
        ? expression.name
        : `read('${expression.name}', () => ${expression.name})`;
    case 'bind':
      return `(${renderExecutable(expression.target, choices)}).bind(${[expression.thisArgument, ...expression.arguments].join(', ')})`;
    case 'choice': {
      const picked = `pick(${choices.indexOf(expression)})`;
      const [left, right] = [expression.left, expression.right].map(
        (operand) => `(${renderExecutable(operand, choices)})`,
      );
      return expression.operator === '?'
        ? `(${picked} ? ${left} : ${right})`
        : `((${picked} ? ${left} : undefined) ${expression.operator} ${right})`;
    }
    case 'box': {
      const value = `${expression.key === '[OTHER]' ? 'other' : 'run'}: ${renderExecutable(expression.value, choices)}`;
      return expression.override === null
        ? `({ ${value} })`
        : `({ ${value}, [pick(${choices.indexOf(expression)}) ? 'run' : 'other']: ${renderExecutable(expression.override, choices)} })`;
    }
    case 'pair': {
      const [run, alt] = [expression.run, expression.alt].map((value) =>
        renderExecutable(value, choices),
      );
      return `({ run: ${run}, alt: ${alt} })`;
    }
    case 'maker':
      return `newMaker(() => ${renderExecutable(expression.value, choices)})`;
    case 'made':
      return `follow('${MADE_TRAIL}', (${renderExecutable(expression.maker, choices)})())`;
    case 'unbox':
      return `(${renderExecutable(expression.box, choices)}).${readKeyName(expression.key)}`;
  }
};

const countChoices = (statement: ProgramStatement): number =>
  listChoices(statement).length +
  (statement.kind === 'guarded' || ('fallback' in statement && statement.fallback !== null)
    ? 1
    : 0);

const renderExecutableAssignment = (
  name: SourceText,
  assigned: AssignedValue,
  choices: readonly ProgramExpression[],
): SourceText => {
  const value = renderExecutable(assigned.value, choices);
  if (assigned.pattern === null) {
    return `${name} = ${value}`;
  }
  const key = readKeyName(assigned.pattern);
  return assigned.fallback === null
    ? `{ ${key}: ${name} } = ${value}`
    : `{ ${key}: ${name} = ${renderExecutable(assigned.fallback, choices)} } = (pick(${choices.length}) ? ${value} : {})`;
};

const renderExecutableStatement = (
  statement: ProgramStatement,
  following: SourceText,
): SourceText => {
  const { name } = statement;
  if (statement.kind === 'declare') {
    return `let ${name}; ${following}`;
  }
  if (statement.kind === 'function') {
    return `let ${name} = newRecorder('${name}'); ${following}`;
  }
  const choices = listChoices(statement);
  const value = renderExecutable(statement.value, choices);
  switch (statement.kind) {
    case 'const':
    case 'let':
      return `${statement.kind} ${renderExecutableAssignment(name, statement, choices)}; ${following}`;
    case 'assign':
      return `(${renderExecutableAssignment(name, statement, choices)}); ${following}`;
    case 'guarded':
      return `if (pick(${choices.length})) { ${name} = ${value}; } ${following}`;
    case 'each':
      return `for (${name} of [${value}]) {} ${following}`;
    case 'element':
      return `[${name}] = [${value}]; ${following}`;
    case 'rest':
      return `[...${name}] = [${value}]; ${following}`;
    case 'property':
      return `${name}.run = ${value}; ${following}`;
    case 'aliasedProperty':
      return `const held = ${name}; held.run = ${value}; ${following}`;
    case 'param':
      return `((${name}) => { ${following} })(${value});`;
    case 'probed':
      return following;
    case 'caught':
      return `try { throw ${value}; } catch (${name}) { ${following} }`;
  }
};

const renderReorderedValue = (statement: ProgramStatement): SourceText | null => {
  const { kind, name } = statement;
  if (kind === 'declare' || kind === 'rest' || kind === 'probed') {
    return null;
  }
  if (kind === 'function') {
    return `newRecorder('${name}')`;
  }
  const choices = listChoices(statement);
  if (kind === 'const' || kind === 'let' || kind === 'assign') {
    return `((${renderExecutableAssignment(name, statement, choices)}), ${name})`;
  }
  const value = renderExecutable(statement.value, choices);
  return kind === 'property' || kind === 'aliasedProperty' ? `({ run: ${value} })` : value;
};

const EXECUTION_CONTEXT = createContext({});

const EXECUTION_PRELUDE = `
  'use strict';
  const notes = new WeakMap();
  const makers = new WeakSet();
  const newMaker = (make) => { makers.add(make); return make; };
  let observed = null;
  let mask = 0;
  let offset = 0;
  const pick = (index) => ((mask >> (offset + index)) & 1) === 1;
  const tag = (target, note) => {
    const tagged = function (...args) { return target.apply(this, args); };
    notes.set(tagged, note);
    tagged.bind = (...args) =>
      tag(Function.prototype.bind.apply(tagged, args), { ...note, isBound: true });
    return tagged;
  };
  const newRecorder = (callee) =>
    tag(
      function (...args) {
        observed = { callee, thisArgument: typeof this === 'string' ? this : null, arguments: args };
      },
      { callee, isBound: false, trail: [] },
    );
  const follow = (name, value) => {
    if (Array.isArray(value)) { return value; }
    if (makers.has(value)) { return newMaker(() => follow(name, value())); }
    if (typeof value === 'function') {
      const note = notes.get(value);
      return tag(value, { ...note, trail: [...note.trail, name] });
    }
    return value === undefined
      ? undefined
      : { run: follow(name, value.run), alt: follow(name, value.alt) };
  };
  const read = (name, readValue) => follow(name, readValue());
  const readTrail = (value) => {
    if (makers.has(value)) { return attempt(() => readTrail(value())); }
    return typeof value === 'function'
      ? notes.get(value).trail
      : attempt(() => readTrail(value.run ?? value.alt));
  };
  const observe = (call) => { observed = null; call(); return observed; };
  const describe = (value) => {
    if (makers.has(value)) { return '()' + describe(value()); }
    if (typeof value === 'function') {
      return JSON.stringify([notes.get(value), observe(() => value())]);
    }
    return value === undefined ? '' : '{' + describe(value.run) + ',' + describe(value.alt) + '}';
  };
  const attempt = (action) => {
    try { return action(); } catch (error) {
      if (error instanceof TypeError) { return undefined; }
      throw error;
    }
  };
  const forEachMask = (count, action) => {
    for (mask = 0; mask < 2 ** count; mask += 1) { action(); }
  };
`;

const readText = (value: unknown): SourceText | null => (typeof value === 'string' ? value : null);

const readList = <T>(
  value: unknown,
  readItem: (item: unknown) => T | null,
): readonly T[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }
  const items = value.map(readItem).filter((item) => item !== null);
  return items.length === value.length ? items : null;
};

const readKnownCall = (value: unknown): KnownCall | null => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('callee' in value && 'thisArgument' in value && 'arguments' in value)
  ) {
    return null;
  }
  const callee = readText(value.callee);
  const thisArgument = readText(value.thisArgument);
  const args = readList(value.arguments, readText);
  return callee === null || args === null || (thisArgument === null && value.thisArgument !== null)
    ? null
    : { callee, thisArgument, arguments: args };
};

const readExecutedCall = (value: unknown): ExecutedCall | null => {
  const call = readKnownCall(value);
  const trail =
    typeof value === 'object' && value !== null && 'trail' in value
      ? readList(value.trail, readText)
      : null;
  return call === null || trail === null ? null : { ...call, trail };
};

const readReachableFunction = (value: unknown): ReachableFunction | null => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('text' in value && 'callee' in value && 'isBound' in value) ||
    typeof value.isBound !== 'boolean'
  ) {
    return null;
  }
  const text = readText(value.text);
  const callee = readText(value.callee);
  return text === null || callee === null ? null : { text, callee, isBound: value.isBound };
};

const readProgramExecution = (value: unknown): ProgramExecution | null => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('executed' in value && 'reachableCalls' in value) ||
    !('reachableFunctions' in value && 'uncallable' in value)
  ) {
    return null;
  }
  const executed = readList(value.executed, readExecutedCall);
  const reachableCalls = readList(value.reachableCalls, readKnownCall);
  const reachableFunctions = readList(value.reachableFunctions, readReachableFunction);
  const uncallable = readList(value.uncallable, readText);
  return executed === null ||
    reachableCalls === null ||
    reachableFunctions === null ||
    uncallable === null
    ? null
    : { executed, reachableCalls, reachableFunctions, uncallable };
};

const renderNaturalRun = (program: CallProgram, probeCall: SourceText): SourceText => {
  const probeChoices = listChoicesIn([program.callee]);
  const counts = [...program.statements.map(countChoices), probeChoices.length];
  const readOffset = (index: number): number =>
    counts.slice(0, index).reduce((total, count) => total + count, 0);
  const body = program.statements.reduceRight(
    (following, statement, index) =>
      `offset = ${readOffset(index)}; ${renderExecutableStatement(statement, following)}`,
    `offset = ${readOffset(program.statements.length)};
      const callee = ${renderExecutable(program.callee, probeChoices)};
      addTo(executed, { ...observe(() => ${probeCall}), trail: notes.get(callee).trail });`,
  );
  return `forEachMask(${readOffset(counts.length)}, () => attempt(() => { ${body} }));`;
};

const listInspections = (program: CallProgram) => {
  const names = [...new Set(program.statements.map(({ name }) => name))];
  const arrays = program.statements.flatMap((statement) =>
    statement.kind === 'rest'
      ? [statement.name, `[${renderExpression(statement.value)}]`].map((text) => ({
          text,
          executable: '[]',
          count: 0,
        }))
      : [],
  );
  const expressions = [
    ...program.statements.flatMap((statement) =>
      listOperands(statement).map((value) => ({ value, choices: listChoices(statement) })),
    ),
    { value: program.callee, choices: listChoicesIn([program.callee]) },
    ...names.map((name) => ({ value: newName(name), choices: [] })),
  ].flatMap(({ value, choices }) =>
    listExpressions(value).map((expression) => ({
      text: renderExpression(expression),
      executable: renderExecutable(expression, choices),
      count: choices.length,
    })),
  );
  return [...arrays, ...expressions];
};

const renderReorderedRun = (program: CallProgram, probeCall: SourceText): SourceText => {
  const names = [...new Set(program.statements.map(({ name }) => name))];
  const probeChoices = listChoicesIn([program.callee]);
  const steps = program.statements.flatMap((statement) => {
    const value = renderReorderedValue(statement);
    return value === null
      ? []
      : [`{ name: '${statement.name}', count: ${countChoices(statement)}, run: () => ${value} }`];
  });
  return `
    let ${[...names, 'unused'].join(', ')};
    offset = 0;
    const known = new Map(${JSON.stringify(names)}.map((name) => [name, new Map()]));
    let cursor = 0;
    let widest = 0;
    const read = (name) => {
      const values = [...known.get(name).values()];
      widest = Math.max(widest, values.length);
      return follow(name, values[cursor]);
    };
    const forEachValue = (count, evaluate, accept) => {
      forEachMask(count, () => {
        cursor = 0;
        do {
          widest = 0;
          const value = attempt(evaluate);
          if (value !== undefined) {
            const trail = Array.isArray(value) ? [] : readTrail(value);
            if (trail !== undefined && new Set(trail).size === trail.length) { accept(value); }
          }
          cursor += 1;
        } while (cursor < widest);
      });
    };
    const steps = [${steps.join(', ')}];
    let isGrowing = true;
    while (isGrowing) {
      isGrowing = false;
      for (const { name, count, run } of steps) {
        forEachValue(count, run, (value) => {
          const key = describe(value);
          if (!known.get(name).has(key)) {
            known.get(name).set(key, value);
            isGrowing = true;
          }
        });
      }
    }
    ${listInspections(program)
      .map(
        ({ text, executable, count }) => `
          forEachValue(${count}, () => ${executable}, (value) => {
            if (notes.has(value)) {
              const { callee, isBound } = notes.get(value);
              addTo(reachableFunctions, { text: ${JSON.stringify(text)}, callee, isBound });
            } else {
              addTo(uncallable, ${JSON.stringify(text)});
            }
          });`,
      )
      .join('')}
    forEachValue(${probeChoices.length}, () => ${renderExecutable(program.callee, probeChoices)}, (callee) => {
      if (notes.has(callee)) { addTo(reachableCalls, observe(() => ${probeCall})); }
    });
  `;
};

export const executeProgram = (program: CallProgram): ProgramExecution | null => {
  const invokedForm = program.form === 'partial' ? 'bind' : program.form;
  const probeCall = renderCall({ form: invokedForm, callee: newName('callee') });
  return readProgramExecution(
    JSON.parse(
      String(
        runInContext(
          `(() => {
      ${EXECUTION_PRELUDE}
      const [${FUNCTION_NAMES.join(', ')}] = ${JSON.stringify(FUNCTION_NAMES)}.map(newRecorder);
      const [${TOKEN_NAMES.join(', ')}] = ${JSON.stringify(TOKEN_NAMES)};
      const executed = new Map();
      const reachableCalls = new Map();
      const reachableFunctions = new Map();
      const uncallable = new Map();
      const addTo = (found, value) => { found.set(JSON.stringify(value), value); };
      { ${renderNaturalRun(program, probeCall)} }
      { ${renderReorderedRun(program, probeCall)} }
      return JSON.stringify({
        executed: [...executed.values()],
        reachableCalls: [...reachableCalls.values()],
        reachableFunctions: [...reachableFunctions.values()],
        uncallable: [...uncallable.values()],
      });
    })()`,
          EXECUTION_CONTEXT,
        ),
      ),
    ),
  );
};
