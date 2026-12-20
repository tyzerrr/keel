import { AST_NODE_TYPES, ASTUtils, type TSESLint, type TSESTree } from '@typescript-eslint/utils';
import { normalizeFilename, readMemberPropertyName, readStaticString } from '../ast.js';
import { createRule } from '../create-rule.js';

const EXEMPT_FILE_PATTERNS: readonly RegExp[] = [
  /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
  /\.config\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
  /(?:^|\/)\.dependency-cruiser\.(?:js|cjs|mjs)$/,
  /(?:^|\/)(?:bin|main|qa-main)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
];

const ALLOW_SEGMENT = '[A-Za-z0-9_-][A-Za-z0-9_.-]*';

const SAFE_ALLOW_PATTERN = `^(?:${ALLOW_SEGMENT}/)+${ALLOW_SEGMENT}\\.[cm]?[jt]sx?$`;

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['globalThis', 'global', 'window', 'self']);

const AMBIENT_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Date', new Set(['now'])],
  ['Math', new Set(['random'])],
  ['crypto', new Set(['randomUUID'])],
  ['process', new Set(['env', 'cwd'])],
]);

const OWNER_MODULES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['crypto', new Set(['node:crypto', 'crypto'])],
  ['process', new Set(['node:process', 'process'])],
]);

const MAX_ALIAS_DEPTH = 5;

const matchesAllowPattern = (normalizedFilename: string, pattern: string): boolean =>
  normalizedFilename === pattern || normalizedFilename.endsWith(`/${pattern}`);

const unwrapExpression = (node: TSESTree.Node): TSESTree.Node =>
  node.type === AST_NODE_TYPES.ChainExpression || node.type === AST_NODE_TYPES.TSNonNullExpression
    ? unwrapExpression(node.expression)
    : node;

const isRequireOf = (node: TSESTree.Node | null, modules: ReadonlySet<string>): boolean =>
  node?.type === AST_NODE_TYPES.CallExpression &&
  node.callee.type === AST_NODE_TYPES.Identifier &&
  node.callee.name === 'require' &&
  node.arguments.length === 1 &&
  modules.has(readStaticString(node.arguments[0]) ?? '');

const isModuleObjectDefinition = (
  definition: TSESLint.Scope.Definition,
  modules: ReadonlySet<string>,
): boolean => {
  const node = definition.node;
  if (
    node.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
    node.type === AST_NODE_TYPES.ImportDefaultSpecifier
  ) {
    return modules.has(node.parent.source.value);
  }
  return (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.id.type === AST_NODE_TYPES.Identifier &&
    isRequireOf(node.init, modules)
  );
};

const readPatternKeyName = (property: TSESTree.Property): string | null =>
  !property.computed && property.key.type === AST_NODE_TYPES.Identifier
    ? property.key.name
    : readStaticString(property.key);

const readPatternBindingName = (property: TSESTree.Property): string | null => {
  const value =
    property.value.type === AST_NODE_TYPES.AssignmentPattern ? property.value.left : property.value;
  return value.type === AST_NODE_TYPES.Identifier ? value.name : null;
};

const readImportedName = (specifier: TSESTree.ImportSpecifier): string =>
  specifier.imported.type === AST_NODE_TYPES.Identifier
    ? specifier.imported.name
    : specifier.imported.value;

export const noAmbientInputsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noAmbientInput'
>({
  name: 'no-ambient-inputs',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow implicit ambient inputs (Date.now, new Date(), Math.random, crypto.randomUUID, process.env, process.cwd) outside entrypoints, configs and tests',
    },
    defaultOptions: [{ allow: [] }],
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string', pattern: SAFE_ALLOW_PATTERN },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      noAmbientInput:
        '{{name}} は現在時刻・乱数・環境変数・カレントディレクトリといった暗黙の外部入力を読み取るため、同じ引数でも結果が変わりテストで固定できません。時計 (now: () => Date)・乱数や ID 生成 (newId: () => string)・環境変数 (env)・cwd は関数の引数としてエントリポイント (bin.ts / main.ts / qa-main.ts) から明示的に渡してください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    const allowList = options.allow ?? [];
    if (
      EXEMPT_FILE_PATTERNS.some((pattern) => pattern.test(normalizedFilename)) ||
      allowList.some((pattern) => matchesAllowPattern(normalizedFilename, pattern))
    ) {
      return {};
    }

    const readDefinitions = (node: TSESTree.Identifier): readonly TSESLint.Scope.Definition[] =>
      ASTUtils.findVariable(context.sourceCode.getScope(node), node)?.defs ?? [];

    const isUnresolvedGlobal = (node: TSESTree.Identifier): boolean =>
      readDefinitions(node).length === 0;

    const isGlobalObject = (rawNode: TSESTree.Node, depth: number): boolean => {
      const node = unwrapExpression(rawNode);
      if (node.type !== AST_NODE_TYPES.Identifier) {
        return false;
      }
      const definitions = readDefinitions(node);
      if (definitions.length === 0) {
        return GLOBAL_OBJECTS.has(node.name);
      }
      return (
        depth < MAX_ALIAS_DEPTH &&
        definitions.some(
          (definition) =>
            definition.node.type === AST_NODE_TYPES.VariableDeclarator &&
            definition.node.id.type === AST_NODE_TYPES.Identifier &&
            definition.node.init !== null &&
            isGlobalObject(definition.node.init, depth + 1),
        )
      );
    };

    const isOwner = (rawNode: TSESTree.Node, owner: string, depth = 0): boolean => {
      const node = unwrapExpression(rawNode);
      const modules = OWNER_MODULES.get(owner);
      if (node.type === AST_NODE_TYPES.Identifier) {
        const definitions = readDefinitions(node);
        if (definitions.length === 0) {
          return node.name === owner;
        }
        return definitions.some((definition) => {
          if (modules !== undefined && isModuleObjectDefinition(definition, modules)) {
            return true;
          }
          const declarator = definition.node;
          if (
            declarator.type !== AST_NODE_TYPES.VariableDeclarator ||
            declarator.init === null ||
            depth >= MAX_ALIAS_DEPTH
          ) {
            return false;
          }
          if (declarator.id.type === AST_NODE_TYPES.Identifier) {
            return isOwner(declarator.init, owner, depth + 1);
          }
          return (
            declarator.id.type === AST_NODE_TYPES.ObjectPattern &&
            isGlobalObject(declarator.init, depth + 1) &&
            declarator.id.properties.some(
              (property) =>
                property.type === AST_NODE_TYPES.Property &&
                readPatternKeyName(property) === owner &&
                readPatternBindingName(property) === node.name,
            )
          );
        });
      }
      if (node.type === AST_NODE_TYPES.MemberExpression) {
        return readMemberPropertyName(node) === owner && isGlobalObject(node.object, depth);
      }
      return modules !== undefined && isRequireOf(node, modules);
    };

    const readAmbientName = (object: TSESTree.Node, member: string | null): string | null => {
      if (member === null) {
        return null;
      }
      for (const [owner, members] of AMBIENT_MEMBERS) {
        if (members.has(member) && isOwner(object, owner)) {
          return `${owner}.${member}`;
        }
      }
      return null;
    };

    const report = (node: TSESTree.Node, name: string): void => {
      context.report({ node, messageId: 'noAmbientInput', data: { name } });
    };

    const isUndefinedArgument = (node: TSESTree.Node): boolean =>
      (node.type === AST_NODE_TYPES.Identifier &&
        node.name === 'undefined' &&
        isUnresolvedGlobal(node)) ||
      (node.type === AST_NODE_TYPES.UnaryExpression &&
        node.operator === 'void' &&
        node.argument.type === AST_NODE_TYPES.Literal);

    return {
      MemberExpression(node) {
        const name = readAmbientName(node.object, readMemberPropertyName(node));
        if (name !== null) {
          report(node, name);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== AST_NODE_TYPES.ObjectPattern || node.init === null) {
          return;
        }
        for (const property of node.id.properties) {
          if (property.type !== AST_NODE_TYPES.Property) {
            continue;
          }
          const name = readAmbientName(node.init, readPatternKeyName(property));
          if (name !== null) {
            report(property, name);
          }
        }
      },
      ImportDeclaration(node) {
        if (node.importKind === 'type') {
          return;
        }
        for (const [owner, modules] of OWNER_MODULES) {
          if (!modules.has(node.source.value)) {
            continue;
          }
          const members = AMBIENT_MEMBERS.get(owner) ?? new Set<string>();
          for (const specifier of node.specifiers) {
            if (
              specifier.type === AST_NODE_TYPES.ImportSpecifier &&
              specifier.importKind !== 'type' &&
              members.has(readImportedName(specifier))
            ) {
              report(specifier, `${owner}.${readImportedName(specifier)}`);
            }
          }
        }
      },
      NewExpression(node) {
        if (!isOwner(node.callee, 'Date')) {
          return;
        }
        const [first] = node.arguments;
        if (
          node.arguments.length === 0 ||
          (node.arguments.length === 1 && first !== undefined && isUndefinedArgument(first))
        ) {
          report(node, 'new Date()');
        }
      },
      CallExpression(node) {
        if (isOwner(node.callee, 'Date')) {
          report(node, 'Date()');
        }
      },
    };
  },
});
