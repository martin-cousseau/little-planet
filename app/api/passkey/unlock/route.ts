import { z } from 'zod';
import { authenticate, memberEndpoint, options, reply } from '../ceremony';

const stepSchema = z.object({ step: z.enum(['options', 'verify']) });

/**
 * Re-checks Face ID for a signed-in player before a private view opens. It
 * issues no session and no grant: it only confirms presence to the caller, and
 * Tier 3 RLS remains what protects the data itself.
 */
export const POST = memberEndpoint(async (ctx) => {
  const { step } = stepSchema.parse(ctx.body);
  if (step === 'options') return options(ctx, 'unlock');
  return reply({ userId: await authenticate(ctx, 'unlock') });
});
