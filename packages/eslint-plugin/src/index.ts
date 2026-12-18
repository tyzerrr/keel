import type { ESLint, Linter } from 'eslint';
import {
  noCommentsRule,
  noNaiveTimestampRule,
  noPhysicalDeleteRule,
  noRawDateFormatRule,
  noRawDbRule,
  noRawFormElementsRule,
  staticRouteMetadataRule,
  staticTestIdRule,
} from './rules.js';

const rules = {
  'no-raw-db': noRawDbRule,
  'no-physical-delete': noPhysicalDeleteRule,
  'no-raw-form-elements': noRawFormElementsRule,
  'static-testid': staticTestIdRule,
  'static-route-metadata': staticRouteMetadataRule,
  'no-naive-timestamp': noNaiveTimestampRule,
  'no-raw-date-format': noRawDateFormatRule,
  'no-comments': noCommentsRule,
};

const plugin: ESLint.Plugin = {
  meta: {
    name: '@keel/eslint-plugin',
    version: '0.1.0',
  },
  rules,
};

export const recommendedRules: Linter.RulesRecord = {
  '@keel/no-raw-db': 'error',
  '@keel/no-physical-delete': 'error',
  '@keel/no-raw-form-elements': 'error',
  '@keel/static-testid': 'error',
  '@keel/static-route-metadata': 'error',
  '@keel/no-naive-timestamp': 'error',
  '@keel/no-raw-date-format': 'error',
  '@keel/no-comments': 'error',
};

export { rules };
export default plugin;
