import { resolveUrl } from '../content'
import {
  findCardImage,
  findElements,
  getAttribute,
  getTextContent,
  normalizeHtmlText,
  parseHtml,
  type HtmlElement,
} from '../html'
import { fetchWithRetry } from '../http'
import { RobotsTxtCache } from '../robots'
import {
  areSameSevenElevenCampaigns,
  getSevenElevenProductReasons,
  isProductListedInAnnouncement,
} from './seven-eleven-policy'
import { fetchSevenElevenAnnouncements } from './seven-eleven-announcements'
import type { BrandAdapter, RawItem } from './types'

export const SEVEN_ELEVEN_THIS_WEEK_URL =
  'https://www.sej.co.jp/products/a/thisweek/area/tokai/1/l100/'
export const SEVEN_ELEVEN_NEXT_WEEK_URL =
  'https://www.sej.co.jp/products/a/nextweek/area/tokai/1/l100/'

type NewProductList = 'thisweek' | 'nextweek'

interface ProductRecord extends RawItem {
  productId: string
  regions: Set<string>
  sourceLists: Set<NewProductList>
  regionalPages: Set<string>
  price: string | null
  selectionReasons: string[]
}

function toAsciiDigits(value: string): string {
  return value.replace(/[０-９]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xfee0)
  )
}

function parseReleaseDate(text: string): Date | null {
  const match = toAsciiDigits(text).match(
    /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/
  )
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return date
}

function parseProductId(href: string, baseUrl: string): string | null {
  try {
    const pathname = new URL(href, baseUrl).pathname
    return pathname.match(/\/products\/a\/item\/([^/]+)/i)?.[1] ?? null
  } catch {
    return null
  }
}

function parseRegionalPage(href: string, baseUrl: string): string | null {
  try {
    const url = new URL(href, baseUrl)
    const match = url.pathname.match(/\/products\/a\/item\/[^/]+\/([^/]+)\/?$/i)
    return match?.[1] ?? null
  } catch {
    return null
  }
}

function findNextTokaiListPage(html: string, sourcePage: string): string | null {
  const currentUrl = new URL(sourcePage)
  const currentPageMatch = currentUrl.pathname.match(
    /^(.*\/area\/tokai\/)(\d+)\/l100\/?$/i
  )
  if (!currentPageMatch) return null

  const currentPage = Number(currentPageMatch[2])
  const listPath = currentPageMatch[1]
  const nextPages = findElements(
    parseHtml(html),
    (element) => element.tagName === 'a'
  )
    .map((element) => getAttribute(element, 'href'))
    .flatMap((href) => {
      if (!href) return []

      try {
        const url = new URL(href, sourcePage)
        if (
          url.origin !== currentUrl.origin ||
          !url.pathname.startsWith(listPath)
        ) {
          return []
        }

        const pageMatch = url.pathname
          .slice(listPath.length)
          .match(/^(\d+)\/l100\/?$/i)
        const page = pageMatch ? Number(pageMatch[1]) : null
        return page && page > currentPage ? [{ page, url: url.toString() }] : []
      } catch {
        return []
      }
    })
    .sort((left, right) => left.page - right.page)

  return nextPages[0]?.url ?? null
}

function findProductCard(link: HtmlElement, root: HtmlElement): HtmlElement {
  let best = link
  let current = link.parent

  while (current && current !== root) {
    const productLinks = findElements(
      current,
      (element) =>
        element.tagName === 'a' &&
        Boolean(getAttribute(element, 'href')) &&
        Boolean(
          parseProductId(
            getAttribute(element, 'href') ?? '',
            SEVEN_ELEVEN_THIS_WEEK_URL
          )
        )
    )
    const productIds = new Set<string>()

    for (const productLink of productLinks) {
      const productId = parseProductId(
        getAttribute(productLink, 'href') ?? '',
        SEVEN_ELEVEN_THIS_WEEK_URL
      )
      if (productId) productIds.add(productId)
    }

    if (productIds.size > 1) break
    if (productIds.size === 1) best = current
    current = current.parent
  }

  return best
}

function readProductTitle(link: HtmlElement, card: HtmlElement): string {
  const linkedText = normalizeHtmlText(getTextContent(link))
  if (linkedText) return linkedText

  const cardImage = findElements(card, (element) => element.tagName === 'img')[0]
  return normalizeHtmlText(
    (cardImage ? getAttribute(cardImage, 'alt') : null) ??
      getAttribute(link, 'aria-label') ??
      ''
  )
}

function readSalesRegion(text: string): string | null {
  return text.match(/販売地域\s*[:：]\s*([^\n]+)/)?.[1]?.trim() ?? null
}

function readPrice(text: string): string | null {
  const normalized = toAsciiDigits(text)
  return normalized.match(/[0-9][0-9,，]*\s*円(?:\s*（?税込[^\n）)]*\）?)?/)?.[0]?.trim() ?? null
}

function productTypes(selectionReasons: string[]): string[] {
  const types = new Set(['NEW_ITEM'])
  if (selectionReasons.includes('COLLABORATION')) types.add('COLLABORATION')
  if (selectionReasons.includes('SEASONAL')) types.add('LIMITED_TIME')
  return [...types]
}

/** セブン-イレブンの週次一覧から掲載基準に合う新商品だけを抽出します。 */
export function parseSevenElevenProductList(
  html: string,
  sourcePage: string,
  listType: NewProductList
): RawItem[] {
  const root = parseHtml(html)
  const links = findElements(root, (element) => {
    if (element.tagName !== 'a') return false
    const href = getAttribute(element, 'href')
    return Boolean(href && parseProductId(href, sourcePage))
  })
  const records = new Map<string, ProductRecord>()

  for (const link of links) {
    const href = getAttribute(link, 'href')
    if (!href) continue

    const productId = parseProductId(href, sourcePage)
    if (!productId) continue

    const url = resolveUrl(href, sourcePage)
    const card = findProductCard(link, root)
    const title = readProductTitle(link, card)
    if (!title) continue

    const text = getTextContent(card)
    const region = readSalesRegion(text)
    const releasedAt = parseReleaseDate(text)
    const price = readPrice(text)
    const regionalPage = parseRegionalPage(url, sourcePage)
    const image = findCardImage(card)
    const selectionReasons = getSevenElevenProductReasons({
      title,
      price,
      salesRegion: region,
    })
    if (selectionReasons.length === 0) continue

    const key = productId
    const existing = records.get(key)

    if (existing) {
      if (region) existing.regions.add(region)
      if (regionalPage) existing.regionalPages.add(regionalPage)
      existing.sourceLists.add(listType)
      if (!existing.startsAt && releasedAt) existing.startsAt = releasedAt
      if (!existing.imageUrl && image) {
        existing.imageUrl = resolveUrl(image, sourcePage)
      }
      if (!existing.price && price) existing.price = price
      existing.selectionReasons = [
        ...new Set([...existing.selectionReasons, ...selectionReasons]),
      ]
      existing.types = productTypes(existing.selectionReasons)
      continue
    }

    records.set(key, {
      productId,
      title,
      url,
      imageUrl: image ? resolveUrl(image, sourcePage) : null,
      startsAt: releasedAt,
      regions: new Set(region ? [region] : []),
      regionalPages: new Set(regionalPage ? [regionalPage] : []),
      sourceLists: new Set([listType]),
      price,
      selectionReasons,
      types: productTypes(selectionReasons),
      rawPayload: {},
    })
  }

  return [...records.values()].map((record) => ({
    title: record.title,
    url: record.url,
    imageUrl: record.imageUrl,
    description: null,
    price: record.price,
    publishedAt: null,
    startsAt: record.startsAt,
    types: record.types,
    rawPayload: {
      sourcePages: [...record.sourceLists].map((list) =>
        list === 'thisweek'
          ? SEVEN_ELEVEN_THIS_WEEK_URL
          : SEVEN_ELEVEN_NEXT_WEEK_URL
      ),
      productId: record.productId,
      releaseDate: record.startsAt?.toISOString() ?? null,
      price: record.price,
      regions: [...record.regions],
      regionalPages: [...record.regionalPages],
      selectionReasons: record.selectionReasons,
    },
  }))
}

async function fetchProductList(
  url: string,
  listType: NewProductList,
  signal?: AbortSignal
): Promise<RawItem[]> {
  const items: RawItem[] = []
  const visitedPages = new Set<string>()
  let pageUrl: string | null = url

  while (pageUrl && !visitedPages.has(pageUrl)) {
    visitedPages.add(pageUrl)

    const allowed = await RobotsTxtCache.isAllowed(pageUrl, 'ChainBite/0.1')
    if (!allowed) {
      throw new Error(`Robots.txt disallows fetching ${pageUrl}`)
    }

    const html = await fetchWithRetry(pageUrl, {
      timeoutMs: 8_000,
      maxRetries: 1,
      signal,
      headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      readResponse: (response) => response.text(),
    })

    items.push(...parseSevenElevenProductList(html, pageUrl, listType))
    pageUrl = findNextTokaiListPage(html, pageUrl)
  }

  return items
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

function mergeProductItems(items: RawItem[]): RawItem[] {
  const products = new Map<string, RawItem>()

  for (const item of items) {
    const productId = item.rawPayload?.productId
    const key = typeof productId === 'string' ? `id:${productId}` : `url:${item.url}`
    const existing = products.get(key)
    if (!existing) {
      products.set(key, item)
      continue
    }

    const existingPayload = existing.rawPayload ?? {}
    const itemPayload = item.rawPayload ?? {}
    products.set(key, {
      ...existing,
      imageUrl: existing.imageUrl ?? item.imageUrl ?? null,
      description: existing.description ?? item.description ?? null,
      price: existing.price ?? item.price ?? null,
      startsAt: existing.startsAt ?? item.startsAt ?? null,
      types: [...new Set([...(existing.types ?? []), ...(item.types ?? [])])],
      rawPayload: {
        ...existingPayload,
        ...itemPayload,
        sourcePages: [
          ...new Set([
            ...readStringArray(existingPayload.sourcePages),
            ...readStringArray(itemPayload.sourcePages),
          ]),
        ],
        regions: [
          ...new Set([
            ...readStringArray(existingPayload.regions),
            ...readStringArray(itemPayload.regions),
          ]),
        ],
        regionalPages: [
          ...new Set([
            ...readStringArray(existingPayload.regionalPages),
            ...readStringArray(itemPayload.regionalPages),
          ]),
        ],
        selectionReasons: [
          ...new Set([
            ...readStringArray(existingPayload.selectionReasons),
            ...readStringArray(itemPayload.selectionReasons),
          ]),
        ],
        price: existing.price ?? item.price ?? null,
      },
    })
  }

  return [...products.values()]
}

function canonicalizeUrl(value: string): string {
  try {
    const url = new URL(value)
    url.hash = ''
    url.search = ''
    url.pathname = url.pathname.replace(/\/+$/, '')
    return url.toString()
  } catch {
    return value.trim()
  }
}

function linkedCampaignUrls(item: RawItem): string[] {
  return readStringArray(item.rawPayload?.linkedCampaignUrls).map(canonicalizeUrl)
}

function mergeAnnouncementItems(newsItem: RawItem, campaignItem: RawItem): RawItem {
  return {
    ...campaignItem,
    title: newsItem.title,
    imageUrl: newsItem.imageUrl ?? campaignItem.imageUrl ?? null,
    description: newsItem.description ?? campaignItem.description ?? null,
    types: [
      ...new Set([...(newsItem.types ?? []), ...(campaignItem.types ?? [])]),
    ],
    startsAt: campaignItem.startsAt ?? newsItem.startsAt ?? null,
    endsAt: campaignItem.endsAt ?? newsItem.endsAt ?? null,
    publishedAt: newsItem.publishedAt ?? campaignItem.publishedAt ?? null,
    rawPayload: {
      ...(newsItem.rawPayload ?? {}),
      ...campaignItem.rawPayload,
      sourceTypes: ['news-release', 'campaign-page'],
      sourceArticleUrl: newsItem.url,
      linkedCampaignUrls: linkedCampaignUrls(newsItem),
      coveredProductTitles: [
        ...new Set([
          ...readStringArray(newsItem.rawPayload?.coveredProductTitles),
          ...readStringArray(campaignItem.rawPayload?.coveredProductTitles),
        ]),
      ],
    },
  }
}

function deduplicateAnnouncements(items: RawItem[]): RawItem[] {
  const unique: RawItem[] = []

  for (const item of items) {
    const payload = item.rawPayload ?? {}
    const sourceType = payload.sourceType
    const links = linkedCampaignUrls(item)
    const duplicateIndex = unique.findIndex((existing) => {
      if (canonicalizeUrl(existing.url) === canonicalizeUrl(item.url)) return true

      const existingType = existing.rawPayload?.sourceType
      const isCrossSource =
        (existingType === 'news-release' && sourceType === 'campaign-page') ||
        (existingType === 'campaign-page' && sourceType === 'news-release')
      if (!isCrossSource) return false

      const linked =
        linkedCampaignUrls(existing).includes(canonicalizeUrl(item.url)) ||
        links.includes(canonicalizeUrl(existing.url))
      return linked || areSameSevenElevenCampaigns(existing.title, item.title)
    })

    if (duplicateIndex < 0) {
      unique.push(item)
      continue
    }

    const existing = unique[duplicateIndex]
    if (!existing) continue
    const existingIsNewsRelease = existing.rawPayload?.sourceType === 'news-release'
    unique[duplicateIndex] = existingIsNewsRelease
      ? mergeAnnouncementItems(existing, item)
      : mergeAnnouncementItems(item, existing)
  }

  return unique
}

function suppressProductsCoveredByFair(
  products: RawItem[],
  announcements: RawItem[],
  coveredProductTitles: string[]
): RawItem[] {
  const mentionedTitles = [
    ...coveredProductTitles,
    ...announcements.flatMap((item) =>
      readStringArray(item.rawPayload?.coveredProductTitles)
    ),
  ]

  return products.filter(
    (product) =>
      !mentionedTitles.some((title) =>
        isProductListedInAnnouncement(product.title, title)
      )
  )
}

export const sevenElevenAdapter: BrandAdapter = {
  brandSlug: 'seven-eleven',

  async fetchItems(options = {}) {
    const [thisWeekResult, nextWeekResult, announcementsResult] =
      await Promise.allSettled([
        fetchProductList(
          SEVEN_ELEVEN_THIS_WEEK_URL,
          'thisweek',
          options.signal
        ),
        fetchProductList(
          SEVEN_ELEVEN_NEXT_WEEK_URL,
          'nextweek',
          options.signal
        ),
        fetchSevenElevenAnnouncements({ signal: options.signal }),
      ])

    const productLists: RawItem[] = []
    if (thisWeekResult.status === 'fulfilled') {
      productLists.push(...thisWeekResult.value)
    } else {
      console.warn('Failed to fetch Seven-Eleven this-week products:', thisWeekResult.reason)
    }

    if (nextWeekResult.status === 'fulfilled') {
      productLists.push(...nextWeekResult.value)
    } else {
      console.warn('Failed to fetch Seven-Eleven next-week products:', nextWeekResult.reason)
    }

    const products = mergeProductItems(productLists)
    const announcements =
      announcementsResult.status === 'fulfilled'
        ? deduplicateAnnouncements(announcementsResult.value.items)
        : []

    if (announcementsResult.status === 'rejected') {
      console.warn('Failed to fetch Seven-Eleven announcements:', announcementsResult.reason)
    }

    if (
      thisWeekResult.status === 'rejected' &&
      nextWeekResult.status === 'rejected' &&
      announcementsResult.status === 'rejected'
    ) {
      throw new Error('All Seven-Eleven information sources failed to load')
    }

    const coveredProductTitles =
      announcementsResult.status === 'fulfilled'
        ? announcementsResult.value.coveredProductTitles
        : []
    const curatedProducts = suppressProductsCoveredByFair(
      products,
      announcements,
      coveredProductTitles
    )

    return [...announcements, ...curatedProducts]
  },
}
