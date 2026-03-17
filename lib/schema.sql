-- Create sales schema
CREATE SCHEMA IF NOT EXISTS sales;

-- Users table
CREATE TABLE IF NOT EXISTS sales.users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(255),
  role VARCHAR(50) NOT NULL DEFAULT 'user',
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Users table
CREATE TABLE IF NOT EXISTS sales.users (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id),
  legal_name VARCHAR(255) NOT NULL,
  team_id INTEGER,
  is_terminated BOOLEAN DEFAULT false,
  terminated_at TIMESTAMP,
  termination_note TEXT,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Teams table
CREATE TABLE IF NOT EXISTS sales.teams (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Campaigns table
CREATE TABLE IF NOT EXISTS sales.campaigns (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Sales table
CREATE TABLE IF NOT EXISTS sales.sales (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id),
  date DATE NOT NULL,
  type VARCHAR(50) NOT NULL,
  applied_to VARCHAR(50),
  amount NUMERIC(12, 2),
  sales_count INTEGER,
  note TEXT,
  hours_worked NUMERIC(8, 2),
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- KPI Indicators table
CREATE TABLE IF NOT EXISTS sales.kpi_indicators (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id),
  indicator_type VARCHAR(50) NOT NULL,
  target_value NUMERIC(12, 2),
  period_start_date DATE,
  is_active BOOLEAN DEFAULT true,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for common queries
CREATE INDEX IF NOT EXISTS idx_users_org ON sales.users(org_id);
CREATE INDEX IF NOT EXISTS idx_users_org ON sales.users(org_id);
CREATE INDEX IF NOT EXISTS idx_sales_user ON sales.sales(user_id);
CREATE INDEX IF NOT EXISTS idx_sales_org ON sales.sales(org_id);
CREATE INDEX IF NOT EXISTS idx_kpi_user ON sales.kpi_indicators(user_id);
CREATE INDEX IF NOT EXISTS idx_kpi_org ON sales.kpi_indicators(org_id);

-- Questionnaire Templates table (admin-created templates)
CREATE TABLE IF NOT EXISTS sales.questionnaire_templates (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  questions JSONB NOT NULL,
  is_active BOOLEAN DEFAULT true,
  trigger_time TIME DEFAULT '18:00:00',
  trigger_days VARCHAR(50) DEFAULT 'weekdays',
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Questionnaire Responses table (user/employee submissions)
CREATE TABLE IF NOT EXISTS sales.questionnaire_responses (
  id SERIAL PRIMARY KEY,
  template_id INTEGER REFERENCES sales.questionnaire_templates(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES sales.users(id) ON DELETE CASCADE,
  submission_date DATE NOT NULL,
  responses JSONB NOT NULL,
  total_stops INTEGER,
  hours_worked NUMERIC(8, 2),
  notes TEXT,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Push Subscriptions table (for web push notifications)
CREATE TABLE IF NOT EXISTS sales.push_subscriptions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys JSONB NOT NULL,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster Locations table
CREATE TABLE IF NOT EXISTS sales.roster_locations (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  location_type VARCHAR(50) DEFAULT 'streets',
  address TEXT,
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  geofence_radius INTEGER DEFAULT 100,
  notes TEXT,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Alternative Sites (for Centre type locations)
CREATE TABLE IF NOT EXISTS sales.roster_alternative_sites (
  id SERIAL PRIMARY KEY,
  location_id INTEGER REFERENCES sales.roster_locations(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  address TEXT,
  latitude DECIMAL(10, 8),
  longitude DECIMAL(11, 8),
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster Shifts table
CREATE TABLE IF NOT EXISTS sales.roster_shifts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id) ON DELETE CASCADE,
  location_id INTEGER REFERENCES sales.roster_locations(id) ON DELETE SET NULL,
  alternative_site_id INTEGER REFERENCES sales.roster_alternative_sites(id) ON DELETE SET NULL,
  team_id INTEGER REFERENCES sales.teams(id) ON DELETE SET NULL,
  shift_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_duration INTEGER DEFAULT 0,
  role VARCHAR(100),
  street_location TEXT,
  notes TEXT,
  status VARCHAR(50) DEFAULT 'scheduled',
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Time Tracking table (Clock In/Out/Break)
CREATE TABLE IF NOT EXISTS sales.time_tracking (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES sales.users(id) ON DELETE CASCADE,
  shift_id INTEGER REFERENCES sales.roster_shifts(id) ON DELETE SET NULL,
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
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Roster Templates (for recurring schedules)
CREATE TABLE IF NOT EXISTS sales.roster_templates (
  id SERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  template_data JSONB NOT NULL,
  org_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for new tables
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_user ON sales.questionnaire_responses(user_id);
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_date ON sales.questionnaire_responses(submission_date);
CREATE INDEX IF NOT EXISTS idx_questionnaire_responses_org ON sales.questionnaire_responses(org_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON sales.push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_user ON sales.roster_shifts(user_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_team ON sales.roster_shifts(team_id);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_date ON sales.roster_shifts(shift_date);
CREATE INDEX IF NOT EXISTS idx_roster_shifts_org ON sales.roster_shifts(org_id);
CREATE INDEX IF NOT EXISTS idx_roster_locations_org ON sales.roster_locations(org_id);
CREATE INDEX IF NOT EXISTS idx_roster_alternative_sites_location ON sales.roster_alternative_sites(location_id);
CREATE INDEX IF NOT EXISTS idx_time_tracking_user ON sales.time_tracking(user_id);
CREATE INDEX IF NOT EXISTS idx_time_tracking_shift ON sales.time_tracking(shift_id);
CREATE INDEX IF NOT EXISTS idx_time_tracking_date ON sales.time_tracking(created_at);
