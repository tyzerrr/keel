import { err, ok, type Result } from 'neverthrow';
import type { ZodError, ZodIssue } from 'zod';
import {
  type QaCommentBody,
  type QaMark,
  type QaMarkField,
  type QaMarkIssue,
  type QaMarkItem,
  QaMarkItemSchema,
  type QaMarkLine,
  QaMarkLineSchema,
  QaMarkSchema,
  type QaMarkTextItems,
  QaMarkTextItemsSchema,
  type QaMarkVerdict,
} from './qa-mark.type.ts';

const OPENING = '<!-- keel-qa ';
const CLOSING = ' -->';
const SEPARATOR = ' ';
const VERSION_TOKEN = 'v=2';
const ABSENT = 'none';
const EVIDENCE_PREFIX = 'github-release:';
const ITEMS = QaMarkItemSchema.options;

const ITEM_BY_FIELD = {
  runId: 'run',
  testedSha: 'tested',
  qaSha: 'qa-sha',
  pr: 'pr',
  prHeadSha: 'pr-head',
  unverifiedDelta: 'delta',
  verdict: 'verdict',
  attempts: 'attempts',
  flaky: 'flaky',
  firstFailRunId: 'first-fail',
  evidence: 'evidence',
  dropped: 'dropped',
} as const satisfies Readonly<Record<QaMarkField, Exclude<QaMarkItem, 'v'>>>;

const newMalformedIssue = (item: QaMarkItem | null): QaMarkIssue => ({
  code: 'mark_malformed',
  item,
});

const findClosestIssue = (error: ZodError): ZodIssue | undefined => {
  const [issue] = error.issues;
  return issue?.code === 'invalid_union'
    ? issue.unionErrors
        .toSorted((left, right) => left.issues.length - right.issues.length)
        .at(0)
        ?.issues.at(0)
    : issue;
};

const findValueItem = (error: ZodError): QaMarkItem | null => {
  const field = findClosestIssue(error)?.path[0];
  return Object.entries(ITEM_BY_FIELD).find(([name]) => name === field)?.[1] ?? null;
};

const findTextItem = (error: ZodError): QaMarkItem | null =>
  ITEMS.find((item) => item === error.issues[0]?.path[0]) ?? null;

export const parseQaMarkValue = (value: unknown): Result<QaMark, QaMarkIssue> => {
  const parsed = QaMarkSchema.safeParse(value);
  return parsed.success ? ok(parsed.data) : err(newMalformedIssue(findValueItem(parsed.error)));
};

const newMarkLine = (line: string): QaMarkLine => QaMarkLineSchema.parse(line);

export const renderQaMark = (mark: QaMark): QaMarkLine => {
  const values = {
    v: '2',
    run: mark.runId,
    tested: mark.testedSha,
    'qa-sha': mark.qaSha,
    pr: mark.pr,
    'pr-head': mark.prHeadSha,
    delta: mark.unverifiedDelta,
    verdict: mark.verdict,
    attempts: mark.attempts,
    flaky: mark.flaky,
    'first-fail': mark.firstFailRunId ?? ABSENT,
    evidence: mark.evidence === null ? ABSENT : `${EVIDENCE_PREFIX}${mark.evidence}`,
    dropped: mark.dropped,
  } as const satisfies Readonly<Record<QaMarkItem, string | number>>;
  const items = ITEMS.map((item) => `${item}=${values[item]}`).join(SEPARATOR);
  return newMarkLine(`${OPENING}${items}${CLOSING}`);
};

const readFirstLine = (body: QaCommentBody): string => {
  const end = body.indexOf('\n');
  return end === -1 ? body : body.slice(0, body[end - 1] === '\r' ? end - 1 : end);
};

const splitItems = (text: string): readonly string[] => text.split(SEPARATOR, ITEMS.length + 1);

const readMarkText = (line: string): Result<string, QaMarkIssue> => {
  if (!line.includes(OPENING)) {
    return err({ code: 'mark_missing' });
  }
  if (!line.startsWith(OPENING)) {
    return err(newMalformedIssue(null));
  }
  const text = line.slice(OPENING.length);
  if (!splitItems(text).includes(VERSION_TOKEN)) {
    return err({ code: 'mark_version_unsupported' });
  }
  return text.endsWith(CLOSING) ? ok(text.slice(0, -CLOSING.length)) : err(newMalformedIssue(null));
};

const readTextItems = (text: string): Result<QaMarkTextItems, QaMarkIssue> => {
  const tokens = splitItems(text);
  const misplaced = ITEMS.find((item, index) => !tokens[index]?.startsWith(`${item}=`));
  if (misplaced !== undefined || tokens.length > ITEMS.length) {
    return err(newMalformedIssue(misplaced ?? null));
  }
  const parsed = QaMarkTextItemsSchema.safeParse(
    Object.fromEntries(ITEMS.map((item, index) => [item, tokens[index]?.slice(item.length + 1)])),
  );
  return parsed.success ? ok(parsed.data) : err(newMalformedIssue(findTextItem(parsed.error)));
};

export const parseQaMark = (body: QaCommentBody): Result<QaMark, QaMarkIssue> =>
  readMarkText(readFirstLine(body))
    .andThen(readTextItems)
    .andThen((items) =>
      parseQaMarkValue({
        runId: items.run,
        testedSha: items.tested,
        qaSha: items['qa-sha'],
        pr: items.pr,
        prHeadSha: items['pr-head'],
        unverifiedDelta: items.delta,
        verdict: items.verdict,
        attempts: items.attempts,
        flaky: items.flaky,
        firstFailRunId: items['first-fail'] === ABSENT ? null : items['first-fail'],
        evidence: items.evidence === ABSENT ? null : items.evidence.slice(EVIDENCE_PREFIX.length),
        dropped: items.dropped,
      } satisfies Readonly<Record<QaMarkField, unknown>>),
    );

const isPassingVerdict = (verdict: QaMarkVerdict): boolean => verdict === 'passed';

export const isPassingQaMark = (mark: QaMark): boolean => isPassingVerdict(mark.verdict);
