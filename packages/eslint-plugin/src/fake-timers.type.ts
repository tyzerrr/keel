import type { TSESTree } from '@typescript-eslint/utils';

export type TimerPhase = 'collect' | 'beforeAll' | 'beforeEach' | 'test' | 'afterEach' | 'afterAll';

export type TimerFrame = {
  readonly container: TSESTree.Node;
  readonly phase: TimerPhase;
};

export type TimerSwitch = TimerFrame & {
  readonly sourceHook: TSESTree.Node | null;
  readonly certainWithin: TSESTree.Node | null;
  readonly position: TSESTree.Range[0];
  readonly isFake: boolean;
};

export type FakeTimerTracker = {
  readonly recordSwitch: (call: TSESTree.CallExpression) => boolean;
  readonly isFakeAt: (node: TSESTree.Node) => boolean;
};
