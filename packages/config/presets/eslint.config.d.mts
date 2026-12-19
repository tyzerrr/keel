import type { Linter } from 'eslint';

export declare const newKeelEslintConfig: (extraIgnores?: readonly string[]) => Linter.Config[];

declare const defaultConfig: Linter.Config[];
export default defaultConfig;
