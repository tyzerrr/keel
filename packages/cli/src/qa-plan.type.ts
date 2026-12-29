import { z } from 'zod';
import {
  ApiPathSchema,
  FeatureIdSchema,
  FeatureKeySchema,
  HttpMethodSchema,
  RoleNameSchema,
} from './featuremap.type.ts';
import { QaCountSchema, QaTestCategorySchema, QaTestIdSchema } from './qa.type.ts';

export const QaObligationIdSchema = z.string().min(1).brand<'QaObligationId'>();

export type QaObligationId = z.infer<typeof QaObligationIdSchema>;

export const QaCaseKeySchema = z.string().min(1).brand<'QaCaseKey'>();

export type QaCaseKey = z.infer<typeof QaCaseKeySchema>;

export const QaObservedMethodSchema = z.string().min(1).brand<'QaObservedMethod'>();

export type QaObservedMethod = z.infer<typeof QaObservedMethodSchema>;

export const QaObservedPathSchema = z.string().min(1).brand<'QaObservedPath'>();

export type QaObservedPath = z.infer<typeof QaObservedPathSchema>;

export const QaObservedTenantSchema = z.string().min(1).brand<'QaObservedTenant'>();

export type QaObservedTenant = z.infer<typeof QaObservedTenantSchema>;

export const QaHttpStatusSchema = z.number().int().min(100).max(999).brand<'QaHttpStatus'>();

export type QaHttpStatus = z.infer<typeof QaHttpStatusSchema>;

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
  id: QaObligationIdSchema,
  featureIds: z.array(FeatureIdSchema).readonly(),
  apiFeature: FeatureKeySchema,
  method: HttpMethodSchema,
  route: ApiPathSchema,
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
        role: RoleNameSchema,
        expect: QaRoleAllowExpectSchema,
      })
      .strict(),
    z
      .object({
        ...qaObligationBaseFields,
        kind: z.literal('role_deny'),
        category: z.literal('R'),
        role: RoleNameSchema,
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
    method: QaObservedMethodSchema,
    path: QaObservedPathSchema,
    status: QaHttpStatusSchema,
    via: z.enum(['page', 'apiRequest']),
    actor: z
      .object({
        tenant: QaObservedTenantSchema,
        role: RoleNameSchema,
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
    caseKey: QaCaseKeySchema,
    testId: QaTestIdSchema.nullable(),
    category: QaTestCategorySchema.nullable(),
    method: QaObservedMethodSchema,
    path: QaObservedPathSchema,
    status: QaHttpStatusSchema,
    role: RoleNameSchema.nullable(),
    tenant: QaObservedTenantSchema.nullable(),
  })
  .strict()
  .readonly();

export type QaObservedCall = z.infer<typeof QaObservedCallSchema>;

export const QaUnreadableObservationReasonSchema = z.enum([
  'invalid_base64',
  'invalid_json',
  'schema_mismatch',
]);

export type QaUnreadableObservationReason = z.infer<typeof QaUnreadableObservationReasonSchema>;

export const QaUnreadableObservationSchema = z
  .object({
    caseKey: QaCaseKeySchema,
    testId: QaTestIdSchema.nullable(),
    reason: QaUnreadableObservationReasonSchema,
  })
  .strict()
  .readonly();

export type QaUnreadableObservation = z.infer<typeof QaUnreadableObservationSchema>;

export const QaObservationExtractionSchema = z
  .object({
    calls: z.array(QaObservedCallSchema).readonly(),
    unreadable: z.array(QaUnreadableObservationSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaObservationExtraction = z.infer<typeof QaObservationExtractionSchema>;

export const QaCoveredObligationSchema = z
  .object({
    id: QaObligationIdSchema,
    testIds: z.array(QaTestIdSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaCoveredObligation = z.infer<typeof QaCoveredObligationSchema>;

export const QaObservedStatusSchema = z
  .object({
    status: QaHttpStatusSchema,
    testId: QaTestIdSchema.nullable(),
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
