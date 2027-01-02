import type { ConfigTemplate } from './lint-config.type.ts';

export type ProjectTemplates = {
  readonly required: readonly ConfigTemplate[];
  readonly playwright: ConfigTemplate;
};
