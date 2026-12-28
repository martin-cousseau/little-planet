import { describe, expect, it } from 'vitest';
import { parsePublicEnv, parseServerEnv } from '@/lib/env';

describe('env schema validation', () => {
  it('parses valid server env with safe defaults', () => {
    const parsed = parseServerEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon-key-placeholder',
    });
    expect(parsed.SUPABASE_URL).toBe('https://example.supabase.co');
    expect(parsed.WEBAUTHN_RP_ID).toBe('localhost');
    expect(parsed.WEBAUTHN_ORIGIN).toBe('http://localhost:3000');
  });

  it('rejects malformed Supabase URLs', () => {
    expect(() =>
      parseServerEnv({
        SUPABASE_URL: 'not-a-url',
        SUPABASE_ANON_KEY: 'anon-key-placeholder',
      }),
    ).toThrow();
  });

  it('applies generic public coordinate defaults when unset', () => {
    const parsed = parsePublicEnv({});
    expect(parsed.NEXT_PUBLIC_DEFAULT_LAT).toBeCloseTo(48.8566, 4);
    expect(parsed.NEXT_PUBLIC_DEFAULT_LON).toBeCloseTo(2.3522, 4);
  });
});
