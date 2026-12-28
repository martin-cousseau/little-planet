import { loginEndpoint, options } from '../../ceremony';

export const POST = loginEndpoint((ctx) => options(ctx, 'authenticate'));
