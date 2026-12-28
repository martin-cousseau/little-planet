import { memberEndpoint, register, reply } from '../../ceremony';

export const POST = memberEndpoint(async (ctx) =>
  reply({ userId: ctx.member.user.id, id: await register(ctx) }),
);
