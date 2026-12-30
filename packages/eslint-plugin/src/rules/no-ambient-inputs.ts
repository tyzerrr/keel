import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/utils';
import { isAllowedFile, SAFE_ALLOW_PATTERN } from '../allow-pattern.ts';
import { normalizeFilename, readImportedName } from '../ast.ts';
import { createRule } from '../create-rule.ts';
import { unwrapExpression } from '../expression.ts';
import { isTestFile } from '../file-target.ts';
import { isGlobalReference } from '../global-object.ts';
import {
  isModuleReference,
  listPossibleInvocations,
  readResolvedMemberName,
  readResolvedPropertyKeyName,
} from '../origin.ts';
import type { TraceOptions } from '../origin.type.ts';

const EXEMPT_FILE_PATTERNS: readonly RegExp[] = [
  /\.config\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
  /(?:^|\/)\.dependency-cruiser\.(?:js|cjs|mjs)$/,
  /(?:^|\/)(?:bin|main|qa-main)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/,
];

const TRACE_OPTIONS: TraceOptions = { mutable: true };

const AMBIENT_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Date', new Set(['now'])],
  ['Math', new Set(['random'])],
  ['crypto', new Set(['randomUUID'])],
  ['process', new Set(['env', 'cwd'])],
  ['os', new Set(['homedir', 'userInfo', 'hostname', 'tmpdir'])],
]);

const GLOBAL_OWNERS: ReadonlySet<string> = new Set(['Date', 'Math', 'crypto', 'process']);

const OWNER_MODULES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['crypto', new Set(['node:crypto', 'crypto'])],
  ['process', new Set(['node:process', 'process'])],
  ['os', new Set(['node:os', 'os'])],
]);

export const noAmbientInputsRule = createRule<
  [{ readonly allow?: readonly string[] }],
  'noAmbientInput'
>({
  name: 'no-ambient-inputs',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow implicit ambient inputs (Date.now, new Date(), Math.random, crypto.randomUUID, process.env, process.cwd, os.homedir, os.userInfo, os.hostname, os.tmpdir) outside entrypoints, configs and tests',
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
        '{{name}} は現在時刻・乱数・環境変数・カレントディレクトリ・OS のユーザー環境といった暗黙の外部入力を読み取るため、同じ引数でも結果が変わりテストで固定できません。時計 (now: () => Date)・乱数や ID 生成 (newId: () => string)・環境変数 (env)・cwd・ホームディレクトリ (homeDir) は関数の引数としてエントリポイント (bin.ts / main.ts / qa-main.ts) から明示的に渡してください。',
    },
  },
  create(context, [options]) {
    const normalizedFilename = normalizeFilename(context.filename);
    if (
      isTestFile(context.filename) ||
      EXEMPT_FILE_PATTERNS.some((pattern) => pattern.test(normalizedFilename)) ||
      isAllowedFile(context.filename, options.allow)
    ) {
      return {};
    }

    const { sourceCode } = context;

    const isOwner = (node: TSESTree.Node, owner: string): boolean => {
      if (GLOBAL_OWNERS.has(owner) && isGlobalReference(node, sourceCode, [owner], TRACE_OPTIONS)) {
        return true;
      }
      const modules = OWNER_MODULES.get(owner);
      return (
        modules !== undefined &&
        isModuleReference(node, sourceCode, (source) => modules.has(source), [], TRACE_OPTIONS)
      );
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

    const isUndefinedArgument = (rawNode: TSESTree.Node): boolean => {
      const node = unwrapExpression(rawNode);
      return (
        (node.type === AST_NODE_TYPES.Identifier &&
          node.name === 'undefined' &&
          isGlobalReference(node, sourceCode, ['undefined'])) ||
        (node.type === AST_NODE_TYPES.UnaryExpression &&
          node.operator === 'void' &&
          unwrapExpression(node.argument).type === AST_NODE_TYPES.Literal)
      );
    };

    return {
      MemberExpression(node) {
        const name = readAmbientName(node.object, readResolvedMemberName(node, sourceCode));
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
          const name = readAmbientName(
            node.init,
            readResolvedPropertyKeyName(property, sourceCode),
          );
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
        if (
          listPossibleInvocations(node, sourceCode, TRACE_OPTIONS).some(
            (invocation) => invocation.kind !== 'bind' && isOwner(invocation.callee, 'Date'),
          )
        ) {
          report(node, 'Date()');
        }
      },
    };
  },
});
