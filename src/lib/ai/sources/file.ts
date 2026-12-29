import { checkLength, cleanText, SourceError } from './text'

/** Kept under the 10 MB at which Next.js cuts request bodies short. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_PAGES = 1000

export async function pdfToText(bytes: Uint8Array): Promise<string> {
  // Loaded on use: the PDF engine is large and most requests never need it.
  const { extractText, getDocumentProxy } = await import('unpdf')
  let pages: string[]
  try {
    const pdf = await getDocumentProxy(bytes)
    try {
      if (pdf.numPages > MAX_PAGES) {
        throw new SourceError(`The PDF has ${pdf.numPages} pages. The limit is ${MAX_PAGES}.`)
      }
      pages = (await extractText(pdf, { mergePages: false })).text
    } finally {
      await pdf.loadingTask.destroy()
    }
  } catch (err) {
    if (err instanceof SourceError) throw err
    if ((err as Error)?.name === 'PasswordException') {
      throw new SourceError('The PDF is password protected. Remove the password and try again.')
    }
    throw new SourceError("The PDF can't be read. It may be damaged.")
  }
  const text = cleanText(pages.join('\n\n'))
  // A scan has pages but (almost) no characters.
  if (text.replace(/\s/g, '').length < 10) {
    throw new SourceError(
      'No text found in the PDF. It is probably a scan. Use a PDF with selectable text, or paste the text.',
    )
  }
  return text
}

export async function fileToText(name: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength === 0) throw new SourceError('The file is empty.')
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new SourceError(`The file must be ${MAX_FILE_BYTES / 1024 / 1024} MB or smaller.`)
  }
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  if (extension === 'pdf') return checkLength(await pdfToText(bytes))
  if (extension === 'txt' || extension === 'md' || extension === 'csv') {
    let text: string
    try {
      text = cleanText(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch {
      throw new SourceError('The file is not plain text. Save it as UTF-8 and try again.')
    }
    if (!text) throw new SourceError('The file is empty.')
    return checkLength(text)
  }
  throw new SourceError('Upload a PDF, TXT, MD or CSV file.')
}
