export type SevenElevenProductReason =
  | 'COLLABORATION'
  | 'SEASONAL'
  | 'REGIONAL'
  | 'PREMIUM'
  | 'DISTINCTIVE'

export type SevenElevenAnnouncementKind = 'FAIR' | 'DEAL'

const COLLABORATION_PATTERN = /コラボ|コラボレーション|監修|共同開発|プロデュース|プロデュース商品/i
const SEASONAL_PATTERN = /季節限定|期間限定|春限定|夏限定|秋限定|冬限定|クリスマス|バレンタイン|ハロウィン|恵方巻|おせち/i
const SEASONAL_FLAVOR_PATTERN = /抹茶|チョコ(?:レート)?|苺|いちご|さくら|桜|栗|さつまいも|焼き芋|かぼちゃ|柚子|ゆず|桃|マンゴー|ぶどう|梨|メロン/i
const DISTINCTIVE_PATTERN = /新感覚|新食感|初登場|初コラボ|ピスタチオ|マスカルポーネ|カマンベール|ゴルゴンゾーラ|トリュフ|白トリュフ|ラズベリー|ブッラータ|生キャラメル|焦がしバター|燻製/i
const PREMIUM_PATTERN = /プレミアム|贅沢|ご褒美|金の|極み|至福|高級|特選/i
const EXPLICIT_TOKAI_PATTERN = /東海(?:地方|限定|エリア)/
const TOKAI_PREFECTURES = new Set(['静岡県', '岐阜県', '愛知県', '三重県'])

const FOOD_PATTERN = /食品|飲料|飲み物|食べ物|飲食料品|おにぎり|おむすび|弁当|パン|サンド|スイーツ|デザート|ケーキ|アイス|チョコ|抹茶|ラーメン|そば|うどん|麺|中華まん|肉まん|揚げ物|からあげ|唐揚げ|チキン|コーヒー|カフェ|ドリンク|ビール|お酒|酒類|ポテト|寿司|サラダ|惣菜|お菓子|菓子|マカロン|プリン|おでん|ドーナツ|ヨーグルト|牛乳|ハンバーグ|ピザ|パスタ|カレー|チーズ|カカオ|いちご|苺|栗|芋|柚子|ゆず/i
const DEAL_PATTERN = /割引|値引|円引き|％引き|%引き|OFF|オフ|無料|買うと|購入で|ポイント|クーポン|還元|増量|半額|セール|均一価格|プライチ|引換|倍/i
const EVENT_PATTERN = /フェア|コラボ|コラボレーション|キャンペーン|特集|祭|企画|季節限定|地域限定/i
const GOODS_PATTERN = /グッズ|クリアファイル|ステッカー|一番くじ|くじ|ぬいぐるみ|フィギュア|雑貨|アパレル|カード|シール|ポスター|抽選|スタンプラリー/i
const OUT_OF_TOKAI_PATTERN = /(?:北海道|青森県|岩手県|宮城県|秋田県|山形県|福島県|茨城県|栃木県|群馬県|埼玉県|千葉県|東京都|神奈川県|山梨県|長野県|新潟県|富山県|石川県|福井県|滋賀県|京都府|大阪府|兵庫県|奈良県|和歌山県|鳥取県|島根県|岡山県|広島県|山口県|徳島県|香川県|愛媛県|高知県|福岡県|佐賀県|長崎県|熊本県|大分県|宮崎県|鹿児島県|沖縄県|東北|関東|甲信越|北陸|近畿|中国(?:地方)?|四国|九州)(?:地方|エリア|地域|限定|内|フェア|グルメ|6県|県限定|県内|のセブン|の店舗)/
const IDENTITY_STOPWORDS = new Set([
  'セブン',
  'イレブン',
  '商品',
  '新商品',
  '発売',
  '新発売',
  '登場',
  '開催',
  '実施',
  'フェア',
  'キャンペーン',
  'コラボ',
  '商品情報',
  '限定',
  '全国',
  '順次',
  '販売',
  '期間',
  '記念',
  '開催中',
  'お得',
  '対象',
  '購入',
  '商品購入',
  'クーポン',
  'セール',
  '税込',
  '送料無料',
  '日本',
  '人気',
  '監修',
  '商品や',
  'グッズ',
  '限定グッズ',
  '東海',
  '北海道',
  '東北',
  '関東',
  '北陸',
  '近畿',
  '九州',
  '沖縄',
  'ラーメン',
  '中華まん',
  'おにぎり',
  'スイーツ',
  '抹茶',
  'チョコ',
  'チョコレート',
  'コーヒー',
  'カフェ',
  'ビール',
])

function normalizeComparableText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s　、。・「」『』【】（）()［］\[\]〈〉《》,:：/\\!！?？〜～‐－―_]/g, '')
}

function parsePriceYen(value: string | null | undefined): number | null {
  if (!value) return null
  const normalized = value.replace(/[０-９]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xfee0)
  )
  const amount = normalized.match(/[0-9][0-9,]*/)?.[0]
  return amount ? Number(amount.replace(/,/g, '')) : null
}

export function isOutOfTokai(title: string): boolean {
  if (/全国|東海/.test(title)) return false
  return OUT_OF_TOKAI_PATTERN.test(title) || /北海道♡宣言/.test(title)
}

function hasTokaiOnlySalesRegion(salesRegion: string | null | undefined): boolean {
  if (!salesRegion || /全国|東海/.test(salesRegion)) return false

  const regions = salesRegion
    .split(/[、,，]/)
    .map((region) => region.trim())
    .filter(Boolean)

  return (
    regions.length > 0 &&
    regions.length <= TOKAI_PREFECTURES.size &&
    regions.every((region) => TOKAI_PREFECTURES.has(region))
  )
}

/**
 * 週次一覧の商品を企画性のあるものに絞ります。
 * 販売地域が東海の一部県だけの商品も、地域限定候補として残します。
 */
export function getSevenElevenProductReasons(input: {
  title: string
  price?: string | null
  salesRegion?: string | null
}): SevenElevenProductReason[] {
  const { title, price, salesRegion } = input
  if (!FOOD_PATTERN.test(title)) return []

  const reasons = new Set<SevenElevenProductReason>()

  if (COLLABORATION_PATTERN.test(title)) reasons.add('COLLABORATION')
  if (SEASONAL_PATTERN.test(title)) reasons.add('SEASONAL')
  if (SEASONAL_FLAVOR_PATTERN.test(title)) reasons.add('DISTINCTIVE')
  if (DISTINCTIVE_PATTERN.test(title)) reasons.add('DISTINCTIVE')
  if (PREMIUM_PATTERN.test(title) || (parsePriceYen(price) ?? 0) >= 1_000) {
    reasons.add('PREMIUM')
  }
  if (EXPLICIT_TOKAI_PATTERN.test(title) || hasTokaiOnlySalesRegion(salesRegion)) {
    reasons.add('REGIONAL')
  }

  return [...reasons]
}

/**
 * 公式ニュースやキャンペーン詳細の本文まで含め、食品・飲料の企画かを判定します。
 * 食品カテゴリを確認できないものは登録せず、判定待ちとして扱います。
 */
export function classifySevenElevenAnnouncement(
  title: string,
  detailText = ''
): SevenElevenAnnouncementKind | null {
  const text = `${title}\n${detailText}`
  if (!FOOD_PATTERN.test(text)) return null

  if (DEAL_PATTERN.test(text)) return 'DEAL'
  if (EVENT_PATTERN.test(text)) return 'FAIR'
  return null
}

export function hasFoodReference(value: string): boolean {
  return FOOD_PATTERN.test(value)
}

export function hasDealReference(value: string): boolean {
  return DEAL_PATTERN.test(value)
}

export function hasEventReference(value: string): boolean {
  return EVENT_PATTERN.test(value)
}

/** 商品やフェアと混在するグッズ情報をタイトルから取り除きます。 */
export function toFoodOnlyTitle(title: string): string {
  const cleaned = title
    .replace(
      /(?:や|、|・|＆|&|と)?(?:限定)?(?:グッズ|クリアファイル|ステッカー|一番くじ|くじ|ぬいぐるみ|フィギュア|雑貨|アパレル|カード|シール|ポスター|スタンプラリー).*$/i,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim()

  return cleaned || title.trim()
}

/** 詳細ページから食品・飲料に関係する短い説明だけを拾います。 */
export function extractFoodDescription(detailText: string): string | null {
  const lines = detailText
    .split(/[\n。！？!?]/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 12 && FOOD_PATTERN.test(line))
    .filter((line) => !GOODS_PATTERN.test(line))
    .filter((line) => !/ニュースリリース|セール・キャンペーン|商品のご案内/.test(line))

  const uniqueLines = [...new Set(lines)].slice(0, 2)
  if (uniqueLines.length === 0) return null

  return uniqueLines.join('。').slice(0, 260)
}

/**
 * ニュースリリースとキャンペーン一覧の同一企画をまとめるための識別語を抽出します。
 * 価格や開催日ではなく、タイトル内の企画名を使います。
 */
export function getCampaignIdentityTerms(title: string): string[] {
  const normalized = normalizeComparableText(title)
  const quotedTerms = [...title.matchAll(/[「『]([^」』]{2,24})[」』]/g)].map(
    (match) => normalizeComparableText(match[1] ?? '')
  )
  const words = [
    ...(title.match(/[\p{Script=Hiragana}]{3,}/gu) ?? []),
    ...(title.match(/[\p{Script=Katakana}ー]{4,}/gu) ?? []),
    ...(title.match(/[\p{Script=Han}]{2,}/gu) ?? []),
    ...(title.match(/[A-Za-z0-9]{4,}/g) ?? []),
  ]
  const candidates = [...quotedTerms, ...words.map(normalizeComparableText)]

  return [...new Set(candidates)].filter((term) => {
    if (term.length < 3 || IDENTITY_STOPWORDS.has(term)) return false
    if (/^\d+$/.test(term)) return false
    return normalized.includes(term)
  })
}

export function areSameSevenElevenCampaigns(
  leftTitle: string,
  rightTitle: string
): boolean {
  const left = normalizeComparableText(leftTitle)
  const right = normalizeComparableText(rightTitle)
  if (!left || !right) return false
  if (left === right) return true

  const leftTerms = getCampaignIdentityTerms(leftTitle)
  const rightTerms = new Set(getCampaignIdentityTerms(rightTitle))
  return leftTerms.some((term) => term.length >= 4 && rightTerms.has(term))
}

export function isProductListedInAnnouncement(
  productTitle: string,
  announcementText: string
): boolean {
  const productKey = normalizeComparableText(productTitle)
  const announcementKey = normalizeComparableText(announcementText)
  return productKey.length >= 5 && announcementKey.includes(productKey)
}

export function shouldKeepNewsReleaseHeadline(
  title: string,
  categoryText: string
): boolean {
  if (isOutOfTokai(title)) return false
  const isEvent = EVENT_PATTERN.test(title)
  const hasProductContext =
    FOOD_PATTERN.test(title) ||
    /商品|食品|飲料/.test(title) ||
    /商品|キャンペーン/.test(categoryText)

  return isEvent && hasProductContext
}

export function shouldInspectCampaignHeadline(title: string): boolean {
  if (isOutOfTokai(title)) return false
  if (GOODS_PATTERN.test(title) && !FOOD_PATTERN.test(title)) return false
  return DEAL_PATTERN.test(title) || EVENT_PATTERN.test(title) || FOOD_PATTERN.test(title)
}

export function isGoodsOnlyCampaign(title: string, detailText: string): boolean {
  return GOODS_PATTERN.test(`${title}\n${detailText}`) && !FOOD_PATTERN.test(detailText)
}

