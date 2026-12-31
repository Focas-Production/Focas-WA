import Link from "next/link";
import { SearchX } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default async function NotFound() {
  const t = await getTranslations("Shell");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <EmptyState
        icon={SearchX}
        title={t("notFoundTitle")}
        description={t("notFoundDesc")}
        action={
          <Link href="/dashboard" className={buttonVariants()}>
            {t("goHome")}
          </Link>
        }
        className="border-0 bg-transparent"
      />
    </main>
  );
}
