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

export type RpcMethod = keyof typeof RequestSchemas;
