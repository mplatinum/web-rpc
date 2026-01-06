import { z } from 'zod';

export const RequestSchemas = {
  ping: z.unknown().optional(),
  sum: z.object({
    a: z.number(),
    b: z.number()
  }),
  echo: z.unknown(),
  'set-user': z.object({
    name: z.string().trim().min(1)
  }),
  whoami: z.unknown().optional()
} as const;

export const ResponseSchemas = {
  ping: z.object({
    message: z.string(),
    at: z.string(),
  }),
  sum: z.object({
    total: z.number()
  }),
  echo: z.object({
    received: z.unknown(),
    via: z.literal('ws').or(z.literal('http'))
  }),
  'set-user': z.object({
    user: z.string(),
  }),
  whoami: z.object({
    name: z.string().nullable()
  })
} as const;

export type RpcMethod = keyof typeof RequestSchemas;
export type ResponseSchemaTs = z.infer<typeof ResponseSchemas[keyof typeof ResponseSchemas]>;