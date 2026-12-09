import { prisma } from './prisma'
import { upsertItems, type UpsertItemsResult } from './items'
import { mcdonaldsAdapter } from './adapters/mcdonalds'
import { marugameAdapter } from './adapters/marugame'
import type { BrandAdapter } from './adapters/types'
import { yoshinoyaAdapter } from './adapters/yoshinoya'
import { sevenElevenAdapter } from './adapters/seven-eleven'

export interface SyncBrandResult extends UpsertItemsResult {
  brandSlug: string
  fetchedCount: number
}

export type SyncYoshinoyaResult = SyncBrandResult

const BRAND_ADAPTERS: BrandAdapter[] = [
  mcdonaldsAdapter,
  yoshinoyaAdapter,
  sevenElevenAdapter,
  marugameAdapter,
]

async function syncBrandAdapter(
  adapter: BrandAdapter,
  options: { signal?: AbortSignal } = {}
): Promise<SyncBrandResult> {
  const brand = await prisma.brand.findUnique({
    where: { slug: adapter.brandSlug },
    select: { id: true, slug: true },
  })

  if (!brand) {
    throw new Error(
      `Brand ${adapter.brandSlug} was not found. Run the Prisma seed before syncing.`
    )
  }

  const rawItems = await adapter.fetchItems(options)
  const result = await upsertItems(brand.id, rawItems)

  return {
    brandSlug: brand.slug,
    fetchedCount: rawItems.length,
    ...result,
  }
}

/**
 * 吉野家の公式RSSを取得し、seed済みのBrandへItemとして保存します。
 */
export async function syncYoshinoya(options: {
  signal?: AbortSignal
} = {}): Promise<SyncYoshinoyaResult> {
  return syncBrandAdapter(yoshinoyaAdapter, options)
}

/** 日次同期用に、Seed済み4ブランドのアダプターを順番に実行します。 */
export async function syncAllBrands(options: {
  signal?: AbortSignal
} = {}): Promise<SyncBrandResult[]> {
  const results: SyncBrandResult[] = []

  for (const adapter of BRAND_ADAPTERS) {
    results.push(await syncBrandAdapter(adapter, options))
  }

  return results
}
