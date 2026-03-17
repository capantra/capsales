#!/usr/bin/env node
// scripts/create-database.js

require('dotenv').config();
const { Pool } = require('pg');

async function createDatabase() {
  // Connect to default 'postgres' database first
  const pool = new Pool({
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 5432,
    database: 'postgres', // Default database
    ssl: { rejectUnauthorized: false },
  });

  try {
    console.log('Attempting to create capantraone database...');
    
    await pool.query('CREATE DATABASE capantraone;');
    console.log('✅ Database capantraone created successfully!');
    
  } catch (err) {
    if (err.message.includes('already exists')) {
      console.log('✅ Database capantraone already exists');
    } else {
      console.error('❌ Error:', err.message);
      process.exit(1);
    }
  } finally {
    await pool.end();
  }
}

createDatabase();
