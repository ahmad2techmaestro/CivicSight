import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { api } from '../lib/api';
import { useAsk } from '../store/ask';
import { Ask, type Status } from './AskChat';
import { ErrorBox, Skeleton } from './ui';

/** Slide-over assistant. It uses the same /assistant API as the Assistant page: answers come from stored records, and the panel says whether a language model is involved. */
export default function AskPanel() {
  const { open, used, seed, close } = useAsk();
  const st = useQuery({ queryKey: ['assistant', 'status'], queryFn: () => api<Status>('/assistant/status'), enabled: open });
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [open, close]);
  // Stay mounted after the first open so the conversation survives closing the panel.
  if (!used) return null;
  return (
    <div hidden={!open}>
      <div className="fixed inset-0 z-[55] bg-[color-mix(in_srgb,var(--text)_22%,transparent)] backdrop-blur-[3px]" onMouseDown={close} aria-hidden />
      <aside role="dialog" aria-label="City Assistant" className="float assistant-card fixed inset-x-2 bottom-2 top-16 z-[56] flex flex-col p-5 sm:inset-y-3 sm:left-auto sm:right-3 sm:w-[30rem]" style={{ borderRadius: 'calc(var(--r) + 4px)', animation: 'settle .2s ease-out both' }}>
        <header className="mb-3 flex items-center gap-3">
          <span className="orb h-9 w-9 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1"><h2 className="text-[15px] font-semibold leading-tight">City Assistant</h2>
            <p className="muted truncate text-xs">{st.data ? (st.data.llm === 'configured' ? 'Language model on, answers still cite records' : 'Records only. No language model is writing these answers') : 'Connecting…'}</p></div>
          <Link to="/assistant" onClick={close} className="muted text-xs underline underline-offset-4">Full page</Link>
          <button className="btn btn-ghost !h-9 !w-9 !p-0" onClick={close} aria-label="Close assistant"><X size={16} /></button>
        </header>
        <div className="min-h-0 flex-1">
          {st.isLoading ? <Skeleton className="h-40" /> : st.error ? <ErrorBox message={(st.error as Error).message} onRetry={() => st.refetch()} /> : st.data && <Ask status={st.data} compact seed={seed} />}
        </div>
      </aside>
    </div>
  );
}
