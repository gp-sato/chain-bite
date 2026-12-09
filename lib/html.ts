export interface HtmlTextNode {
  type: 'text'
  value: string
  parent: HtmlElement | null
}

export interface HtmlElement {
  type: 'element'
  tagName: string
  attributes: Record<string, string>
  children: HtmlNode[]
  parent: HtmlElement | null
}

export type HtmlNode = HtmlElement | HtmlTextNode

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const BLOCK_ELEMENTS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'div',
  'dl',
  'dt',
  'dd',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'section',
  'table',
  'tbody',
  'td',
  'th',
  'tr',
  'ul',
])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  copy: '©',
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
  reg: '®',
  yen: '¥',
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#(?:x[\da-f]+|\d+)|[a-z]+);?/gi,
    (entity, key: string) => {
      if (key.startsWith('#')) {
        const codePoint = key[1]?.toLowerCase() === 'x'
          ? Number.parseInt(key.slice(2), 16)
          : Number.parseInt(key.slice(1), 10)

        if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
          return entity
        }

        try {
          return String.fromCodePoint(codePoint)
        } catch {
          return entity
        }
      }

      return NAMED_ENTITIES[key.toLowerCase()] ?? entity
    }
  )
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  const attributePattern =
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

  for (const match of source.matchAll(attributePattern)) {
    const name = match[1]?.toLowerCase()
    if (!name) continue

    const value = match[2] ?? match[3] ?? match[4] ?? ''
    attributes[name] = decodeHtmlEntities(value)
  }

  return attributes
}

/**
 * アダプターで必要な見出し範囲のリンク抽出に絞った、簡易HTMLパーサーです。
 */
export function parseHtml(html: string): HtmlElement {
  const root: HtmlElement = {
    type: 'element',
    tagName: '#root',
    attributes: {},
    children: [],
    parent: null,
  }
  const stack = [root]
  const source = html
    .replace(/<!--([\s\S]*?)-->/g, '')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  const tokens = source.match(/<![^>]*>|<\/?[a-z][^>]*>|[^<]+|</gi) ?? []

  for (const token of tokens) {
    if (token.startsWith('<!')) continue

    if (/^<\//.test(token)) {
      const closingTag = token.match(/^<\/\s*([\w:-]+)/)?.[1]?.toLowerCase()
      if (!closingTag) continue

      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (stack[index]?.tagName !== closingTag) continue
        stack.length = index
        break
      }
      continue
    }

    if (/^<[a-z]/i.test(token)) {
      const openingTag = token.match(/^<\s*([\w:-]+)/)
      const tagName = openingTag?.[1]?.toLowerCase()
      if (!tagName) continue

      const attributesStart = openingTag?.[0].length ?? 0
      const attributesEnd = token.endsWith('/>') ? token.length - 2 : token.length - 1
      const parent = stack[stack.length - 1] ?? root
      const element: HtmlElement = {
        type: 'element',
        tagName,
        attributes: parseAttributes(token.slice(attributesStart, attributesEnd)),
        children: [],
        parent,
      }

      parent.children.push(element)
      if (!VOID_ELEMENTS.has(tagName) && !token.endsWith('/>')) {
        stack.push(element)
      }
      continue
    }

    const parent = stack[stack.length - 1] ?? root
    parent.children.push({
      type: 'text',
      value: decodeHtmlEntities(token),
      parent,
    })
  }

  return root
}

export function findElements(
  root: HtmlElement,
  predicate: (element: HtmlElement) => boolean
): HtmlElement[] {
  const matches: HtmlElement[] = []
  const pending = [...root.children].reverse()

  while (pending.length > 0) {
    const node = pending.pop()
    if (!node || node.type !== 'element') continue

    if (predicate(node)) matches.push(node)
    pending.push(...[...node.children].reverse())
  }

  return matches
}

export function getAttribute(element: HtmlElement, name: string): string | null {
  return element.attributes[name.toLowerCase()] ?? null
}

export function getTextContent(node: HtmlNode): string {
  if (node.type === 'text') return node.value

  return node.children
    .map((child) => {
      if (child.type === 'text') return child.value
      const text = getTextContent(child)
      return BLOCK_ELEMENTS.has(child.tagName) ? `\n${text}\n` : text
    })
    .join('')
    .replace(/[\t\r ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim()
}

export function normalizeHtmlText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function findSectionAfterHeading(
  root: HtmlElement,
  headingText: string
): HtmlElement[] {
  const allElements = findElements(root, () => true)
  const wanted = normalizeHtmlText(headingText)
  const headingIndex = allElements.findIndex((element) => {
    if (!/^h[1-6]$/.test(element.tagName)) return false
    return normalizeHtmlText(getTextContent(element)) === wanted
  })

  if (headingIndex < 0) return []

  const heading = allElements[headingIndex]
  if (!heading) return []
  const headingLevel = Number(heading.tagName.slice(1))
  let endIndex = allElements.length

  for (let index = headingIndex + 1; index < allElements.length; index += 1) {
    const element = allElements[index]
    if (!element || !/^h[1-6]$/.test(element.tagName)) continue
    if (Number(element.tagName.slice(1)) <= headingLevel) {
      endIndex = index
      break
    }
  }

  return allElements.slice(headingIndex + 1, endIndex)
}

export function findCardContainer(
  titleElement: HtmlElement,
  sectionElements: HtmlElement[]
): HtmlElement {
  const sectionSet = new Set(sectionElements)
  let best = titleElement.parent ?? titleElement
  let current = titleElement.parent

  while (current && current.tagName !== '#root') {
    const headings = findElements(current, (element) =>
      sectionSet.has(element) && /^h[3-6]$/.test(element.tagName)
    )
    const links = findElements(
      current,
      (element) => element.tagName === 'a' && Boolean(getAttribute(element, 'href'))
    )

    if (headings.length > 1) break
    if (headings.length === 1 && links.length > 0) best = current
    current = current.parent
  }

  return best
}

export function findCardLink(
  titleElement: HtmlElement,
  card: HtmlElement,
  isUsable: (url: string) => boolean
): string | null {
  let ancestor: HtmlElement | null = titleElement
  while (ancestor) {
    if (ancestor.tagName === 'a') {
      const href = getAttribute(ancestor, 'href')
      if (href && isUsable(href)) return href
    }
    if (ancestor === card) break
    ancestor = ancestor.parent
  }

  const anchors = findElements(card, (element) => element.tagName === 'a')
  for (const anchor of anchors) {
    const href = getAttribute(anchor, 'href')
    if (href && isUsable(href)) return href
  }

  return null
}

export function findCardImage(card: HtmlElement): string | null {
  const image = findElements(card, (element) => element.tagName === 'img')[0]
  if (!image) return null

  const srcset = getAttribute(image, 'data-srcset') ?? getAttribute(image, 'srcset')
  const src =
    getAttribute(image, 'data-src') ??
    getAttribute(image, 'data-original') ??
    getAttribute(image, 'src')

  if (src) return src
  return srcset?.split(',')[0]?.trim().split(/\s+/)[0] ?? null
}

export function findCardImageAlt(card: HtmlElement): string | null {
  const image = findElements(card, (element) => element.tagName === 'img')[0]
  return image ? getAttribute(image, 'alt') : null
}
