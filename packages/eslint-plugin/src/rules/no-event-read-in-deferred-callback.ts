import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { findEnclosingFunction } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { isTestFile } from '../file-target.ts';
import type { FunctionNode } from '../object-use.type.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readCall,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
  readTypeModulePath,
  traceBindingTarget,
  traceOrigins,
} from '../origin.ts';
import type { TraceOptions, ValueOrigin } from '../origin.type.ts';
import { isComponentName } from '../react-name.ts';

const REACT_MODULE = 'react';
const REACT_NAMESPACE = 'React';
const HANDLER_ATTRIBUTE_PATTERN = /^on[A-Z]/;
const DOM_HANDLER_ATTRIBUTE_PATTERN =
  /^on(?:Change|Input|BeforeInput|Click|AuxClick|DoubleClick|ContextMenu|Blur|Focus|Submit|Reset|Invalid|Select|Copy|Cut|Paste|Drop|Scroll|Wheel|Drag[A-Za-z]*|Key[A-Z][a-z]+|Mouse[A-Z][a-z]+|Pointer[A-Z][a-z]+|Touch[A-Z][a-z]+)(?:Capture)?$/;
const EVENT_TYPE_PATTERN = /Event$/;
const EVENT_HANDLER_TYPE_PATTERN = /EventHandler$/;

const EVENT_KEYS: ReadonlySet<string | null> = new Set(['currentTarget', 'target']);
const EVENT_ONLY_KEYS: ReadonlySet<string | null> = new Set(['currentTarget']);

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const isReactModule = (source: string): boolean => source === REACT_MODULE;

const readParameterAnnotation = (parameter: TSESTree.Parameter): TSESTree.TypeNode | null => {
  const target = parameter.type === AST_NODE_TYPES.AssignmentPattern ? parameter.left : parameter;
  return target.type === AST_NODE_TYPES.TSParameterProperty
    ? null
    : (target.typeAnnotation?.typeAnnotation ?? null);
};

const isDomHandlerAttribute = (attribute: TSESTree.JSXAttribute, name: string): boolean => {
  const element = attribute.parent.name;
  return (
    (element.type === AST_NODE_TYPES.JSXIdentifier && !isComponentName(element.name)) ||
    DOM_HANDLER_ATTRIBUTE_PATTERN.test(name)
  );
};

const isReachedFrom = (
  segments: readonly TSESLint.CodePathSegment[],
  sources: ReadonlySet<TSESLint.CodePathSegment>,
): boolean => {
  const visited = new Set(segments.flatMap(({ prevSegments }) => prevSegments));
  for (const segment of visited) {
    if (sources.has(segment)) {
      return true;
    }
    for (const previous of segment.prevSegments) {
      visited.add(previous);
    }
  }
  return false;
};

export const noEventReadInDeferredCallbackRule = createRule({
  name: 'no-event-read-in-deferred-callback',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reading currentTarget / target of a React event object inside a useState updater or after an await of the handler',
    },
    schema: [],
    messages: {
      noEventReadInStateUpdater:
        'useState の更新関数の中でイベントの currentTarget / target を読まないでください。更新関数はハンドラが終わった後の描画で実行されることがあり、そのとき currentTarget は null なので画面が落ち、target から読む値はその時点の DOM の値に変わっています。ハンドラの同期の部分で const value = event.currentTarget.value のように先に取り出し、更新関数では value だけを使ってください。',
      noEventReadAfterAwait:
        'await の後でイベントの currentTarget / target を読まないでください。await の後はハンドラの同期の実行が終わっているので、currentTarget は null になって落ち、target から読む値はその時点の DOM の値に変わっています。最初の await より前に const value = event.currentTarget.value のように先に取り出し、await の後では value だけを使ってください。',
    },
  },
  create(context) {
    if (isTestFile(context.filename)) {
      return {};
    }
    const { sourceCode } = context;

    const reads: {
      readonly node: TSESTree.Node;
      readonly key: string | null;
      readonly listSources: () => readonly ValueOrigin[];
    }[] = [];
    const calls: TSESTree.CallExpression[] = [];
    const functions: FunctionNode[] = [];
    const typedHandlers: TSESTree.Node[] = [];
    const attributeHandlers: {
      readonly value: TSESTree.Node;
      readonly keys: typeof EVENT_KEYS;
    }[] = [];

    const openSegments: Set<TSESLint.CodePathSegment>[] = [];
    const awaitedSegments = new Set<TSESLint.CodePathSegment>();
    const positions = new Map<
      TSESTree.Node,
      { readonly segments: readonly TSESLint.CodePathSegment[]; readonly isAwaited: boolean }
    >();

    const recordPosition = (
      node: TSESTree.Node,
      current: ReadonlySet<TSESLint.CodePathSegment> | undefined,
    ): void => {
      const segments = [...(current ?? [])];
      const isAwaited = segments.some((segment) => awaitedSegments.has(segment));
      positions.set(node, { segments, isAwaited });
    };

    const markAwaited = (): void => {
      for (const segment of openSegments.at(-1) ?? []) {
        awaitedSegments.add(segment);
      }
    };

    const isAfterAwait = (node: TSESTree.Node): boolean => {
      const position = positions.get(node);
      return (
        position !== undefined &&
        (position.isAwaited || isReachedFrom(position.segments, awaitedSegments))
      );
    };

    const isReactReference = (node: TSESTree.Node, name: string): boolean =>
      isModuleReference(node, sourceCode, isReactModule, [name], TRACE_OPTIONS);

    const listFunctions = (
      node: TSESTree.Node,
      seen: ReadonlySet<TSESTree.Node> = new Set(),
    ): readonly FunctionNode[] =>
      traceOrigins(node, sourceCode, TRACE_OPTIONS).flatMap(({ node: value, path }) => {
        if (path.length > 0 || seen.has(value)) {
          return [];
        }
        if (ASTUtils.isFunction(value)) {
          return [value];
        }
        if (value.type !== AST_NODE_TYPES.CallExpression) {
          return [];
        }
        const [callback] = value.arguments;
        return callback !== undefined && isReactReference(value.callee, 'useCallback')
          ? listFunctions(callback, new Set([...seen, value]))
          : [];
      });

    const isReactType = (type: TSESTree.TypeNode, pattern: RegExp): boolean => {
      if (type.type === AST_NODE_TYPES.TSUnionType) {
        return type.types.some((member) => isReactType(member, pattern));
      }
      if (type.type !== AST_NODE_TYPES.TSTypeReference) {
        return false;
      }
      const { typeName } = type;
      if (
        typeName.type === AST_NODE_TYPES.TSQualifiedName &&
        typeName.left.type === AST_NODE_TYPES.Identifier &&
        typeName.left.name === REACT_NAMESPACE &&
        ASTUtils.findVariable(sourceCode.getScope(typeName), REACT_NAMESPACE) === null
      ) {
        return pattern.test(typeName.right.name);
      }
      const modulePath = readTypeModulePath(typeName, sourceCode);
      return (
        modulePath !== null &&
        isReactModule(modulePath.source) &&
        modulePath.path.length === 1 &&
        pattern.test(modulePath.path[0] ?? '')
      );
    };

    const collectEventParameters = (): ReadonlyMap<TSESTree.Node, typeof EVENT_KEYS> => {
      const parameters = new Map<TSESTree.Node, typeof EVENT_KEYS>();
      const addParameter = (
        parameter: TSESTree.Parameter | undefined,
        keys: typeof EVENT_KEYS,
      ): void => {
        if (parameter !== undefined && parameters.get(parameter) !== EVENT_KEYS) {
          parameters.set(parameter, keys);
        }
      };
      for (const { value, keys } of attributeHandlers) {
        for (const {
          params: [parameter],
        } of listFunctions(value)) {
          const isTyped = parameter !== undefined && readParameterAnnotation(parameter) !== null;
          addParameter(parameter, isTyped ? EVENT_ONLY_KEYS : keys);
        }
      }
      for (const { params } of typedHandlers.flatMap((handler) => listFunctions(handler))) {
        addParameter(params[0], EVENT_KEYS);
      }
      for (const parameter of functions.flatMap(({ params }) => params)) {
        const annotation = readParameterAnnotation(parameter);
        if (annotation !== null && isReactType(annotation, EVENT_TYPE_PATTERN)) {
          addParameter(parameter, EVENT_KEYS);
        }
      }
      return parameters;
    };

    const isStateSetterName = (name: TSESTree.Node): boolean =>
      name.parent?.type === AST_NODE_TYPES.ArrayPattern &&
      name.parent.elements[1] === name &&
      traceBindingTarget(name.parent, sourceCode, TRACE_OPTIONS).some(
        ({ node, path }) =>
          path.length === 0 &&
          node.type === AST_NODE_TYPES.CallExpression &&
          isReactReference(node.callee, 'useState'),
      );

    const isStateSetter = (callee: TSESTree.Node): boolean =>
      traceOrigins(callee, sourceCode, TRACE_OPTIONS)
        .flatMap(({ node, path }) =>
          path.length === 0 && node.type === AST_NODE_TYPES.Identifier
            ? (ASTUtils.findVariable(sourceCode.getScope(node), node)?.defs ?? [])
            : [],
        )
        .some(({ name }) => isStateSetterName(name));

    const collectStateUpdaters = (): ReadonlySet<TSESTree.Node> =>
      new Set(
        calls
          .flatMap((call) =>
            listPossibleInvocations(call, sourceCode, TRACE_OPTIONS).map((invocation) => ({
              ...invocation,
              arguments: invocation.arguments ?? readCall(call, sourceCode).arguments,
            })),
          )
          .flatMap(({ kind, callee, arguments: args }) => {
            const [callback] = kind === 'bind' ? [] : (args ?? []);
            const callbacks = callback === undefined ? [] : listFunctions(callback);
            return callbacks.length > 0 && isStateSetter(callee) ? callbacks : [];
          }),
      );

    const findDeferral = (
      node: TSESTree.Node,
      handler: TSESTree.Node | undefined,
      updaters: ReadonlySet<TSESTree.Node>,
    ): 'noEventReadInStateUpdater' | 'noEventReadAfterAwait' | null => {
      if (isAfterAwait(node)) {
        return 'noEventReadAfterAwait';
      }
      const owner = findEnclosingFunction(node);
      if (owner === null || owner === handler) {
        return null;
      }
      return updaters.has(owner)
        ? 'noEventReadInStateUpdater'
        : findDeferral(owner, handler, updaters);
    };

    return {
      onCodePathStart() {
        openSegments.push(new Set());
      },
      onCodePathEnd() {
        openSegments.pop();
      },
      onCodePathSegmentStart(segment: TSESLint.CodePathSegment) {
        openSegments.at(-1)?.add(segment);
      },
      onCodePathSegmentEnd(segment: TSESLint.CodePathSegment) {
        openSegments.at(-1)?.delete(segment);
      },
      'AwaitExpression:exit': markAwaited,
      'ForOfStatement[await=true] > .right:exit': markAwaited,
      ':function'(node: FunctionNode) {
        functions.push(node);
        recordPosition(node, openSegments.at(-2));
      },
      JSXAttribute(node) {
        const { name, value } = node;
        if (
          name.type === AST_NODE_TYPES.JSXIdentifier &&
          HANDLER_ATTRIBUTE_PATTERN.test(name.name) &&
          value?.type === AST_NODE_TYPES.JSXExpressionContainer
        ) {
          attributeHandlers.push({
            value: value.expression,
            keys: isDomHandlerAttribute(node, name.name) ? EVENT_KEYS : EVENT_ONLY_KEYS,
          });
        }
      },
      VariableDeclarator({ id, init }) {
        const annotation = id.typeAnnotation?.typeAnnotation;
        if (init && annotation && isReactType(annotation, EVENT_HANDLER_TYPE_PATTERN)) {
          typedHandlers.push(init);
        }
      },
      TSSatisfiesExpression({ expression, typeAnnotation }) {
        if (isReactType(typeAnnotation, EVENT_HANDLER_TYPE_PATTERN)) {
          typedHandlers.push(expression);
        }
      },
      CallExpression(node) {
        calls.push(node);
      },
      MemberExpression(node) {
        const key = readResolvedMemberName(node, sourceCode);
        if (EVENT_KEYS.has(key)) {
          recordPosition(node, openSegments.at(-1));
          const listSources = () => traceOrigins(node.object, sourceCode, TRACE_OPTIONS);
          reads.push({ node, key, listSources });
        }
      },
      'ObjectPattern > Property'(node: TSESTree.Property) {
        const key = readResolvedPropertyKeyName(node, sourceCode);
        if (EVENT_KEYS.has(key)) {
          recordPosition(node, openSegments.at(-1));
          const listSources = () => traceBindingTarget(node.parent, sourceCode, TRACE_OPTIONS);
          reads.push({ node, key, listSources });
        }
      },
      'Program:exit'() {
        const parameters = reads.length === 0 ? new Map() : collectEventParameters();
        const eventReads = reads.flatMap(({ node, key, listSources }) => {
          const event = listSources().find(
            (origin) => origin.path.length === 0 && parameters.get(origin.node)?.has(key) === true,
          );
          return event === undefined ? [] : [{ node, handler: event.node.parent }];
        });
        if (eventReads.length === 0) {
          return;
        }
        const updaters = collectStateUpdaters();
        for (const { node, handler } of eventReads) {
          const messageId = findDeferral(node, handler, updaters);
          if (messageId !== null) {
            context.report({ node, messageId });
          }
        }
      },
    };
  },
});
