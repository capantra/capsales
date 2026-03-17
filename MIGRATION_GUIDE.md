# RDS + S3 Migration Guide

## Overview

This document outlines the migration of CapantraSALES from Supabase (managed PostgreSQL + Storage) to Amazon RDS PostgreSQL + AWS S3 storage.

## What Changed

### Database: Supabase → Amazon RDS PostgreSQL

- **Before**: Supabase managed PostgreSQL with REST API client library (`@supabase/supabase-js`)
- **After**: Direct PostgreSQL connection using `pg` library to AWS RDS instance

### File Storage: Supabase Storage → AWS S3

- **Before**: Supabase managed storage buckets with signed URLs
- **After**: AWS S3 buckets with presigned URLs

### Authentication

- **Before**: Supabase auth
- **After**: Custom bcrypt-based auth (unchanged, still using sessions)

## Pre-Migration Checklist

### AWS Setup

1. **Create RDS PostgreSQL Instance**
   ```
   - Database name: capantraONE
   - Engine: PostgreSQL (14+)
   - Publicly accessible: No (or restricted to your application IP)
   - Multi-AZ: Recommended for production
   ```

2. **Create S3 Buckets**
   ```
   - Bucket 1: {your-bucket-name} (main bucket)
   - Configure bucket policy for private access
   - Enable versioning (optional but recommended)
   ```

3. **Create IAM User for Application**
   - Policy: S3 full access to your bucket
   - Generate Access Key ID and Secret Access Key

### Export Data from Supabase (if migrating existing data)

1. Use Supabase dashboard to export tables as JSON or CSV
2. Or use `pg_dump` to export from Supabase PostgreSQL
3. Store exports locally for import to RDS

## Installation & Setup

### 1. Install Dependencies

```bash
npm install
```

This will install:
- `pg` - PostgreSQL client
- `aws-sdk` - AWS S3 client
- All other existing dependencies

### 2. Update Environment Variables

Update your `.env` file with:

```dotenv
NODE_ENV=development
PORT=3005

# RDS Database Configuration
DB_HOST=your-rds-endpoint.rds.amazonaws.com
DB_PORT=5432
DB_NAME=capantraONE
DB_USER=your_db_user
DB_PASSWORD=your_db_password
DB_SSL=true

# AWS S3 Configuration
AWS_ACCESS_KEY_ID=your_aws_access_key
AWS_SECRET_ACCESS_KEY=your_aws_secret_key
AWS_REGION=us-east-1
S3_BUCKET_NAME=your-bucket-name
S3_CONTRACTOR_BUCKET=user-contracts
S3_CAMPAIGN_BUCKET=campaign-contracts

# Storage signed URL expiry in seconds (600 = 10 minutes)
STORAGE_SIGNED_URL_EXPIRY_SECONDS=600

# Session & Auth
SESSION_SECRET=your_session_secret_change_this_in_production
DEFAULT_ORG_ID=default
BILLING_TZ=Australia/Perth
```

### 3. Run Database Schema Migration

Create the database schema in RDS:

```bash
node scripts/migrate-db.js
```

This will create all tables with indexes:
- `users`
- `teams`
- `campaigns`
- `users`
- `sales`

### 4. Import Data (if migrating from Supabase)

If you have existing data:

```bash
# Option A: Using PostgreSQL directly
psql -h your-rds-endpoint -U your_db_user -d capantraONE < exported_data.sql

# Option B: Using pg_restore
pg_restore -h your-rds-endpoint -U your_db_user -d capantraONE exported_backup.dump
```

### 5. Migrate File Storage

Files stored in Supabase Storage need to be migrated to S3:

```bash
# 1. Export files from Supabase Storage
# 2. Upload to S3 (maintain same directory structure)
# 3. Update file paths in database if needed

# Example AWS CLI command:
aws s3 sync ./exported-files s3://your-bucket-name/user-contracts/
```

## Architecture Changes

### Database Layer

**Before (Supabase):**
```javascript
const { data, error } = await supabase
  .from('users')
  .select('*')
  .eq('org_id', orgId);
```

**After (RDS):**
```javascript
const { data, error } = await selectUsersByOrg(orgId);
// Internally uses: SELECT * FROM users WHERE org_id = $1
```

All database queries now use the `lib/queries.js` helper functions.

### File Storage

**Before (Supabase):**
```javascript
const { data, error } = await supabase.storage
  .from('user-contracts')
  .upload(filePath, buffer);

const url = await supabase.storage
  .from('user-contracts')
  .createSignedUrl(filePath, 600);
```

**After (S3):**
```javascript
const { data: filePath, error } = await uploadUserContract(
  filename,
  buffer,
  mimetype
);

const url = await getUserContractUrl(filePath);
```

### New Files Created

- **lib/db.js** - PostgreSQL connection pool
- **lib/storage.js** - S3 file upload/download utilities
- **lib/queries.js** - Database query helpers (org-scoped)
- **scripts/migrate-db.js** - Schema creation script
- **server.js** - Updated Express server (RDS + S3 compatible)

## Key Implementation Details

### Multi-Tenant Support

All database queries include `org_id` scoping for multi-tenant isolation:

```javascript
// Automatically scopes all user queries to org_id
const { data: users } = await selectUsersByOrg(orgId);
```

### Error Handling

All database operations return `{ data, error }` format:

```javascript
const { data, error } = await selectUsersByOrg(orgId);
if (error) {
  console.error('Error:', error);
  // Handle error
}
```

### File Path Storage

Files are stored by their S3 key path in the database, not full URLs:

```sql
-- Stored in DB:
user.contract_file = 'user-contracts/uuid-here.pdf'

-- Converted to signed URL at render time:
user.contract_file = await getUserContractUrl(user.contract_file);
```

## Deployment

### Production Environment

1. **RDS Configuration:**
   - Enable automated backups (30-day retention)
   - Enable Multi-AZ for failover
   - Set DB parameter group for performance tuning

2. **S3 Configuration:**
   - Enable versioning
   - Configure lifecycle policies (archive after 90 days)
   - Enable server-side encryption
   - Block public access

3. **Application Deployment:**
   ```bash
   # Set production env vars
   export NODE_ENV=production
   export DB_SSL=true
   # ... other vars

   npm install --production
   npm run migrate  # Run schema migration
   npm start
   ```

### Monitoring

- CloudWatch for RDS metrics (CPU, memory, connections)
- S3 access logging
- Application error logs via CloudWatch/ELK

## Troubleshooting

### Database Connection Issues

```javascript
// Error: connect ECONNREFUSED
// Solution: Check DB_HOST, DB_PORT, security groups, and VPC settings
```

### File Upload Failures

```javascript
// Error: InvalidBucketName or NoSuchBucket
// Solution: Verify S3_BUCKET_NAME and AWS credentials
```

### Org Scoping Not Working

```javascript
// Ensure all queries use selectUsersByOrg(orgId) not raw SQL
// Check that org_id is populated in database
```

## Rollback Plan

If you need to rollback to Supabase:

1. Keep the `server.js.supabase.backup` file
2. Restore original server: `mv server.js.supabase.backup server.js`
3. Update `.env` with Supabase credentials
4. Restart application

## Performance Optimization

### Database

- Indexes are automatically created on foreign keys and org_id
- Use connection pooling (enabled by default in `lib/db.js`)
- Consider read replicas for high-traffic scenarios

### S3

- Use CloudFront CDN for public files
- Implement S3 intelligent-tiering for cost optimization
- Use multipart uploads for large files

## Maintenance

### Regular Tasks

- Monitor RDS disk space and scale up if needed
- Review S3 lifecycle policies quarterly
- Update application dependencies monthly
- Backup RDS (handled automatically, verify daily)

### Database Maintenance

```bash
# Analyze query performance
ANALYZE; EXPLAIN ANALYZE SELECT ... FROM ...;

# Check index usage
SELECT * FROM pg_stat_user_indexes;

# Vacuum and analyze
VACUUM ANALYZE;
```

## Support & Questions

- RDS Documentation: https://docs.aws.amazon.com/rds/
- S3 Documentation: https://docs.aws.amazon.com/s3/
- PostgreSQL Documentation: https://www.postgresql.org/docs/
