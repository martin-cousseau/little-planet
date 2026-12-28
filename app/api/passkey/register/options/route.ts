import { memberEndpoint, options } from '../../ceremony';

export const POST = memberEndpoint((ctx) => options(ctx, 'register'));
