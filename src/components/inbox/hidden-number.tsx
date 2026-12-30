"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Phone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { contactHandle } from "@/lib/contacts/display";
import type { Contact } from "@/types";

/** Shown in place of the phone number of a customer who hides it. */
export function HiddenNumber({ contact }: { contact: Contact }) {
  const t = useTranslations("Inbox.sidebar");
  const { canSendMessages } = useAuth();
  const [asking, setAsking] = useState(false);

  const ask = async () => {
    setAsking(true);
    try {
      const res = await fetch("/api/whatsapp/request-number", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact_id: contact.id, text: t("askForNumberText") }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error);
      toast.success(t("askedForNumber"));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("askForNumberFailed"));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="px-3 py-2 text-sm text-muted-foreground">
      <div className="flex items-center gap-2">
        <Phone className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate">{contactHandle(contact) || t("numberHidden")}</span>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed">{t("numberHiddenHint")}</p>
      {canSendMessages && (
        <Button variant="outline" size="sm" className="mt-2 w-full" onClick={ask} disabled={asking}>
          {asking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {asking ? t("askingForNumber") : t("askForNumber")}
        </Button>
      )}
    </div>
  );
}
