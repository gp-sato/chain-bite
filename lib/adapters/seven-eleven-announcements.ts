import {
  extractMetaTagContent,
  extractOpenGraphImage,
  resolveUrl,
} from '../content'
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
import { inferItemTypes } from '../item-types'
import { RobotsTxtCache } from '../robots'
import type { RawItem } from './types'
import {
  classifySevenElevenAnnouncement,
  extractFoodDescription,
  hasDealReference,
  hasFoodReference,
  isGoodsOnlyCampaign,
  shouldInspectCampaignHeadline,
  shouldKeepNewsReleaseHeadline,
  toFoodOnlyTitle,
} from './seven-eleven-policy'

const SEVEN_ELEVEN_ORIGIN = 'https://www.sej.co.jp'
export const SEVEN_ELEVEN_CAMPAIGNS_URL = `${SEVEN_ELEVEN_ORIGIN}/cmp.html`
const NEWS_RELEASE_AGE_DAYS = 60
const MAX_RELEASE_DETAILS = 12
const MAX_CAMPAIGN_DETAILS = 12
const DETAIL_PAGE_CONCURRENCY = 4
const DETAIL_TIMEOUT_MS = 6_000

interface AnnouncementCandidate {
  sourceType: 'news-release' | 'campaign-page'
  title: string
  url: string
  publishedAt: Date | null
  categoryText: string
  sourcePage: string
}

export interface SevenElevenAnnouncementsResult {
  items: RawItem[]
  coveredProductTitles: string[]
}

function toAsciiDigits(value: string): string {
  return value.replace(/[０-９]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xfee0)
  )
}

function parseArchiveDate(text: string): Date | null {
  const match = toAsciiDigits(text).match(
    /(\d{4})\s*[/.年]\s*(\d{1,2})\s*[/.月]\s*(\d{1,2})日?/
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

function parseJapaneseDateToken(
  yearValue: string | undefined,
  monthValue: string | undefined,
  dayValue: string | undefined,
  fallbackYear: number
): Date | null {
  if (!monthValue || !dayValue) return null

  const year = yearValue ? Number(yearValue) : fallbackYear
  const month = Number(monthValue)
  const day = Number(dayValue)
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

function parseCampaignDates(
  value: string,
  publishedAt: Date | null
): { startsAt: Date | null; endsAt: Date | null } {
  const text = toAsciiDigits(value)
  const fallbackYear = publishedAt?.getUTCFullYear() ?? new Date().getUTCFullYear()
  const range = text.match(
    /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日[^\d\n]{0,18}(?:～|〜|~|から)\s*(?:(\d{4})\s*年\s*)?(?:(\d{1,2})\s*月\s*)?(\d{1,2})\s*日/
  )

  if (range) {
    const startsAt = parseJapaneseDateToken(
      range[1],
      range[2],
      range[3],
      fallbackYear
    )
    const startMonth = Number(range[2])
    const endMonth = range[5] ? Number(range[5]) : startMonth
    let endYear = range[4] ? Number(range[4]) : fallbackYear
    if (!range[4] && endMonth < startMonth) endYear += 1
    const endsAt = parseJapaneseDateToken(
      String(endYear),
      String(endMonth),
      range[6],
      fallbackYear
    )

    return { startsAt, endsAt }
  }

  const start = text.match(
    /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日[^\n]{0,12}(?:から|より|開始|開催|実施|発売|スタート)/
  )
  return {
    startsAt: start
      ? parseJapaneseDateToken(start[1], start[2], start[3], fallbackYear)
      : null,
    endsAt: null,
  }
}

function isSameSejPage(href: string, baseUrl: string): boolean {
  try {
    const url = new URL(href, baseUrl)
    return url.protocol === 'https:' && url.hostname === 'www.sej.co.jp'
  } catch {
    return false
  }
}

function findArchiveMetadata(link: HtmlElement): {
  text: string
  publishedAt: Date | null
} {
  let current = link.parent

  while (current && current.tagName !== '#root') {
    const text = getTextContent(current)
    const publishedAt = parseArchiveDate(text)
    if (publishedAt) return { text, publishedAt }
    current = current.parent
  }

  return { text: getTextContent(link), publishedAt: null }
}

function isWithinNewsWindow(publishedAt: Date | null, now: Date): boolean {
  if (!publishedAt) return false
  const ageMs = now.getTime() - publishedAt.getTime()
  return ageMs >= -24 * 60 * 60 * 1000 && ageMs <= NEWS_RELEASE_AGE_DAYS * 86_400_000
}

function readAnchorTitle(anchor: HtmlElement): string {
  const title = normalizeHtmlText(getTextContent(anchor))
  if (title) return title

  const image = findElements(anchor, (element) => element.tagName === 'img')[0]
  return normalizeHtmlText(
    (image ? getAttribute(image, 'alt') : null) ??
      getAttribute(anchor, 'aria-label') ??
      ''
  )
}

/** 年次ニュース一覧から食品系フェア・コラボの候補を取り出します。 */
export function parseSevenElevenNewsReleaseIndex(
  html: string,
  sourcePage: string,
  now = new Date()
): AnnouncementCandidate[] {
  const root = parseHtml(html)
  const seen = new Set<string>()
  const candidates: AnnouncementCandidate[] = []

  for (const anchor of findElements(root, (element) => element.tagName === 'a')) {
    const href = getAttribute(anchor, 'href')
    if (!href || !isSameSejPage(href, sourcePage)) continue

    const url = resolveUrl(href, sourcePage)
    const pathname = new URL(url).pathname
    if (!/^\/company\/news_release\/news\/\d{4}\/\d{8,12}(?:\.html)?\/?$/i.test(pathname)) {
      continue
    }

    const title = readAnchorTitle(anchor)
    if (!title || seen.has(url)) continue
    seen.add(url)

    const metadata = findArchiveMetadata(anchor)
    const categoryText = metadata.text
      .replace(title, '')
      .replace(/\d{4}\s*[/.年]\s*\d{1,2}\s*[/.月]\s*\d{1,2}日?/g, '')
    if (
      !isWithinNewsWindow(metadata.publishedAt, now) ||
      !shouldKeepNewsReleaseHeadline(title, categoryText)
    ) {
      continue
    }

    candidates.push({
      sourceType: 'news-release',
      title,
      url,
      publishedAt: metadata.publishedAt,
      categoryText: normalizeHtmlText(categoryText),
      sourcePage,
    })
  }

  return candidates.sort(
    (left, right) =>
      (right.publishedAt?.getTime() ?? 0) - (left.publishedAt?.getTime() ?? 0)
  )
}

/** 公式キャンペーン一覧から食品系企画の詳細ページ候補を取り出します。 */
export function parseSevenElevenCampaignIndex(
  html: string,
  sourcePage = SEVEN_ELEVEN_CAMPAIGNS_URL
): AnnouncementCandidate[] {
  const root = parseHtml(html)
  const candidates = new Map<string, AnnouncementCandidate>()

  for (const anchor of findElements(root, (element) => element.tagName === 'a')) {
    const href = getAttribute(anchor, 'href')
    if (!href || !isSameSejPage(href, sourcePage)) continue

    const url = resolveUrl(href, sourcePage)
    if (!new URL(url).pathname.toLowerCase().startsWith('/cmp/')) continue

    const title = readAnchorTitle(anchor)
    if (!title || !shouldInspectCampaignHeadline(title)) continue

    candidates.set(url, {
      sourceType: 'campaign-page',
      title,
      url,
      publishedAt: null,
      categoryText: '',
      sourcePage,
    })
  }

  return [...candidates.values()]
}

function findDetailHeadline(html: string): string | null {
  const fromMeta = extractMetaTagContent(html, 'og:title')
    ?.replace(/\s*[|｜]\s*セブン‐?イレブン.*$/i, '')
    .trim()
  if (fromMeta) return normalizeHtmlText(fromMeta)

  const root = parseHtml(html)
  const heading = findElements(
    root,
    (element) => /^h[1-3]$/.test(element.tagName)
  ).find((element) => {
    const text = normalizeHtmlText(getTextContent(element))
    return text && !/ニュースリリース|セール・キャンペーン|企業情報/.test(text)
  })

  return heading ? normalizeHtmlText(getTextContent(heading)) : null
}

function readDetailText(root: HtmlElement): string {
  const semanticContent = findElements(
    root,
    (element) => element.tagName === 'main' || element.tagName === 'article'
  ).sort(
    (left, right) => getTextContent(right).length - getTextContent(left).length
  )
  if (semanticContent[0]) return getTextContent(semanticContent[0])

  const contentContainers = findElements(root, (element) => {
    if (element.tagName !== 'div' && element.tagName !== 'section') return false
    const identity = `${getAttribute(element, 'id') ?? ''} ${getAttribute(element, 'class') ?? ''}`
    return (
      /main|article|content|detail|campaign|cmp/i.test(identity) &&
      !/footer|header|nav|menu|utility/i.test(identity)
    )
  })
    .map((element) => ({ element, text: getTextContent(element) }))
    .filter(({ text }) => text.length >= 100)
    .sort((left, right) => right.text.length - left.text.length)

  return contentContainers[0]?.text ?? getTextContent(root)
}

function parseLinkedCampaignUrls(html: string, pageUrl: string): string[] {
  const root = parseHtml(html)
  const urls = new Set<string>()

  for (const anchor of findElements(root, (element) => element.tagName === 'a')) {
    const href = getAttribute(anchor, 'href')
    if (!href || !isSameSejPage(href, pageUrl)) continue

    const url = new URL(resolveUrl(href, pageUrl))
    if (url.pathname.toLowerCase().startsWith('/cmp/')) {
      url.hash = ''
      urls.add(url.toString())
    }
  }

  return [...urls]
}

function extractCoveredProductTitles(detailText: string): string[] {
  const productLines = detailText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[■◆●・]\s*\S/.test(line))
    .map((line) =>
      line
        .replace(/^[■◆●・]\s*/, '')
        .replace(/\s*(?:価格|発売日|販売エリア|販売地域)\s*[:：].*$/i, '')
        .trim()
    )
    .filter((line) => line.length >= 4 && hasFoodReference(line))

  return [...new Set(productLines)].slice(0, 80)
}

function isExpired(endsAt: Date | null, now: Date): boolean {
  if (!endsAt) return false
  return endsAt.getTime() + 86_400_000 <= now.getTime()
}

function announcementTypes(
  title: string,
  detailText: string,
  kind: 'FAIR' | 'DEAL'
): string[] {
  const text = `${title}\n${detailText}`
  const types = new Set(inferItemTypes(text))
  types.add('CAMPAIGN')

  if (kind === 'DEAL' && hasDealReference(text)) {
    types.add('DISCOUNT')
  }

  if (/コラボ|コラボレーション|監修|共同開発|プロデュース/.test(text)) {
    types.add('COLLABORATION')
  }
  if (/季節|期間限定|春|夏|秋|冬|クリスマス|バレンタイン|ハロウィン/.test(text)) {
    types.add('LIMITED_TIME')
  }

  return [...types]
}

async function fetchHtml(url: string, signal?: AbortSignal): Promise<string> {
  const allowed = await RobotsTxtCache.isAllowed(url, 'ChainBite/0.1')
  if (!allowed) throw new Error(`Robots.txt disallows fetching ${url}`)

  return fetchWithRetry(url, {
    timeoutMs: DETAIL_TIMEOUT_MS,
    maxRetries: 0,
    signal,
    headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    readResponse: (response) => response.text(),
  })
}

async function fetchIndexHtml(url: string, signal?: AbortSignal): Promise<string> {
  const allowed = await RobotsTxtCache.isAllowed(url, 'ChainBite/0.1')
  if (!allowed) throw new Error(`Robots.txt disallows fetching ${url}`)

  return fetchWithRetry(url, {
    timeoutMs: 8_000,
    maxRetries: 1,
    signal,
    headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    readResponse: (response) => response.text(),
  })
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0

  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), values.length) },
    async () => {
      while (true) {
        const index = nextIndex
        nextIndex += 1
        if (index >= values.length) return
        const value = values[index]
        if (value === undefined) continue
        results[index] = await mapper(value)
      }
    }
  )

  await Promise.all(workers)
  return results
}

async function enrichCandidate(
  candidate: AnnouncementCandidate,
  now: Date,
  signal?: AbortSignal
): Promise<{ item: RawItem | null; coveredProductTitles: string[] }> {
  let html: string | null = null

  try {
    html = await fetchHtml(candidate.url, signal)
  } catch (error) {
    console.warn(`Failed to read Seven-Eleven detail page ${candidate.url}:`, error)
  }

  const root = html ? parseHtml(html) : null
  const detailText = root ? readDetailText(root) : ''
  const kind = classifySevenElevenAnnouncement(candidate.title, detailText)
  if (!kind || (html && isGoodsOnlyCampaign(candidate.title, detailText))) {
    return { item: null, coveredProductTitles: [] }
  }

  // 詳細が取れなかったときは、食品名まで明記された候補だけを保留解除します。
  if (!html && !hasFoodReference(candidate.title)) {
    return { item: null, coveredProductTitles: [] }
  }

  const foodTitle = toFoodOnlyTitle(findDetailHeadline(html ?? '') ?? candidate.title)
  const foodDescription = extractFoodDescription(detailText)
  const dates = parseCampaignDates(detailText || candidate.title, candidate.publishedAt)
  if (isExpired(dates.endsAt, now)) {
    return { item: null, coveredProductTitles: [] }
  }

  const linkedCampaignUrls = html
    ? parseLinkedCampaignUrls(html, candidate.url)
    : []
  const imageFromMeta = html ? extractOpenGraphImage(html, candidate.url) : null
  const imageFromBody = root ? findCardImage(root) : null
  const item: RawItem = {
    title: foodTitle,
    url: candidate.url,
    imageUrl:
      imageFromMeta ??
      (imageFromBody ? resolveUrl(imageFromBody, candidate.url) : null),
    description: foodDescription,
    types: announcementTypes(foodTitle, detailText, kind),
    publishedAt: candidate.publishedAt,
    startsAt: dates.startsAt,
    endsAt: dates.endsAt,
    rawPayload: {
      sourcePage: candidate.sourcePage,
      sourceType: candidate.sourceType,
      sourceTitle: candidate.title,
      sourceCategory: candidate.categoryText || null,
      selection: kind,
      linkedCampaignUrls,
      coveredProductTitles: extractCoveredProductTitles(detailText),
    },
  }

  return {
    item,
    coveredProductTitles: extractCoveredProductTitles(detailText),
  }
}

function currentNewsReleaseIndexUrl(now: Date): string {
  return `${SEVEN_ELEVEN_ORIGIN}/company/news_release/news/${now.getUTCFullYear()}/`
}

/**
 * 公式ニュースとキャンペーン一覧から、食品・飲料の企画を取得します。
 * 企画のない通常商品、グッズのみの告知、東海以外の地域企画は登録しません。
 */
export async function fetchSevenElevenAnnouncements(options: {
  signal?: AbortSignal
  now?: Date
} = {}): Promise<SevenElevenAnnouncementsResult> {
  const now = options.now ?? new Date()
  const newsIndexUrl = currentNewsReleaseIndexUrl(now)
  const [newsResult, campaignResult] = await Promise.allSettled([
    fetchIndexHtml(newsIndexUrl, options.signal),
    fetchIndexHtml(SEVEN_ELEVEN_CAMPAIGNS_URL, options.signal),
  ])

  if (newsResult.status === 'rejected' && campaignResult.status === 'rejected') {
    throw new Error('Could not fetch Seven-Eleven news or campaign indexes')
  }

  const candidates: AnnouncementCandidate[] = []
  if (newsResult.status === 'fulfilled') {
    candidates.push(
      ...parseSevenElevenNewsReleaseIndex(
        newsResult.value,
        newsIndexUrl,
        now
      ).slice(0, MAX_RELEASE_DETAILS)
    )
  } else {
    console.warn('Failed to fetch Seven-Eleven news releases:', newsResult.reason)
  }

  if (campaignResult.status === 'fulfilled') {
    candidates.push(
      ...parseSevenElevenCampaignIndex(
        campaignResult.value,
        SEVEN_ELEVEN_CAMPAIGNS_URL
      ).slice(0, MAX_CAMPAIGN_DETAILS)
    )
  } else {
    console.warn('Failed to fetch Seven-Eleven campaigns:', campaignResult.reason)
  }

  const enriched = await mapWithConcurrency(
    candidates,
    DETAIL_PAGE_CONCURRENCY,
    (candidate) => enrichCandidate(candidate, now, options.signal)
  )
  const items = enriched.flatMap((result) => (result.item ? [result.item] : []))
  const coveredProductTitles = [
    ...new Set(enriched.flatMap((result) => result.coveredProductTitles)),
  ]

  return { items, coveredProductTitles }
}

