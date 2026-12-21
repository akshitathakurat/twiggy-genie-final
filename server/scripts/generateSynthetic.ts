import 'dotenv/config';
import { closeDb, getDatasetStatus, getDb } from '../db/index.ts';
import { seedCatalogIfEmpty } from '../db/seedCatalog.ts';
import { seedSyntheticCatalog, writeSyntheticJsonFiles } from '../db/syntheticDataset.ts';

async function main() {
  const args = new Set(process.argv.slice(2));
  const files = writeSyntheticJsonFiles();

  if (args.has('--seed')) {
    const db = await getDb();
    try {
      await seedSyntheticCatalog(db);
      console.log(
        JSON.stringify(
          {
            action: 'seeded_synthetic_fallback',
            warning: 'SYNTHETIC FALLBACK DATASET — NOT OFFICIAL COMPETITION DATA',
            dbBackend: db.backend,
            files,
            status: await getDatasetStatus(db),
          },
          null,
          2
        )
      );
    } finally {
      await closeDb();
    }
    return;
  }

  if (args.has('--seed-dev')) {
    const db = await getDb();
    try {
      await db.transaction(async (tx) => {
        await tx.run(`
          DELETE FROM restaurants
          WHERE data_source IN ('synthetic_fallback', 'seed_dev')
            AND id NOT IN (SELECT restaurant_id FROM orders)
            AND id NOT IN (SELECT restaurant_id FROM group_orders WHERE restaurant_id IS NOT NULL)
        `);
        await tx.run(`UPDATE restaurants SET is_open = 0 WHERE data_source = 'synthetic_fallback'`);
        await tx.run(`DELETE FROM dataset_meta WHERE key IN ('source', 'counts')`);
      });
      await seedCatalogIfEmpty(db);
      console.log(
        JSON.stringify(
          {
            action: 'seeded_dev_catalog',
            dbBackend: db.backend,
            files,
            status: await getDatasetStatus(db),
          },
          null,
          2
        )
      );
    } finally {
      await closeDb();
    }
    return;
  }

  console.log(
    JSON.stringify(
      {
        action: 'generated_synthetic_files',
        warning: 'SYNTHETIC FALLBACK DATASET — NOT OFFICIAL COMPETITION DATA',
        files,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
