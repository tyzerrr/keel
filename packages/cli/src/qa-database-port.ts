import { err, ok, type Result } from 'neverthrow';
import type { QaFailure } from './qa.type.ts';
import {
  type QaDatabasePort,
  QaDatabasePortSchema,
  type QaDatabaseService,
  type QaPublishedAddresses,
} from './qa-database-port.type.ts';
import type { QaDatabaseUrl } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';

export const POSTGRES_PORT: QaDatabasePort = QaDatabasePortSchema.parse('5432');
const UNPUBLISHED_PORT = '0';

export const newQaDatabasePort = (port: string): QaDatabasePort =>
  /^\d+$/.test(port) ? QaDatabasePortSchema.parse(String(Number(port))) : POSTGRES_PORT;

export const readQaDatabasePort = (databaseUrl: QaDatabaseUrl): QaDatabasePort => {
  const parsed = URL.parse(databaseUrl);
  return newQaDatabasePort(parsed?.searchParams.get('port') || (parsed?.port ?? ''));
};

const readPublishedPorts = (published: QaPublishedAddresses): readonly string[] => [
  ...new Set(
    published
      .split('\n')
      .flatMap((address) => /:(\d+)$/.exec(address.trim())?.[1] ?? [])
      .filter((port) => port !== UNPUBLISHED_PORT),
  ),
];

export const verifyQaDatabasePort = (params: {
  readonly databaseUrl: QaDatabaseUrl;
  readonly service: QaDatabaseService;
  readonly published: QaPublishedAddresses;
}): Result<void, QaFailure> => {
  const { databaseUrl, service, published } = params;
  const expected = readQaDatabasePort(databaseUrl);
  const ports = readPublishedPorts(published);
  if (ports.includes(expected)) {
    return ok(undefined);
  }
  const actual =
    ports.length === 0
      ? `docker compose のサービス ${service} は ${POSTGRES_PORT} 番を公開していません`
      : `docker compose のサービス ${service} が公開しているポートは ${ports.join(', ')} です`;
  return err(
    newQaFailure({
      category: 'usage_error',
      code: 'database_port_mismatch',
      phase: 'DB_PREPARE',
      message: `DATABASE_URL のポートは ${expected} ですが、${actual}。別の DB に書き込まないよう、DB を作り直す前に止めました。DATABASE_URL と docker compose のポートを合わせてください`,
    }),
  );
};
