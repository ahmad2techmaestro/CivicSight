import { useEffect, useState } from 'react';
import { apiBlobUrl } from './api';

/** Loads a detection's stored image through the authenticated API and frees the blob URL on unmount. */
export function useDetectionImage(id: string): { src: string | null; missing: boolean } {
  const [src, setSrc] = useState<string | null>(null); const [missing, setMissing] = useState(false);
  useEffect(() => {
    let url: string | null = null; let live = true; setSrc(null); setMissing(false);
    apiBlobUrl(`/detections/${id}/file`).then((u) => { url = u; if (live) setSrc(u); else URL.revokeObjectURL(u); }).catch(() => { if (live) setMissing(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return { src, missing };
}
