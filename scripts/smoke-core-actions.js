require('dotenv').config();

const bcrypt = require('bcrypt');
const { pool } = require('../lib/db');
const { calculateUserFinancials } = require('../lib/finance');
const { selectSalesByOrg } = require('../lib/queries');

const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3006}`;
const marker = `smoke-core-${Date.now()}`;
const todayIso = new Date().toISOString().slice(0, 10);

function fail(message) {
  throw new Error(message);
}

function parseCookie(setCookieHeader) {
  if (!setCookieHeader) return '';
  return setCookieHeader
    .split(',')
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function request(path, options = {}) {
  return fetch(`${baseUrl}${path}`, {
    redirect: 'manual',
    ...options,
  });
}

async function login(email, password) {
  const body = new URLSearchParams({ email, password }).toString();
  const response = await request('/login', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });

  return {
    status: response.status,
    location: response.headers.get('location') || '',
    cookie: parseCookie(response.headers.get('set-cookie') || ''),
  };
}

async function tableColumns(tableName) {
  const result = await pool.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'sales' AND table_name = $1`,
    [tableName]
  );

  return new Set((result.rows || []).map((row) => String(row.column_name || '').toLowerCase()));
}

async function pickFixtureUsers() {
  const adminResult = await pool.query(
    `SELECT id, email, password_hash, org_id
     FROM sales.users
     WHERE LOWER(role::text) IN ('admin', 'subadmin')
     ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST
     LIMIT 1`
  );
  const admin = adminResult.rows[0];
  if (!admin) fail('No admin/subadmin user found');

  const workerResult = await pool.query(
    `SELECT c.id AS contractor_id,
            c.user_id AS auth_user_id,
            c.legal_name,
            c.employment_type,
            c.hourly_rate,
            c.compensation,
            c.bond_percentage,
            c.campaign_id,
            c.org_id,
            u.email,
            u.password_hash
     FROM sales.contractors c
     JOIN sales.users u ON u.id = c.user_id
     WHERE c.org_id = $1
       AND COALESCE(c.is_terminated, false) = false
       AND c.user_id IS NOT NULL
     ORDER BY c.updated_at DESC NULLS LAST, c.created_at DESC NULLS LAST
     LIMIT 1`,
    [admin.org_id || 'default']
  );
  const worker = workerResult.rows[0];
  if (!worker) fail('No active worker with linked auth user found');

  const embedResult = await pool.query(
    `SELECT id, token, org_id
     FROM sales.leaderboard_embeds
     WHERE is_active = true
       AND org_id = $1
     ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST
     LIMIT 1`,
    [admin.org_id || 'default']
  );
  const embed = embedResult.rows[0];
  if (!embed) fail('No active leaderboard embed found for test org');

  return { admin, worker, embed };
}

async function setPasswordHash(userId, hash) {
  await pool.query(
    `UPDATE sales.users
     SET password_hash = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [userId, hash]
  );
}

async function readCampaign(campaignId, orgId) {
  if (!campaignId) return null;
  const result = await pool.query(
    `SELECT *
     FROM sales.campaigns
     WHERE id = $1 AND org_id = $2
     LIMIT 1`,
    [campaignId, orgId]
  );
  return result.rows[0] || null;
}

async function clearActiveBoothAndDay(contractorId, orgId) {
  await pool.query(
    `UPDATE sales.booth_sign_sessions
     SET sign_out_time = COALESCE(sign_out_time, NOW()),
         updated_at = NOW()
     WHERE org_id = $2
       AND (contractor_id::text = $1 OR user_id::text = $1)
       AND sign_in_time IS NOT NULL
       AND sign_out_time IS NULL`,
    [String(contractorId), String(orgId)]
  );

  await pool.query(
    `UPDATE sales.time_tracking
     SET status = 'clocked_out',
         clock_out_time = COALESCE(clock_out_time, NOW()),
         updated_at = NOW()
     WHERE org_id = $2
       AND (contractor_id::text = $1 OR user_id::text = $1)
       AND status != 'clocked_out'`,
    [String(contractorId), String(orgId)]
  );
}

async function postAdminSale(adminCookie, contractorId, payload) {
  const response = await request(`/admin/users/${encodeURIComponent(contractorId)}/sales`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: adminCookie,
    },
    body: new URLSearchParams(payload).toString(),
  });

  return {
    status: response.status,
    location: response.headers.get('location') || '',
  };
}

async function readTaggedSales(orgId, textMarker) {
  const result = await pool.query(
    `SELECT id, contractor_id, user_id, type, applied_to, amount, sales_count, note
     FROM sales.sales
     WHERE org_id = $1
       AND note LIKE $2
     ORDER BY created_at DESC`,
    [orgId, `${textMarker}%`]
  );
  return result.rows || [];
}

async function runBoothAndDayActions(token, contractorId) {
  const signIn = await request(`/leaderboard/embed/${encodeURIComponent(token)}/booth/sign-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user_id: contractorId, weekOffset: '0' }).toString(),
  });

  const dayStart = await request(`/leaderboard/embed/${encodeURIComponent(token)}/day/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      user_id: contractorId,
      weekOffset: '0',
      latitude: '-37.8136',
      longitude: '144.9631',
    }).toString(),
  });

  const dayEnd = await request(`/leaderboard/embed/${encodeURIComponent(token)}/day/end`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      user_id: contractorId,
      weekOffset: '0',
      latitude: '-37.8137',
      longitude: '144.9632',
    }).toString(),
  });

  const signOut = await request(`/leaderboard/embed/${encodeURIComponent(token)}/booth/sign-out`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user_id: contractorId, weekOffset: '0' }).toString(),
  });

  return {
    signIn: { status: signIn.status, location: signIn.headers.get('location') || '' },
    dayStart: { status: dayStart.status, location: dayStart.headers.get('location') || '' },
    dayEnd: { status: dayEnd.status, location: dayEnd.headers.get('location') || '' },
    signOut: { status: signOut.status, location: signOut.headers.get('location') || '' },
  };
}

(async () => {
  const restorePasswordRows = [];
  const createdSaleIds = [];

  try {
    const healthResponse = await request('/health');
    if (healthResponse.status !== 200) {
      fail(`/health returned ${healthResponse.status}. Start server before running smoke test.`);
    }

    const salesCols = await tableColumns('sales');
    const boothCols = await tableColumns('booth_sign_sessions');
    const timeCols = await tableColumns('time_tracking');

    if (!salesCols.has('contractor_id') && !salesCols.has('user_id')) {
      fail('sales table has neither contractor_id nor user_id');
    }
    if (!boothCols.has('contractor_id') && !boothCols.has('user_id')) {
      fail('booth_sign_sessions table has neither contractor_id nor user_id');
    }
    if (!timeCols.has('contractor_id') && !timeCols.has('user_id')) {
      fail('time_tracking table has neither contractor_id nor user_id');
    }

    const { admin, worker, embed } = await pickFixtureUsers();
    const adminPass = `SmokeAdmin!${Date.now()}A`;
    const workerPass = `SmokeWorker!${Date.now()}B`;

    restorePasswordRows.push({ userId: admin.id, hash: admin.password_hash });
    restorePasswordRows.push({ userId: worker.auth_user_id, hash: worker.password_hash });

    await setPasswordHash(admin.id, await bcrypt.hash(adminPass, 10));
    await setPasswordHash(worker.auth_user_id, await bcrypt.hash(workerPass, 10));

    const adminLogin = await login(admin.email, adminPass);
    if (adminLogin.status !== 302 || adminLogin.location !== '/admin') {
      fail(`Admin login failed. status=${adminLogin.status} location=${adminLogin.location}`);
    }
    if (!adminLogin.cookie) {
      fail('Admin login cookie missing');
    }

    const workerLogin = await login(worker.email, workerPass);
    if (workerLogin.status !== 302 || workerLogin.location !== '/user/') {
      fail(`Worker login failed. status=${workerLogin.status} location=${workerLogin.location}`);
    }

    const baselineSales = await selectSalesByOrg(worker.org_id, worker.contractor_id);
    if (baselineSales.error) {
      fail(`Failed baseline sales fetch: ${baselineSales.error.message}`);
    }

    const campaign = await readCampaign(worker.campaign_id, worker.org_id);
    const baselineFinancials = calculateUserFinancials(worker, campaign, baselineSales.data || []);

    const saleResponse = await postAdminSale(adminLogin.cookie, worker.contractor_id, {
      date: todayIso,
      amount: '100',
      sales_count: '3',
      type: 'sale',
      applied_to: 'sales',
      note: `${marker}-sale`,
      hours_worked: String(String(worker.employment_type || '').toLowerCase() === 'employee' ? '2' : '0'),
    });
    if (saleResponse.status !== 302 || saleResponse.location.includes('error=')) {
      fail(`Sale save failed. status=${saleResponse.status} location=${saleResponse.location}`);
    }

    const cancelResponse = await postAdminSale(adminLogin.cookie, worker.contractor_id, {
      date: todayIso,
      amount: '40',
      sales_count: '1',
      type: 'cancellation',
      applied_to: 'sales',
      note: `${marker}-cancel`,
      hours_worked: String(String(worker.employment_type || '').toLowerCase() === 'employee' ? '1' : '0'),
    });
    if (cancelResponse.status !== 302 || cancelResponse.location.includes('error=')) {
      fail(`Cancellation save failed. status=${cancelResponse.status} location=${cancelResponse.location}`);
    }

    const taggedSales = await readTaggedSales(worker.org_id, marker);
    if (taggedSales.length < 2) {
      fail('Expected at least two tagged sales rows');
    }
    createdSaleIds.push(...taggedSales.map((row) => row.id));

    const afterSales = await selectSalesByOrg(worker.org_id, worker.contractor_id);
    if (afterSales.error) {
      fail(`Failed post-save sales fetch: ${afterSales.error.message}`);
    }

    const updatedFinancials = calculateUserFinancials(worker, campaign, afterSales.data || []);
    const salesDelta = Number(updatedFinancials.totalSales) - Number(baselineFinancials.totalSales);
    const countDelta = Number(updatedFinancials.totalSalesCount) - Number(baselineFinancials.totalSalesCount);

    if (Math.abs(salesDelta - 60) > 0.0001) {
      fail(`Unexpected total sales delta. expected=60 actual=${salesDelta}`);
    }
    if (countDelta !== 2) {
      fail(`Unexpected total sales count delta. expected=2 actual=${countDelta}`);
    }

    await clearActiveBoothAndDay(worker.contractor_id, worker.org_id);
    const boothDay = await runBoothAndDayActions(embed.token, worker.contractor_id);

    if (boothDay.signIn.status !== 302 || boothDay.signIn.location.includes('statusError=')) {
      fail(`Booth sign-in failed: ${boothDay.signIn.location}`);
    }
    if (boothDay.dayStart.status !== 302 || boothDay.dayStart.location.includes('statusError=')) {
      fail(`Day start failed: ${boothDay.dayStart.location}`);
    }
    if (boothDay.dayEnd.status !== 302 || boothDay.dayEnd.location.includes('statusError=')) {
      fail(`Day end failed: ${boothDay.dayEnd.location}`);
    }
    if (boothDay.signOut.status !== 302 || boothDay.signOut.location.includes('statusError=')) {
      fail(`Booth sign-out failed: ${boothDay.signOut.location}`);
    }

    const boothCheck = await pool.query(
      `SELECT id, sign_in_time, sign_out_time
       FROM sales.booth_sign_sessions
       WHERE org_id = $2
         AND (contractor_id::text = $1 OR user_id::text = $1)
       ORDER BY sign_in_time DESC
       LIMIT 1`,
      [String(worker.contractor_id), String(worker.org_id)]
    );

    if (!boothCheck.rows[0] || !boothCheck.rows[0].sign_out_time) {
      fail('Booth sign-out timestamp not present after sign-out action');
    }

    const dayCheck = await pool.query(
      `SELECT id, status, clock_in_time, clock_out_time
       FROM sales.time_tracking
       WHERE org_id = $2
         AND (contractor_id::text = $1 OR user_id::text = $1)
       ORDER BY created_at DESC
       LIMIT 1`,
      [String(worker.contractor_id), String(worker.org_id)]
    );

    if (!dayCheck.rows[0]) {
      fail('No time_tracking row found after day actions');
    }
    if (String(dayCheck.rows[0].status || '') !== 'clocked_out' || !dayCheck.rows[0].clock_out_time) {
      fail('Day end did not produce clocked_out state with clock_out_time');
    }

    console.log('SMOKE_RESULT=PASS');
    console.log(`ADMIN_LOGIN=${adminLogin.location}`);
    console.log(`WORKER_LOGIN=${workerLogin.location}`);
    console.log(`SALE_REDIRECT=${saleResponse.location}`);
    console.log(`CANCEL_REDIRECT=${cancelResponse.location}`);
    console.log(`BOOTH_SIGN_IN=${boothDay.signIn.location}`);
    console.log(`DAY_START=${boothDay.dayStart.location}`);
    console.log(`DAY_END=${boothDay.dayEnd.location}`);
    console.log(`BOOTH_SIGN_OUT=${boothDay.signOut.location}`);
    console.log(`SALES_DELTA=${salesDelta}`);
    console.log(`SALES_COUNT_DELTA=${countDelta}`);
    console.log(`PROFIT_NOW=${Number(updatedFinancials.profit || 0).toFixed(4)}`);
  } catch (err) {
    console.error(`SMOKE_RESULT=FAIL message=${err.message}`);
    process.exitCode = 1;
  } finally {
    if (createdSaleIds.length > 0) {
      try {
        await pool.query(
          'DELETE FROM sales.sales WHERE id = ANY($1::uuid[])',
          [createdSaleIds]
        );
      } catch (cleanupErr) {
        console.error(`CLEANUP_SALES_FAILED=${cleanupErr.message}`);
        process.exitCode = 1;
      }
    }

    for (const item of restorePasswordRows) {
      try {
        await setPasswordHash(item.userId, item.hash);
      } catch (restoreErr) {
        console.error(`RESTORE_PASSWORD_FAILED user=${item.userId} message=${restoreErr.message}`);
        process.exitCode = 1;
      }
    }

    await pool.end();
  }
})();
