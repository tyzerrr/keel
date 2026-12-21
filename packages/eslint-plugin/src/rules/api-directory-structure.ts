import { normalizeFilename } from '../ast.ts';
import { createRule } from '../create-rule.ts';

const API_SRC_MARKER = 'apps/api/src/';

const ALLOWED_API_PATHS: readonly RegExp[] = [
  /^domain\/.+/,
  /^usecase\/(interfaces|interactors|services|repositories)\/.+/,
  /^adapter\/(di|presentation|infrastructure)\/.+/,
  /^__qa\/.+/,
  /^(app|index|main|qa-main|openapi-check)(\.type)?\.ts$/,
  /^(app|index|main|qa-main|openapi-check)\.(test|spec)\.ts$/,
];

const extractRelativeSegment = (filePath: string, marker: string): string | null => {
  const normalized = normalizeFilename(filePath);
  const bounded = `/${marker}`;
  const idx = normalized.lastIndexOf(bounded);
  if (idx !== -1) {
    return normalized.slice(idx + bounded.length);
  }
  return normalized.startsWith(marker) ? normalized.slice(marker.length) : null;
};

export const apiDirectoryStructureRule = createRule({
  name: 'api-directory-structure',
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce Clean Architecture directory layout under apps/api/src/',
    },
    schema: [],
    messages: {
      invalidLocation:
        'File "apps/api/src/{{relPath}}" violates Clean Architecture layout. Place files in domain/, usecase/{interfaces,interactors,services,repositories}/, adapter/{di,presentation,infrastructure}/, or __qa/. Directly under apps/api/src/, only the entrypoints {app,index,main,qa-main,openapi-check}.ts and their tests {app,index,main,qa-main,openapi-check}.{test,spec}.ts are allowed; co-locate every other test with its implementation (e.g. usecase/interactors/client-interactor.test.ts).',
    },
  },
  create(context) {
    const relPath = extractRelativeSegment(context.filename, API_SRC_MARKER);
    if (relPath === null || relPath === '') {
      return {};
    }
    if (ALLOWED_API_PATHS.some((pattern) => pattern.test(relPath))) {
      return {};
    }
    return {
      Program(node) {
        context.report({
          node,
          messageId: 'invalidLocation',
          data: { relPath },
        });
      },
    };
  },
});
