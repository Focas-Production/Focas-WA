import { SequenceEditor } from '@/components/sequences/sequence-editor';

export default async function SequencePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <SequenceEditor key={id} id={id} />;
}
