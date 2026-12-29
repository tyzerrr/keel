export const KEEL_TX: unique symbol = Symbol('@keel/runtime/tx');

export type TxMode = 'readOnly' | 'readWrite';

export type TxHandle<TMode extends TxMode = TxMode> = {
  readonly mode: TMode;
};
