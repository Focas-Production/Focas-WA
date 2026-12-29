import { FormEditor } from '@/components/forms/form-editor';

export default async function WhatsAppFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { id } = await params;
  return (
    <FormEditor
      key={id}
      id={id}
      initialTab={(await searchParams).tab === 'responses' ? 'responses' : 'questions'}
    />
  );
}
