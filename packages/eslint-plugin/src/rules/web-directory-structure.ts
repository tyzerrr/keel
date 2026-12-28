import { createRule } from '../create-rule.ts';
import { extractRelativeSegment } from '../file-target.ts';

const WEB_SRC_MARKER = 'apps/web/src/';

const ALLOWED_WEB_PATHS: readonly RegExp[] = [
  /^routes\/.+/,
  /^features\/[^/]+\/(api\.ts|index\.ts|query-keys\.ts|[^/]+\.type\.ts|(components|pages)\/.+|[^/]+\.test\.tsx?)$/,
  /^shared\/.+/,
  /^(main\.tsx|router-types\.ts|router\.type\.ts|routeTree\.gen\.ts|vite-env\.d\.ts)$/,
];

export const webDirectoryStructureRule = createRule({
  name: 'web-directory-structure',
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce Feature-based directory layout under apps/web/src/',
    },
    schema: [],
    messages: {
      invalidLocation:
        'File "apps/web/src/{{relPath}}" violates Frontend Feature-based layout. Place files in routes/, features/<feature>/{api.ts,index.ts,query-keys.ts,*.type.ts,components/,pages/}, shared/, or root entry files (main.tsx, router.type.ts, routeTree.gen.ts, vite-env.d.ts).',
    },
  },
  create(context) {
    const relPath = extractRelativeSegment(context.filename, WEB_SRC_MARKER);
    if (relPath === null || relPath === '') {
      return {};
    }
    if (ALLOWED_WEB_PATHS.some((pattern) => pattern.test(relPath))) {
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
