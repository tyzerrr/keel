import { z } from 'zod';

const { ZodFirstPartyTypeKind: Kind } = z;

const SchemaWithDefSchema = z.object({ _def: z.unknown() });

const SchemaKindSchema = z.object({ typeName: z.string() });

const WrapperSchemaDefSchema = z.union([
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
    .transform((def) => [def.innerType]),
  z
    .object({ typeName: z.literal(Kind.ZodEffects), schema: z.unknown() })
    .transform((def) => [def.schema]),
  z
    .object({ typeName: z.literal(Kind.ZodBranded), type: z.unknown() })
    .transform((def) => [def.type]),
  z.object({ typeName: z.literal(Kind.ZodPipeline), in: z.unknown() }).transform((def) => [def.in]),
  z
    .object({ typeName: z.literal(Kind.ZodUnion), options: z.array(z.unknown()) })
    .transform((def) => def.options),
]);

export const readSchemaDef = (schema: unknown): unknown => {
  const holder = SchemaWithDefSchema.safeParse(schema);
  if (!holder.success) {
    return undefined;
  }
  const { _def: def } = holder.data;
  return def;
};

export const readSchemaKind = (schema: unknown): string => {
  const kind = SchemaKindSchema.safeParse(readSchemaDef(schema));
  return kind.success ? kind.data.typeName : '不明な型';
};

export const listInputKinds = (schema: unknown): readonly string[] => {
  const wrapped = WrapperSchemaDefSchema.safeParse(readSchemaDef(schema));
  return wrapped.success ? wrapped.data.flatMap(listInputKinds) : [readSchemaKind(schema)];
};
