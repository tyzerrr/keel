import { err, ok, type Result } from 'neverthrow';
import { type Port, PortSchema } from './featuremap.type.ts';
import type { QaFailure } from './qa.type.ts';
import {
  type QaDatabaseHost,
  QaDatabaseHostSchema,
  type QaDatabasePort,
  QaDatabasePortSchema,
  type QaDatabasePorts,
  type QaDatabaseService,
  type QaDatabaseTarget,
  type QaPublishedPort,
} from './qa-database-port.type.ts';
import type { QaDatabaseUrl } from './qa-env.type.ts';
import { newQaFailure } from './qa-guard.ts';

export const POSTGRES_PORT: QaDatabasePort = QaDatabasePortSchema.parse('5432');
const UNPUBLISHED_PORT = '0';

const newDatabaseHost = (host: string): QaDatabaseHost => QaDatabaseHostSchema.parse(host);

const newDatabasePort = (port: Port): QaDatabasePort => QaDatabasePortSchema.parse(String(port));

const configFailure = (message: string): QaFailure =>
  newQaFailure({ category: 'usage_error', code: 'config_invalid', phase: 'PREFLIGHT', message });

const parseDatabasePort = (port: string): Result<QaDatabasePort, QaFailure> => {
  const parsed = PortSchema.safeParse(/^\d+$/.test(port) ? Number(port) : null);
  return parsed.success
    ? ok(newDatabasePort(parsed.data))
    : err(
        configFailure(
          'DATABASE_URL のポートを読み取れません。URL とクエリの port は、1 から 65535 までの整数で指定してください',
        ),
      );
};

export const parseQaDatabaseTarget = (
  databaseUrl: QaDatabaseUrl,
): Result<QaDatabaseTarget, QaFailure> => {
  const parsed = URL.parse(databaseUrl);
  if (parsed === null) {
    return err(configFailure('DATABASE_URL を URL として解釈できません'));
  }
  const writtenPort = parsed.port === '' ? POSTGRES_PORT : parsed.port;
  const queryHost = parsed.searchParams.getAll('host').at(-1);
  const queryPort = parsed.searchParams.getAll('port').at(-1) ?? writtenPort;
  return parseDatabasePort(writtenPort).andThen((written) =>
    parseDatabasePort(queryPort).map((effective) => ({
      urlHost: newDatabaseHost(parsed.hostname),
      queryHost: queryHost === undefined ? null : newDatabaseHost(queryHost),
      ports: { written, effective },
    })),
  );
};

export const parseQaDatabasePorts = (
  databaseUrl: QaDatabaseUrl,
): Result<QaDatabasePorts, QaFailure> =>
  parseQaDatabaseTarget(databaseUrl).map(({ ports }) => ports);

const readPublishedPorts = (published: QaPublishedPort): readonly string[] =>
  published.kind === 'unpublished'
    ? []
    : [
        ...new Set(
          published.addresses
            .split('\n')
            .flatMap((address) => /:(\d+)$/.exec(address.trim())?.[1] ?? [])
            .filter((port) => port !== UNPUBLISHED_PORT),
        ),
      ];

export const verifyQaDatabasePort = (params: {
  readonly databaseUrl: QaDatabaseUrl;
  readonly service: QaDatabaseService;
  readonly published: QaPublishedPort;
}): Result<void, QaFailure> => {
  const { databaseUrl, service, published } = params;
  return parseQaDatabasePorts(databaseUrl).andThen(({ effective }) => {
    const ports = readPublishedPorts(published);
    if (ports.includes(effective)) {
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
        message: `DATABASE_URL のポートは ${effective} ですが、${actual}。別の DB に書き込まないよう、DB を作り直す前に止めました。DATABASE_URL と docker compose のポートを合わせてください`,
      }),
    );
  });
};
