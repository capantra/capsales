require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { pool } = require('../lib/db');

/**
 * Migration: Add KPI Indicators table
 * Creates a new table to support multiple KPI indicators per user
 * with start dates and indicator types
 */
async function migrate() {
  const client = await pool.connect();

  try {
    console.log('Starting KPI indicators migration...');

    // Create the kpi_indicators table
    const createTableSQL = `
      CREATE TABLE IF NOT EXISTS sales.kpi_indicators (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
        label VARCHAR(255) NOT NULL,
        target DECIMAL(10, 4) DEFAULT 0,
        indicator_type VARCHAR(50) DEFAULT 'total_dollars',
        start_date DATE,
        is_active BOOLEAN DEFAULT true,
        org_id VARCHAR(255) DEFAULT 'default',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `;

    await client.query(createTableSQL);
    console.log('✓ Created kpi_indicators table');

    // Remove legacy uniqueness constraint if it exists (can block repeated deactivate/reactivate cycles)
    const dropLegacyConstraintSQL = `
      ALTER TABLE sales.kpi_indicators
      DROP CONSTRAINT IF EXISTS unique_user_type_active;
    `;

    await client.query(dropLegacyConstraintSQL);
    console.log('✓ Removed legacy unique constraint (if present)');

    // Enforce uniqueness only for active KPI per type/user
    const createUniqueActiveIndexSQL = `
      CREATE UNIQUE INDEX IF NOT EXISTS idx_kpi_unique_active_type
      ON sales.kpi_indicators(user_id, indicator_type)
      WHERE is_active = true;
    `;

    await client.query(createUniqueActiveIndexSQL);
    console.log('✓ Ensured active KPI unique index');

    // Migrate existing KPI data from users table to kpi_indicators
    const migrateDataSQL = `
      INSERT INTO sales.kpi_indicators (user_id, label, target, indicator_type, start_date, is_active, org_id)
      SELECT 
        id,
        COALESCE(kpi_label, 'Primary KPI'),
        COALESCE(kpi_target, 0),
        'total_dollars',
        CURRENT_DATE,
        (kpi_target > 0),
        org_id
      FROM sales.users
      WHERE kpi_target > 0 OR kpi_label IS NOT NULL
      ON CONFLICT DO NOTHING;
    `;

    await client.query(migrateDataSQL);
    console.log('✓ Migrated existing KPI data');

    // Create index for better query performance
    const createIndexSQL = `
      CREATE INDEX IF NOT EXISTS idx_kpi_user_active 
      ON sales.kpi_indicators(user_id, is_active);
    `;

    await client.query(createIndexSQL);
    console.log('✓ Created index on kpi_indicators');

    console.log('Migration completed successfully!');
  } catch (err) {
    console.error('Migration error:', err);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
