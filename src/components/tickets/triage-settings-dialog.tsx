"use client";

import { useEffect, useState } from "react";
import { Loader2, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  MAX_CUSTOM_RULES,
  MAX_RULE_LENGTH,
  PRIORITY_RULES,
  SUGGESTED_RULES,
  levelLabel,
  parseInstructions,
  serializeInstructions,
  type CustomRule,
  type RuleLevel,
} from "@/lib/triage/rules";
import { cn } from "@/lib/utils";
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
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground [&>option]:bg-popover [&>option]:text-popover-foreground focus:outline-none focus:ring-2 focus:ring-ring";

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
  const [alertEnabled, setAlertEnabled] = useState(true);
  const [alertPhone, setAlertPhone] = useState("");
  const [templateKey, setTemplateKey] = useState(""); // "name|language"
  const [rules, setRules] = useState<CustomRule[]>([]);
  const [notes, setNotes] = useState("");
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
        setAlertEnabled(s.data.alert_enabled !== false);
        setAlertPhone(s.data.alert_phone ?? "");
        setTemplateKey(
          s.data.alert_template_name
            ? `${s.data.alert_template_name}|${s.data.alert_template_language}`
            : "",
        );
        const parsed = parseInstructions(s.data.instructions);
        setRules(parsed.rules);
        setNotes(parsed.notes);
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
        alert_enabled: alertEnabled,
        alert_phone: phone ? phone.replace(/[\s-]/g, "") : null,
        alert_template_name: name,
        alert_template_language: language || "en",
        instructions: serializeInstructions(rules, notes),
      });
    setSaving(false);
    if (error) {
      toast.error(
        error.message.includes("alert_enabled")
          ? "Run supabase/migrations/056_triage_alert_switch.sql in Supabase first."
          : `Failed to save: ${error.message}`,
      );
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
      <DialogContent className="bg-popover border-border max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI ticket triage</DialogTitle>
          <DialogDescription>
            AI reads every incoming message. Only messages with a real
            request become tickets. Students never get an automatic reply
            from this feature.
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
                <p className="text-sm font-medium">Ticket system</p>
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

            <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
              <div>
                <p className="text-sm font-medium">WhatsApp template alert</p>
                <p className="text-xs text-muted-foreground">
                  Send the template to the alert number for HIGH tickets.
                  When off, tickets are still created.
                </p>
              </div>
              <Switch
                checked={alertEnabled}
                onCheckedChange={setAlertEnabled}
                disabled={!canEdit}
              />
            </div>

            <PriorityRulesList />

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

            <CustomRulesEditor
              rules={rules}
              onChange={setRules}
              notes={notes}
              onNotesChange={setNotes}
              disabled={!canEdit}
            />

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

const RULE_STYLE: Record<string, string> = {
  high: "border-destructive/40 bg-destructive/10 text-destructive",
  normal: "border-warning/40 bg-warning/10 text-warning",
  low: "border-border bg-muted text-muted-foreground",
  none: "border-dashed border-border text-muted-foreground",
};

/** Read-only view of the default rules the AI follows. */
function PriorityRulesList() {
  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        What counts as High / Medium / Low?
      </summary>
      <div className="mt-3 space-y-3">
        {PRIORITY_RULES.map((r) => (
          <div key={r.key}>
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase",
                  RULE_STYLE[r.key],
                )}
              >
                {r.label}
              </span>
              <span className="text-xs text-muted-foreground">{r.meaning}</span>
            </div>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-foreground/90">
              {r.examples.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Need different rules? Add them under &quot;Your priority rules&quot;
          below; they override these defaults.
        </p>
      </div>
    </details>
  );
}

const LEVELS: RuleLevel[] = ["high", "normal", "low", "none"];

/** Level + topic rule rows, one-tap suggestions, and free-text notes. */
function CustomRulesEditor({
  rules,
  onChange,
  notes,
  onNotesChange,
  disabled,
}: {
  rules: CustomRule[];
  onChange: (rules: CustomRule[]) => void;
  notes: string;
  onNotesChange: (notes: string) => void;
  disabled: boolean;
}) {
  const atLimit = rules.length >= MAX_CUSTOM_RULES;
  const has = (r: CustomRule) =>
    rules.some(
      (x) => x.text.trim().toLowerCase() === r.text.trim().toLowerCase(),
    );
  const suggestions = SUGGESTED_RULES.filter((r) => !has(r));

  const update = (i: number, patch: Partial<CustomRule>) =>
    onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div>
        <p className="text-sm font-medium">Your priority rules (optional)</p>
        <p className="text-xs text-muted-foreground">
          Pick a level and describe the topic in plain words. The AI matches
          the meaning, not exact words, and these override the defaults.
        </p>
      </div>

      {rules.length > 0 ? (
        <div className="space-y-1.5">
          {rules.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <select
                aria-label="Level"
                className={cn(SELECT_CLASS, "w-32 shrink-0", RULE_STYLE[r.level])}
                value={r.level}
                onChange={(e) => update(i, { level: e.target.value as RuleLevel })}
                disabled={disabled}
              >
                {LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {levelLabel(l)}
                  </option>
                ))}
              </select>
              <Input
                aria-label="Topic"
                placeholder="e.g. ICAI exam form or registration"
                value={r.text}
                maxLength={MAX_RULE_LENGTH}
                onChange={(e) => update(i, { text: e.target.value })}
                disabled={disabled}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove rule"
                onClick={() => onChange(rules.filter((_, j) => j !== i))}
                disabled={disabled}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...rules, { level: "high", text: "" }])}
        disabled={disabled || atLimit}
      >
        <Plus className="h-4 w-4" />
        Add rule
      </Button>
      {atLimit ? (
        <p className="text-xs text-muted-foreground">
          Maximum {MAX_CUSTOM_RULES} rules.
        </p>
      ) : null}

      {!disabled && suggestions.length > 0 && !atLimit ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Suggestions (tap to add):</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((sug) => (
              <button
                key={sug.text}
                type="button"
                onClick={() => onChange([...rules, sug])}
                className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <span
                  className={cn(
                    "rounded-full border px-1.5 text-[10px] font-semibold uppercase",
                    RULE_STYLE[sug.level],
                  )}
                >
                  {levelLabel(sug.level)}
                </span>
                {sug.text}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <details className="pt-1">
        <summary className="cursor-pointer text-xs text-muted-foreground">
          Other notes for the AI {notes ? "(1)" : ""}
        </summary>
        <Textarea
          className="mt-2"
          rows={3}
          placeholder="Anything else the AI should know, e.g. Fee due dates are the 5th of every month, so payment questions near the 5th are always High."
          value={notes}
          onChange={(e) => onNotesChange(e.target.value)}
          disabled={disabled}
        />
      </details>
    </div>
  );
}
