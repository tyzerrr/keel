import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type MouseEvent, startTransition, useState, useTransition } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

type Press = MouseEvent<HTMLButtonElement>;

type PressTools = {
  readonly saved: Promise<void>;
  readonly record: (place: string, event: Press) => void;
  readonly setCount: (update: (count: number) => number) => void;
  readonly startSaving: (action: () => void | Promise<void>) => void;
};

type OnPress = (event: Press, tools: PressTools) => void | Promise<void>;

type Reading = {
  readonly place: string;
  readonly currentTarget: string | null;
  readonly target: string | null;
};

const readTagName = (target: EventTarget | null): string | null =>
  target instanceof Element ? target.tagName : null;

const PressHarness = ({
  saved,
  readings,
  onPress,
}: {
  readonly saved: Promise<void>;
  readonly readings: Reading[];
  readonly onPress: OnPress;
}) => {
  const [count, setCount] = useState(0);
  const [, startSaving] = useTransition();
  const record = (place: string, event: Press): void => {
    readings.push({
      place,
      currentTarget: readTagName(event.currentTarget),
      target: readTagName(event.target),
    });
  };
  return (
    <button
      type="button"
      onClick={(event) => {
        void onPress(event, { saved, record, setCount, startSaving });
      }}
    >
      {count}
    </button>
  );
};

const pressAndRead = async (
  onPress: OnPress,
  expectedCount: number,
): Promise<readonly Reading[]> => {
  const readings: Reading[] = [];
  const resolvers: Array<() => void> = [];
  const saved = new Promise<void>((resolve) => {
    resolvers.push(resolve);
  });
  render(<PressHarness saved={saved} readings={readings} onPress={onPress} />);
  await userEvent.setup().click(screen.getByRole('button'));
  for (const resolve of resolvers) {
    resolve();
  }
  await waitFor(() => {
    expect(readings).toHaveLength(expectedCount);
  });
  return readings;
};

afterEach(() => {
  cleanup();
});

describe('React のイベントの currentTarget が null になる場所（@keel/no-event-read-in-deferred-callback の前提。この結果が変わったら、ルールの範囲と evasion-corpus の行を見直す）', () => {
  it('ハンドラの同期の部分では currentTarget も target も要素を指す', async () => {
    const readings = await pressAndRead((event, { record }) => {
      record('handler', event);
    }, 1);

    expect(readings).toEqual([{ place: 'handler', currentTarget: 'BUTTON', target: 'BUTTON' }]);
  });

  it('startTransition / useTransition に渡した関数の同期の部分では currentTarget は null にならない', async () => {
    const readings = await pressAndRead((event, { record, startSaving }) => {
      startTransition(() => {
        record('startTransition', event);
      });
      startSaving(() => {
        record('useTransition', event);
      });
    }, 2);

    expect(readings).toEqual([
      { place: 'startTransition', currentTarget: 'BUTTON', target: 'BUTTON' },
      { place: 'useTransition', currentTarget: 'BUTTON', target: 'BUTTON' },
    ]);
  });

  it('startTransition / useTransition に渡した関数の中の await の後では currentTarget は null になる', async () => {
    const readings = await pressAndRead((event, { saved, record, startSaving }) => {
      startTransition(async () => {
        await saved;
        record('startTransition', event);
      });
      startSaving(async () => {
        await saved;
        record('useTransition', event);
      });
    }, 2);

    expect(readings).toEqual([
      { place: 'startTransition', currentTarget: null, target: 'BUTTON' },
      { place: 'useTransition', currentTarget: null, target: 'BUTTON' },
    ]);
  });

  it('useState の更新関数は、待っている更新がないときの 1 つ目だけその場で実行され、2 つ目からは currentTarget が null になる', async () => {
    const readings = await pressAndRead((event, { record, setCount }) => {
      setCount((count) => {
        record('first', event);
        return count + 1;
      });
      setCount((count) => {
        record('second', event);
        return count + 1;
      });
    }, 2);

    expect(readings).toEqual([
      { place: 'first', currentTarget: 'BUTTON', target: 'BUTTON' },
      { place: 'second', currentTarget: null, target: 'BUTTON' },
    ]);
  });

  it('ハンドラの await の後では currentTarget は null になる', async () => {
    const readings = await pressAndRead(async (event, { saved, record }) => {
      await saved;
      record('handler', event);
    }, 1);

    expect(readings).toEqual([{ place: 'handler', currentTarget: null, target: 'BUTTON' }]);
  });
});
