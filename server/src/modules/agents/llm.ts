import { env } from '../../config/env.js';
import { HttpError } from '../../utils/errors.js';

export const llmConfigured = () => !!env.LLM_API_KEY && !!env.LLM_MODEL;
/** Anthropic Messages API. Throws HttpError with the real reason; the caller records it instead of inventing output. */
export async function complete(system: string, user: string, maxTokens = 600): Promise<string> {
  if (!llmConfigured()) throw new HttpError(503, 'LLM provider is not configured (LLM_API_KEY, LLM_MODEL)', 'LLM_NOT_CONFIGURED');
  let res: Response;
  try {
    res = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, '')}/v1/messages`, { method: 'POST', signal: AbortSignal.timeout(env.LLM_TIMEOUT_MS),
      headers: { 'content-type': 'application/json', 'x-api-key': env.LLM_API_KEY!, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: env.LLM_MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }) });
  } catch { throw new HttpError(502, 'LLM provider unreachable', 'LLM_UNAVAILABLE'); }
  if (!res.ok) throw new HttpError(502, `LLM provider returned HTTP ${res.status}`, 'LLM_ERROR');
  const j: any = await res.json().catch(() => null);
  const text = j?.content?.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(502, 'LLM response had no text', 'LLM_BAD_RESPONSE');
  return text.trim();
}

export type ToolDef = { name: string; description: string; input_schema: Record<string, unknown> };
export type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown } | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };
export type Msg = { role: 'user' | 'assistant'; content: string | Block[] };
/** Anthropic Messages API with tool use. Returns the raw content blocks and the stop reason; throws HttpError with the real reason. */
export async function completeWithTools(system: string, messages: Msg[], tools: ToolDef[], maxTokens = 700): Promise<{ content: Block[]; stop: string }> {
  if (!llmConfigured()) throw new HttpError(503, 'LLM provider is not configured (LLM_API_KEY, LLM_MODEL)', 'LLM_NOT_CONFIGURED');
  let res: Response;
  try { res = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, '')}/v1/messages`, { method: 'POST', signal: AbortSignal.timeout(env.LLM_TIMEOUT_MS), headers: { 'content-type': 'application/json', 'x-api-key': env.LLM_API_KEY!, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: env.LLM_MODEL, max_tokens: maxTokens, system, messages, tools }) }); }
  catch { throw new HttpError(502, 'LLM provider unreachable', 'LLM_UNAVAILABLE'); }
  if (!res.ok) throw new HttpError(502, `LLM provider returned HTTP ${res.status}`, 'LLM_ERROR');
  const j: any = await res.json().catch(() => null); if (!Array.isArray(j?.content)) throw new HttpError(502, 'LLM response had no content', 'LLM_BAD_RESPONSE');
  return { content: j.content, stop: String(j.stop_reason ?? '') };
}
