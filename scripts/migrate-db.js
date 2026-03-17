// scripts/migrate-db.js
// Database schema creation script for RDS PostgreSQL

require('dotenv').config();

const { pool } = require('../lib/db');

const schema = `
-- Create sales schema
CREATE SCHEMA IF NOT EXISTS sales;

-- Create org_id enum for multi-tenant support
CREATE TYPE sales.user_role AS ENUM ('admin', 'subadmin', 'owner', 'user');

-- Users table
CREATE TABLE IF NOT EXISTS sales.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role sales.user_role NOT NULL DEFAULT 'user',
  full_name VARCHAR(255),
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Teams table
CREATE TABLE IF NOT EXISTS sales.teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  campaign_id UUID,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Campaigns table
CREATE TABLE IF NOT EXISTS sales.campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  campaign_multiply DECIMAL(10, 4) DEFAULT 0,
  campaign_bond_percentage DECIMAL(10, 4) DEFAULT 0,
  start_date DATE,
  end_date DATE,
  owner_user_id UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  owner_business_name VARCHAR(255),
  owner_email VARCHAR(255),
  owner_contract_file VARCHAR(1024),
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Users/Employees table
CREATE TABLE IF NOT EXISTS sales.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  team_id UUID REFERENCES sales.teams(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES sales.campaigns(id) ON DELETE SET NULL,
  legal_name VARCHAR(255) NOT NULL,
  abn VARCHAR(255),
  address TEXT,
  email VARCHAR(255),
  phone VARCHAR(20),
  start_date DATE,
  bank_account_name VARCHAR(255),
  bank_bsb VARCHAR(10),
  bank_account_number VARCHAR(20),
  compensation DECIMAL(10, 4) DEFAULT 0,
  bond_percentage DECIMAL(10, 4) DEFAULT 0,
  hourly_rate DECIMAL(10, 4) DEFAULT 0,
  employment_type VARCHAR(50) DEFAULT 'user',
  is_terminated BOOLEAN DEFAULT false,
  terminated_at TIMESTAMP,
  termination_note TEXT,
  contract_file VARCHAR(1024),
  kpi_label VARCHAR(255),
  kpi_target DECIMAL(10, 4) DEFAULT 0,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Sales table
CREATE TABLE IF NOT EXISTS sales.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  type VARCHAR(50) DEFAULT 'sale',
  applied_to VARCHAR(50) DEFAULT 'sales',
  amount DECIMAL(10, 4) NOT NULL DEFAULT 0,
  sales_count INTEGER,
  note TEXT,
  hours_worked DECIMAL(10, 2) DEFAULT 0,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Backfill compatibility for existing databases created before sales_count existed
ALTER TABLE sales.sales
  ADD COLUMN IF NOT EXISTS sales_count INTEGER;

-- Backfill compatibility for existing databases missing user termination columns
ALTER TABLE sales.users
  ADD COLUMN IF NOT EXISTS is_terminated BOOLEAN DEFAULT false;

ALTER TABLE sales.users
  ADD COLUMN IF NOT EXISTS terminated_at TIMESTAMP;

ALTER TABLE sales.users
  ADD COLUMN IF NOT EXISTS termination_note TEXT;

-- KPI indicators table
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

-- Questionnaire templates table
CREATE TABLE IF NOT EXISTS sales.questionnaire_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  questions JSONB NOT NULL,
  is_active BOOLEAN DEFAULT true,
  trigger_time TIME DEFAULT '18:00:00',
  trigger_days VARCHAR(50) DEFAULT 'weekdays',
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Questionnaire responses table
CREATE TABLE IF NOT EXISTS sales.questionnaire_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID REFERENCES sales.questionnaire_templates(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  submission_date DATE NOT NULL,
  responses JSONB NOT NULL,
  total_stops INTEGER,
  hours_worked DECIMAL(10, 2),
  notes TEXT,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Push subscriptions table
CREATE TABLE IF NOT EXISTS sales.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES sales.users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys JSONB NOT NULL,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster locations table
CREATE TABLE IF NOT EXISTS sales.roster_locations (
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
);

-- Roster alternative sites
CREATE TABLE IF NOT EXISTS sales.roster_alternative_sites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID REFERENCES sales.roster_locations(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  address TEXT,
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster shifts table
CREATE TABLE IF NOT EXISTS sales.roster_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES sales.users(id) ON DELETE CASCADE,
  location_id UUID REFERENCES sales.roster_locations(id) ON DELETE SET NULL,
  alternative_site_id UUID REFERENCES sales.roster_alternative_sites(id) ON DELETE SET NULL,
  team_id UUID REFERENCES sales.teams(id) ON DELETE SET NULL,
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
);

-- Time tracking table
CREATE TABLE IF NOT EXISTS sales.time_tracking (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES sales.users(id) ON DELETE CASCADE,
  shift_id UUID REFERENCES sales.roster_shifts(id) ON DELETE SET NULL,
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
);

-- Public leaderboard embed links
CREATE TABLE IF NOT EXISTS sales.leaderboard_embeds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token VARCHAR(96) NOT NULL,
  label VARCHAR(255),
  scope_type VARCHAR(20) DEFAULT 'all',
  scope_id UUID,
  is_active BOOLEAN DEFAULT true,
  created_by UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Booth sign-in/sign-out sessions (no location)
CREATE TABLE IF NOT EXISTS sales.booth_sign_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  embed_id UUID REFERENCES sales.leaderboard_embeds(id) ON DELETE SET NULL,
  sign_in_time TIMESTAMP,
  sign_out_time TIMESTAMP,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster templates table
CREATE TABLE IF NOT EXISTS sales.roster_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  template_data JSONB NOT NULL,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Raffles table
CREATE TABLE IF NOT EXISTS sales.raffles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  draw_date DATE NOT NULL,
  status VARCHAR(50) DEFAULT 'draft',
  entry_period_days INTEGER DEFAULT 14,
  draw_delay_days INTEGER DEFAULT 3,
  repeat_frequency VARCHAR(32) DEFAULT 'none',
  created_by UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  notes TEXT,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Raffle prizes table
CREATE TABLE IF NOT EXISTS sales.raffle_prizes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  description VARCHAR(255) NOT NULL,
  value DECIMAL(12, 2) DEFAULT 0,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Raffle entry ledger table
CREATE TABLE IF NOT EXISTS sales.raffle_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  sales_entry_id UUID REFERENCES sales.sales(id) ON DELETE SET NULL,
  entry_date DATE,
  base_entries INTEGER DEFAULT 0,
  bonus_entries INTEGER DEFAULT 0,
  total_entries INTEGER DEFAULT 0,
  created_by UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Raffle draw outcomes table
CREATE TABLE IF NOT EXISTS sales.raffle_draw_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raffle_id UUID NOT NULL REFERENCES sales.raffles(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  prize_id UUID REFERENCES sales.raffle_prizes(id) ON DELETE SET NULL,
  position INTEGER NOT NULL,
  winning_ticket INTEGER NOT NULL,
  total_tickets INTEGER NOT NULL,
  rng_seed TEXT,
  drawn_by UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  drawn_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Terms acceptance table
CREATE TABLE IF NOT EXISTS sales.incentive_acceptance (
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
);

-- Raffle participant terms acknowledgement table
CREATE TABLE IF NOT EXISTS sales.raffle_participant_terms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES sales.users(id) ON DELETE CASCADE,
  accepted_terms BOOLEAN DEFAULT false,
  terms_version VARCHAR(32) DEFAULT 'v1.1',
  accepted_at TIMESTAMP,
  ip_address VARCHAR(64),
  user_agent TEXT,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Audit log table
CREATE TABLE IF NOT EXISTS sales.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type VARCHAR(100) NOT NULL,
  user_id UUID REFERENCES sales.users(id) ON DELETE SET NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  source_ip VARCHAR(64),
  entity_type VARCHAR(100),
  entity_id UUID,
  org_id VARCHAR(255) DEFAULT 'default',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Backfill compatibility for raffle table updates
ALTER TABLE sales.raffles
  ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE sales.raffles
  ADD COLUMN IF NOT EXISTS repeat_frequency VARCHAR(32) DEFAULT 'none';

ALTER TABLE sales.raffle_entries
  ADD COLUMN IF NOT EXISTS entry_date DATE;

ALTER TABLE sales.raffle_entries
  ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

-- Create indexes for common queries
CREATE INDEX IF NOT EXISTS idx_users_email ON sales.users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON sales.users(role);
CREATE INDEX IF NOT EXISTS idx_users_org_id ON sales.users(org_id);

CREATE INDEX IF NOT EXISTS idx_teams_org_id ON sales.teams(org_id);
CREATE INDEX IF NOT EXISTS idx_teams_campaign_id ON sales.teams(campaign_id);

CREATE INDEX IF NOT EXISTS idx_campaigns_org_id ON sales.campaigns(org_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_owner_user_id ON sales.campaigns(owner_user_id);

CREATE INDEX IF NOT EXISTS idx_users_org_id ON sales.users(org_id);
CREATE INDEX IF NOT EXISTS idx_users_user_id ON sales.users(user_id);
CREATE INDEX IF NOT EXISTS idx_users_team_id ON sales.users(team_id);
CREATE INDEX IF NOT EXISTS idx_users_campaign_id ON sales.users(campaign_id);
CREATE INDEX IF NOT EXISTS idx_users_terminated ON sales.users(is_terminated, terminated_at);

CREATE INDEX IF NOT EXISTS idx_sales_org_id ON sales.sales(org_id);
CREATE INDEX IF NOT EXISTS idx_sales_user_id ON sales.sales(user_id);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales.sales(date);

CREATE INDEX IF NOT EXISTS idx_kpi_org_id ON sales.kpi_indicators(org_id);
CREATE INDEX IF NOT EXISTS idx_kpi_user_active ON sales.kpi_indicators(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_kpi_indicator_type ON sales.kpi_indicators(indicator_type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_kpi_unique_active_type
  ON sales.kpi_indicators(user_id, indicator_type)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_questionnaire_templates_org_id ON sales.questionnaire_templates(org_id);
CREATE INDEX IF NOT EXISTS idx_questionnaire_templates_active ON sales.questionnaire_templates(is_active);
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_org_id ON sales.questionnaire_responses(org_id);
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_user_id ON sales.questionnaire_responses(user_id);
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_submission_date ON sales.questionnaire_responses(submission_date);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON sales.push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_org_id ON sales.push_subscriptions(org_id);
CREATE INDEX IF NOT EXISTS idx_roster_locations_org_id ON sales.roster_locations(org_id);
CREATE INDEX IF NOT EXISTS idx_roster_alternative_sites_location_id ON sales.roster_alternative_sites(location_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_org_id ON sales.roster_shifts(org_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_team_id ON sales.roster_shifts(team_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_user_id ON sales.roster_shifts(user_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_shift_date ON sales.roster_shifts(shift_date);
CREATE INDEX IF NOT EXISTS idx_time_tracking_org_id ON sales.time_tracking(org_id);
CREATE INDEX IF NOT EXISTS idx_time_tracking_user_id ON sales.time_tracking(user_id);
CREATE INDEX IF NOT EXISTS idx_time_tracking_shift_id ON sales.time_tracking(shift_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leaderboard_embeds_token_unique ON sales.leaderboard_embeds(token);
CREATE INDEX IF NOT EXISTS idx_leaderboard_embeds_org_active ON sales.leaderboard_embeds(org_id, is_active);
CREATE INDEX IF NOT EXISTS idx_booth_sign_sessions_user_org ON sales.booth_sign_sessions(user_id, org_id);
CREATE INDEX IF NOT EXISTS idx_booth_sign_sessions_embed_org ON sales.booth_sign_sessions(embed_id, org_id);
CREATE INDEX IF NOT EXISTS idx_raffles_org_status ON sales.raffles(org_id, status, draw_date);
CREATE INDEX IF NOT EXISTS idx_raffle_prizes_raffle_org ON sales.raffle_prizes(raffle_id, org_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_prizes_unique_position ON sales.raffle_prizes(raffle_id, position, org_id);
CREATE INDEX IF NOT EXISTS idx_raffle_entries_raffle_org ON sales.raffle_entries(raffle_id, org_id);
CREATE INDEX IF NOT EXISTS idx_raffle_entries_user_org ON sales.raffle_entries(user_id, org_id);
CREATE INDEX IF NOT EXISTS idx_raffle_entries_sales_entry ON sales.raffle_entries(sales_entry_id);
CREATE INDEX IF NOT EXISTS idx_raffle_results_raffle_org ON sales.raffle_draw_results(raffle_id, org_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_results_unique_position ON sales.raffle_draw_results(raffle_id, position, org_id);
CREATE INDEX IF NOT EXISTS idx_incentive_acceptance_org ON sales.incentive_acceptance(org_id, user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_incentive_acceptance_unique_result ON sales.incentive_acceptance(raffle_draw_result_id, user_id, org_id);
CREATE INDEX IF NOT EXISTS idx_raffle_participant_terms_org ON sales.raffle_participant_terms(org_id, user_id);
CREATE INDEX IF NOT EXISTS idx_raffle_participant_terms_org_accepted ON sales.raffle_participant_terms(org_id, accepted_terms);
CREATE UNIQUE INDEX IF NOT EXISTS idx_raffle_participant_terms_unique_user ON sales.raffle_participant_terms(user_id, org_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_event_created ON sales.audit_logs(org_id, event_type, created_at);
`;

async function runMigration() {
  const client = await pool.connect();
  try {
    console.log('Starting database schema migration...\n');
    const resetSchema = process.env.RESET_SCHEMA === 'true';
    
    // Step 1: Prepare schema (safe by default)
    console.log('[1/3] Preparing schema...');
    if (resetSchema) {
      try {
        await client.query('DROP SCHEMA IF EXISTS sales CASCADE;');
        console.log('  ✅ Dropped existing schema (RESET_SCHEMA=true)');
      } catch (err) {
        console.log('  ℹ️  Schema did not exist');
      }
    } else {
      console.log('  ℹ️  Non-destructive mode (set RESET_SCHEMA=true to force reset)');
    }

    await client.query('CREATE SCHEMA IF NOT EXISTS sales;');
    console.log('  ✅ Ensured sales schema exists');

    // Step 2: Create enum type
    console.log('\n[2/3] Creating types...');
    await client.query(`
      DO $$
      BEGIN
        CREATE TYPE sales.user_role AS ENUM ('admin', 'subadmin', 'owner', 'user');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);
    console.log('  ✅ Ensured user_role enum exists');

    // Step 3: Create all tables
    console.log('\n[3/3] Creating tables...');
    const statements = schema
      .split(';')
      .map((stmt) => stmt.trim())
      .filter((stmt) => stmt.length > 0 && !stmt.includes('CREATE SCHEMA') && !stmt.includes('CREATE TYPE'));

    let tableCount = 0;
    let indexCount = 0;

    for (const statement of statements) {
      try {
        await client.query(statement);
        if (statement.includes('CREATE TABLE')) {
          const match = statement.match(/CREATE TABLE[^(]*sales\.(\w+)/);
          if (match) {
            console.log(`  ✅ Created table: ${match[1]}`);
            tableCount++;
          }
        } else if (statement.includes('CREATE INDEX')) {
          indexCount++;
        }
      } catch (err) {
        console.warn('  ⚠️  ', err.message.split('\n')[0]);
      }
    }

    console.log(`  ✅ Created ${indexCount} indexes`);

    console.log('\n' + '='.repeat(60));
    console.log('✅ Database schema migration completed successfully');
    console.log('='.repeat(60));
    console.log('\nDatabase structure:');
    console.log('  capantraone (database)');
    console.log('  └── sales (schema)');
    console.log('      ├── users');
    console.log('      ├── users');
    console.log('      ├── campaigns');
    console.log('      ├── teams');
    console.log('      └── sales');
    console.log('      └── kpi_indicators');
    console.log('      └── questionnaire_templates');
    console.log('      └── questionnaire_responses');
    console.log('      └── raffles');
    console.log('      └── raffle_prizes');
    console.log('      └── raffle_entries');
    console.log('      └── raffle_draw_results');
    console.log('      └── incentive_acceptance');
    console.log('      └── raffle_participant_terms');
    console.log('      └── audit_logs');
    console.log(`      └── Indexes: ${indexCount}`);
    console.log('\n✨ Ready to use!\n');

  } catch (err) {
    console.error('❌ Migration failed:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

runMigration();
