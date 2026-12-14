"use client";

import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface TemplateOption {
  name: string;
  language: string;
  body_text: string | null;
}

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";

export function TriageSettingsDialog({
  open,
  onOpenChange,
  accountId,
  canEdit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string;
  canEdit: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [alertPhone, setAlertPhone] = useState("");
  const [templateKey, setTemplateKey] = useState(""); // "name|language"
  const [instructions, setInstructions] = useState("");
  const [templates, setTemplates] = useState<TemplateOption[]>([]);

  useEffect(() => {
    if (!open) return;
    const supabase = createClient();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    Promise.all([
      supabase
        .from("triage_settings")
        .select("*")
        .eq("account_id", accountId)
        .maybeSingle(),
      supabase
        .from("message_templates")
        .select("name, language, body_text")
        .eq("account_id", accountId)
        .eq("status", "APPROVED")
        .order("name"),
    ]).then(([s, t]) => {
      if (s.data) {
        setEnabled(!!s.data.enabled);
        setAlertPhone(s.data.alert_phone ?? "");
        setTemplateKey(
          s.data.alert_template_name
            ? `${s.data.alert_template_name}|${s.data.alert_template_language}`
            : "",
        );
        setInstructions(s.data.instructions ?? "");
      }
      setTemplates((t.data ?? []) as TemplateOption[]);
      setLoading(false);
    });
  }, [open, accountId]);

  const selected = templates.find(
    (t) => `${t.name}|${t.language}` === templateKey,
  );

  async function save() {
    const phone = alertPhone.trim();
    if (phone && !/^\+?\d{8,15}$/.test(phone.replace(/[\s-]/g, ""))) {
      toast.error("Enter the alert number with country code, e.g. +919876543210");
      return;
    }
    const [name, language] = templateKey ? templateKey.split("|") : [null, "en"];
    setSaving(true);
    const { error } = await createClient()
      .from("triage_settings")
      .upsert({
        account_id: accountId,
        enabled,
        alert_phone: phone ? phone.replace(/[\s-]/g, "") : null,
        alert_template_name: name,
        alert_template_language: language || "en",
        instructions: instructions.trim() || null,
      });
    setSaving(false);
    if (error) {
      toast.error(`Failed to save: ${error.message}`);
      return;
    }
    toast.success("Ticket settings saved");
  }

  async function sendTest() {
    setTesting(true);
    const res = await fetch("/api/tickets/test-alert", { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setTesting(false);
    if (!res.ok) {
      toast.error(body.error ?? "Test alert failed");
      return;
    }
    toast.success("Test alert sent to the alert number");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover border-border sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI ticket triage</DialogTitle>
          <DialogDescription>
            AI reads every incoming message and sets a priority. Students
            never get an automatic reply from this feature.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
              <div>
                <p className="text-sm font-medium">Enable AI triage</p>
                <p className="text-xs text-muted-foreground">
                  Uses the AI key from Settings → AI.
                </p>
              </div>
              <Switch
                checked={enabled}
                onCheckedChange={setEnabled}
                disabled={!canEdit}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="alert-phone">High-priority alert number</Label>
              <Input
                id="alert-phone"
                placeholder="+919876543210"
                value={alertPhone}
                onChange={(e) => setAlertPhone(e.target.value)}
                disabled={!canEdit}
              />
              <p className="text-xs text-muted-foreground">
                Gets one alert per ticket the first time it becomes HIGH.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="alert-template">Alert template</Label>
              <select
                id="alert-template"
                className={SELECT_CLASS}
                value={templateKey}
                onChange={(e) => setTemplateKey(e.target.value)}
                disabled={!canEdit}
              >
                <option value="">— No alert —</option>
                {templates.map((t) => (
                  <option
                    key={`${t.name}|${t.language}`}
                    value={`${t.name}|${t.language}`}
                  >
                    {t.name} ({t.language})
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Approved templates only. Body variables are filled as{" "}
                {"{{1}}"} student name, {"{{2}}"} phone, {"{{3}}"} category,{" "}
                {"{{4}}"} AI summary, {"{{5}}"} latest message.
              </p>
              {selected?.body_text ? (
                <p className="rounded-md bg-muted p-2 text-xs whitespace-pre-wrap text-muted-foreground">
                  {selected.body_text}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="triage-rules">Extra priority rules (optional)</Label>
              <Textarea
                id="triage-rules"
                rows={4}
                placeholder={
                  "e.g. Mark anything about exam registration or ICAI forms as high.\nMark class feedback as normal."
                }
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                disabled={!canEdit}
              />
            </div>

            {canEdit ? (
              <div className="flex justify-between gap-2 pt-1">
                <Button
                  variant="outline"
                  onClick={sendTest}
                  disabled={testing || saving}
                >
                  {testing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  Send test alert
                </Button>
                <Button onClick={save} disabled={saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Save
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Only admins can change these settings.
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
