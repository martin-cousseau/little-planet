'use client';

import { HeartIcon } from '../shared/icons';
import { QUIET } from '../shared/ui';

export function HealthPanel() {
  return (
    <div className="lp-card flex flex-col items-center px-5 py-10 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--lp-glass-wash)] text-[var(--lp-glass-ink)]">
        <HeartIcon size={20} />
      </div>
      <p className="text-sm font-semibold">Coming soon</p>
      <p className={`mt-1.5 max-w-[240px] text-[13px] leading-relaxed text-balance ${QUIET}`}>
        Health tools and metrics are on the way.
      </p>
    </div>
  );
}
