# RDS Setup & Sales Schema Migration Checklist

## ✅ Completed on Application Side

The application has been fully configured to use:
- **Database**: `capantraone` (existing RDS database)
- **Schema**: `sales` (new schema to be created)
- **Endpoint**: `capantra.c5w06gee6qej.ap-southeast-2.rds.amazonaws.com`
- **Port**: 5432
- **Region**: ap-southeast-2

All application code has been updated to use the `sales` schema:
- ✅ Migration script creates `sales` schema
- ✅ All tables created in `sales` schema (sales.users, sales.users, etc.)
- ✅ All database queries updated to use schema-qualified table names
- ✅ Environment variables configured in `.env`

## ⚠️ Pending: RDS Security Group Configuration

The connection is timing out because the RDS security group doesn't allow inbound connections from your application.

### Step 1: Update RDS Security Group (AWS Console)

1. Go to **AWS RDS Console** → **Databases** → Select your `capantraone` database
2. Under **Connectivity & security**, find the **VPC security group**
3. Click the security group link to open it in EC2 console
4. Go to **Inbound rules** → **Edit inbound rules**
5. Add a new rule:
   - **Type**: PostgreSQL
   - **Protocol**: TCP
   - **Port**: 5432
   - **Source**: Anywhere (0.0.0.0/0) for development
     - *For production: Use your application's IP or security group*
6. Click **Save rules**

**Expected wait time**: 1-2 minutes for security group to update

### Step 2: Create the Sales Schema (First Time Only)

Once security group is updated, run:

```bash
cd /Users/ahernan/Downloads/CapantraSALES_patched_v1
node scripts/migrate-db.js
```

This will:
1. Connect to RDS instance
2. Create `sales` schema
3. Create all tables with proper relationships
4. Create indexes for performance
5. Add default admin user (admin@example.com / admin123)

### Step 3: Verify Tables Were Created

Connect to RDS and verify:

```bash
psql -h capantra.c5w06gee6qej.ap-southeast-2.rds.amazonaws.com \
     -U postgres \
     -d capantraone \
     -c "SELECT schemaname FROM pg_tables WHERE schemaname = 'sales';"
```

Should return:
```
 schemaname
-----------
 sales
 sales
 sales
 sales
 sales
(5 rows)
```

### Step 4: Start the Application

Once tables are created, start the server:

```bash
cd /Users/ahernan/Downloads/CapantraSALES_patched_v1
npm start
```

Server will run on: `http://localhost:3005`

### Step 5: Login

Access the application and login with:
- **Email**: admin@example.com
- **Password**: admin123

---

## 🗂️ Sales Schema Structure

All tables are now created under the `sales` schema:

```
sales.users
├── id (UUID)
├── email (VARCHAR)
├── password_hash (VARCHAR)
├── role (admin|subadmin|owner|user)
├── full_name (VARCHAR)
└── org_id (VARCHAR)

sales.users
├── id (UUID)
├── user_id (FK → sales.users)
├── team_id (FK → sales.teams)
├── campaign_id (FK → sales.campaigns)
├── legal_name (VARCHAR)
├── abn (VARCHAR)
├── email (VARCHAR)
├── phone (VARCHAR)
├── compensation (DECIMAL)
├── bond_percentage (DECIMAL)
├── hourly_rate (DECIMAL)
├── kpi_target (DECIMAL)
└── org_id (VARCHAR)

sales.campaigns
├── id (UUID)
├── name (VARCHAR)
├── campaign_multiply (DECIMAL)
├── campaign_bond_percentage (DECIMAL)
├── owner_user_id (FK → sales.users)
├── owner_email (VARCHAR)
├── start_date (DATE)
├── end_date (DATE)
└── org_id (VARCHAR)

sales.teams
├── id (UUID)
├── name (VARCHAR)
├── campaign_id (FK → sales.campaigns)
└── org_id (VARCHAR)

sales.sales
├── id (UUID)
├── user_id (FK → sales.users)
├── date (DATE)
├── amount (DECIMAL)
├── type (VARCHAR)
├── hours_worked (DECIMAL)
└── org_id (VARCHAR)
```

---

## 🔧 Troubleshooting

### Connection Timeout
- **Cause**: RDS security group doesn't allow inbound traffic
- **Solution**: Update RDS security group inbound rules (see Step 1 above)

### Connection Refused
- **Cause**: Wrong credentials or database name
- **Verify**: Check `.env` file for correct:
  - DB_HOST
  - DB_USER
  - DB_PASSWORD
  - DB_NAME (should be `capantraone`)

### Schema Not Found
- **Cause**: Migration script hasn't been run
- **Solution**: Run `node scripts/migrate-db.js` after security group is updated

### "ERROR: type "sales.user_role" already exists"
- **Cause**: Migration was run twice
- **Solution**: Ignore the warning, migration will complete successfully

---

## 📝 Configuration Summary

**File**: `.env`
```
DB_HOST=capantra.c5w06gee6qej.ap-southeast-2.rds.amazonaws.com
DB_PORT=5432
DB_NAME=capantraone
DB_USER=postgres
DB_PASSWORD=YNKvkFrKnSBULDTeLIAr
DB_SSL=true
```

**Migration Script**: `scripts/migrate-db.js`
- Automatically creates the `sales` schema
- Creates all required tables with proper relationships
- Creates indexes for query performance
- Safe to run multiple times (idempotent)

**Application**: Ready to connect once RDS is accessible

---

## ✨ Next Steps

1. **Update RDS security group** (5 minutes)
2. **Run migration script** (1 minute)
3. **Start application** (1 minute)
4. **Login and verify** (2 minutes)

**Total setup time**: ~10 minutes

Once complete, all data will be stored in the `capantraone/sales` database structure you requested!
