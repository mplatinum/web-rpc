import { z } from "zod";

export const NoParams = z.unknown().optional();
export const PingMessage = NoParams;
export const SumMessage = z.object({
  a: z.number(),
  b: z.number(),
});
export const EchoMessage = z.unknown();
export const SetUserMessage = z.object({
  name: z.string().trim().min(1),
});

export const RequestSchemas = {
  ping: PingMessage,
  sum: SumMessage,
  echo: EchoMessage,
  "set-user": SetUserMessage,
  whoami: NoParams,
} as const;

export type RequestSchemas = typeof RequestSchemas;
export type RpcParams = {
  [K in keyof RequestSchemas]: z.infer<RequestSchemas[K]>;
};
export type RpcResponses = {
  ping: { message: string; at: string };
  sum: { total: number };
  echo: { received: unknown; via: "http" | "ws" };
  "set-user": { user: string };
  whoami: { user: string | null };
};

export const ResponseSchemas = {
  ping: z.object({
    message: z.string(),
    at: z.string(),
  }),
  sum: z.object({
    total: z.number(),
  }),
  echo: z.object({
    received: z.unknown(),
    via: z.literal("ws").or(z.literal("http")),
  }),
  "set-user": z.object({
    user: z.string(),
  }),
  whoami: z.object({
    name: z.string().nullable(),
  }),
} as const;

export const NotificationSchemas = {
  "server-ready": z.object({
    message: z.string(),
  }),
} as const;

export type RpcNotification = z.infer<
  (typeof NotificationSchemas)[keyof typeof NotificationSchemas]
>;
