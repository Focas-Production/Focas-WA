import { AgentEditor } from '@/components/agents/agent-editor';

/** /agents/new creates an agent, /agents/<id> edits one. */
export default async function AgentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AgentEditor key={id} id={id === 'new' ? null : id} />;
}
