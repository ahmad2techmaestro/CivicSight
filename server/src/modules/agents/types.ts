import type { FindingClass } from '../../models/AgentRun.js';
export type Ref = { type: 'asset' | 'incident' | 'inspection' | 'maintenance' | 'detection' | 'evidence' | 'forecast' | 'knowledge' | 'finding'; id: string; label?: string };
export type Finding = { id: string; agent: string; cls: FindingClass; text: string; support: Ref[] };
export type Gap = { agent: string; reason: string };
export type Proposal = { id: string; type: 'maintenance_task' | 'notification'; title: string; rationale: string; supportFindings: string[]; payload: Record<string, unknown>; status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed'; decidedBy?: string; decidedAt?: Date; note?: string; resultRef?: string; error?: string };
export type Reference = { id: string; citation: string; text: string; docId: string; sourceUrl?: string; licence: string };
export type AgentOut = { summary: string; findings?: Omit<Finding, 'id' | 'agent'>[]; gaps?: string[]; references?: Omit<Reference, 'id'>[]; proposals?: Omit<Proposal, 'id' | 'status'>[] };
export type Ctx = { runId: string; assetId: string; userId: string; role: string; question: string; options: { allowExternalFetch: boolean; useLlm: boolean }; findings: Finding[] };
