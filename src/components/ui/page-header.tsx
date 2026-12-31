import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * Title row at the top of a page: every page uses this one, so titles,
 * descriptions and actions sit in the same place everywhere.
 */
export function PageHeader({
  title,
  description,
  back,
  badge,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** A back button or link, before the title. */
  back?: ReactNode;
  /** Status chip after the title. */
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      data-slot="page-header"
      className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", className)}
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-3">
        {back}
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-xl leading-8 font-semibold tracking-tight break-words text-foreground sm:text-2xl">
              {title}
            </h1>
            {badge}
          </div>
          {description ? (
            <div className="mt-1 max-w-[72ch] text-sm text-pretty text-muted-foreground">
              {description}
            </div>
          ) : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
