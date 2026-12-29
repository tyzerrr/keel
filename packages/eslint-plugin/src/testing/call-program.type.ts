import type { Invocation } from '../invocation.type.ts';
import type { PropertyName } from '../origin.type.ts';

export type SourceText = PropertyName;

export type BoxKey = 'run' | 'alt' | '[KEY]' | '[OTHER]';

export type ProgramExpression =
  | { readonly kind: 'name'; readonly name: SourceText }
  | {
      readonly kind: 'bind';
      readonly target: ProgramExpression;
      readonly thisArgument: SourceText;
      readonly arguments: readonly SourceText[];
    }
  | {
      readonly kind: 'choice';
      readonly operator: '?' | '??' | '||';
      readonly left: ProgramExpression;
      readonly right: ProgramExpression;
    }
  | {
      readonly kind: 'box';
      readonly key: BoxKey;
      readonly value: ProgramExpression;
      readonly override: ProgramExpression | null;
    }
  | {
      readonly kind: 'pair';
      readonly run: ProgramExpression;
      readonly alt: ProgramExpression;
    }
  | { readonly kind: 'maker'; readonly value: ProgramExpression }
  | { readonly kind: 'made'; readonly maker: ProgramExpression }
  | { readonly kind: 'unbox'; readonly key: BoxKey; readonly box: ProgramExpression };

export type AssignedValue = {
  readonly pattern: BoxKey | null;
  readonly fallback: ProgramExpression | null;
  readonly value: ProgramExpression;
};

export type ProgramStatement = { readonly name: SourceText } & (
  | ({ readonly kind: 'const' | 'let' | 'assign' } & AssignedValue)
  | {
      readonly kind:
        | 'guarded'
        | 'each'
        | 'element'
        | 'rest'
        | 'property'
        | 'aliasedProperty'
        | 'param'
        | 'probed'
        | 'caught';
      readonly value: ProgramExpression;
    }
  | { readonly kind: 'declare' }
  | { readonly kind: 'function' }
);

export type CallProgram = {
  readonly statements: readonly ProgramStatement[];
  readonly callee: ProgramExpression;
  readonly form: 'direct' | 'call' | 'bind' | 'partial';
};

export type VariableDefinition = AssignedValue & {
  readonly isBoxed: boolean;
};

export type UntracedValue = {
  readonly statements: readonly ProgramStatement[];
  readonly value: ProgramExpression;
};

export type UntracedSibling = {
  readonly base: CallProgram;
  readonly mixed: readonly CallProgram[];
};

export type KnownCall = {
  readonly callee: SourceText;
  readonly thisArgument: SourceText | null;
  readonly arguments: readonly SourceText[];
};

export type ExecutedCall = KnownCall & {
  readonly trail: readonly SourceText[];
};

export type ReachableFunction = {
  readonly text: SourceText;
  readonly callee: SourceText;
  readonly isBound: boolean;
};

export type ProgramExecution = {
  readonly uncallable: readonly SourceText[];
  readonly executed: readonly ExecutedCall[];
  readonly reachableCalls: readonly KnownCall[];
  readonly reachableFunctions: readonly ReachableFunction[];
};

export type StaticCall = Omit<KnownCall, 'arguments'> & {
  readonly kind: Invocation['kind'];
  readonly arguments: readonly SourceText[] | null;
};

export type FirstArgument = Omit<StaticCall, 'kind'>;

export type StaticReading = {
  readonly calls: readonly StaticCall[];
  readonly firstArguments: readonly FirstArgument[];
};
