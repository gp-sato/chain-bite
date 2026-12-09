import { resolveUrl } from '../content'
import {
  findCardContainer,
  findCardImage,
  findCardLink,
  findSectionAfterHeading,
  getAttribute,
  getTextContent,
  normalizeHtmlText,
  parseHtml,
  type HtmlElement,
} from '../html'
import { fetchWithRetry } from '../http'
import { inferItemTypes } from '../item-types'
import { RobotsTxtCache } from '../robots'
import type { BrandAdapter, RawItem } from './types'

export const MCDONALDS_CAMPAIGN_URL = 'https://www.mcdonalds.co.jp/campaign/'

function isCampaignDestination(href: string): boolean {
  try {
    const url = new URL(href, MCDONALDS_CAMPAIGN_URL)
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'www.mcdonalds.co.jp' ||
        url.hostname === 'mcdonalds.co.jp') &&
      !url.pathname.includes('/media_library/') &&
      !/\.(?:jpe?g|png|gif|webp|svg|pdf)$/i.test(url.pathname)
    )
  } catch {
    return false
  }
}

function makeCampaignUrl(title: HtmlElement, itemTitle: string): string {
  const sectionId = getAttribute(title, 'id')
  const fragment = sectionId ? encodeURIComponent(sectionId) : encodeURIComponent(itemTitle)
  return `${MCDONALDS_CAMPAIGN_URL}#${fragment}`
}

/** キャンペーン一覧の「キャンペーン」欄だけを RawItem に変換します。 */
export function parseMcDonaldsCampaignPage(html: string): RawItem[] {
  const root = parseHtml(html)
  const section = findSectionAfterHeading(root, 'キャンペーン')
  const headings = section.filter((element) => /^h[3-6]$/.test(element.tagName))
  const items: RawItem[] = []
  const seen = new Set<string>()

  for (const heading of headings) {
    const card = findCardContainer(heading, section)
    const title = normalizeHtmlText(getTextContent(heading)) ||
      normalizeHtmlText(getAttribute(heading, 'aria-label') ?? '')
    if (!title) continue

    const linkedUrl = findCardLink(heading, card, isCampaignDestination)
    const url = linkedUrl
      ? resolveUrl(linkedUrl, MCDONALDS_CAMPAIGN_URL)
      : makeCampaignUrl(heading, title)
    if (seen.has(url)) continue
    seen.add(url)

    const image = findCardImage(card)
    items.push({
      title,
      url,
      imageUrl: image ? resolveUrl(image, MCDONALDS_CAMPAIGN_URL) : null,
      types: inferItemTypes(title, ['キャンペーン']),
      rawPayload: {
        sourcePage: MCDONALDS_CAMPAIGN_URL,
        sourceSection: 'キャンペーン',
        hasDetailLink: Boolean(linkedUrl),
      },
    })
  }

  return items
}

export const mcdonaldsAdapter: BrandAdapter = {
  brandSlug: 'mcdonalds',

  async fetchItems(options = {}) {
    const allowed = await RobotsTxtCache.isAllowed(
      MCDONALDS_CAMPAIGN_URL,
      'ChainBite/0.1'
    )
    if (!allowed) {
      throw new Error(`Robots.txt disallows fetching ${MCDONALDS_CAMPAIGN_URL}`)
    }

    const html = await fetchWithRetry(MCDONALDS_CAMPAIGN_URL, {
      timeoutMs: 8_000,
      maxRetries: 1,
      signal: options.signal,
      headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      readResponse: (response) => response.text(),
    })

    return parseMcDonaldsCampaignPage(html)
  },
}
