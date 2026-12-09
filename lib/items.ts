import { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import type { RawItem } from './adapters/types'

export interface GetItemsOptions {
  genre?: string
  brandSlug?: string
  type?: string
  query?: string
  skip?: number
  take?: number
}

export const itemListSelect = {
  id: true,
  title: true,
  url: true,
  imageUrl: true,
  description: true,
  types: true,
  startsAt: true,
  endsAt: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  brand: {
    select: {
      id: true,
      name: true,
      slug: true,
      genre: true,
      logoUrl: true,
    },
  },
} as const

export type ItemListRecord = Prisma.ItemGetPayload<{
  select: typeof itemListSelect
}> & { price: string | null }

/**
 * 同じ同期実行内の重複と、空のレコードを保存前に除外します。
 * NexusFeedのRSS保存処理で得た「先に重複を落とす」知見を、Itemへ移植したものです。
 */
export function deduplicateRawItems(rawItems: RawItem[]): RawItem[] {
  const itemsByUrl = new Map<string, RawItem>()

  for (const rawItem of rawItems) {
    const url = rawItem.url.trim()
    const title = rawItem.title.trim()
    if (!url || !title || itemsByUrl.has(url)) continue

    itemsByUrl.set(url, {
      ...rawItem,
      title,
      url,
      description: rawItem.description?.trim() || null,
    })
  }

  return [...itemsByUrl.values()]
}

export async function getItemsFromDb(
  options: GetItemsOptions = {}
): Promise<ItemListRecord[]> {
  const {
    genre,
    brandSlug,
    type,
    query,
    skip = 0,
    take = 30,
  } = options

  const trimmedQuery = query?.trim()
  const conditions: Prisma.Sql[] = []

  if (brandSlug && brandSlug !== 'all') {
    conditions.push(Prisma.sql`b."slug" = ${brandSlug}`)
  } else if (genre && genre !== 'all') {
    conditions.push(Prisma.sql`b."genre" = ${genre}`)
  }

  // 既存の全件取り込み済み商品は保持し、表示だけ新しい採用基準に合わせます。
  conditions.push(Prisma.sql`(
    b."slug" <> 'seven-eleven'
    OR i."rawPayload"->>'sourceType' IN ('news-release', 'campaign-page')
    OR COALESCE(i."rawPayload"->'selectionReasons', '[]'::jsonb) <> '[]'::jsonb
  )`)

  if (type && type !== 'all') {
    conditions.push(Prisma.sql`${type} = ANY(i."types")`)
  }

  if (trimmedQuery) {
    conditions.push(Prisma.sql`(
      STRPOS(LOWER(i."title"), LOWER(${trimmedQuery})) > 0
      OR STRPOS(LOWER(COALESCE(i."description", '')), LOWER(${trimmedQuery})) > 0
    )`)
  }

  const whereClause = conditions.length
    ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`
    : Prisma.empty
  const normalizedSkip = Math.max(0, skip)
  const normalizedTake = Math.max(1, Math.min(100, take))

  // 公開日が不明な記事は、初回取得日時を並び順の基準にします。
  return prisma.$queryRaw<ItemListRecord[]>(Prisma.sql`
    SELECT
      i."id",
      i."title",
      i."url",
      i."imageUrl",
      i."description",
      i."types",
      i."startsAt",
      i."endsAt",
      i."publishedAt",
      i."rawPayload"->>'price' AS "price",
      i."createdAt",
      i."updatedAt",
      jsonb_build_object(
        'id', b."id",
        'name', b."name",
        'slug', b."slug",
        'genre', b."genre",
        'logoUrl', b."logoUrl"
      ) AS "brand"
    FROM "Item" AS i
    INNER JOIN "Brand" AS b ON b."id" = i."brandId"
    ${whereClause}
    ORDER BY
      COALESCE(i."publishedAt", i."createdAt") DESC,
      i."createdAt" DESC,
      i."id" DESC
    LIMIT ${normalizedTake}
    OFFSET ${normalizedSkip}
  `)
}

export interface UpsertItemsResult {
  createdCount: number
  updatedCount: number
  skippedCount: number
}

function toItemData(rawItem: RawItem) {
  const rawPayload =
    rawItem.price === undefined
      ? rawItem.rawPayload
      : { ...(rawItem.rawPayload ?? {}), price: rawItem.price }

  return {
    title: rawItem.title,
    url: rawItem.url,
    imageUrl: rawItem.imageUrl ?? null,
    description: rawItem.description ?? null,
    types: rawItem.types ?? [],
    startsAt: rawItem.startsAt ?? null,
    endsAt: rawItem.endsAt ?? null,
    publishedAt: rawItem.publishedAt ?? null,
    ...(rawPayload === undefined
      ? {}
      : { rawPayload: rawPayload as Prisma.InputJsonValue }),
  }
}

/**
 * ブランドアダプターの結果をURL単位でUPSERTします。
 *
 * 保存処理のインターフェースをブランド別アダプターから分離することで、
 * HTML構造が変わっても重複防止と更新規則は一箇所に留まります。
 */
export async function upsertItems(
  brandId: string,
  rawItems: RawItem[]
): Promise<UpsertItemsResult> {
  const uniqueItems = deduplicateRawItems(rawItems)

  return prisma.$transaction(async (tx) => {
    let createdCount = 0
    let updatedCount = 0

    for (const rawItem of uniqueItems) {
      const existingItem = await tx.item.findUnique({
        where: { url: rawItem.url },
        select: { id: true },
      })

      const data = {
        brandId,
        ...toItemData(rawItem),
      }

      if (existingItem) {
        await tx.item.update({
          where: { id: existingItem.id },
          data,
        })
        updatedCount += 1
      } else {
        await tx.item.create({ data })
        createdCount += 1
      }
    }

    return {
      createdCount,
      updatedCount,
      skippedCount: rawItems.length - uniqueItems.length,
    }
  })
}
