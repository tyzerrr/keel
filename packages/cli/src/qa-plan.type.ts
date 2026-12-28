import { z } from 'zod';
import { QaCountSchema, QaTestCategorySchema } from './qa.type.ts';

export const QaObligationKindSchema = z.enum([
  'unauthenticated',
  'role_allow',
  'role_deny',
  'cross_tenant',
]);

export type QaObligationKind = z.infer<typeof QaObligationKindSchema>;

export const QaObligationCategorySchema = z.enum(['R', 'T']);

export type QaObligationCategory = z.infer<typeof QaObligationCategorySchema>;

export const QaRoleAllowExpectSchema = z
  .object({
    status: z.literal('2xx'),
  })
  .strict()
  .readonly();

export const QaUnauthenticatedExpectSchema = z
  .object({
    status: z.literal(401),
    code: z.literal('UNAUTHENTICATED'),
  })
  .strict()
  .readonly();

export const QaRoleDenyExpectSchema = z
  .object({
    status: z.literal(403),
    code: z.literal('PERMISSION_DENIED'),
  })
  .strict()
  .readonly();

export const QaCrossTenantExpectSchema = z
  .object({
    status: z.literal(404),
    code: z.literal('NOT_FOUND'),
  })
  .strict()
  .readonly();

export const QaObligationExpectSchema = z.union([
  QaRoleAllowExpectSchema,
  QaUnauthenticatedExpectSchema,
  QaRoleDenyExpectSchema,
  QaCrossTenantExpectSchema,
]);

export type QaObligationExpect = z.infer<typeof QaObligationExpectSchema>;

const qaObligationBaseFields = {
  id: z.string().min(1),
  featureIds: z.array(z.string().min(1)).readonly(),
  apiFeature: z.string().min(1),
  method: z.string().min(1),
  route: z.string().min(1),
};

export const QaObligationSchema = z
  .discriminatedUnion('kind', [
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('unauthenticated'),
        category: z.literal('R'),
        role: z.null(),
        expect: QaUnauthenticatedExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('role_allow'),
        category: z.literal('R'),
        role: z.string().min(1),
        expect: QaRoleAllowExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('role_deny'),
        category: z.literal('R'),
        role: z.string().min(1),
        expect: QaRoleDenyExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('cross_tenant'),
        category: z.literal('T'),
        role: z.null(),
        expect: QaCrossTenantExpectSchema,
      })
      .strict(),
  ])
  .readonly();

export type QaObligation = z.infer<typeof QaObligationSchema>;

export const QaApiObservationAttachmentEntrySchema = z
  .object({
    method: z.string().min(1),
    path: z.string().min(1),
    status: z.number().int().min(100).max(999),
    via: z.enum(['page', 'apiRequest']),
    actor: z
      .object({
        tenant: z.string().min(1),
        role: z.string().min(1),
      })
      .strict()
      .readonly()
      .nullable(),
    declared: z.boolean(),
  })
  .strict()
  .readonly();

export type QaApiObservationAttachmentEntry = z.infer<typeof QaApiObservationAttachmentEntrySchema>;

export const QaApiObservationAttachmentSchema = z
  .array(QaApiObservationAttachmentEntrySchema)
  .readonly();

export const QaObservedCallSchema = z
  .object({
    caseKey: z.string().min(1),
    testId: z.string().min(1).nullable(),
    category: QaTestCategorySchema.nullable(),
    method: z.string().min(1),
    path: z.string().min(1),
    status: z.number().int(),
    role: z.string().min(1).nullable(),
    tenant: z.string().min(1).nullable(),
  })
  .strict()
  .readonly();

export type QaObservedCall = z.infer<typeof QaObservedCallSchema>;

export const QaCoveredObligationSchema = z
  .object({
    id: z.string().min(1),
    testIds: z.array(z.string().min(1)).readonly(),
  })
  .strict()
  .readonly();

export type QaCoveredObligation = z.infer<typeof QaCoveredObligationSchema>;

export const QaObservedStatusSchema = z
  .object({
    status: z.number().int(),
    testId: z.string().min(1).nullable(),
  })
  .strict()
  .readonly();

export type QaObservedStatus = z.infer<typeof QaObservedStatusSchema>;

export const QaMismatchedObligationSchema = z
  .object({
    obligation: QaObligationSchema,
    observed: z.array(QaObservedStatusSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaMismatchedObligation = z.infer<typeof QaMismatchedObligationSchema>;

export const QaCoverageReportSchema = z
  .object({
    total: QaCountSchema,
    covered: z.array(QaCoveredObligationSchema).readonly(),
    mismatched: z.array(QaMismatchedObligationSchema).readonly(),
    untested: z.array(QaObligationSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaCoverageReport = z.infer<typeof QaCoverageReportSchema>;
