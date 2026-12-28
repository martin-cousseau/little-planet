import { issuePlayerSession } from '@/lib/supabase/passkeyAdmin';
import { writeSession } from '@/lib/supabase/server';
import { authenticate, loginEndpoint, reply } from '../../ceremony';

export const POST = loginEndpoint(async (ctx) => {
  const userId = await authenticate(ctx, 'authenticate');
  const session = await issuePlayerSession(userId);
  const response = reply({ userId });
  writeSession(response, session);
  return response;
});
