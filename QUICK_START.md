# Quick Reference: Sales Schema Setup

## Current Status
✅ Application configured for `capantraone/sales`
⏳ RDS security group needs update (causes ETIMEDOUT error)

## 3-Step Setup

### 1️⃣ AWS Console (5 min)
```
RDS → capantraone → Connectivity & security → VPC security group
Edit inbound rules → Add rule
- Type: PostgreSQL
- Port: 5432
- Source: 0.0.0.0/0
Save
```

### 2️⃣ Create Schema (1 min)
```bash
cd /Users/ahernan/Downloads/CapantraSALES_patched_v1
node scripts/migrate-db.js
```

### 3️⃣ Start Server (1 min)
```bash
npm start
# http://localhost:3005
# Login: admin@example.com / admin123
```

### 4️⃣ Run Core Smoke Check (1-2 min)
```bash
npm run smoke:core
```

Expected output includes:
- `SMOKE_RESULT=PASS`
- `ADMIN_LOGIN=/admin`
- `WORKER_LOGIN=/user/`
- `SALES_DELTA=60`
- `SALES_COUNT_DELTA=2`

## Database Location
```
capantra.c5w06gee6qej.ap-southeast-2.rds.amazonaws.com
├── Database: capantraone
└── Schema: sales
    ├── sales.users
    ├── sales.users
    ├── sales.campaigns
    ├── sales.teams
    └── sales.sales
```

## Files Updated
- ✅ `scripts/migrate-db.js` (creates sales schema)
- ✅ `lib/queries.js` (22 schema references)
- ✅ `.env` (RDS endpoint)

## If Something Goes Wrong

| Error | Fix |
|-------|-----|
| ETIMEDOUT | Update RDS security group (Step 1) |
| Connection refused | Check `.env` credentials |
| Schema exists error | Safe to ignore, migration completes |
| Table not found | Run migration script again |

## Docs
- `RDS_SETUP_CHECKLIST.md` - Detailed guide
- `SALES_SCHEMA_MIGRATION.md` - Full summary

---
**That's it!** Your data will be organized in `capantraone/sales` once you complete the AWS security group update.
