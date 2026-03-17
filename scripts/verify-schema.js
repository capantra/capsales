#!/usr/bin/env node
// scripts/verify-schema.js

require('dotenv').config();
const { pool } = require('../lib/db');

async function verify() {
  try {
    const tables = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'sales'
      ORDER BY table_name;
    `);
    
    console.log('\n✅ Tables in sales schema:');
    tables.rows.forEach(row => console.log('   -', row.table_name));

    const indexes = await pool.query(`
      SELECT indexname 
      FROM pg_indexes 
      WHERE schemaname = 'sales'
      ORDER BY indexname;
    `);
    
    console.log('\n✅ Indexes created: ' + indexes.rows.length);

    console.log('\n✨ Schema is ready to use!\n');
    await pool.end();
  } catch (err) {
    console.error('❌ Error:', err.message);
    process.exit(1);
  }
}

verify();
