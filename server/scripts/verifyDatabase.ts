import { closeDb, getDatasetStatus, getDb, getPersistenceStatus } from '../db/index.ts';

/**
 * Read-only database verification script for the official twiggy_genie_v1 import.
 * Works identically against remote Turso (when TURSO_DATABASE_URL & TURSO_AUTH_TOKEN are set)
 * or local SQLite (DATABASE_PATH). Never prints URLs, tokens, or user PII.
 */
async function main() {
  const db = await getDb();
  try {
    const persistence = getPersistenceStatus(db);
    const dataset = await getDatasetStatus(db);

    const officialRestaurants = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM restaurants WHERE data_source = 'official_import'"))?.c ?? 0
    );
    const officialDishes = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM dishes WHERE data_source = 'official_import'"))?.c ?? 0
    );
    const nonOfficialOpenRestaurants = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM restaurants WHERE data_source != 'official_import' AND is_open = 1"))?.c ?? 0
    );
    const orphanDishes = Number(
      (await db.get<{ c: number }>('SELECT COUNT(*) as c FROM dishes WHERE restaurant_id NOT IN (SELECT id FROM restaurants)'))?.c ?? 0
    );
    const closedOfficial = await db.all<{ id: string }>(
      "SELECT id FROM restaurants WHERE data_source = 'official_import' AND is_open = 0 ORDER BY id ASC"
    );
    const vegBreakdownRows = await db.all<{ diet_type: string; c: number }>(
      "SELECT diet_type, COUNT(*) as c FROM dishes WHERE data_source = 'official_import' GROUP BY diet_type"
    );
    const vegBreakdown = Object.fromEntries(vegBreakdownRows.map((r) => [r.diet_type, Number(r.c)]));
    const nullAllergens = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM dishes WHERE data_source = 'official_import' AND allergens_json IS NULL"))?.c ?? 0
    );
    const nullJain = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM dishes WHERE data_source = 'official_import' AND is_jain_friendly IS NULL"))?.c ?? 0
    );
    const jainTrue = Number(
      (await db.get<{ c: number }>("SELECT COUNT(*) as c FROM dishes WHERE data_source = 'official_import' AND is_jain_friendly = 1"))?.c ?? 0
    );
    const versionRow = await db.get<{ value: string }>("SELECT value FROM dataset_meta WHERE key = 'version'");

    const userCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM users'))?.c ?? 0);
    const cartCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM carts'))?.c ?? 0);
    const orderCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM orders'))?.c ?? 0);
    const sessionCount = Number((await db.get<{ c: number }>('SELECT COUNT(*) as c FROM sessions'))?.c ?? 0);

    const hasR001 = Boolean(await db.get<{ id: string }>("SELECT id FROM restaurants WHERE id = 'R001'"));
    const hasR120 = Boolean(await db.get<{ id: string }>("SELECT id FROM restaurants WHERE id = 'R120'"));
    const hasD0001 = Boolean(await db.get<{ id: string }>("SELECT id FROM dishes WHERE id = 'D0001'"));
    const hasD3000 = Boolean(await db.get<{ id: string }>("SELECT id FROM dishes WHERE id = 'D3000'"));

    const passed =
      dataset.officialDatasetImported &&
      officialRestaurants === 120 &&
      officialDishes === 3000 &&
      nonOfficialOpenRestaurants === 0 &&
      orphanDishes === 0 &&
      nullAllergens === 0 &&
      nullJain === 0 &&
      closedOfficial.length === 9 &&
      hasR001 &&
      hasR120 &&
      hasD0001 &&
      hasD3000;

    console.log(
      JSON.stringify(
        {
          ok: passed,
          persistence: {
            backend: persistence.backend,
            isRemote: persistence.isRemote,
            tursoConfigured: persistence.tursoConfigured,
            tursoTokenConfigured: persistence.tursoTokenConfigured,
          },
          dataset: {
            source: dataset.source,
            version: versionRow?.value ?? null,
            officialDatasetImported: dataset.officialDatasetImported,
            totalRestaurants: dataset.restaurantCount,
            totalDishes: dataset.dishCount,
            officialRestaurants,
            officialDishes,
            nonOfficialOpenRestaurants,
            orphanDishes,
            closedOfficialIds: closedOfficial.map((r) => r.id),
            vegBreakdown,
            jainFriendlyDishes: jainTrue,
            nullAllergens,
            nullJain,
            boundaryIdsPresent: { R001: hasR001, R120: hasR120, D0001: hasD0001, D3000: hasD3000 },
          },
          preservedUserDataCounts: {
            users: userCount,
            sessions: sessionCount,
            carts: cartCount,
            orders: orderCount,
          },
        },
        null,
        2
      )
    );

    if (!passed) {
      process.exitCode = 1;
    }
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
