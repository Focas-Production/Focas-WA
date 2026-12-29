/** From a sheet's web address, or the bare id. */
export function spreadsheetId(input: string): string | null {
  const text = input.trim()
  const fromUrl = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(text)?.[1]
  return fromUrl ?? (/^[\w-]{20,}$/.test(text) ? text : null)
}
