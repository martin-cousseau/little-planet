import { z } from 'zod';
import { ApiError, supabase } from '@/lib/supabase/server';
import { credentialId, memberEndpoint, reply } from '../ceremony';

const bodySchema = z.strictObject({ remove: credentialId.optional() });

/** Lists the player's passkeys, after removing one if asked. Runs under RLS. */
export const POST = memberEndpoint(async ({ member: { token }, body }) => {
  const { remove } = bodySchema.parse(body);
  if (remove) {
    const deleted = await supabase(`/rest/v1/passkey_credentials?credential_id=eq.${remove}`, {
      token,
      method: 'DELETE',
      prefer: 'return=representation',
    });
    if (!Array.isArray(deleted) || deleted.length !== 1) throw new ApiError(404);
  }
  const credentials = await supabase(
    '/rest/v1/passkey_credentials?select=credential_id,created_at&order=created_at',
    { token },
  );
  return reply({ credentials });
});
