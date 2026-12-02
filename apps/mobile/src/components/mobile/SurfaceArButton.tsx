import React, { useEffect, useRef, useState } from 'react';
import { faultLabel, faultModelFor } from '../../lib/ar/faultModels';
import { createSurfaceAr, type SurfaceAr, type SurfaceArStatus } from '../../lib/ar/surfaceAr';

interface SurfaceArButtonProps {
  machine: string;
  tool?: string;
}

const UNSUPPORTED_HINT = 'Surface AR needs an iPhone (Safari) or an ARCore Android phone';
const FAILED_HINT = 'Could not open AR on this phone';

/**
 * "Place on surface": opens the machine in the phone's native AR viewer (AR Quick Look on iPhone,
 * Scene Viewer on Android), which finds a real desk or floor and anchors the model on it. The
 * viewer is prepared when this button mounts so the tap opens AR straight away, which iOS requires.
 */
export default function SurfaceArButton({ machine, tool }: SurfaceArButtonProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const arRef = useRef<SurfaceAr | null>(null);
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let cancelled = false;
    const onStatus = (status: SurfaceArStatus) => {
      if (status === 'failed') setHint(FAILED_HINT);
    };
    createSurfaceAr(host, faultModelFor(machine), faultLabel(machine, tool), onStatus)
      .then((ar) => {
        if (cancelled) {
          ar.dispose();
          return;
        }
        arRef.current = ar;
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setHint(FAILED_HINT);
      });
    return () => {
      cancelled = true;
      arRef.current?.dispose();
      arRef.current = null;
      setReady(false);
    };
  }, [machine, tool]);

  useEffect(() => {
    if (!hint) return undefined;
    const timer = window.setTimeout(() => setHint(null), 4000);
    return () => window.clearTimeout(timer);
  }, [hint]);

  const onClick = () => {
    const ar = arRef.current;
    if (!ar) return;
    if (!ar.canActivate()) {
      setHint(UNSUPPORTED_HINT);
      return;
    }
    setHint(null);
    ar.activate().catch(() => setHint(FAILED_HINT));
  };

  return (
    <>
      <div ref={hostRef} className="m-surface-ar-host" aria-hidden />
      <button
        type="button"
        className="m-surface-ar m-glass-dark"
        onClick={onClick}
        disabled={!ready}
        aria-label={`Place ${machine} on a real surface in AR`}
        id="m-live-surface-ar"
      >
        <span className="material-symbols-outlined">deployed_code</span>
        {ready ? 'Place on surface' : 'Preparing AR…'}
      </button>
      {hint && (
        <div className="m-hint-pill m-glass-dark m-surface-ar-hint" role="status">
          {hint}
        </div>
      )}
    </>
  );
}
