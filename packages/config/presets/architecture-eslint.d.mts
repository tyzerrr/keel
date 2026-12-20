import type { rules } from '@keel/eslint-plugin';
import type { Linter } from 'eslint';

export declare const keelArchitectureEslintPlugin: {
  readonly meta: {
    readonly name: '@keel/eslint-plugin-arch';
    readonly version: '0.1.0';
  };
  readonly rules: {
    readonly 'api-directory-structure': (typeof rules)['api-directory-structure'];
    readonly 'no-orm-name-in-db-repository': (typeof rules)['no-orm-name-in-db-repository'];
    readonly 'web-directory-structure': (typeof rules)['web-directory-structure'];
  };
};

export declare const keelArchitectureEslintConfig: Linter.Config[];
