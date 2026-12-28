import { z } from 'zod';

export const serverEnvSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  WEBAUTHN_RP_ID: z.string().min(1).default('localhost'),
  WEBAUTHN_ORIGIN: z.string().url().default('http://localhost:3000'),
  CRON_SECRET: z.string().min(1).optional(),
});

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_DEFAULT_LAT: z.coerce.number().min(-90).max(90).default(48.8566),
  NEXT_PUBLIC_DEFAULT_LON: z.coerce.number().min(-180).max(180).default(2.3522),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type PublicEnv = z.infer<typeof publicEnvSchema>;

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

export function parsePublicEnv(raw: Record<string, string | undefined>): PublicEnv {
  return publicEnvSchema.parse(raw);
}
