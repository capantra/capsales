#!/bin/bash
# scripts/deploy.sh - Quick deployment script for RDS + S3 migration

set -e

echo "=========================================="
echo "CapantraSALES RDS + S3 Deployment Script"
echo "=========================================="
echo ""

# Check if .env exists
if [ ! -f .env ]; then
    echo "❌ Error: .env file not found"
    echo "Please create .env with required environment variables"
    exit 1
fi

# Check required environment variables
required_vars=("DB_HOST" "DB_NAME" "DB_USER" "DB_PASSWORD" "AWS_ACCESS_KEY_ID" "AWS_SECRET_ACCESS_KEY" "S3_BUCKET_NAME")

echo "Checking environment variables..."
for var in "${required_vars[@]}"; do
    if ! grep -q "^$var=" .env; then
        echo "❌ Missing: $var"
        exit 1
    fi

  value=$(grep "^$var=" .env | tail -n 1 | cut -d'=' -f2-)
  if [ -z "$(echo "$value" | tr -d '[:space:]')" ]; then
    echo "❌ Empty value: $var"
    exit 1
  fi
done
echo "✅ All required environment variables found"
echo ""

# Install dependencies
echo "Installing dependencies..."
npm install --omit=dev
echo "✅ Dependencies installed"
echo ""

# Create schema in RDS
echo "Creating database schema in RDS..."
echo "This may take a minute..."
node scripts/migrate-db.js

if [ $? -eq 0 ]; then
    echo "✅ Database schema created successfully"
else
    echo "❌ Database schema creation failed"
    exit 1
fi
echo ""

# Check database connectivity
echo "Testing database connectivity..."
node -e "
require('dotenv').config();
const { pool } = require('./lib/db');
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('❌ Database connection failed:', err.message);
    process.exit(1);
  } else {
    console.log('✅ Database connection successful');
    console.log('   Current server time:', res.rows[0].now);
    process.exit(0);
  }
});
"

if [ $? -ne 0 ]; then
    exit 1
fi
echo ""

# Check AWS S3 connectivity
echo "Testing AWS S3 connectivity..."
node -e "
require('dotenv').config();
const AWS = require('aws-sdk');
const s3 = new AWS.S3({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION || 'us-east-1',
});

s3.headBucket({ Bucket: process.env.S3_BUCKET_NAME }, (err) => {
  if (err) {
    console.error('❌ S3 connection failed:', err.message);
    process.exit(1);
  } else {
    console.log('✅ S3 connection successful');
    console.log('   Bucket:', process.env.S3_BUCKET_NAME);
    process.exit(0);
  }
});
"

if [ $? -ne 0 ]; then
    exit 1
fi
echo ""

echo "=========================================="
echo "✅ Deployment checks passed!"
echo "=========================================="
echo ""
APP_PORT=$(grep '^PORT=' .env | tail -n 1 | cut -d'=' -f2- | tr -d '[:space:]')
APP_PORT=${APP_PORT:-3005}
echo "Next steps:"
echo "1. Start the server: npm start"
echo "2. Access application at: http://localhost:${APP_PORT}"
echo "3. Login with: admin@example.com / admin123"
echo ""
echo "Remember to:"
echo "- Change the default admin password in production"
echo "- Configure RDS backups and S3 lifecycle policies"
echo "- Set up CloudWatch monitoring"
echo ""
