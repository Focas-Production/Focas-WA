import type { SupabaseClient } from '@supabase/supabase-js'
import { loadEmbeddingsKey } from './config'
import { ingestDocument } from './knowledge'
import { AiError } from './types'

export type DocumentSource = 'text' | 'file' | 'webpage'
/** Per agent, and separately for the shared documents. */
export const MAX_DOCUMENTS = 100

export const DOCUMENT_COLUMNS = 'id, title, source, source_url, agent_id, updated_at'

/**
 * Index a saved document. Resolves to a warning when only keyword search
 * works for it; the document itself is saved either way.
 */
export async function indexDocument(
  db: SupabaseClient,
  accountId: string,
  documentId: string,
  content: string,
): Promise<string | undefined> {
  const { key: embeddingsApiKey, corrupt } = await loadEmbeddingsKey(db, accountId)
  try {
    await ingestDocument(db, accountId, { embeddingsApiKey }, documentId, content)
  } catch (err) {
    const message = err instanceof AiError ? err.message : 'indexing failed'
    console.error('[ai knowledge] ingest error:', err)
    return `Saved, but semantic indexing failed (${message}). Lexical search still works; use Reindex to retry.`
  }
  return corrupt
    ? 'Saved with keyword search only — your embeddings key could not be decrypted (check ENCRYPTION_KEY, then re-enter the key).'
    : undefined
}

type Created =
  | { ok: true; id: string; warning?: string }
  | { ok: false; status: number; error: string }

export async function createDocument(
  db: SupabaseClient,
  owner: { accountId: string; userId: string; agentId: string | null },
  doc: { title: string; content: string; source: DocumentSource; sourceUrl?: string },
): Promise<Created> {
  const { accountId, userId, agentId } = owner
  if (agentId) {
    const { data: agent, error } = await db
      .from('ai_agents')
      .select('id')
      .eq('id', agentId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error || !agent) return { ok: false, status: 404, error: 'Agent not found' }
  }
  const mine = db
    .from('ai_knowledge_documents')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
  const { count, error: countError } = await (agentId
    ? mine.eq('agent_id', agentId)
    : mine.is('agent_id', null))
  if (countError) return { ok: false, status: 500, error: 'Failed to save document' }
  if ((count ?? 0) >= MAX_DOCUMENTS) {
    return {
      ok: false,
      status: 409,
      error: `The limit is ${MAX_DOCUMENTS} documents. Delete one first.`,
    }
  }

  const { data, error } = await db
    .from('ai_knowledge_documents')
    .insert({
      account_id: accountId,
      created_by: userId,
      agent_id: agentId,
      title: doc.title,
      content: doc.content,
      source: doc.source,
      source_url: doc.sourceUrl ?? null,
    })
    .select('id')
    .single()
  if (error || !data) {
    console.error('[ai knowledge] insert error:', error)
    return { ok: false, status: 500, error: 'Failed to save document' }
  }
  const warning = await indexDocument(db, accountId, data.id, doc.content)
  return { ok: true, id: data.id, warning }
}
