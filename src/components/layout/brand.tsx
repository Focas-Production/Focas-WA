import Image from "next/image";

import mark from "@/app/icon.svg";
import logoDark from "@/assets/brand/focas-logo-dark.png";
import logoLight from "@/assets/brand/focas-logo-light.png";
import { cn } from "@/lib/utils";

/**
 * Square FOCAS arrow, the same file as the browser-tab icon. Decorative:
 * always place it next to the app name.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <Image
      src={mark}
      alt=""
      loading="eager"
      className={cn("size-8 shrink-0 rounded-lg ring-1 ring-border", className)}
    />
  );
}

/** Full FOCAS logo. The navy wordmark is unreadable on dark, so each mode has its own file. */
export function BrandLogo({ className }: { className?: string }) {
  const size = cn("h-12 w-auto", className);
  return (
    <>
      <Image src={logoLight} alt="FOCAS" loading="eager" className={cn(size, "dark:hidden")} />
      <Image src={logoDark} alt="FOCAS" loading="eager" className={cn(size, "hidden dark:block")} />
    </>
  );
}
