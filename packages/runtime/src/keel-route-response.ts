import { z } from 'zod';
import type { RouteFinding } from './keel-route.type.ts';
import { readSchemaDef, readSchemaKind } from './keel-route-schema.ts';
import { MoneySchema, UnitPriceSchema } from './money.type.ts';

const { ZodFirstPartyTypeKind: Kind } = z;

const TRANSFORM_REMEDY = '変換は handler で済ませ、応答スキーマには変換後の形だけを書いてください';

const BIGINT_REMEDY = 'z.number() か z.string() にして、handler で変換してください';

const {
  _def: {
    in: {
      _def: { effect: moneyEffect },
    },
  },
} = MoneySchema;

const {
  _def: { effect: unitPriceEffect },
} = UnitPriceSchema.unwrap();

const IDEMPOTENT_EFFECTS: ReadonlySet<unknown> = new Set([moneyEffect, unitPriceEffect]);

const RefinementEffectSchema = z.object({ type: z.literal('refinement') });

const ShapedSchema = z.object({ shape: z.record(z.unknown()) });

const ObjectDefSchema = z.object({ typeName: z.literal(Kind.ZodObject), catchall: z.unknown() });

const BigIntDefSchema = z.union([
  z.object({ typeName: z.literal(Kind.ZodBigInt) }),
  z.object({ typeName: z.literal(Kind.ZodLiteral), value: z.bigint() }),
]);

const newInnerChildren = (...schemas: readonly unknown[]) =>
  schemas.map((schema) => ({ at: [], schema }));

const ChildrenDefSchema = z.union([
  z
    .object({
      typeName: z.enum([
        Kind.ZodString,
        Kind.ZodNumber,
        Kind.ZodBoolean,
        Kind.ZodDate,
        Kind.ZodUndefined,
        Kind.ZodVoid,
        Kind.ZodNull,
        Kind.ZodAny,
        Kind.ZodUnknown,
        Kind.ZodNever,
        Kind.ZodLiteral,
        Kind.ZodEnum,
        Kind.ZodNativeEnum,
      ]),
      coerce: z.literal(false).optional(),
    })
    .transform(() => []),
  z
    .object({
      typeName: z.enum([
        Kind.ZodOptional,
        Kind.ZodNullable,
        Kind.ZodDefault,
        Kind.ZodCatch,
        Kind.ZodReadonly,
      ]),
      innerType: z.unknown(),
    })
    .transform((def) => newInnerChildren(def.innerType)),
  z
    .object({ typeName: z.literal(Kind.ZodBranded), type: z.unknown() })
    .transform((def) => newInnerChildren(def.type)),
  z
    .object({
      typeName: z.literal(Kind.ZodEffects),
      schema: z.unknown(),
      effect: z
        .unknown()
        .refine(
          (effect) =>
            IDEMPOTENT_EFFECTS.has(effect) || RefinementEffectSchema.safeParse(effect).success,
        ),
    })
    .transform((def) => newInnerChildren(def.schema)),
  z
    .object({ typeName: z.literal(Kind.ZodPipeline), in: z.unknown(), out: z.unknown() })
    .transform((def) => newInnerChildren(def.in, def.out)),
  z
    .object({ typeName: z.literal(Kind.ZodIntersection), left: z.unknown(), right: z.unknown() })
    .transform((def) => newInnerChildren(def.left, def.right)),
  z
    .object({
      typeName: z.enum([Kind.ZodUnion, Kind.ZodDiscriminatedUnion]),
      options: z.array(z.unknown()),
    })
    .transform((def) => newInnerChildren(...def.options)),
  z
    .object({ typeName: z.literal(Kind.ZodArray), type: z.unknown() })
    .transform((def) => [{ at: ['[]'], schema: def.type }]),
  z
    .object({ typeName: z.literal(Kind.ZodTuple), items: z.array(z.unknown()), rest: z.unknown() })
    .transform((def) =>
      [...def.items, ...(def.rest === null ? [] : [def.rest])].map((schema, index) => ({
        at: [`[${index}]`],
        schema,
      })),
    ),
  z
    .object({ typeName: z.literal(Kind.ZodRecord), keyType: z.unknown(), valueType: z.unknown() })
    .transform((def) => [
      { at: ['{key}'], schema: def.keyType },
      { at: ['{value}'], schema: def.valueType },
    ]),
]);

const listObjectChildren = (schema: unknown, catchall: unknown) => {
  const shaped = ShapedSchema.safeParse(schema);
  return [
    ...Object.entries(shaped.success ? shaped.data.shape : {}).map(([key, child]) => ({
      at: [key],
      schema: child,
    })),
    { at: ['{catchall}'], schema: catchall },
  ];
};

export const listResponseFindings = (
  schema: unknown,
  parents: readonly string[] = [],
): readonly RouteFinding[] => {
  const def = readSchemaDef(schema);
  const place = parents.join('.') || '全体';
  if (BigIntDefSchema.safeParse(def).success) {
    return [
      {
        problem: `応答スキーマの ${place} に、JSON にできない bigint があります`,
        remedy: BIGINT_REMEDY,
      },
    ];
  }
  const objectDef = ObjectDefSchema.safeParse(def);
  const children = ChildrenDefSchema.safeParse(def);
  if (!objectDef.success && !children.success) {
    return [
      {
        problem: `応答スキーマの ${place} に ${readSchemaKind(schema)}（値を変換するか、JSON にそのまま書けないスキーマ）があります`,
        remedy: TRANSFORM_REMEDY,
      },
    ];
  }
  return [
    ...(objectDef.success ? listObjectChildren(schema, objectDef.data.catchall) : []),
    ...(children.success ? children.data : []),
  ].flatMap((child) => listResponseFindings(child.schema, [...parents, ...child.at]));
};
