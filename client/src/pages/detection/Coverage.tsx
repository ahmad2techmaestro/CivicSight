import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { api } from '../../lib/api';
import { Badge, Skeleton } from '../../components/ui';
import type { CapabilitiesResp, Capability } from './types';

const STATUS: Record<Capability['status'], { text: string; color: string }> = {
  available: { text: 'Model can output this', color: '#3cb179' },
  model_missing: { text: 'Needs a model', color: '#e5a13a' },
  no_model_ready: { text: 'No model loaded', color: '#8b999d' },
};

/** What this deployment can actually detect. Ten capabilities are promised; each shows whether a loaded model can emit its labels. */
export function Coverage() {
  const q = useQuery({ queryKey: ['det-capabilities'], queryFn: () => api<CapabilitiesResp>('/detections/capabilities'), refetchInterval: 60_000 });
  const [open, setOpen] = useState<string | null>(null);
  const d = q.data;
  return (
    <section className="glass p-5 sm:p-6" aria-labelledby="cov-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="cov-h" className="text-[15px] font-semibold">Detection coverage</h2>
        {d && d.total > 0 && <span className="tnum text-sm text-[var(--muted)]">{d.available} of {d.total} capabilities have a model loaded</span>}
      </div>
      <p className="muted mt-1 max-w-[70ch] text-sm">Installing YOLO does not detect every defect. Each capability needs a model trained on suitable data. This list shows which ones a loaded model can output right now. It says nothing about accuracy.</p>
      {q.isLoading ? <Skeleton className="mt-4 h-40" /> : q.error ? <p role="alert" className="mt-4 text-sm text-red-500">{(q.error as Error).message}</p>
        : !d?.configured ? <p className="mt-4 text-sm text-amber-500">{d?.message ?? 'The vision service is not configured.'}</p>
        : d.capabilities.length === 0 ? <p className="mt-4 text-sm text-amber-500">{d.message ?? 'The vision service returned no capabilities.'}</p> : (
          <ul className="mt-4 divide-y" style={{ borderColor: 'var(--border)' }}>
            {d.capabilities.map((c) => { const st = STATUS[c.status]; const on = open === c.id;
              return (
                <li key={c.id}>
                  <button type="button" className="flex w-full items-center justify-between gap-3 py-2.5 text-left" aria-expanded={on} onClick={() => setOpen(on ? null : c.id)}>
                    <span className="text-sm font-medium">{c.title}</span>
                    <span className="flex items-center gap-2"><Badge text={st.text} color={st.color} /><ChevronDown size={15} className="muted transition-transform" style={{ transform: on ? 'rotate(180deg)' : undefined }} /></span>
                  </button>
                  {on && (
                    <div className="space-y-1.5 pb-3 text-sm text-[var(--muted)]">
                      <p>{c.message}</p>
                      <p><b className="font-medium text-[var(--text)]">Labels:</b> {c.labels.map((l) => l.replace(/_/g, ' ')).join(', ')}</p>
                      {c.served_by.length > 0 && <p><b className="font-medium text-[var(--text)]">Served by:</b> {c.served_by.map((s) => s.model_id).join(', ')}</p>}
                      <p><b className="font-medium text-[var(--text)]">What it needs:</b> {c.needs}</p>
                      <p><b className="font-medium text-[var(--text)]">Datasets to look at:</b> {c.datasets.join('; ')}. Check each licence first.</p>
                    </div>)}
                </li>); })}
          </ul>)}
      {d?.note && <p className="muted mt-3 text-xs">{d.note}</p>}
    </section>
  );
}
