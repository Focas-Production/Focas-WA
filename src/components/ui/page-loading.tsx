"use client";

import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";

/** A page or section that is still loading. */
export function PageLoading({ className }: { className?: string }) {
  const t = useTranslations("Shell");
  return (
    <div
      role="status"
      aria-label={t("loading")}
      className={cn("flex h-64 items-center justify-center", className)}
    >
      <Loader2 className="size-5 animate-spin text-muted-foreground" />
    </div>
  );
}
