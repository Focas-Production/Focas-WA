"use client";

import { useEffect, useState } from "react";
import { Bot, Loader2, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createClient } from "@/lib/supabase/client";

type Chatbot = { id: string; name: string; description: string | null };

const KNOWN_ERRORS = ["session_expired", "chatbot_not_active", "chatbot_not_found"];

/** "Trigger chatbot": pick one of the active chatbots to start in this chat. */
export function ChatbotPicker({
  conversationId,
  open,
  onOpenChange,
}: {
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Inbox.triggerChatbot");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {/* Remounted for every chat and every opening: nothing carries over. */}
        {open && <Picker key={conversationId} conversationId={conversationId} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Picker({ conversationId, onDone }: { conversationId: string; onDone: () => void }) {
  const t = useTranslations("Inbox.triggerChatbot");
  const [bots, setBots] = useState<Chatbot[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const [replace, setReplace] = useState<{ bot: Chatbot; running?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void createClient()
      .from("flows")
      .select("id, name, description")
      .eq("status", "active")
      .order("name")
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) setFailed(true);
        else setBots(data as Chatbot[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const start = async (bot: Chatbot, replaceRunning = false) => {
    if (starting) return;
    setStarting(bot.id);
    try {
      const res = await fetch(`/api/flows/${bot.id}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId, replace_running: replaceRunning }),
      });
      if (res.ok) {
        toast.success(t("started", { name: bot.name }));
        onDone();
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (body.code === "chatbot_running") {
        setReplace({ bot, running: body.running });
      } else if (KNOWN_ERRORS.includes(body.code)) {
        toast.error(t(`errors.${body.code}`));
      } else {
        toast.error(t("startFailed"), { description: body.error });
      }
    } catch {
      toast.error(t("startFailed"));
    } finally {
      setStarting(null);
    }
  };

  if (replace) {
    return (
      <>
        <p className="text-sm text-foreground">
          {replace.running
            ? t("replaceNamed", { running: replace.running, name: replace.bot.name })
            : t("replaceAny", { name: replace.bot.name })}
        </p>
        <DialogFooter>
          <Button variant="outline" disabled={!!starting} onClick={() => setReplace(null)}>
            {t("back")}
          </Button>
          <Button disabled={!!starting} onClick={() => void start(replace.bot, true)}>
            {starting && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {t("replace")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  if (failed) return <p className="py-8 text-center text-sm text-destructive">{t("loadFailed")}</p>;
  if (!bots) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (bots.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">{t("empty")}</p>;

  const q = query.trim().toLowerCase();
  const shown = bots.filter((b) => b.name.toLowerCase().includes(q));
  return (
    <>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="pl-9"
        />
      </div>
      <ul className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
        {shown.map((bot) => (
          <li key={bot.id}>
            <button
              type="button"
              disabled={!!starting}
              onClick={() => void start(bot)}
              className="flex w-full items-center gap-2.5 rounded-md border border-border bg-muted/40 p-2.5 text-left hover:border-primary/50 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {starting === bot.id ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
              ) : (
                <Bot className="h-4 w-4 shrink-0 text-primary" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{bot.name}</span>
                {bot.description && <span className="block truncate text-xs text-muted-foreground">{bot.description}</span>}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">{t("noMatch")}</li>}
      </ul>
    </>
  );
}
