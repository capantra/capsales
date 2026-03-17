# CapantraSALES - RDS + S3 Edition

## What's New

✅ **Migrated from Supabase to AWS:**
- PostgreSQL database moved to Amazon RDS
- File storage moved to Amazon S3
- Custom database query layer for org-scoped multi-tenancy
- Presigned URL generation for private file access

## Quick Start

### 1. Environment Setup

Create/update `.env` file:

```dotenv
NODE_ENV=development
PORT=3005

# RDS Database
DB_HOST=your-rds-instance.rds.amazonaws.com
DB_PORT=5432
DB_NAME=capantraONE
DB_USER=postgres
DB_PASSWORD=your_secure_password
DB_SSL=true

# AWS S3
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
S3_BUCKET_NAME=your-bucket-name

# App Config
SESSION_SECRET=change_this_in_production
DEFAULT_ORG_ID=default
BILLING_TZ=Australia/Perth
```

### 2. Install & Migrate

```bash
# Install dependencies
npm install

# Create database schema
node scripts/migrate-db.js

# Or use the deployment script (includes validation)
bash scripts/deploy.sh
```

### 3. Run Server

```bash
npm start
# Server runs on http://localhost:3005
```

**Default Login:**
- Email: `admin@example.com`
- Password: `admin123`

⚠️ Change this in production!

## File Structure

```
.
├── server.js                 # Main Express app (RDS + S3)
├── lib/
│   ├── db.js                # PostgreSQL connection pool
│   ├── storage.js           # S3 file upload/download
│   ├── queries.js           # Database query helpers
│   ├── date.js              # Timezone utilities
│   └── finance.js           # P&L calculations
├── scripts/
│   ├── migrate-db.js        # Schema creation
│   └── deploy.sh            # Deployment helper
├── views/                   # EJS templates
├── public/                  # Static assets
└── package.json

# Backup of old Supabase version:
server.js.supabase.backup
```

## Database Tables

All tables include `org_id` for multi-tenant isolation:

- **users** - Authentication & roles (admin, subadmin, owner, user)
- **teams** - Team grouping & management
- **campaigns** - Campaign definitions with multiply rates & bonds
- **users** - User/employee data with compensation
- **sales** - Sales records with date & amount tracking

## API Changes

### Before (Supabase):
```javascript
const { data, error } = await supabase
  .from('users')
  .select('*')
  .eq('org_id', orgId);
```

### After (RDS):
```javascript
const { data, error } = await selectUsersByOrg(orgId);
```

See `lib/queries.js` for available helper functions.

## File Storage

Private files are stored in S3 with presigned URLs:

```javascript
// Upload
const { data: filePath } = await uploadUserContract(
  filename, buffer, mimetype
);

// Download (generates presigned URL)
const url = await getUserContractUrl(filePath);
```

URLs expire after 10 minutes (configurable via `STORAGE_SIGNED_URL_EXPIRY_SECONDS`).

## Key Features Maintained

✅ Multi-tenant org scoping  
✅ Role-based access control (admin, subadmin, owner, user)  
✅ Financial P&L calculations  
✅ KPI tracking & leaderboards  
✅ Sales record management  
✅ File uploads (contracts)  
✅ CSV export  
✅ Embedded leaderboards  

## Environment Variables Reference

| Variable | Required | Description |
|----------|----------|-------------|
| NODE_ENV | ❌ | development/production |
| PORT | ❌ | Server port (default: 3000) |
| DB_HOST | ✅ | RDS instance endpoint |
| DB_PORT | ❌ | PostgreSQL port (default: 5432) |
| DB_NAME | ✅ | Database name |
| DB_USER | ✅ | Database user |
| DB_PASSWORD | ✅ | Database password |
| DB_SSL | ❌ | Use SSL for DB connection |
| AWS_ACCESS_KEY_ID | ✅ | AWS IAM access key |
| AWS_SECRET_ACCESS_KEY | ✅ | AWS IAM secret key |
| AWS_REGION | ❌ | AWS region (default: us-east-1) |
| S3_BUCKET_NAME | ✅ | S3 bucket for storage |
| SESSION_SECRET | ✅ | Session encryption key |
| DEFAULT_ORG_ID | ❌ | Default organization ID |
| BILLING_TZ | ❌ | Timezone for billing (default: Australia/Perth) |

## Troubleshooting

### Database connection fails
- Verify RDS security groups allow connection from app
- Check DB_HOST, DB_USER, DB_PASSWORD
- Ensure SSL certificate if DB_SSL=true

### S3 upload fails
- Verify AWS credentials
- Check S3 bucket exists and is not private
- Ensure IAM user has S3 permissions

### Port already in use
```bash
# Change PORT in .env
PORT=3006
```

## Migration from Supabase

See [MIGRATION_GUIDE.md](./MIGRATION_GUIDE.md) for detailed instructions on:
- Exporting data from Supabase
- Importing data to RDS
- Migrating files to S3
- Testing the migration

## Support

- PostgreSQL Docs: https://www.postgresql.org/docs/
- RDS Documentation: https://docs.aws.amazon.com/rds/
- S3 Documentation: https://docs.aws.amazon.com/s3/
- AWS IAM: https://docs.aws.amazon.com/iam/

## License

MIT
