export type QaZipFixture = {
  readonly name: string;
  readonly content: string | Uint8Array;
  readonly stored?: boolean;
  readonly declaredBytes?: number;
  readonly flags?: number;
  readonly method?: number;
  readonly checksum?: number;
};
