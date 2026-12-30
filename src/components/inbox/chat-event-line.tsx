import { format } from "date-fns";
import { useTranslations } from "next-intl";
import type { ChatEvent } from "@/lib/flows/chat-events";

/** A line across the chat: "Started: Chatbot Welcome by rule Fees". */
export function ChatEventLine({ event }: { event: ChatEvent }) {
  const t = useTranslations("Inbox.chatEvents");
  const by = event.startedBy;
  const bold = (chunks: React.ReactNode) => <strong className="font-semibold text-foreground">{chunks}</strong>;
  return (
    <div className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span className="h-px min-w-4 flex-1 bg-border" />
      <p className="min-w-0 max-w-[80%] rounded-md bg-background/80 px-2 py-0.5 text-center [overflow-wrap:anywhere]">
        {t.rich(event.kind, { name: event.chatbot || t("deleted"), b: bold })}
        {event.kind === "started" && by && (
          <> {by.name ? t.rich(`by.${by.source}Named`, { name: by.name, b: bold }) : t(`by.${by.source}`)}</>
        )}
        <span className="ml-2 whitespace-nowrap text-[10px]">{format(new Date(event.created_at), "p")}</span>
      </p>
      <span className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}
