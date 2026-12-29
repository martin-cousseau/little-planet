'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/hud/icons';
import { ICON_BUTTON } from '../shared/ui';
import { BuildActionCard } from './BuildActionCard';
import { BuildPalette } from './BuildPalette';
import { useBuildStore } from './buildStore';
import { BuildToolbar, type BuildToolbarProps } from './BuildToolbar';
import { DeleteForeverDialog } from './DeleteForeverDialog';
import { ResetRoomDialog } from './ResetRoomDialog';
import { StuckStrip } from './StuckStrip';
import { useBuildKeys } from './useBuildKeys';

const NOTICE_MS = 6000;

function BuildNotice() {
  const notice = useBuildStore((state) => state.notice);
  const { setNotice } = useBuildStore.getState();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);
  return (
    <div role="status" className="lp-build-notice">
      {notice && (
        <p className="lp-glass-panel lp-arrive pointer-events-auto flex items-center gap-1 rounded-[20px] py-1 pl-4 pr-1.5 text-[13px] leading-snug">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className={ICON_BUTTON}>
            <CloseIcon size={14} />
          </button>
        </p>
      )}
    </div>
  );
}

/**
 * Everything around the map in build mode. It is mounted on the body, because the
 * stage takes every wheel and pinch for the camera.
 */
export function BuildModeDrawer(props: BuildToolbarProps) {
  useBuildKeys(props.onClose);
  return createPortal(
    <>
      <BuildToolbar {...props} />
      <BuildNotice />
      <div className="lp-build-dock">
        <StuckStrip view={props.view} />
        <BuildActionCard view={props.view} />
        <BuildPalette />
      </div>
      <DeleteForeverDialog />
      <ResetRoomDialog />
    </>,
    document.body,
  );
}
