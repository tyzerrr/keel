import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const readStylesCss = () => readFileSync(resolve(import.meta.dirname, './styles.css'), 'utf8');

const parseCssRules = (css: string) =>
  Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
    selectors: (match[1] ?? '')
      .split(',')
      .map((selector) => selector.trim())
      .filter((selector) => selector.length > 0),
    declarations: match[2] ?? '',
  }));

describe('styles.css', () => {
  it('outline を指定するすべてのセレクタは :focus-visible を含みフォーカスリングを上書きしない', () => {
    const rules = parseCssRules(readStylesCss());
    const outlineRules = rules.filter((rule) =>
      /(?:^|[;\s])outline(?:-color|-offset|-style|-width)?\s*:/i.test(rule.declarations),
    );

    expect(outlineRules.length).toBeGreaterThan(0);

    const offendingSelectors = outlineRules.flatMap((rule) =>
      rule.selectors.filter((selector) => !selector.includes(':focus-visible')),
    );
    expect(offendingSelectors).toEqual([]);
  });

  it('disabled な Checkbox と RadioGroup のラベルに cursor: not-allowed を設定する', () => {
    const rules = parseCssRules(readStylesCss());
    const disabledLabelRules = rules.filter((rule) =>
      /(?:^|[;\s])cursor\s*:\s*not-allowed\b/i.test(rule.declarations),
    );
    const disabledLabelSelectors = disabledLabelRules.flatMap((rule) => rule.selectors);

    expect(disabledLabelSelectors).toContain(
      '.keel-checkbox__input:disabled + .keel-checkbox__label',
    );
    expect(disabledLabelSelectors).toContain(
      '.keel-radio-group__input:disabled + .keel-radio-group__label',
    );
  });
});
