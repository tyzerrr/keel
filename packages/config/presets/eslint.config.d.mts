import type { Linter } from 'eslint';
import type { RestrictionGroup } from './eslint-base.mjs';

export declare const presetRestrictionGroups: readonly RestrictionGroup[];

export declare const newKeelEslintConfig: (extraIgnores?: readonly string[]) => Linter.Config[];

declare const defaultConfig: Linter.Config[];
export default defaultConfig;
