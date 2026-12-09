import 'dotenv/config'
import { prisma } from '../lib/prisma'
import { syncAllBrands } from '../lib/sync'

async function main() {
  const results = await syncAllBrands()
  console.log(JSON.stringify(results, null, 2))
}

main()
  .catch((error) => {
    console.error('Brand sync failed:', error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
