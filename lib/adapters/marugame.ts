import { resolveUrl } from '../content'
import { normalizeHtmlText } from '../html'
import { fetchWithRetry } from '../http'
import { inferItemTypes } from '../item-types'
import { RobotsTxtCache } from '../robots'
import type { BrandAdapter, RawItem } from './types'

export const MARUGAME_HOME_URL = 'https://jp.marugame.com/'
export const MARUGAME_MENU_URL = new URL('menu/', MARUGAME_HOME_URL).toString()

const MENU_SECTION_TITLE = 'おすすめ・限定メニュー'
const NEXT_DATA_SCRIPT_PATTERN =
  /<script\b(?=[^>]*\bid=["']__NEXT_DATA__["'])[^>]*>([\s\S]*?)<\/script\s*>/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function readDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function isMenuDestination(href: string): boolean {
  try {
    const url = new URL(href, MARUGAME_MENU_URL)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'jp.marugame.com' &&
      !/\.(?:jpe?g|png|gif|webp|svg|pdf)$/i.test(url.pathname)
    )
  } catch {
    return false
  }
}

function parseJapaneseDates(text: string): Date[] {
  const normalized = text.replace(/[０-９]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xfee0)
  )
  const dates: Date[] = []
  const datePattern = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g

  for (const match of normalized.matchAll(datePattern)) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const date = new Date(Date.UTC(year, month - 1, day))
    if (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      dates.push(date)
    }
  }

  return dates
}

function readPickupMenuEntries(html: string): Record<string, unknown>[] {
  const match = NEXT_DATA_SCRIPT_PATTERN.exec(html)
  if (!match?.[1]) {
    throw new Error(`Could not find __NEXT_DATA__ in ${MARUGAME_MENU_URL}`)
  }

  let nextData: unknown
  try {
    nextData = JSON.parse(match[1])
  } catch {
    throw new Error(`Could not parse __NEXT_DATA__ in ${MARUGAME_MENU_URL}`)
  }

  if (!isRecord(nextData) || !isRecord(nextData.props)) {
    throw new Error(`Unexpected __NEXT_DATA__ structure in ${MARUGAME_MENU_URL}`)
  }

  const pageProps = nextData.props.pageProps
  if (!isRecord(pageProps) || !Array.isArray(pageProps.pickupMenu)) {
    throw new Error(`Could not find pickupMenu data in ${MARUGAME_MENU_URL}`)
  }

  return pageProps.pickupMenu.filter(isRecord)
}

/** メニューページのNext.jsデータから「おすすめ・限定メニュー」を抽出します。 */
export function parseMarugameMenuPage(html: string): RawItem[] {
  const entries = readPickupMenuEntries(html)
  const items: RawItem[] = []
  const seen = new Set<string>()

  for (const entry of entries) {
    const title = normalizeHtmlText(readString(entry.title) ?? '')
    const href = readString(entry.href)
    if (!title || !href || !isMenuDestination(href)) continue

    const url = resolveUrl(href, MARUGAME_MENU_URL)
    if (seen.has(url)) continue
    seen.add(url)

    const thumbnail = isRecord(entry.thumbnail) ? entry.thumbnail : null
    const imageUrl = thumbnail ? readString(thumbnail.url) : null
    const description = normalizeHtmlText(readString(entry.image_alt) ?? '') || null
    const dateText = `${title} ${description ?? ''}`
    const dates = parseJapaneseDates(dateText)

    items.push({
      title,
      url,
      imageUrl,
      description,
      publishedAt: readDate(entry.publishedAt),
      startsAt: dates[0] ?? null,
      endsAt: dates[1] ?? null,
      types: inferItemTypes(dateText),
      rawPayload: {
        ...entry,
        sourcePage: MARUGAME_MENU_URL,
        sourceSection: MENU_SECTION_TITLE,
      },
    })
  }

  return items
}

export const marugameAdapter: BrandAdapter = {
  brandSlug: 'marugame-seimen',

  async fetchItems(options = {}) {
    const allowed = await RobotsTxtCache.isAllowed(
      MARUGAME_MENU_URL,
      'ChainBite/0.1'
    )
    if (!allowed) {
      throw new Error(`Robots.txt disallows fetching ${MARUGAME_MENU_URL}`)
    }

    const html = await fetchWithRetry(MARUGAME_MENU_URL, {
      timeoutMs: 8_000,
      maxRetries: 1,
      signal: options.signal,
      headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      readResponse: (response) => response.text(),
    })

    return parseMarugameMenuPage(html)
  },
}
