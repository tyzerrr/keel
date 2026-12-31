import { z } from 'zod';
import { RoleNameSchema } from './featuremap.type.ts';
import {
  QaCaseKeySchema,
  QaHttpStatusSchema,
  QaTestCategorySchema,
  QaTestIdSchema,
  QaUnreadableObservationSchema,
} from './qa.type.ts';

export {
  type QaCaseKey,
  QaCaseKeySchema,
  type QaCoverageReport,
  QaCoverageReportSchema,
  type QaCoveredObligation,
  QaCoveredObligationSchema,
  QaCrossTenantExpectSchema,
  type QaHttpStatus,
  QaHttpStatusSchema,
  type QaMismatchedObligation,
  QaMismatchedObligationSchema,
  type QaObligation,
  type QaObligationCategory,
  QaObligationCategorySchema,
  type QaObligationExpect,
  QaObligationExpectSchema,
  type QaObligationId,
  QaObligationIdSchema,
  type QaObligationKind,
  QaObligationKindSchema,
  QaObligationSchema,
  type QaObservedStatus,
  QaObservedStatusSchema,
  QaRoleAllowExpectSchema,
  QaRoleDenyExpectSchema,
  QaUnauthenticatedExpectSchema,
  type QaUnreadableObservation,
  type QaUnreadableObservationReason,
  QaUnreadableObservationReasonSchema,
  QaUnreadableObservationSchema,
} from './qa.type.ts';

export const QaObservedMethodSchema = z.string().min(1).brand<'QaObservedMethod'>();

export type QaObservedMethod = z.infer<typeof QaObservedMethodSchema>;

export const QaObservedPathSchema = z.string().min(1).brand<'QaObservedPath'>();

export type QaObservedPath = z.infer<typeof QaObservedPathSchema>;

export const QaObservedTenantSchema = z.string().min(1).brand<'QaObservedTenant'>();

export type QaObservedTenant = z.infer<typeof QaObservedTenantSchema>;

export const QaObservedResponseIdSchema = z.string().min(1).brand<'QaObservedResponseId'>();

export type QaObservedResponseId = z.infer<typeof QaObservedResponseIdSchema>;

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
    responseIds: z.array(QaObservedResponseIdSchema).readonly().optional(),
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
    responseIds: z.array(QaObservedResponseIdSchema).readonly().optional(),
  })
  .strict()
  .readonly();

export type QaObservedCall = z.infer<typeof QaObservedCallSchema>;

export const QaObservationExtractionSchema = z
  .object({
    calls: z.array(QaObservedCallSchema).readonly(),
    unreadable: z.array(QaUnreadableObservationSchema).readonly(),
  })
  .strict()
  .readonly();

export type QaObservationExtraction = z.infer<typeof QaObservationExtractionSchema>;
