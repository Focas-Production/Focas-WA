/** The viewer's IANA zone — the default for new time settings, since
 *  whoever sets them up is usually in the business's zone. */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

/** All IANA zones the browser knows, keeping a saved value that isn't in
 *  the list so editing never drops it. */
export function timeZoneOptions(current: string): string[] {
  let zones: string[] = []
  try {
    zones = Intl.supportedValuesOf("timeZone")
  } catch {
    zones = []
  }
  const browser = browserTimeZone()
  for (const z of [current, browser, "UTC"]) {
    if (z && !zones.includes(z)) zones = [z, ...zones]
  }
  return zones
}
