"use client";

import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

/** Keeps the sidebar and header usable when a page crashes. */
export default function DashboardError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  const t = useTranslations("Shell");
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <EmptyState
      icon={TriangleAlert}
      title={t("errorTitle")}
      description={
        <>
          {t("errorDesc")}
          {error.digest ? <span className="mt-2 block font-mono text-xs">{error.digest}</span> : null}
        </>
      }
      action={<Button onClick={() => unstable_retry()}>{t("tryAgain")}</Button>}
    />
  );
}
