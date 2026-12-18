import { describe, expect, it } from 'vitest';
import * as uiPublicApi from './index.js';

describe('@keel/ui public API', () => {
  it('公開ランタイムシンボルのみをエクスポートし内部スキーマを含まない', () => {
    expect(Object.keys(uiPublicApi).sort()).toEqual([
      'Button',
      'DateTime',
      'Modal',
      'Select',
      'Table',
      'TextArea',
      'TextField',
      'ToastProvider',
      'newFieldErrorMap',
      'parseApiError',
      'parseIsoDateTime',
      'useAppMutation',
      'useToast',
    ]);
  });
});
