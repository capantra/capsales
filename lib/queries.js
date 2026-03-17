// lib/queries.js
// Helper functions for common database queries

const { pool } = require('./db');
const { getSignedUrl, uploadFile, CONTRACTOR_BUCKET, CAMPAIGN_BUCKET } = require('./storage');

/**
 * Execute a query with parameters
 */
async function query(sql, params = []) {
  try {
    const result = await pool.query(sql, params);
    return { data: result.rows, error: null };
  } catch (err) {
    console.error('Database error:', err.message, 'SQL:', sql);
    return { data: null, error: err };
  }
}

const tableColumnsCache = new Map();

async function getSalesTableColumns(tableName) {
  const cacheKey = String(tableName || '').trim().toLowerCase();
  if (!cacheKey) return new Set();
  if (tableColumnsCache.has(cacheKey)) {
    return tableColumnsCache.get(cacheKey);
  }

  const { data, error } = await query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'sales'
       AND table_name = $1`,
    [cacheKey]
  );

  if (error || !data) {
    return new Set();
  }

  const columnSet = new Set((data || []).map((row) => String(row.column_name || '').toLowerCase()));
  tableColumnsCache.set(cacheKey, columnSet);
  return columnSet;
}

function buildUserIdFilterSql(columns, paramRef) {
  const hasUserId = columns.has('user_id');
  const hasContractorId = columns.has('contractor_id');

  if (hasUserId && hasContractorId) {
    return `(user_id = ${paramRef} OR contractor_id = ${paramRef})`;
  }

  if (hasContractorId) {
    return `contractor_id = ${paramRef}`;
  }

  return `user_id = ${paramRef}`;
}

function buildUserIdSelectSql(columns, tableAlias = '') {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  const hasUserId = columns.has('user_id');
  const hasContractorId = columns.has('contractor_id');

  if (hasUserId && hasContractorId) {
    return `COALESCE(${prefix}user_id, ${prefix}contractor_id)`;
  }

  if (hasContractorId) {
    return `${prefix}contractor_id`;
  }

  return `${prefix}user_id`;
}

async function resolveProfileAndAuthUserIds(rawId, orgId) {
  const lookupId = String(rawId || '').trim();
  if (!lookupId) {
    return { contractorId: null, authUserId: null };
  }

  const { data: profileMatches } = await query(
    `SELECT id, user_id
     FROM sales.contractors
     WHERE org_id = $1
       AND (id = $2 OR user_id = $2)
     ORDER BY CASE WHEN id = $2 THEN 0 ELSE 1 END
     LIMIT 1`,
    [orgId, lookupId]
  );

  if (profileMatches && profileMatches.length > 0) {
    return {
      contractorId: profileMatches[0].id ? String(profileMatches[0].id) : lookupId,
      authUserId: profileMatches[0].user_id ? String(profileMatches[0].user_id) : null,
    };
  }

  const { data: userMatches } = await query(
    `SELECT id
     FROM sales.users
     WHERE id = $1
       AND org_id = $2
     LIMIT 1`,
    [lookupId, orgId]
  );

  if (userMatches && userMatches.length > 0) {
    return {
      contractorId: null,
      authUserId: lookupId,
    };
  }

  return {
    contractorId: lookupId,
    authUserId: lookupId,
  };
}

/**
 * Get org-scoped query string (adds WHERE org_id = $...)
 */
function withOrgScope(sql, orgId, paramOffset = 1) {
  // This assumes the SQL already has placeholders
  // Usage: withOrgScope("SELECT * FROM sales.users WHERE role = $1", orgId, 1)
  // Returns: "SELECT * FROM sales.users WHERE role = $1 AND org_id = $2"
  if (!sql.includes('WHERE')) {
    return `${sql} WHERE org_id = $${paramOffset}`;
  }
  return `${sql} AND org_id = $${paramOffset}`;
}

/**
 * Select user by email
 */
async function selectUserByEmail(email) {
  return query(
    'SELECT * FROM sales.users WHERE LOWER(email) = LOWER($1)',
    [email]
  );
}

/**
 * Select user by ID
 */
async function selectUserById(id, orgId) {
  const profileResult = await query(
    'SELECT * FROM sales.contractors WHERE id = $1 AND org_id = $2',
    [id, orgId]
  );

  if (profileResult.error) return profileResult;
  if (profileResult.data && profileResult.data.length > 0) return profileResult;

  return query('SELECT * FROM sales.users WHERE id = $1 AND org_id = $2', [id, orgId]);
}

/**
 * Select users within org
 */
async function selectUsersByOrg(orgId, options = {}) {
  const includeTerminated = options.includeTerminated === true;
  const sql = includeTerminated
    ? 'SELECT * FROM sales.contractors WHERE org_id = $1 ORDER BY legal_name ASC'
    : 'SELECT * FROM sales.contractors WHERE org_id = $1 AND COALESCE(is_terminated, false) = false ORDER BY legal_name ASC';

  return query(sql, [orgId]);
}

/**
 * Select user by ID
 */
async function selectUserById(id, orgId) {
  const profileResult = await query(
    'SELECT * FROM sales.contractors WHERE id = $1 AND org_id = $2',
    [id, orgId]
  );

  if (profileResult.error) return profileResult;
  if (profileResult.data && profileResult.data.length > 0) return profileResult;

  return query('SELECT * FROM sales.users WHERE id = $1 AND org_id = $2', [id, orgId]);
}

/**
 * Select campaigns within org
 */
async function selectCampaignsByOrg(orgId) {
  return query(
    'SELECT * FROM sales.campaigns WHERE org_id = $1 ORDER BY name ASC',
    [orgId]
  );
}

/**
 * Select campaign by ID
 */
async function selectCampaignById(id, orgId) {
  return query(
    'SELECT * FROM sales.campaigns WHERE id = $1 AND org_id = $2',
    [id, orgId]
  );
}

/**
 * Select teams within org
 */
async function selectTeamsByOrg(orgId) {
  return query(
    'SELECT * FROM sales.teams WHERE org_id = $1 ORDER BY name ASC',
    [orgId]
  );
}

/**
 * Select team by ID
 */
async function selectTeamById(id, orgId) {
  return query(
    'SELECT * FROM sales.teams WHERE id = $1 AND org_id = $2',
    [id, orgId]
  );
}

/**
 * Select sales within org
 */
async function selectSalesByOrg(orgId, userId = null, dateStart = null, dateEnd = null) {
  const salesColumns = await getSalesTableColumns('sales');
  const hasUserId = salesColumns.has('user_id');
  const hasContractorId = salesColumns.has('contractor_id');

  let sql = 'SELECT * FROM sales.sales WHERE org_id = $1';
  const params = [orgId];
  let paramCount = 2;

  if (userId) {
    const resolvedIds = await resolveProfileAndAuthUserIds(userId, orgId);
    const userIdCandidates = new Set([String(userId)]);
    if (resolvedIds.authUserId) userIdCandidates.add(String(resolvedIds.authUserId));

    const contractorIdCandidates = new Set([String(userId)]);
    if (resolvedIds.contractorId) contractorIdCandidates.add(String(resolvedIds.contractorId));

    const idFilters = [];

    if (hasUserId) {
      idFilters.push(`user_id::text = ANY($${paramCount}::text[])`);
      params.push(Array.from(userIdCandidates));
      paramCount++;
    }

    if (hasContractorId) {
      idFilters.push(`contractor_id::text = ANY($${paramCount}::text[])`);
      params.push(Array.from(contractorIdCandidates));
      paramCount++;
    }

    if (idFilters.length > 0) {
      sql += ` AND (${idFilters.join(' OR ')})`;
    } else {
      sql += ' AND FALSE';
    }
  }

  if (dateStart) {
    sql += ` AND date >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEnd) {
    sql += ` AND date < $${paramCount}`;
    params.push(dateEnd);
    paramCount++;
  }

  sql += ' ORDER BY date DESC';

  return query(sql, params);
}

/**
 * Select user by user_id
 */
async function selectUserByUserId(userId, orgId, options = {}) {
  const includeTerminated = options.includeTerminated === true;
  const sql = includeTerminated
    ? 'SELECT * FROM sales.contractors WHERE user_id = $1 AND org_id = $2'
    : 'SELECT * FROM sales.contractors WHERE user_id = $1 AND org_id = $2 AND COALESCE(is_terminated, false) = false';

  return query(sql, [userId, orgId]);
}

/**
 * Insert user
 */
async function insertUser(userData, orgId) {
  const keys = Object.keys(userData);
  const values = Object.values(userData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.users (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update user
 */
async function updateUser(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.users SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Mark user/employee as terminated
 */
async function terminateUser(id, orgId, terminationNote = null) {
  return query(
    `UPDATE sales.contractors
     SET is_terminated = true,
         terminated_at = COALESCE(terminated_at, NOW()),
         termination_note = $3,
         updated_at = NOW()
     WHERE id = $1 AND org_id = $2
     RETURNING *`,
    [id, orgId, terminationNote]
  );
}

/**
 * Hard delete employee and linked user (cascades dependent records)
 */
async function deleteEmployeeById(id, orgId) {
  return query(
    `WITH target AS (
       SELECT c.user_id
       FROM sales.contractors c
       WHERE c.id = $1
         AND c.org_id = $2
         AND COALESCE(c.employment_type, 'user') = 'employee'
       LIMIT 1
     ),
     deleted_profile AS (
       DELETE FROM sales.contractors c
       WHERE c.id = $1
         AND c.org_id = $2
       RETURNING c.id
     ),
     deleted_user AS (
       DELETE FROM sales.users u
       USING target t
       WHERE u.id = t.user_id
         AND u.org_id = $2
       RETURNING u.id
     )
     SELECT COUNT(*)::int AS deleted_count FROM deleted_user`,
    [id, orgId]
  );
}

/**
 * Ensure user termination columns exist for older databases
 */
async function ensureUserTerminationColumns() {
  const statements = [
    'ALTER TABLE sales.contractors ADD COLUMN IF NOT EXISTS is_terminated BOOLEAN DEFAULT false',
    'ALTER TABLE sales.contractors ADD COLUMN IF NOT EXISTS terminated_at TIMESTAMP',
    'ALTER TABLE sales.contractors ADD COLUMN IF NOT EXISTS termination_note TEXT',
    'CREATE INDEX IF NOT EXISTS idx_contractors_terminated ON sales.contractors(is_terminated, terminated_at)'
  ];

  for (const sql of statements) {
    const { error } = await query(sql);
    if (error) {
      return { data: null, error };
    }
  }

  return { data: true, error: null };
}

/**
 * Ensure operational tables exist for roster, push and time tracking features
 */
async function ensureOperationalTables() {
  const statements = [
    'CREATE EXTENSION IF NOT EXISTS pgcrypto',
    `CREATE TABLE IF NOT EXISTS sales.push_subscriptions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID,
      endpoint TEXT NOT NULL UNIQUE,
      keys JSONB NOT NULL,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    'ALTER TABLE sales.push_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
    `CREATE TABLE IF NOT EXISTS sales.roster_locations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL,
      location_type VARCHAR(50) DEFAULT 'streets',
      address TEXT,
      latitude DECIMAL(10, 8),
      longitude DECIMAL(11, 8),
      geofence_radius INTEGER DEFAULT 100,
      notes TEXT,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    "ALTER TABLE sales.roster_locations ADD COLUMN IF NOT EXISTS location_type VARCHAR(50) DEFAULT 'streets'",
    'ALTER TABLE sales.roster_locations ADD COLUMN IF NOT EXISTS geofence_radius INTEGER DEFAULT 100',
    `CREATE TABLE IF NOT EXISTS sales.roster_alternative_sites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      location_id UUID,
      name VARCHAR(255) NOT NULL,
      address TEXT,
      latitude DECIMAL(10, 8),
      longitude DECIMAL(11, 8),
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    'ALTER TABLE sales.roster_alternative_sites ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
    `CREATE TABLE IF NOT EXISTS sales.roster_shifts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID,
      location_id UUID,
      alternative_site_id UUID,
      team_id UUID,
      shift_date DATE NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME NOT NULL,
      break_duration INTEGER DEFAULT 0,
      role VARCHAR(100),
      street_location TEXT,
      notes TEXT,
      status VARCHAR(50) DEFAULT 'scheduled',
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    'ALTER TABLE sales.roster_shifts ADD COLUMN IF NOT EXISTS alternative_site_id UUID',
    'ALTER TABLE sales.roster_shifts ADD COLUMN IF NOT EXISTS street_location TEXT',
    `CREATE TABLE IF NOT EXISTS sales.time_tracking (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID,
      shift_id UUID,
      clock_in_time TIMESTAMP,
      clock_out_time TIMESTAMP,
      clock_in_latitude DECIMAL(10, 8),
      clock_in_longitude DECIMAL(11, 8),
      clock_out_latitude DECIMAL(10, 8),
      clock_out_longitude DECIMAL(11, 8),
      break_start_time TIMESTAMP,
      break_end_time TIMESTAMP,
      total_break_minutes INTEGER DEFAULT 0,
      status VARCHAR(50) DEFAULT 'clocked_out',
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.leaderboard_embeds (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      token VARCHAR(96) NOT NULL,
      label VARCHAR(255),
      scope_type VARCHAR(20) DEFAULT 'all',
      scope_id UUID,
      is_active BOOLEAN DEFAULT true,
      created_by UUID,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.booth_sign_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      embed_id UUID REFERENCES sales.leaderboard_embeds(id) ON DELETE SET NULL,
      sign_in_time TIMESTAMP,
      sign_out_time TIMESTAMP,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.raffles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      draw_date DATE NOT NULL,
      status VARCHAR(50) DEFAULT 'draft',
      entry_period_days INTEGER DEFAULT 14,
      draw_delay_days INTEGER DEFAULT 3,
      repeat_frequency VARCHAR(32) DEFAULT 'none',
      created_by UUID,
      notes TEXT,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.raffle_prizes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      description VARCHAR(255) NOT NULL,
      value DECIMAL(12, 2) DEFAULT 0,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.raffle_entries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      sales_entry_id UUID REFERENCES sales.sales(id) ON DELETE SET NULL,
      entry_date DATE,
      base_entries INTEGER DEFAULT 0,
      bonus_entries INTEGER DEFAULT 0,
      total_entries INTEGER DEFAULT 0,
      created_by UUID,
      metadata JSONB DEFAULT '{}'::jsonb,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.raffle_draw_results (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      prize_id UUID REFERENCES sales.raffle_prizes(id) ON DELETE SET NULL,
      position INTEGER NOT NULL,
      winning_ticket INTEGER NOT NULL,
      total_tickets INTEGER NOT NULL,
      rng_seed TEXT,
      drawn_by UUID,
      drawn_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.incentive_acceptance (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      raffle_draw_result_id UUID NOT NULL REFERENCES sales.raffle_draw_results(id) ON DELETE CASCADE,
      accepted_terms BOOLEAN DEFAULT false,
      accepted_at TIMESTAMP,
      ip_address VARCHAR(64),
      user_agent TEXT,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.raffle_participant_terms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      accepted_terms BOOLEAN DEFAULT false,
      terms_version VARCHAR(32) DEFAULT 'v1.2',
      accepted_at TIMESTAMP,
      ip_address VARCHAR(64),
      user_agent TEXT,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.commission_terms_acceptance (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
      accepted_terms BOOLEAN DEFAULT false,
      terms_version VARCHAR(32) DEFAULT 'v1.0',
      accepted_at TIMESTAMP,
      ip_address VARCHAR(64),
      user_agent TEXT,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sales.audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type VARCHAR(100) NOT NULL,
      user_id UUID,
      metadata JSONB DEFAULT '{}'::jsonb,
      source_ip VARCHAR(64),
      entity_type VARCHAR(100),
      entity_id UUID,
      org_id VARCHAR(255) DEFAULT 'default',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    'ALTER TABLE sales.raffle_entries ADD COLUMN IF NOT EXISTS entry_date DATE',
    "ALTER TABLE sales.raffle_entries ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb",
    'ALTER TABLE sales.raffles ADD COLUMN IF NOT EXISTS notes TEXT',
    "ALTER TABLE sales.raffles ADD COLUMN IF NOT EXISTS repeat_frequency VARCHAR(32) DEFAULT 'none'",
    "ALTER TABLE sales.raffle_participant_terms ALTER COLUMN terms_version SET DEFAULT 'v1.2'",
    "ALTER TABLE sales.commission_terms_acceptance ALTER COLUMN terms_version SET DEFAULT 'v1.0'",
    "ALTER TABLE sales.contractors ADD COLUMN IF NOT EXISTS sales_role VARCHAR(64) DEFAULT 'junior_sales_representative'",
    `UPDATE sales.contractors
     SET sales_role = 'junior_sales_representative'
     WHERE COALESCE(employment_type, 'user') = 'employee'
       AND COALESCE(NULLIF(TRIM(sales_role), ''), '') = ''`,
    'ALTER TABLE sales.sales ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'sales' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.sales s
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE s.user_id IS NULL
           AND s.contractor_id IS NOT NULL
           AND c.id = s.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.kpi_indicators ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'kpi_indicators' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.kpi_indicators k
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE k.user_id IS NULL
           AND k.contractor_id IS NOT NULL
           AND c.id = k.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.questionnaire_responses ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'questionnaire_responses' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.questionnaire_responses qr
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE qr.user_id IS NULL
           AND qr.contractor_id IS NOT NULL
           AND c.id = qr.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.roster_shifts ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'roster_shifts' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.roster_shifts rs
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE rs.user_id IS NULL
           AND rs.contractor_id IS NOT NULL
           AND c.id = rs.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.time_tracking ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'time_tracking' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.time_tracking tt
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE tt.user_id IS NULL
           AND tt.contractor_id IS NOT NULL
           AND c.id = tt.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.booth_sign_sessions ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'booth_sign_sessions' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.booth_sign_sessions bss
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE bss.user_id IS NULL
           AND bss.contractor_id IS NOT NULL
           AND c.id = bss.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.raffle_entries ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'raffle_entries' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.raffle_entries re
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE re.user_id IS NULL
           AND re.contractor_id IS NOT NULL
           AND c.id = re.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.raffle_draw_results ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'raffle_draw_results' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.raffle_draw_results rdr
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE rdr.user_id IS NULL
           AND rdr.contractor_id IS NOT NULL
           AND c.id = rdr.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.incentive_acceptance ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'incentive_acceptance' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.incentive_acceptance ia
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE ia.user_id IS NULL
           AND ia.contractor_id IS NOT NULL
           AND c.id = ia.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.raffle_participant_terms ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'raffle_participant_terms' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.raffle_participant_terms rpt
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE rpt.user_id IS NULL
           AND rpt.contractor_id IS NOT NULL
           AND c.id = rpt.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'ALTER TABLE sales.commission_terms_acceptance ADD COLUMN IF NOT EXISTS user_id UUID',
    `DO $$
     BEGIN
       IF EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'sales' AND table_name = 'commission_terms_acceptance' AND column_name = 'contractor_id'
       ) THEN
         UPDATE sales.commission_terms_acceptance cta
         SET user_id = c.user_id
         FROM sales.contractors c
         WHERE cta.user_id IS NULL
           AND cta.contractor_id IS NOT NULL
           AND c.id = cta.contractor_id
           AND c.user_id IS NOT NULL;
       END IF;
     END
     $$`,
    'CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_org ON sales.push_subscriptions(user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_roster_locations_org ON sales.roster_locations(org_id)',
    'CREATE INDEX IF NOT EXISTS idx_roster_alt_sites_location_org ON sales.roster_alternative_sites(location_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_roster_shifts_org_date ON sales.roster_shifts(org_id, shift_date)',
    'CREATE INDEX IF NOT EXISTS idx_time_tracking_user_org ON sales.time_tracking(user_id, org_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_leaderboard_embeds_token_unique ON sales.leaderboard_embeds(token)',
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_embeds_org_active ON sales.leaderboard_embeds(org_id, is_active)',
    'CREATE INDEX IF NOT EXISTS idx_booth_sign_sessions_user_org ON sales.booth_sign_sessions(user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_booth_sign_sessions_embed_org ON sales.booth_sign_sessions(embed_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffles_org_status ON sales.raffles(org_id, status, draw_date)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_prizes_raffle_org ON sales.raffle_prizes(raffle_id, org_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_prizes_unique_position ON sales.raffle_prizes(raffle_id, position, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_entries_raffle_org ON sales.raffle_entries(raffle_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_entries_user_org ON sales.raffle_entries(user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_entries_sales_entry ON sales.raffle_entries(sales_entry_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_results_raffle_org ON sales.raffle_draw_results(raffle_id, org_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_results_unique_position ON sales.raffle_draw_results(raffle_id, position, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_incentive_acceptance_org ON sales.incentive_acceptance(org_id, user_id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_incentive_acceptance_unique_result ON sales.incentive_acceptance(raffle_draw_result_id, user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_participant_terms_org ON sales.raffle_participant_terms(org_id, user_id)',
    'CREATE INDEX IF NOT EXISTS idx_raffle_participant_terms_org_accepted ON sales.raffle_participant_terms(org_id, accepted_terms)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_participant_terms_unique_user ON sales.raffle_participant_terms(user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_commission_terms_org ON sales.commission_terms_acceptance(org_id, user_id)',
    'CREATE INDEX IF NOT EXISTS idx_commission_terms_org_accepted ON sales.commission_terms_acceptance(org_id, accepted_terms)',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_terms_unique_user ON sales.commission_terms_acceptance(user_id, org_id)',
    'CREATE INDEX IF NOT EXISTS idx_audit_logs_org_event_created ON sales.audit_logs(org_id, event_type, created_at)'
  ];

  for (const sql of statements) {
    const { error } = await query(sql);
    if (error) {
      return { data: null, error };
    }
  }

  return { data: true, error: null };
}

/**
 * Insert campaign
 */
async function insertCampaign(campaignData, orgId) {
  const keys = Object.keys(campaignData);
  const values = Object.values(campaignData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.campaigns (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update campaign
 */
async function updateCampaign(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.campaigns SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Insert team
 */
async function insertTeam(teamData, orgId) {
  const keys = Object.keys(teamData);
  const values = Object.values(teamData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.teams (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update team
 */
async function updateTeam(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.teams SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Insert sale
 */
async function insertSale(saleData, orgId) {
  const salesColumns = await getSalesTableColumns('sales');
  const hasUserId = salesColumns.has('user_id');
  const hasContractorId = salesColumns.has('contractor_id');

  const payload = { ...saleData };
  const incomingIdentity = payload.user_id || payload.contractor_id || null;

  if (incomingIdentity) {
    const resolvedIds = await resolveProfileAndAuthUserIds(incomingIdentity, orgId);

    if (hasUserId) {
      payload.user_id = payload.user_id
        || resolvedIds.authUserId
        || resolvedIds.contractorId
        || String(incomingIdentity);
    }

    if (hasContractorId) {
      payload.contractor_id = payload.contractor_id
        || resolvedIds.contractorId
        || resolvedIds.authUserId
        || String(incomingIdentity);
    }
  }

  if (!hasUserId) {
    delete payload.user_id;
  }

  if (!hasContractorId) {
    delete payload.contractor_id;
  }

  const keys = Object.keys(payload);
  const values = Object.values(payload);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.sales (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Insert user
 */
async function insertUser(userData, orgId) {
  const keys = Object.keys(userData);
  const isAuthUser = keys.includes('password_hash') || keys.includes('role') || keys.includes('full_name');
  const values = Object.values(userData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const table = isAuthUser ? 'sales.users' : 'sales.contractors';
  const sql = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update user
 */
async function updateUser(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const isAuthUser = keys.includes('password_hash') || keys.includes('full_name') || keys.includes('role');
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const table = isAuthUser ? 'sales.users' : 'sales.contractors';
  const sql = `UPDATE ${table} SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Select sub-admins
 */
async function selectSubAdmins(orgId) {
  return query(
    "SELECT * FROM sales.users WHERE role = 'subadmin' AND org_id = $1 ORDER BY full_name ASC",
    [orgId]
  );
}

/**
 * Select owner users within org
 */
async function selectOwnerUsersByOrg(orgId) {
  return query(
    "SELECT id, email, full_name, role, org_id FROM sales.users WHERE role = 'owner' AND org_id = $1 ORDER BY COALESCE(NULLIF(full_name, ''), email) ASC",
    [orgId]
  );
}

/**
 * Get signed URL for user contract file
 */
async function getUserContractUrl(filePath) {
  if (!filePath) return null;
  return await getSignedUrl(CONTRACTOR_BUCKET, filePath);
}

/**
 * Get signed URL for campaign contract file
 */
async function getCampaignContractUrl(filePath) {
  if (!filePath) return null;
  return await getSignedUrl(CAMPAIGN_BUCKET, filePath);
}

/**
 * Upload user contract file
 */
async function uploadUserContract(filename, buffer, mimetype) {
  try {
    const key = await uploadFile(CONTRACTOR_BUCKET, filename, buffer, mimetype);
    return { data: key, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

/**
 * Upload campaign contract file
 */
async function uploadCampaignContract(filename, buffer, mimetype) {
  try {
    const key = await uploadFile(CAMPAIGN_BUCKET, filename, buffer, mimetype);
    return { data: key, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

/**
 * Select KPI indicators for a user
 */
async function selectKpiIndicators(userId, orgId) {
  return query(
    'SELECT * FROM sales.kpi_indicators WHERE user_id = $1 AND org_id = $2 AND is_active = true ORDER BY created_at ASC',
    [userId, orgId]
  );
}

/**
 * Select primary KPI indicator (total_dollars) for a user
 */
async function selectPrimaryKpi(userId, orgId) {
  return query(
    'SELECT * FROM sales.kpi_indicators WHERE user_id = $1 AND org_id = $2 AND indicator_type = $3 AND is_active = true LIMIT 1',
    [userId, orgId, 'total_dollars']
  );
}

/**
 * Insert KPI indicator
 */
async function insertKpiIndicator(indicatorData, userId, orgId) {
  const keys = Object.keys(indicatorData);
  const values = Object.values(indicatorData);
  
  keys.push('user_id', 'org_id');
  values.push(userId, orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.kpi_indicators (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update KPI indicator
 */
async function updateKpiIndicator(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.kpi_indicators SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Deactivate KPI indicator
 */
async function deactivateKpiIndicator(id, orgId) {
  return query(
    'UPDATE sales.kpi_indicators SET is_active = false, updated_at = NOW() WHERE id = $1 AND org_id = $2 RETURNING *',
    [id, orgId]
  );
}

// ========== QUESTIONNAIRE FUNCTIONS ==========

/**
 * Select all questionnaire templates
 */
async function selectQuestionnaireTemplates(orgId) {
  return query(
    'SELECT * FROM sales.questionnaire_templates WHERE org_id = $1 AND is_active = true ORDER BY name ASC',
    [orgId]
  );
}

/**
 * Select questionnaire template by ID
 */
async function selectQuestionnaireTemplateById(id, orgId) {
  return query(
    'SELECT * FROM sales.questionnaire_templates WHERE id = $1 AND org_id = $2',
    [id, orgId]
  );
}

/**
 * Insert questionnaire template
 */
async function insertQuestionnaireTemplate(templateData, orgId) {
  const keys = Object.keys(templateData);
  const values = Object.values(templateData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.questionnaire_templates (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update questionnaire template
 */
async function updateQuestionnaireTemplate(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.questionnaire_templates SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Select questionnaire responses
 */
async function selectQuestionnaireResponses(orgId, userId = null, dateStart = null, dateEnd = null) {
  let sql = 'SELECT qr.*, c.legal_name, qt.name as template_name FROM sales.questionnaire_responses qr LEFT JOIN sales.contractors c ON qr.user_id = c.id LEFT JOIN sales.questionnaire_templates qt ON qr.template_id = qt.id WHERE qr.org_id = $1';
  const params = [orgId];
  let paramCount = 2;

  if (userId) {
    sql += ` AND qr.user_id = $${paramCount}`;
    params.push(userId);
    paramCount++;
  }

  if (dateStart) {
    sql += ` AND qr.submission_date >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEnd) {
    sql += ` AND qr.submission_date < $${paramCount}`;
    params.push(dateEnd);
    paramCount++;
  }

  sql += ' ORDER BY qr.submission_date DESC, qr.created_at DESC';

  return query(sql, params);
}

/**
 * Insert questionnaire response
 */
async function insertQuestionnaireResponse(responseData, orgId) {
  const keys = Object.keys(responseData);
  const values = Object.values(responseData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.questionnaire_responses (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

// ========== PUSH NOTIFICATION FUNCTIONS ==========

/**
 * Insert push subscription
 */
async function insertPushSubscription(userId, endpoint, keys, orgId) {
  return query(
    'INSERT INTO sales.push_subscriptions (user_id, endpoint, keys, org_id) VALUES ($1, $2, $3, $4) ON CONFLICT (endpoint) DO UPDATE SET keys = $3, updated_at = NOW() RETURNING *',
    [userId, endpoint, JSON.stringify(keys), orgId]
  );
}

/**
 * Get push subscriptions for user
 */
async function selectPushSubscriptionsByUser(userId, orgId) {
  return query(
    'SELECT * FROM sales.push_subscriptions WHERE user_id = $1 AND org_id = $2',
    [userId, orgId]
  );
}

/**
 * Delete push subscription
 */
async function deletePushSubscription(endpoint, userId, orgId) {
  return query(
    'DELETE FROM sales.push_subscriptions WHERE endpoint = $1 AND user_id = $2 AND org_id = $3',
    [endpoint, userId, orgId]
  );
}

// ========== ROSTER FUNCTIONS ==========

/**
 * Select roster locations
 */
async function selectRosterLocations(orgId) {
  return query(
    'SELECT * FROM sales.roster_locations WHERE org_id = $1 ORDER BY name ASC',
    [orgId]
  );
}

/**
 * Insert roster location
 */
async function insertRosterLocation(locationData, orgId) {
  const keys = Object.keys(locationData);
  const values = Object.values(locationData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.roster_locations (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update roster location
 */
async function updateRosterLocation(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.roster_locations SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Select roster shifts
 */
async function selectRosterShifts(orgId, userId = null, dateStart = null, dateEnd = null) {
  let sql = 'SELECT rs.*, c.legal_name, rl.name as location_name, rl.address as location_address FROM sales.roster_shifts rs LEFT JOIN sales.contractors c ON rs.user_id = c.id LEFT JOIN sales.roster_locations rl ON rs.location_id = rl.id WHERE rs.org_id = $1';
  const params = [orgId];
  let paramCount = 2;

  if (userId) {
    sql += ` AND rs.user_id = $${paramCount}`;
    params.push(userId);
    paramCount++;
  }

  if (dateStart) {
    sql += ` AND rs.shift_date >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEnd) {
    sql += ` AND rs.shift_date <= $${paramCount}`;
    params.push(dateEnd);
    paramCount++;
  }

  sql += ' ORDER BY rs.shift_date ASC, rs.start_time ASC';

  return query(sql, params);
}

/**
 * Select single roster shift by ID
 */
async function selectRosterShiftById(id, orgId) {
  return query(
    'SELECT rs.*, rl.location_type FROM sales.roster_shifts rs LEFT JOIN sales.roster_locations rl ON rs.location_id = rl.id WHERE rs.id = $1 AND rs.org_id = $2',
    [id, orgId]
  );
}

/**
 * Insert roster shift
 */
async function insertRosterShift(shiftData, orgId) {
  const keys = Object.keys(shiftData);
  const values = Object.values(shiftData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.roster_shifts (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update roster shift
 */
async function updateRosterShift(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.roster_shifts SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Delete roster shift
 */
async function deleteRosterShift(id, orgId) {
  return query(
    'DELETE FROM sales.roster_shifts WHERE id = $1 AND org_id = $2 RETURNING *',
    [id, orgId]
  );
}

/**
 * Select alternative sites for a location
 */
async function selectAlternativeSites(locationId, orgId) {
  return query(
    'SELECT * FROM sales.roster_alternative_sites WHERE location_id = $1 AND org_id = $2 ORDER BY name ASC',
    [locationId, orgId]
  );
}

/**
 * Insert alternative site
 */
async function insertAlternativeSite(siteData, orgId) {
  const keys = Object.keys(siteData);
  const values = Object.values(siteData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.roster_alternative_sites (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Delete alternative site
 */
async function deleteAlternativeSite(id, orgId) {
  return query(
    'DELETE FROM sales.roster_alternative_sites WHERE id = $1 AND org_id = $2 RETURNING *',
    [id, orgId]
  );
}

/**
 * Get active time tracking for user
 */
async function getActiveTimeTracking(userId, orgId) {
  const columns = await getSalesTableColumns('time_tracking');
  const userFilterSql = buildUserIdFilterSql(columns, '$1');

  return query(
    `SELECT *
     FROM sales.time_tracking
     WHERE ${userFilterSql}
       AND org_id = $2
       AND status != 'clocked_out'
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId, orgId]
  );
}

/**
 * Get time tracking by shift
 */
async function getTimeTrackingByShift(shiftId, orgId) {
  return query(
    'SELECT * FROM sales.time_tracking WHERE shift_id = $1 AND org_id = $2 ORDER BY created_at DESC LIMIT 1',
    [shiftId, orgId]
  );
}

/**
 * Insert time tracking record
 */
async function insertTimeTracking(trackingData, orgId) {
  const columns = await getSalesTableColumns('time_tracking');
  const payload = { ...trackingData };

  if (payload.user_id && columns.has('contractor_id') && !payload.contractor_id) {
    payload.contractor_id = payload.user_id;
  }

  if (payload.contractor_id && columns.has('user_id') && !payload.user_id) {
    payload.user_id = payload.contractor_id;
  }

  const keys = Object.keys(payload);
  const values = Object.values(payload);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.time_tracking (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

/**
 * Update time tracking record
 */
async function updateTimeTracking(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.time_tracking SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

/**
 * Get today's time tracking for user
 */
async function getTodayTimeTracking(userId, orgId) {
  const columns = await getSalesTableColumns('time_tracking');
  const userFilterSql = buildUserIdFilterSql(columns, '$1');

  return query(
    `SELECT *
     FROM sales.time_tracking
     WHERE ${userFilterSql}
       AND org_id = $2
       AND DATE(created_at) = CURRENT_DATE
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId, orgId]
  );
}

async function selectLeaderboardEmbedsByOrg(orgId) {
  return query(
    `SELECT *
     FROM sales.leaderboard_embeds
     WHERE org_id = $1
     ORDER BY created_at DESC`,
    [orgId]
  );
}

async function selectLeaderboardEmbedByToken(token) {
  return query(
    `SELECT *
     FROM sales.leaderboard_embeds
     WHERE token = $1
       AND is_active = true
     LIMIT 1`,
    [token]
  );
}

async function insertLeaderboardEmbed(embedData, orgId) {
  const keys = Object.keys(embedData);
  const values = Object.values(embedData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.leaderboard_embeds (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function updateLeaderboardEmbed(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.leaderboard_embeds SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

async function insertBoothSignSession(sessionData, orgId) {
  const columns = await getSalesTableColumns('booth_sign_sessions');
  const payload = { ...sessionData };

  if (payload.user_id && columns.has('contractor_id') && !payload.contractor_id) {
    payload.contractor_id = payload.user_id;
  }

  if (payload.contractor_id && columns.has('user_id') && !payload.user_id) {
    payload.user_id = payload.contractor_id;
  }

  const keys = Object.keys(payload);
  const values = Object.values(payload);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.booth_sign_sessions (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function getActiveBoothSignSession(userId, orgId) {
  const columns = await getSalesTableColumns('booth_sign_sessions');
  const userFilterSql = buildUserIdFilterSql(columns, '$1');

  return query(
    `SELECT *
     FROM sales.booth_sign_sessions
     WHERE ${userFilterSql}
       AND org_id = $2
       AND sign_in_time IS NOT NULL
       AND sign_out_time IS NULL
     ORDER BY sign_in_time DESC
     LIMIT 1`,
    [userId, orgId]
  );
}

async function updateBoothSignSession(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.booth_sign_sessions SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

async function selectBoothSignActivity(userIds, orgId, dateStart = null, dateEndExclusive = null) {
  if (!userIds || userIds.length === 0) {
    return { data: [], error: null };
  }

  const columns = await getSalesTableColumns('booth_sign_sessions');
  const userSelectSql = buildUserIdSelectSql(columns);
  const userFilterSql = buildUserIdFilterSql(columns, '$2');

  let sql = `
    SELECT
      ${userSelectSql} AS user_id,
      MIN(sign_in_time) AS booth_first_sign_in,
      MAX(sign_out_time) AS booth_last_sign_out
    FROM sales.booth_sign_sessions
    WHERE org_id = $1
      AND ${userFilterSql.replaceAll('$2', 'ANY($2::uuid[])')}
  `;
  const params = [orgId, userIds];
  let paramCount = 3;

  if (dateStart) {
    sql += ` AND sign_in_time >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEndExclusive) {
    sql += ` AND sign_in_time < $${paramCount}`;
    params.push(dateEndExclusive);
    paramCount++;
  }

  sql += ` GROUP BY ${userSelectSql}`;

  return query(sql, params);
}

async function selectTimeTrackingActivity(userIds, orgId, dateStart = null, dateEndExclusive = null) {
  if (!userIds || userIds.length === 0) {
    return { data: [], error: null };
  }

  const columns = await getSalesTableColumns('time_tracking');
  const userSelectSql = buildUserIdSelectSql(columns);
  const userFilterSql = buildUserIdFilterSql(columns, '$2');

  let sql = `
    SELECT
      ${userSelectSql} AS user_id,
      MIN(clock_in_time) AS first_day_start,
      MAX(clock_out_time) AS last_day_end
    FROM sales.time_tracking
    WHERE org_id = $1
      AND ${userFilterSql.replaceAll('$2', 'ANY($2::uuid[])')}
  `;
  const params = [orgId, userIds];
  let paramCount = 3;

  if (dateStart) {
    sql += ` AND clock_in_time >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEndExclusive) {
    sql += ` AND clock_in_time < $${paramCount}`;
    params.push(dateEndExclusive);
    paramCount++;
  }

  sql += ` GROUP BY ${userSelectSql}`;

  return query(sql, params);
}

/**
 * Get shifts for team in date range
 */
async function selectShiftsByTeam(teamId, orgId, dateStart, dateEnd) {
  let sql = 'SELECT rs.*, c.legal_name, rl.name as location_name, rl.location_type, rl.latitude, rl.longitude, rl.geofence_radius FROM sales.roster_shifts rs LEFT JOIN sales.contractors c ON rs.user_id = c.id LEFT JOIN sales.roster_locations rl ON rs.location_id = rl.id WHERE rs.org_id = $1 AND rs.team_id = $2';
  const params = [orgId, teamId];
  let paramCount = 3;

  if (dateStart) {
    sql += ` AND rs.shift_date >= $${paramCount}`;
    params.push(dateStart);
    paramCount++;
  }

  if (dateEnd) {
    sql += ` AND rs.shift_date <= $${paramCount}`;
    params.push(dateEnd);
    paramCount++;
  }

  sql += ' ORDER BY rs.shift_date ASC, rs.start_time ASC';

  return query(sql, params);
}

/**
 * Get user's shift for specific date
 */
async function getUserShiftForDate(userId, date, orgId) {
  return query(
    'SELECT rs.*, rl.name as location_name, rl.location_type, rl.latitude, rl.longitude, rl.geofence_radius, rl.address FROM sales.roster_shifts rs LEFT JOIN sales.roster_locations rl ON rs.location_id = rl.id WHERE rs.user_id = $1 AND rs.shift_date = $2 AND rs.org_id = $3 LIMIT 1',
    [userId, date, orgId]
  );
}

// ========== RAFFLE FUNCTIONS ==========

async function selectRaffleParticipantTerms(userId, orgId) {
  return query(
    `SELECT *
     FROM sales.raffle_participant_terms rpt
     LEFT JOIN sales.contractors c
       ON c.id = rpt.contractor_id
      AND c.org_id = rpt.org_id
     WHERE rpt.org_id = $2
       AND (
         rpt.user_id = $1
         OR rpt.contractor_id = $1
         OR c.user_id = $1
       )
     ORDER BY rpt.updated_at DESC NULLS LAST, rpt.created_at DESC
     LIMIT 1`,
    [userId, orgId]
  );
}

async function selectAcceptedRaffleParticipantIds(orgId) {
  return query(
    `SELECT DISTINCT COALESCE(u.id, c.user_id, rpt.user_id) AS user_id
     FROM sales.raffle_participant_terms rpt
     LEFT JOIN sales.contractors c
       ON c.id = rpt.contractor_id
      AND c.org_id = rpt.org_id
     LEFT JOIN sales.users u
       ON u.id = rpt.user_id
      AND u.org_id = rpt.org_id
     WHERE rpt.org_id = $1
       AND rpt.accepted_terms = true
       AND COALESCE(u.id, c.user_id, rpt.user_id) IS NOT NULL`,
    [orgId]
  );
}

async function upsertRaffleParticipantTerms(data, orgId) {
  const acceptedTerms = data.accepted_terms === true;
  const acceptedAt = acceptedTerms ? data.accepted_at || new Date().toISOString() : null;
  const contractorId = data.contractor_id || data.user_id;
  const authUserId = data.user_id || null;

  return query(
    `INSERT INTO sales.raffle_participant_terms (
      contractor_id,
      user_id,
      accepted_terms,
      terms_version,
      accepted_at,
      ip_address,
      user_agent,
      org_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (contractor_id, org_id)
    DO UPDATE SET
      user_id = EXCLUDED.user_id,
      accepted_terms = EXCLUDED.accepted_terms,
      terms_version = EXCLUDED.terms_version,
      accepted_at = EXCLUDED.accepted_at,
      ip_address = EXCLUDED.ip_address,
      user_agent = EXCLUDED.user_agent,
      updated_at = NOW()
    RETURNING *`,
    [
      contractorId,
      authUserId,
      acceptedTerms,
      data.terms_version || 'v1.2',
      acceptedAt,
      data.ip_address || null,
      data.user_agent || null,
      orgId,
    ]
  );
}

async function selectCommissionTermsAcceptance(userId, orgId) {
  return query(
    `SELECT *
     FROM sales.commission_terms_acceptance
     WHERE user_id = $1
       AND org_id = $2
     LIMIT 1`,
    [userId, orgId]
  );
}

async function upsertCommissionTermsAcceptance(data, orgId) {
  const acceptedTerms = data.accepted_terms === true;
  const acceptedAt = acceptedTerms ? data.accepted_at || new Date().toISOString() : null;

  return query(
    `INSERT INTO sales.commission_terms_acceptance (
      user_id,
      accepted_terms,
      terms_version,
      accepted_at,
      ip_address,
      user_agent,
      org_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (user_id, org_id)
    DO UPDATE SET
      accepted_terms = EXCLUDED.accepted_terms,
      terms_version = EXCLUDED.terms_version,
      accepted_at = EXCLUDED.accepted_at,
      ip_address = EXCLUDED.ip_address,
      user_agent = EXCLUDED.user_agent,
      updated_at = NOW()
    RETURNING *`,
    [
      data.user_id,
      acceptedTerms,
      data.terms_version || 'v1.0',
      acceptedAt,
      data.ip_address || null,
      data.user_agent || null,
      orgId,
    ]
  );
}

async function selectRafflesByOrg(orgId, options = {}) {
  let sql = 'SELECT * FROM sales.raffles WHERE org_id = $1';
  const params = [orgId];
  let paramCount = 2;

  if (options.status) {
    sql += ` AND status = $${paramCount}`;
    params.push(options.status);
    paramCount++;
  }

  if (options.activeOnDate) {
    sql += ` AND start_date <= $${paramCount} AND end_date >= $${paramCount}`;
    params.push(options.activeOnDate);
    paramCount++;
  }

  sql += ' ORDER BY draw_date DESC, created_at DESC';
  return query(sql, params);
}

async function selectRaffleById(id, orgId) {
  return query(
    'SELECT * FROM sales.raffles WHERE id = $1 AND org_id = $2 LIMIT 1',
    [id, orgId]
  );
}

async function insertRaffle(raffleData, orgId) {
  const keys = Object.keys(raffleData);
  const values = Object.values(raffleData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.raffles (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function updateRaffle(id, orgId, updateData) {
  const keys = Object.keys(updateData);
  const values = Object.values(updateData);

  const setClauses = keys.map((key, i) => `${key} = $${i + 1}`).join(', ');
  const sql = `UPDATE sales.raffles SET ${setClauses}, updated_at = NOW() WHERE id = $${keys.length + 1} AND org_id = $${keys.length + 2} RETURNING *`;

  values.push(id, orgId);
  return query(sql, values);
}

async function selectRafflePrizes(raffleId, orgId) {
  return query(
    'SELECT * FROM sales.raffle_prizes WHERE raffle_id = $1 AND org_id = $2 ORDER BY position ASC',
    [raffleId, orgId]
  );
}

async function insertRafflePrize(prizeData, orgId) {
  const keys = Object.keys(prizeData);
  const values = Object.values(prizeData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.raffle_prizes (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function deleteRafflePrize(id, raffleId, orgId) {
  return query(
    'DELETE FROM sales.raffle_prizes WHERE id = $1 AND raffle_id = $2 AND org_id = $3 RETURNING *',
    [id, raffleId, orgId]
  );
}

async function clearRaffleEntries(raffleId, orgId) {
  return query(
    'DELETE FROM sales.raffle_entries WHERE raffle_id = $1 AND org_id = $2',
    [raffleId, orgId]
  );
}

async function insertRaffleEntry(entryData, orgId) {
  const keys = Object.keys(entryData);
  const values = Object.values(entryData).map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v));
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.raffle_entries (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function selectRaffleLeaderboard(raffleId, orgId) {
  return query(
    `SELECT
      c.id AS user_id,
      c.legal_name,
      COALESCE(SUM(re.total_entries), 0)::int AS total_entries,
      COALESCE(SUM(re.base_entries), 0)::int AS base_entries,
      COALESCE(SUM(re.bonus_entries), 0)::int AS bonus_entries
    FROM sales.raffle_entries re
    JOIN sales.contractors c ON c.id = re.user_id AND c.org_id = re.org_id
    WHERE re.raffle_id = $1
      AND re.org_id = $2
    GROUP BY c.id, c.legal_name
    ORDER BY total_entries DESC, c.legal_name ASC`,
    [raffleId, orgId]
  );
}

async function selectRaffleEligibleEntries(raffleId, orgId) {
  return query(
    `SELECT
      re.user_id,
      c.legal_name,
      COALESCE(SUM(re.total_entries), 0)::int AS total_entries
    FROM sales.raffle_entries re
    JOIN sales.contractors c ON c.id = re.user_id AND c.org_id = re.org_id
    WHERE re.raffle_id = $1
      AND re.org_id = $2
      AND COALESCE(c.is_terminated, false) = false
    GROUP BY re.user_id, c.legal_name
    HAVING COALESCE(SUM(re.total_entries), 0) > 0
    ORDER BY total_entries DESC, c.legal_name ASC`,
    [raffleId, orgId]
  );
}

async function insertRaffleDrawResult(drawData, orgId) {
  const keys = Object.keys(drawData);
  const values = Object.values(drawData);
  keys.push('org_id');
  values.push(orgId);

  const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
  const sql = `INSERT INTO sales.raffle_draw_results (${keys.join(', ')}) VALUES (${placeholders}) RETURNING *`;

  return query(sql, values);
}

async function selectRaffleDrawResults(raffleId, orgId) {
  return query(
    `SELECT
      d.*,
      c.legal_name,
      p.description AS prize_description,
      p.value AS prize_value
    FROM sales.raffle_draw_results d
    LEFT JOIN sales.contractors c ON c.id = d.user_id AND c.org_id = d.org_id
    LEFT JOIN sales.raffle_prizes p ON p.id = d.prize_id AND p.org_id = d.org_id
    WHERE d.raffle_id = $1
      AND d.org_id = $2
    ORDER BY d.position ASC`,
    [raffleId, orgId]
  );
}

async function selectRaffleHistory(orgId, options = {}) {
  const limit = Math.max(parseInt(options.limit || '100', 10) || 100, 1);

  return query(
    `SELECT
      d.id,
      d.raffle_id,
      r.name AS raffle_name,
      r.draw_date,
      d.position,
      d.winning_ticket,
      d.total_tickets,
      d.drawn_at,
      d.user_id,
      c.legal_name,
      p.description AS prize_description,
      p.value AS prize_value,
      ia.accepted_terms,
      ia.accepted_at
    FROM sales.raffle_draw_results d
    JOIN sales.raffles r ON r.id = d.raffle_id AND r.org_id = d.org_id
    LEFT JOIN sales.contractors c ON c.id = d.user_id AND c.org_id = d.org_id
    LEFT JOIN sales.raffle_prizes p ON p.id = d.prize_id AND p.org_id = d.org_id
    LEFT JOIN sales.incentive_acceptance ia
      ON ia.raffle_draw_result_id = d.id
     AND ia.user_id = d.user_id
     AND ia.org_id = d.org_id
    WHERE d.org_id = $1
    ORDER BY r.draw_date DESC, d.position ASC, d.drawn_at DESC
    LIMIT $2`,
    [orgId, limit]
  );
}

async function selectUserIncentiveResults(userId, orgId) {
  return query(
    `SELECT
      d.id,
      d.raffle_id,
      r.name AS raffle_name,
      r.draw_date,
      d.position,
      d.winning_ticket,
      d.total_tickets,
      d.drawn_at,
      p.description AS prize_description,
      p.value AS prize_value,
      COALESCE(ia.accepted_terms, false) AS accepted_terms,
      ia.accepted_at
    FROM sales.raffle_draw_results d
    JOIN sales.raffles r ON r.id = d.raffle_id AND r.org_id = d.org_id
    LEFT JOIN sales.raffle_prizes p ON p.id = d.prize_id AND p.org_id = d.org_id
    LEFT JOIN sales.incentive_acceptance ia
      ON ia.raffle_draw_result_id = d.id
     AND ia.user_id = d.user_id
     AND ia.org_id = d.org_id
    WHERE d.user_id = $1
      AND d.org_id = $2
    ORDER BY r.draw_date DESC, d.position ASC`,
    [userId, orgId]
  );
}

async function selectUserIncentiveResultById(userId, drawResultId, orgId) {
  return query(
    `SELECT
      d.id,
      d.user_id,
      d.raffle_id,
      d.position,
      d.winning_ticket,
      d.total_tickets,
      d.org_id,
      r.name AS raffle_name,
      p.description AS prize_description,
      p.value AS prize_value,
      COALESCE(ia.accepted_terms, false) AS accepted_terms,
      ia.accepted_at
    FROM sales.raffle_draw_results d
    JOIN sales.raffles r ON r.id = d.raffle_id AND r.org_id = d.org_id
    LEFT JOIN sales.raffle_prizes p ON p.id = d.prize_id AND p.org_id = d.org_id
    LEFT JOIN sales.incentive_acceptance ia
      ON ia.raffle_draw_result_id = d.id
     AND ia.user_id = d.user_id
     AND ia.org_id = d.org_id
    WHERE d.id = $1
      AND d.user_id = $2
      AND d.org_id = $3
    LIMIT 1`,
    [drawResultId, userId, orgId]
  );
}

async function upsertIncentiveAcceptance(data, orgId) {
  const acceptedTerms = data.accepted_terms === true;
  const acceptedAt = acceptedTerms ? data.accepted_at || new Date().toISOString() : null;

  return query(
    `INSERT INTO sales.incentive_acceptance (
      user_id,
      raffle_draw_result_id,
      accepted_terms,
      accepted_at,
      ip_address,
      user_agent,
      org_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (raffle_draw_result_id, user_id, org_id)
    DO UPDATE SET
      accepted_terms = EXCLUDED.accepted_terms,
      accepted_at = EXCLUDED.accepted_at,
      ip_address = EXCLUDED.ip_address,
      user_agent = EXCLUDED.user_agent,
      updated_at = NOW()
    RETURNING *`,
    [
      data.user_id,
      data.raffle_draw_result_id,
      acceptedTerms,
      acceptedAt,
      data.ip_address || null,
      data.user_agent || null,
      orgId,
    ]
  );
}

async function insertAuditLog(logData, orgId) {
  return query(
    `INSERT INTO sales.audit_logs (
      event_type,
      user_id,
      metadata,
      source_ip,
      entity_type,
      entity_id,
      org_id
    ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
    RETURNING *`,
    [
      logData.event_type,
      logData.user_id || null,
      JSON.stringify(logData.metadata || {}),
      logData.source_ip || null,
      logData.entity_type || null,
      logData.entity_id || null,
      orgId,
    ]
  );
}

module.exports = {
  query,
  withOrgScope,
  selectUserByEmail,
  selectUserById,
  selectUsersByOrg,
  selectUserById,
  selectCampaignsByOrg,
  selectCampaignById,
  selectTeamsByOrg,
  selectTeamById,
  selectSalesByOrg,
  selectUserByUserId,
  insertUser,
  updateUser,
  terminateUser,
  deleteEmployeeById,
  ensureUserTerminationColumns,
  ensureOperationalTables,
  insertCampaign,
  updateCampaign,
  insertTeam,
  updateTeam,
  insertSale,
  insertUser,
  updateUser,
  selectSubAdmins,
  selectOwnerUsersByOrg,
  getUserContractUrl,
  getCampaignContractUrl,
  uploadUserContract,
  uploadCampaignContract,
  selectKpiIndicators,
  selectPrimaryKpi,
  insertKpiIndicator,
  updateKpiIndicator,
  deactivateKpiIndicator,
  // Questionnaire functions
  selectQuestionnaireTemplates,
  selectQuestionnaireTemplateById,
  insertQuestionnaireTemplate,
  updateQuestionnaireTemplate,
  selectQuestionnaireResponses,
  insertQuestionnaireResponse,
  // Push notification functions
  insertPushSubscription,
  selectPushSubscriptionsByUser,
  deletePushSubscription,
  // Roster functions
  selectRosterLocations,
  insertRosterLocation,
  updateRosterLocation,
  selectRosterShifts,
  selectRosterShiftById,
  insertRosterShift,
  updateRosterShift,
  deleteRosterShift,
  selectAlternativeSites,
  insertAlternativeSite,
  deleteAlternativeSite,
  // Time tracking functions
  getActiveTimeTracking,
  getTimeTrackingByShift,
  insertTimeTracking,
  updateTimeTracking,
  getTodayTimeTracking,
  selectLeaderboardEmbedsByOrg,
  selectLeaderboardEmbedByToken,
  insertLeaderboardEmbed,
  updateLeaderboardEmbed,
  insertBoothSignSession,
  getActiveBoothSignSession,
  updateBoothSignSession,
  selectBoothSignActivity,
  selectTimeTrackingActivity,
  selectShiftsByTeam,
  getUserShiftForDate,
  // Raffle functions
  selectRaffleParticipantTerms,
  selectAcceptedRaffleParticipantIds,
  upsertRaffleParticipantTerms,
  selectCommissionTermsAcceptance,
  upsertCommissionTermsAcceptance,
  selectRafflesByOrg,
  selectRaffleById,
  insertRaffle,
  updateRaffle,
  selectRafflePrizes,
  insertRafflePrize,
  deleteRafflePrize,
  clearRaffleEntries,
  insertRaffleEntry,
  selectRaffleLeaderboard,
  selectRaffleEligibleEntries,
  insertRaffleDrawResult,
  selectRaffleDrawResults,
  selectRaffleHistory,
  selectUserIncentiveResults,
  selectUserIncentiveResultById,
  upsertIncentiveAcceptance,
  insertAuditLog
};
