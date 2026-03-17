// server.js - Migrated to RDS + S3

require('dotenv').config();

const path = require('path');
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');
const AWS = require('aws-sdk');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcrypt');
const multer = require('multer');
const PDFDocument = require('pdfkit');

// Local helpers
const { getWeekRangeTZ, formatDateDDMMYYYY } = require('./lib/date');
const { calculateUserFinancials } = require('./lib/finance');
const { pool } = require('./lib/db');
const {
  selectUserByEmail,
  selectUserById,
  selectUsersByOrg,
  selectCampaignsByOrg,
  selectCampaignById,
  selectTeamsByOrg,
  selectTeamById,
  selectSalesByOrg,
  selectUserByUserId,
  insertUser,
  updateUser,
  terminateUser,
  deleteEmployeeById,
  ensureUserTerminationColumns,
  ensureOperationalTables,
  insertCampaign,
  updateCampaign,
  insertTeam,
  updateTeam,
  insertSale,
  selectSubAdmins,
  selectOwnerUsersByOrg,
  getUserContractUrl,
  getCampaignContractUrl,
  uploadUserContract,
  uploadCampaignContract,
  selectKpiIndicators,
  selectPrimaryKpi,
  insertKpiIndicator,
  updateKpiIndicator,
  deactivateKpiIndicator,
  query,
  // Questionnaire functions
  selectQuestionnaireTemplates,
  selectQuestionnaireTemplateById,
  insertQuestionnaireTemplate,
  updateQuestionnaireTemplate,
  selectQuestionnaireResponses,
  insertQuestionnaireResponse,
  // Push notification functions
  insertPushSubscription,
  selectPushSubscriptionsByUser,
  deletePushSubscription,
  // Roster functions
  selectRosterLocations,
  insertRosterLocation,
  updateRosterLocation,
  selectRosterShifts,
  selectRosterShiftById,
  insertRosterShift,
  updateRosterShift,
  deleteRosterShift,
  selectAlternativeSites,
  insertAlternativeSite,
  deleteAlternativeSite,
  selectRosterLocationById,
  // Time tracking functions
  getActiveTimeTracking,
  getTimeTrackingByShift,
  insertTimeTracking,
  updateTimeTracking,
  getTodayTimeTracking,
  selectLeaderboardEmbedsByOrg,
  selectLeaderboardEmbedByToken,
  insertLeaderboardEmbed,
  updateLeaderboardEmbed,
  insertBoothSignSession,
  getActiveBoothSignSession,
  updateBoothSignSession,
  selectBoothSignActivity,
  selectTimeTrackingActivity,
  selectShiftsByTeam,
  getUserShiftForDate,
  // Raffle functions
  selectRafflesByOrg,
  selectRaffleById,
  insertRaffle,
  updateRaffle,
  selectRafflePrizes,
  insertRafflePrize,
  deleteRafflePrize,
  clearRaffleEntries,
  insertRaffleEntry,
  selectRaffleLeaderboard,
  selectRaffleEligibleEntries,
  insertRaffleDrawResult,
  selectRaffleDrawResults,
  selectRaffleHistory,
  selectRaffleParticipantTerms,
  selectAcceptedRaffleParticipantIds,
  upsertRaffleParticipantTerms,
  selectCommissionTermsAcceptance,
  upsertCommissionTermsAcceptance,
  selectUserIncentiveResults,
  selectUserIncentiveResultById,
  upsertIncentiveAcceptance,
  insertAuditLog
} = require('./lib/queries');

const app = express();

const wrapMaybeAsyncHandler = (handler) => {
  if (typeof handler !== 'function') return handler;
  if (handler.length === 4) return handler;

  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.then === 'function') {
        result.catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
};

for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all']) {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    return original(routePath, ...handlers.map(wrapMaybeAsyncHandler));
  };
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

// Validate environment variables
const requiredEnvVars = [
  'DB_HOST',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'S3_BUCKET_NAME',
  'SESSION_SECRET',
];
const missingVars = requiredEnvVars.filter((v) => !process.env[v]);
if (missingVars.length > 0) {
  console.error(
    'Missing required environment variables:',
    missingVars.join(', ')
  );
  process.exit(1);
}

// Multi-tenant org scoping
const DEFAULT_ORG_ID = process.env.DEFAULT_ORG_ID || 'default';
const RAFFLE_TERMS_VERSION = 'v1.2';
const COMMISSION_TERMS_VERSION = 'v1.0';
const CAPANTRA_LOGO_URL = 'https://pub-1e587b8a735340e788c5a49ed8f83204.r2.dev/capantra.png';
const RAFFLE_REPEAT_FREQUENCIES = new Set(['none', 'biweekly', 'monthly', 'quarterly', 'yearly']);
const SHIFT_QUESTIONNAIRE_FIXED_HOURS = 6.5;
const SHIFT_EMAIL_BRAND_NAME = 'Veltrion Group';
const SHIFT_EMAIL_FROM = process.env.MAIL_FROM || 'DoNotReply@capantra.com';
const SHIFT_EMAIL_LOGO_URL = process.env.VELTRION_LOGO || CAPANTRA_LOGO_URL;
const sesClient = new AWS.SES({
  apiVersion: '2010-12-01',
  region: process.env.AWS_REGION || 'us-east-1',
});

function getRequestOrgId(req) {
  return (req?.session?.user?.org_id) || DEFAULT_ORG_ID;
}

// ---------- Express Setup ----------
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// ---------- Sessions ----------
app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);

// Make user available in all views
app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.authUser = req.session.user || null;
  res.locals.orgId = getRequestOrgId(req);
  res.locals.vapidPublicKey = process.env.VAPID_PUBLIC_KEY || '';
  next();
});

// ---------- Multer for file uploads ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMimeTypes = new Set([
      'application/pdf',
      'image/png',
      'image/jpeg',
      'image/jpg',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    if (allowedMimeTypes.has(file.mimetype)) {
      return cb(null, true);
    }
    return cb(new Error('Unsupported file type'));
  },
});

// ---------- Auth Helpers ----------
function normalizeUserRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'contractor') return 'user';
  return normalized;
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session.user) {
      return res.redirect('/login');
    }
    if (roles.length === 0) return next();
    const requestedRoles = roles.map((role) => normalizeUserRole(role));
    const sessionRole = normalizeUserRole(req.session.user.role);
    if (!requestedRoles.includes(sessionRole)) {
      return res.status(403).send('Forbidden');
    }
    next();
  };
}

function getLandingPathForUser(user) {
  if (!user) return '/login';

  const role = normalizeUserRole(user.role);
  if (role === 'admin' || role === 'subadmin') {
    return '/admin';
  }
  if (role === 'owner') {
    return '/owner/campaigns';
  }
  if (role === 'user') {
    return '/user/';
  }

  return '/admin';
}

// ---------- Date helpers ----------
function getWeekRange(offsetWeeks = 0) {
  return getWeekRangeTZ(offsetWeeks);
}

function getCurrentWeekRange() {
  return getWeekRangeTZ(0);
}

function escapeCsvValue(value) {
  const raw = value == null ? '' : String(value);
  const sanitized = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${sanitized.replace(/"/g, '""')}"`;
}

function addDaysToIsoDate(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split('T')[0];
}

function parseIsoDateToUtcDate(isoDate) {
  if (!isValidIsoDate(isoDate)) return null;
  const [year, month, day] = String(isoDate).split('-').map((value) => Number(value));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function parsePositiveNumber(value) {
  if (value == null || value === '') return null;
  const cleaned = String(value).replace(/[^0-9.-]/g, '');
  const numeric = Number.parseFloat(cleaned);
  if (!Number.isFinite(numeric)) return null;
  return Math.max(numeric, 0);
}

function parsePositiveInt(value) {
  if (value == null || value === '') return null;
  const numeric = Number.parseInt(String(value), 10);
  if (!Number.isFinite(numeric)) return null;
  return Math.max(numeric, 0);
}

function parseTemplateQuestions(rawQuestions) {
  if (!rawQuestions) return [];
  if (Array.isArray(rawQuestions)) return rawQuestions;
  try {
    const parsed = JSON.parse(rawQuestions);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_error) {
    return [];
  }
}

function isAutoQuestionnaireSaleEntry(saleEntry) {
  const note = String(saleEntry?.note || '').toLowerCase();
  return note.includes('auto-imported from end-of-shift questionnaire');
}

function extractMappedMetricValue({ questions, body, metricKey }) {
  if (!Array.isArray(questions) || !body || !metricKey) return null;

  for (let index = 0; index < questions.length; index++) {
    const question = questions[index] || {};
    if (question[metricKey] !== true) continue;

    const baseName = `question_${index}`;
    const candidates = [];

    if (Object.prototype.hasOwnProperty.call(body, baseName)) {
      candidates.push(body[baseName]);
    }

    if (String(question.type || '').toLowerCase() === 'checkbox') {
      Object.keys(body).forEach((key) => {
        if (key.startsWith(`${baseName}_`)) {
          candidates.push(body[key]);
        }
      });
    }

    for (const candidate of candidates) {
      const parsed = parsePositiveNumber(candidate);
      if (parsed != null) {
        return parsed;
      }
    }
  }

  return null;
}

function resolveQuestionnaireMetrics({ templateQuestions, body }) {
  const mappedSalesCount = extractMappedMetricValue({
    questions: templateQuestions,
    body,
    metricKey: 'map_to_sales_count',
  });
  const mappedSalesValue = extractMappedMetricValue({
    questions: templateQuestions,
    body,
    metricKey: 'map_to_sales_value',
  });

  const fallbackSalesCount = parsePositiveInt(body.total_stops) || 0;
  const fallbackSalesValue = parsePositiveNumber(body.sales_value) || 0;

  const resolvedSalesCount = mappedSalesCount != null
    ? Math.round(mappedSalesCount)
    : fallbackSalesCount;
  const resolvedSalesValue = mappedSalesValue != null
    ? mappedSalesValue
    : fallbackSalesValue;

  return {
    hoursWorked: SHIFT_QUESTIONNAIRE_FIXED_HOURS,
    salesCount: Math.max(resolvedSalesCount, 0),
    salesValue: Math.max(resolvedSalesValue, 0),
  };
}

function getBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim();
  if (configured) {
    return configured.replace(/\/$/, '');
  }

  const protocol = req?.protocol || 'http';
  const host = req?.get ? req.get('host') : null;
  if (!host) {
    return `http://localhost:${PORT}`;
  }

  return `${protocol}://${host}`;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildShiftQuestionnaireEmailHtml({ recipientName, questionnaireUrl }) {
  return `
    <div style="font-family:Arial,sans-serif;background:#f3f4f6;padding:24px;">
      <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:10px;border:1px solid #e5e7eb;overflow:hidden;">
        <div style="padding:20px 24px;border-bottom:1px solid #e5e7eb;background:#0f172a;">
          <img src="${escapeHtml(SHIFT_EMAIL_LOGO_URL)}" alt="${escapeHtml(SHIFT_EMAIL_BRAND_NAME)}" style="max-height:50px;display:block;margin-bottom:12px;" />
          <h1 style="margin:0;color:#f8fafc;font-size:20px;">${escapeHtml(SHIFT_EMAIL_BRAND_NAME)}</h1>
        </div>
        <div style="padding:24px;">
          <p style="margin-top:0;color:#111827;font-size:15px;">Hi ${escapeHtml(recipientName || 'Team Member')},</p>
          <p style="color:#374151;font-size:15px;line-height:1.5;">
            Your shift has been marked as ended. Please complete your end-of-shift questionnaire.
          </p>
          <p style="color:#374151;font-size:15px;line-height:1.5;">
            The form records a fixed full-day hours value of <strong>${SHIFT_QUESTIONNAIRE_FIXED_HOURS}</strong>, plus your sales count and sales value for automatic posting.
          </p>
          <p style="margin:24px 0;">
            <a href="${escapeHtml(questionnaireUrl)}" style="background:#2563eb;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;display:inline-block;font-weight:600;">Complete Questionnaire</a>
          </p>
          <p style="color:#6b7280;font-size:13px;line-height:1.5;margin-bottom:0;">
            If the button does not work, copy and paste this link into your browser:<br />
            <a href="${escapeHtml(questionnaireUrl)}">${escapeHtml(questionnaireUrl)}</a>
          </p>
        </div>
        <div style="padding:16px 24px;border-top:1px solid #e5e7eb;background:#f9fafb;color:#6b7280;font-size:12px;line-height:1.6;">
          <div>© ${new Date().getFullYear()} Capantra Pty Ltd. All rights reserved.</div>
          <div>This email was sent by ${escapeHtml(SHIFT_EMAIL_BRAND_NAME)} via Capantra Sales Management.</div>
        </div>
      </div>
    </div>
  `;
}

async function sendShiftEndQuestionnaireEmail({ email, legalName, questionnaireUrl }) {
  if (!email || !String(email).includes('@')) return;

  const params = {
    Source: SHIFT_EMAIL_FROM,
    Destination: {
      ToAddresses: [String(email).trim()],
    },
    Message: {
      Subject: {
        Data: `${SHIFT_EMAIL_BRAND_NAME} — End-of-Shift Questionnaire`,
        Charset: 'UTF-8',
      },
      Body: {
        Html: {
          Data: buildShiftQuestionnaireEmailHtml({ recipientName: legalName, questionnaireUrl }),
          Charset: 'UTF-8',
        },
      },
    },
  };

  await sesClient.sendEmail(params).promise();
}

async function sendShiftEndQuestionnaireEmailForUser({ userId, orgId, req }) {
  const { data: rows, error } = await query(
    `SELECT c.legal_name,
            COALESCE(NULLIF(u.email, ''), NULLIF(c.email, '')) AS email
     FROM sales.contractors c
     LEFT JOIN sales.users u
       ON u.id = c.user_id
      AND u.org_id = c.org_id
     WHERE c.id = $1
       AND c.org_id = $2
     LIMIT 1`,
    [userId, orgId]
  );

  if (error || !rows || rows.length === 0) {
    if (error) {
      console.error('Could not look up shift-end email recipient:', error);
    }
    return;
  }

  const recipient = rows[0];
  const questionnaireUrl = `${getBaseUrl(req)}/my-questionnaire`;
  await sendShiftEndQuestionnaireEmail({
    email: recipient.email,
    legalName: recipient.legal_name,
    questionnaireUrl,
  });
}

function addMonthsToIsoDate(isoDate, monthsToAdd) {
  const baseDate = parseIsoDateToUtcDate(isoDate);
  if (!baseDate) return isoDate;

  const day = baseDate.getUTCDate();
  const monthIndex = baseDate.getUTCMonth() + Number(monthsToAdd || 0);
  const year = baseDate.getUTCFullYear() + Math.floor(monthIndex / 12);
  const normalizedMonthIndex = ((monthIndex % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(year, normalizedMonthIndex + 1, 0)).getUTCDate();
  const safeDay = Math.min(day, maxDayInTargetMonth);

  return new Date(Date.UTC(year, normalizedMonthIndex, safeDay)).toISOString().split('T')[0];
}

function diffDaysBetweenIsoDates(fromIsoDate, toIsoDate) {
  const fromDate = parseIsoDateToUtcDate(fromIsoDate);
  const toDate = parseIsoDateToUtcDate(toIsoDate);
  if (!fromDate || !toDate) return null;
  return Math.round((toDate.getTime() - fromDate.getTime()) / 86400000);
}

function normalizeRaffleRepeatFrequency(value) {
  const raw = String(value || 'none').trim().toLowerCase();
  const aliasMap = {
    '2-weekly': 'biweekly',
    '2weekly': 'biweekly',
    'fortnightly': 'biweekly',
    'two-weekly': 'biweekly',
    quarter: 'quarterly',
    annual: 'yearly',
  };

  const normalized = aliasMap[raw] || raw;
  return RAFFLE_REPEAT_FREQUENCIES.has(normalized) ? normalized : 'none';
}

function computeEntryPeriodDays(startDate, endDate) {
  const diff = diffDaysBetweenIsoDates(startDate, endDate);
  if (diff == null || diff < 0) return 14;
  return diff + 1;
}

function computeDrawDelayDays(endDate, drawDate) {
  const diff = diffDaysBetweenIsoDates(endDate, drawDate);
  if (diff == null || diff < 0) return 3;
  return diff;
}

function buildNextRecurringRaffleWindow(raffle) {
  const repeatFrequency = normalizeRaffleRepeatFrequency(raffle?.repeat_frequency);
  if (repeatFrequency === 'none') return null;

  const nextStartDate = addDaysToIsoDate(String(raffle.end_date), 1);

  let nextEndDate = nextStartDate;
  if (repeatFrequency === 'biweekly') {
    nextEndDate = addDaysToIsoDate(nextStartDate, 13);
  } else if (repeatFrequency === 'monthly') {
    nextEndDate = addDaysToIsoDate(addMonthsToIsoDate(nextStartDate, 1), -1);
  } else if (repeatFrequency === 'quarterly') {
    nextEndDate = addDaysToIsoDate(addMonthsToIsoDate(nextStartDate, 3), -1);
  } else if (repeatFrequency === 'yearly') {
    nextEndDate = addDaysToIsoDate(addMonthsToIsoDate(nextStartDate, 12), -1);
  }

  const drawDelayDays = Number.isFinite(Number(raffle?.draw_delay_days))
    ? Math.max(parseInt(raffle.draw_delay_days, 10) || 0, 0)
    : computeDrawDelayDays(raffle?.end_date, raffle?.draw_date);

  const nextDrawDate = addDaysToIsoDate(nextEndDate, drawDelayDays);

  return {
    repeatFrequency,
    nextStartDate,
    nextEndDate,
    nextDrawDate,
    entryPeriodDays: computeEntryPeriodDays(nextStartDate, nextEndDate),
    drawDelayDays,
  };
}

function normalizeUuidList(raw) {
  if (!raw) return [];

  const parts = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
  return parts
    .map((value) => String(value || '').trim())
    .filter(Boolean);
}

function normalizeInternalRedirectPath(rawPath, fallback = '/user/') {
  const value = String(rawPath || '').trim();
  if (!value.startsWith('/')) return fallback;

  const allowedPaths = new Set(['/user/', '/my-incentives', '/my-account']);
  return allowedPaths.has(value) ? value : fallback;
}

function isValidIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function formatCurrency(value) {
  return `$${(Number(value) || 0).toFixed(2)}`;
}

function normalizeEmbedScopeType(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'team' || raw === 'campaign' || raw === 'all') return raw;
  return 'all';
}

function isQuestionnaireTemplateRelevant(template, date = new Date()) {
  const triggerDays = String(template?.trigger_days || 'weekdays').toLowerCase();
  const day = date.getDay();
  const isWeekday = day >= 1 && day <= 5;

  if (triggerDays === 'daily') return true;
  if (triggerDays === 'weekend') return !isWeekday;
  return isWeekday;
}

function scopeUsersForEmbed(users, scopeType, scopeId) {
  if (!scopeId || scopeType === 'all') return users || [];

  if (scopeType === 'team') {
    return (users || []).filter((user) => String(user.team_id || '') === String(scopeId));
  }

  if (scopeType === 'campaign') {
    return (users || []).filter((user) => String(user.campaign_id || '') === String(scopeId));
  }

  return users || [];
}

function userMatchesEmbedScope(user, scopeType, scopeId) {
  if (!user) return false;
  if (scopeType === 'all' || !scopeId) return true;
  if (scopeType === 'team') return String(user.team_id || '') === String(scopeId);
  if (scopeType === 'campaign') return String(user.campaign_id || '') === String(scopeId);
  return false;
}

function buildSalesByProfileMap(users, sales) {
  const profileIdSet = new Set((users || []).map((user) => String(user.id || '')).filter(Boolean));
  const profileIdByAuthUserId = new Map();

  for (const user of users || []) {
    const profileId = String(user?.id || '').trim();
    const authUserId = String(user?.user_id || '').trim();
    if (!profileId || !authUserId) continue;
    profileIdByAuthUserId.set(authUserId, profileId);
  }

  const salesByProfileId = new Map();

  for (const sale of sales || []) {
    const contractorId = String(sale?.contractor_id || '').trim();
    const saleUserId = String(sale?.user_id || '').trim();

    let profileId = null;
    if (contractorId && profileIdSet.has(contractorId)) {
      profileId = contractorId;
    } else if (saleUserId && profileIdSet.has(saleUserId)) {
      profileId = saleUserId;
    } else if (saleUserId && profileIdByAuthUserId.has(saleUserId)) {
      profileId = profileIdByAuthUserId.get(saleUserId);
    }

    if (!profileId) continue;

    const bucket = salesByProfileId.get(profileId) || [];
    bucket.push(sale);
    salesByProfileId.set(profileId, bucket);
  }

  return salesByProfileId;
}

function resolveSaleAuthUserId(sale, usersOrLookup) {
  const saleUserId = String(sale?.user_id || '').trim();
  const contractorId = String(sale?.contractor_id || '').trim();

  const usingLookup = usersOrLookup
    && usersOrLookup.authUserIdSet instanceof Set
    && usersOrLookup.authUserIdByProfileId instanceof Map;

  const authUserIdSet = usingLookup
    ? usersOrLookup.authUserIdSet
    : new Set((usersOrLookup || []).map((user) => String(user.user_id || '')).filter(Boolean));

  const authUserIdByProfileId = usingLookup
    ? usersOrLookup.authUserIdByProfileId
    : new Map(
      (usersOrLookup || [])
        .filter((user) => user && user.id && user.user_id)
        .map((user) => [String(user.id), String(user.user_id)])
    );

  if (saleUserId && authUserIdSet.has(saleUserId)) {
    return saleUserId;
  }

  if (contractorId && authUserIdByProfileId.has(contractorId)) {
    return authUserIdByProfileId.get(contractorId);
  }

  if (saleUserId && authUserIdByProfileId.has(saleUserId)) {
    return authUserIdByProfileId.get(saleUserId);
  }

  return saleUserId || null;
}

function resolveEmbedScopeLabel(scopeType, scopeId, teams, campaigns) {
  if (scopeType === 'team') {
    const team = (teams || []).find((row) => String(row.id) === String(scopeId));
    return team ? `Team: ${team.name}` : 'Team Scope';
  }

  if (scopeType === 'campaign') {
    const campaign = (campaigns || []).find((row) => String(row.id) === String(scopeId));
    return campaign ? `Campaign: ${campaign.name}` : 'Campaign Scope';
  }

  return 'All Teams & Campaigns';
}

function resolveReportDateRange(queryParams = {}) {
  const rawStartDate = String(queryParams.start_date || '').trim();
  const rawEndDate = String(queryParams.end_date || '').trim();

  if (
    isValidIsoDate(rawStartDate) &&
    isValidIsoDate(rawEndDate) &&
    rawStartDate <= rawEndDate
  ) {
    return {
      startDate: rawStartDate,
      endDate: rawEndDate,
      endDateExclusive: addDaysToIsoDate(rawEndDate, 1),
      weekOffset: null,
      usingCustomRange: true,
    };
  }

  const weekOffset = parseInt(queryParams.weekOffset || '0', 10) || 0;
  const { weekStart, weekEnd } = getWeekRange(weekOffset);

  return {
    startDate: weekStart,
    endDate: addDaysToIsoDate(weekEnd, -1),
    endDateExclusive: weekEnd,
    weekOffset,
    usingCustomRange: false,
  };
}

async function loadBufferFromUrl(url) {
  return new Promise((resolve) => {
    https
      .get(url, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return resolve(null);
        }

        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
      })
      .on('error', () => resolve(null));
  });
}

async function loadCapantraLogoBuffer() {
  const localLogoPath = path.join(__dirname, 'public', 'capantra.png');
  if (fs.existsSync(localLogoPath)) {
    return fs.readFileSync(localLogoPath);
  }

  return loadBufferFromUrl(CAPANTRA_LOGO_URL);
}

async function buildReportContext({ orgId, currentUser, queryParams = {} }) {
  const dateRange = resolveReportDateRange(queryParams);
  const reportByRaw = String(queryParams.report_by || 'person').trim().toLowerCase();
  const reportBy = ['team', 'campaign', 'person'].includes(reportByRaw) ? reportByRaw : 'person';
  const selectedEntityId = String(queryParams.entity_id || '').trim();

  const [usersResult, campaignsResult, teamsResult, salesResult] = await Promise.all([
    selectUsersByOrg(orgId),
    selectCampaignsByOrg(orgId),
    selectTeamsByOrg(orgId),
    selectSalesByOrg(orgId, null, dateRange.startDate, dateRange.endDateExclusive),
  ]);

  const users = usersResult.data || [];
  const campaigns = campaignsResult.data || [];
  const teams = teamsResult.data || [];
  const allSales = salesResult.data || [];

  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'subadmin';

  let scopedUsers = users;
  let currentTeamName = null;

  if (!isAdmin) {
    const { data: meRows } = await selectUserByUserId(currentUser.id, orgId);
    if (!meRows || meRows.length === 0) {
      throw new Error('Profile not found for reports');
    }

    const me = meRows[0];
    if (me.team_id) {
      scopedUsers = (users || []).filter((c) => String(c.team_id || '') === String(me.team_id));
      const myTeam = (teams || []).find((team) => String(team.id) === String(me.team_id)) || null;
      currentTeamName = myTeam ? myTeam.name : null;
    } else {
      scopedUsers = (users || []).filter((c) => String(c.id) === String(me.id));
    }
  }

  const salesByProfileId = buildSalesByProfileMap(scopedUsers, allSales);

  const teamOptions = (teams || []).filter((team) =>
    (scopedUsers || []).some((c) => String(c.team_id || '') === String(team.id))
  );

  const campaignOptions = (campaigns || []).filter((campaign) =>
    (scopedUsers || []).some((c) => String(c.campaign_id || '') === String(campaign.id))
  );

  const personOptions = (scopedUsers || []).map((c) => ({
    id: c.id,
    label: c.legal_name || c.email || 'Unnamed',
    team_id: c.team_id || null,
    campaign_id: c.campaign_id || null,
  }));

  let filteredUsers = scopedUsers;
  if (selectedEntityId) {
    if (reportBy === 'team') {
      filteredUsers = (scopedUsers || []).filter((c) => String(c.team_id || '') === selectedEntityId);
    } else if (reportBy === 'campaign') {
      filteredUsers = (scopedUsers || []).filter((c) => String(c.campaign_id || '') === selectedEntityId);
    } else {
      filteredUsers = (scopedUsers || []).filter((c) => String(c.id) === selectedEntityId);
    }
  }

  const filteredUserIds = (filteredUsers || []).map((user) => user.id).filter(Boolean);
  const [boothActivityResult, timeActivityResult] = await Promise.all([
    selectBoothSignActivity(filteredUserIds, orgId, dateRange.startDate, dateRange.endDateExclusive),
    selectTimeTrackingActivity(filteredUserIds, orgId, dateRange.startDate, dateRange.endDateExclusive),
  ]);

  const boothActivityByUserId = new Map(
    (boothActivityResult.data || []).map((row) => [String(row.user_id), row])
  );
  const timeActivityByUserId = new Map(
    (timeActivityResult.data || []).map((row) => [String(row.user_id), row])
  );

  const entries = (filteredUsers || []).map((user) => {
    const campaign = (campaigns || []).find((row) => String(row.id) === String(user.campaign_id)) || null;
    const team = (teams || []).find((row) => String(row.id) === String(user.team_id)) || null;

    const userSales = salesByProfileId.get(String(user.id)) || [];

    const {
      totalSales,
      totalSalesCount,
      revenue,
      cost,
      profit,
      bondCalculated,
      bondBalance,
      campaignBondHeld,
    } = calculateUserFinancials(user, campaign, userSales);

    const boothActivity = boothActivityByUserId.get(String(user.id)) || null;
    const timeActivity = timeActivityByUserId.get(String(user.id)) || null;

    const kpiTarget = Number(user.kpi_target) || 0;
    const kpiProgress = kpiTarget > 0 ? (totalSales / kpiTarget) * 100 : null;

    return {
      id: user.id,
      legal_name: user.legal_name,
      email: user.email,
      employment_type: user.employment_type || 'user',
      team_name: team ? team.name : null,
      campaign_name: campaign ? campaign.name : null,
      total_sales: totalSales,
      total_sales_count: totalSalesCount,
      revenue,
      cost,
      profit,
      bond_calculated: bondCalculated,
      bond_balance: bondBalance,
      campaign_bond_held: campaignBondHeld,
      kpi_target: kpiTarget,
      kpi_progress: kpiProgress,
      kpi_label: user.kpi_label || null,
      on_or_above_kpi: kpiTarget > 0 && totalSales >= kpiTarget,
      booth_first_sign_in: boothActivity ? boothActivity.booth_first_sign_in : null,
      booth_last_sign_out: boothActivity ? boothActivity.booth_last_sign_out : null,
      first_day_start: timeActivity ? timeActivity.first_day_start : null,
      last_day_end: timeActivity ? timeActivity.last_day_end : null,
    };
  });

  entries.sort((a, b) => (Number(b.total_sales) || 0) - (Number(a.total_sales) || 0));

  const totals = entries.reduce(
    (acc, row) => {
      acc.totalSales += Number(row.total_sales) || 0;
      acc.totalSalesCount += Number(row.total_sales_count) || 0;
      acc.totalRevenue += Number(row.revenue) || 0;
      acc.totalCost += Number(row.cost) || 0;
      acc.totalProfit += Number(row.profit) || 0;
      return acc;
    },
    {
      totalSales: 0,
      totalSalesCount: 0,
      totalRevenue: 0,
      totalCost: 0,
      totalProfit: 0,
    }
  );

  let selectedEntityLabel = 'All';
  if (selectedEntityId) {
    if (reportBy === 'team') {
      const selectedTeam = (teamOptions || []).find((team) => String(team.id) === selectedEntityId);
      selectedEntityLabel = selectedTeam ? selectedTeam.name : 'Selected Team';
    } else if (reportBy === 'campaign') {
      const selectedCampaign = (campaignOptions || []).find((campaign) => String(campaign.id) === selectedEntityId);
      selectedEntityLabel = selectedCampaign ? selectedCampaign.name : 'Selected Campaign';
    } else {
      const selectedPerson = (personOptions || []).find((person) => String(person.id) === selectedEntityId);
      selectedEntityLabel = selectedPerson ? selectedPerson.label : 'Selected Person';
    }
  }

  const reportEntityOptions =
    reportBy === 'team'
      ? teamOptions.map((team) => ({ id: team.id, label: team.name }))
      : reportBy === 'campaign'
        ? campaignOptions.map((campaign) => ({ id: campaign.id, label: campaign.name }))
        : personOptions.map((person) => ({ id: person.id, label: person.label }));

  return {
    entries,
    totals,
    isAdmin,
    currentTeamName,
    reportBy,
    selectedEntityId,
    selectedEntityLabel,
    reportEntityOptions,
    teamOptions,
    campaignOptions,
    personOptions,
    dateRange,
  };
}

async function getGeneralLeaderboardSnapshot(orgId, limit = 3) {
  const { weekStart, weekEnd } = getCurrentWeekRange();

  const [{ data: users }, { data: weekSales }] = await Promise.all([
    selectUsersByOrg(orgId),
    selectSalesByOrg(orgId, null, weekStart, weekEnd),
  ]);

  const userById = new Map(
    (users || []).map((user) => [String(user.id), user])
  );

  const salesByProfileId = buildSalesByProfileMap(users, weekSales);

  const totalsByUser = new Map();

  for (const [userId, matchedSales] of salesByProfileId.entries()) {
    const user = userById.get(userId);
    if (!user) continue;

    if (!totalsByUser.has(userId)) {
      totalsByUser.set(userId, {
        user_id: userId,
        legal_name: user.legal_name,
        total_sales_count: 0,
        total_amount: 0,
      });
    }

    const current = totalsByUser.get(userId);
    for (const sale of matchedSales || []) {
      const amount = Math.abs(Number(sale.amount) || 0);
      const salesCount = Number(sale.sales_count) || 0;
      const type = String(sale.type || 'sale').toLowerCase();

      if (type === 'cancellation') {
        current.total_amount -= amount;
        current.total_sales_count -= salesCount;
      } else {
        current.total_amount += amount;
        current.total_sales_count += salesCount;
      }
    }
  }

  const ranked = Array.from(totalsByUser.values())
    .map((row) => ({
      ...row,
      total_amount: Math.max(Number(row.total_amount) || 0, 0),
      total_sales_count: Math.max(Number(row.total_sales_count) || 0, 0),
    }))
    .sort((a, b) => {
      if (b.total_sales_count !== a.total_sales_count) {
        return b.total_sales_count - a.total_sales_count;
      }
      if (b.total_amount !== a.total_amount) {
        return b.total_amount - a.total_amount;
      }
      return String(a.legal_name || '').localeCompare(String(b.legal_name || ''));
    });

  return {
    weekStart,
    weekEnd,
    totalParticipants: ranked.length,
    entries: ranked.slice(0, Math.max(limit, 1)),
  };
}

async function getUserRaffleSummary(userId, orgId) {
  const { data: raffles } = await selectRafflesByOrg(orgId);
  if (!raffles || raffles.length === 0) {
    return null;
  }

  const activeRaffle = raffles.find((raffle) =>
    ['active', 'entries_generated'].includes(String(raffle.status || '').toLowerCase())
  );

  const selectedRaffle = activeRaffle || raffles[0];

  const [leaderboardResult, drawResult] = await Promise.all([
    selectRaffleLeaderboard(selectedRaffle.id, orgId),
    selectRaffleDrawResults(selectedRaffle.id, orgId),
  ]);

  const leaderboard = leaderboardResult.data || [];
  const drawResults = drawResult.data || [];

  const myEntry = leaderboard.find(
    (row) => String(row.user_id) === String(userId)
  ) || null;

  const myResult = drawResults.find(
    (row) => String(row.user_id) === String(userId)
  ) || null;

  const totalEntries = leaderboard.reduce(
    (sum, row) => sum + (Number(row.total_entries) || 0),
    0
  );

  return {
    raffle_id: selectedRaffle.id,
    raffle_name: selectedRaffle.name,
    status: selectedRaffle.status,
    start_date: selectedRaffle.start_date,
    end_date: selectedRaffle.end_date,
    draw_date: selectedRaffle.draw_date,
    participants: leaderboard.length,
    total_entries: totalEntries,
    top_entries: leaderboard.slice(0, 3),
    my_entries: myEntry ? Number(myEntry.total_entries) || 0 : 0,
    my_win: myResult
      ? {
          position: myResult.position,
          prize_description: myResult.prize_description,
          winning_ticket: myResult.winning_ticket,
        }
      : null,
  };
}

function buildTeamsSummaryMessage({ raffle, leaderboard }) {
  const topRows = (leaderboard || []).slice(0, 3);
  const nextDrawDate = raffle?.draw_date || '-';

  const topLines = topRows.length === 0
    ? ['No entries generated yet.']
    : topRows.map((row, index) => `${index + 1}. ${row.legal_name} — ${row.total_entries} entries`);

  return [
    'Sales Incentive Leaderboard',
    '',
    ...topLines,
    '',
    `Next Draw: ${nextDrawDate}`,
  ].join('\n');
}

async function createNextRecurringRaffleIfNeeded({ raffle, orgId, actorUserId }) {
  const nextWindow = buildNextRecurringRaffleWindow(raffle);
  if (!nextWindow) {
    return {
      data: null,
      alreadyExists: false,
      error: null,
    };
  }

  const { data: existingRaffles } = await selectRafflesByOrg(orgId);
  const alreadyExists = (existingRaffles || []).find((row) =>
    String(row.start_date || '') === String(nextWindow.nextStartDate) &&
    String(row.end_date || '') === String(nextWindow.nextEndDate) &&
    normalizeRaffleRepeatFrequency(row.repeat_frequency) === nextWindow.repeatFrequency
  );

  if (alreadyExists) {
    return {
      data: alreadyExists,
      alreadyExists: true,
      error: null,
    };
  }

  const { data: insertedRows, error } = await insertRaffle(
    {
      name: raffle.name,
      start_date: nextWindow.nextStartDate,
      end_date: nextWindow.nextEndDate,
      draw_date: nextWindow.nextDrawDate,
      status: 'draft',
      entry_period_days: nextWindow.entryPeriodDays,
      draw_delay_days: nextWindow.drawDelayDays,
      repeat_frequency: nextWindow.repeatFrequency,
      created_by: actorUserId || raffle.created_by || null,
      notes: raffle.notes || null,
    },
    orgId
  );

  if (error) {
    return {
      data: null,
      alreadyExists: false,
      error,
    };
  }

  const nextRaffle = insertedRows && insertedRows[0] ? insertedRows[0] : null;
  if (nextRaffle) {
    const { data: sourcePrizes, error: sourcePrizesError } = await selectRafflePrizes(raffle.id, orgId);
    if (sourcePrizesError) {
      return {
        data: nextRaffle,
        alreadyExists: false,
        error: sourcePrizesError,
      };
    }

    let copiedPrizeCount = 0;
    for (const prize of sourcePrizes || []) {
      const { error: copyPrizeError } = await insertRafflePrize(
        {
          raffle_id: nextRaffle.id,
          position: Number(prize.position) || (copiedPrizeCount + 1),
          description: prize.description,
          value: Number(prize.value) || 0,
        },
        orgId
      );

      if (copyPrizeError) {
        return {
          data: nextRaffle,
          alreadyExists: false,
          error: copyPrizeError,
        };
      }

      copiedPrizeCount += 1;
    }

    await insertAuditLog(
      {
        event_type: 'raffle_auto_repeat_created',
        user_id: actorUserId,
        metadata: {
          source_raffle_id: raffle.id,
          next_raffle_id: nextRaffle.id,
          repeat_frequency: nextWindow.repeatFrequency,
          start_date: nextRaffle.start_date,
          end_date: nextRaffle.end_date,
          draw_date: nextRaffle.draw_date,
          copied_prize_count: copiedPrizeCount,
        },
        entity_type: 'raffle',
        entity_id: nextRaffle.id,
      },
      orgId
    );
  }

  return {
    data: nextRaffle,
    alreadyExists: false,
    error: null,
  };
}

async function generateRaffleEntriesForPeriod({
  raffleId,
  orgId,
  actorUserId,
  goldenTicketUserIds = [],
}) {
  const { data: raffleRows } = await selectRaffleById(raffleId, orgId);
  const raffle = raffleRows && raffleRows[0] ? raffleRows[0] : null;

  if (!raffle) {
    return { data: null, error: new Error('Raffle not found') };
  }

  await clearRaffleEntries(raffleId, orgId);

  const endExclusive = addDaysToIsoDate(raffle.end_date, 1);
  const { data: periodSales } = await selectSalesByOrg(
    orgId,
    null,
    raffle.start_date,
    endExclusive
  );

  const { data: acceptedParticipantRows } = await selectAcceptedRaffleParticipantIds(orgId);
  const { data: usersInOrg } = await selectUsersByOrg(orgId);
  const saleAuthLookup = {
    authUserIdSet: new Set((usersInOrg || []).map((user) => String(user.user_id || '')).filter(Boolean)),
    authUserIdByProfileId: new Map(
      (usersInOrg || [])
        .filter((user) => user && user.id && user.user_id)
        .map((user) => [String(user.id), String(user.user_id)])
    ),
  };
  const acceptedParticipantsSet = new Set(
    (acceptedParticipantRows || []).map((row) => String(row.user_id))
  );

  const goldenSet = new Set(goldenTicketUserIds.map((id) => String(id)));
  let insertedRows = 0;
  let skippedRows = 0;
  let skippedNoTerms = 0;

  for (const sale of periodSales || []) {
    if (!sale) {
      skippedRows += 1;
      continue;
    }

    const type = String(sale.type || 'sale').toLowerCase();
    if (type !== 'sale') {
      skippedRows += 1;
      continue;
    }

    const baseEntries = Math.max(parseInt(sale.sales_count || '0', 10) || 0, 0);
    if (baseEntries <= 0) {
      skippedRows += 1;
      continue;
    }

    const userId = resolveSaleAuthUserId(sale, saleAuthLookup);
    if (!userId) {
      skippedRows += 1;
      continue;
    }

    if (!acceptedParticipantsSet.has(userId)) {
      skippedRows += 1;
      skippedNoTerms += 1;
      continue;
    }

    const bonusEntries = goldenSet.has(userId) ? baseEntries : 0;
    const totalEntries = baseEntries + bonusEntries;

    const { error: insertError } = await insertRaffleEntry(
      {
        raffle_id: raffleId,
        user_id: userId,
        sales_entry_id: sale.id,
        entry_date: sale.date,
        base_entries: baseEntries,
        bonus_entries: bonusEntries,
        total_entries: totalEntries,
        created_by: actorUserId,
        metadata: {
          source: 'sales_ledger',
          sale_type: type,
        },
      },
      orgId
    );

    if (insertError) {
      return { data: null, error: insertError };
    }

    insertedRows += 1;
  }

  const { data: leaderboardRows } = await selectRaffleLeaderboard(raffleId, orgId);
  const totalEntries = (leaderboardRows || []).reduce(
    (sum, row) => sum + (Number(row.total_entries) || 0),
    0
  );

  await updateRaffle(
    raffleId,
    orgId,
    { status: 'entries_generated' }
  );

  await insertAuditLog(
    {
      event_type: 'raffle_entries_generated',
      user_id: actorUserId,
      metadata: {
        raffle_id: raffleId,
        inserted_rows: insertedRows,
        skipped_rows: skippedRows,
        skipped_no_terms: skippedNoTerms,
        participants: (leaderboardRows || []).length,
        total_entries: totalEntries,
      },
      entity_type: 'raffle',
      entity_id: raffleId,
    },
    orgId
  );

  return {
    data: {
      raffle,
      insertedRows,
      skippedRows,
      skippedNoTerms,
      participants: (leaderboardRows || []).length,
      totalEntries,
    },
    error: null,
  };
}

async function runSecureRaffleDraw({ raffleId, orgId, actorUserId }) {
  const { data: raffleRows } = await selectRaffleById(raffleId, orgId);
  const raffle = raffleRows && raffleRows[0] ? raffleRows[0] : null;

  if (!raffle) {
    return { data: null, error: new Error('Raffle not found') };
  }

  const { data: existingResults } = await selectRaffleDrawResults(raffleId, orgId);
  if (existingResults && existingResults.length > 0) {
    return { data: null, error: new Error('This raffle has already been drawn') };
  }

  const { data: prizes } = await selectRafflePrizes(raffleId, orgId);
  if (!prizes || prizes.length === 0) {
    return { data: null, error: new Error('Add prizes before running the draw') };
  }

  const { data: eligibleRows } = await selectRaffleEligibleEntries(raffleId, orgId);
  const pool = (eligibleRows || []).map((row) => ({
    user_id: row.user_id,
    legal_name: row.legal_name,
    entries: Math.max(Number(row.total_entries) || 0, 0),
  })).filter((row) => row.entries > 0);

  if (pool.length === 0) {
    return { data: null, error: new Error('No eligible entries available to draw') };
  }

  const orderedPrizes = [...prizes].sort((a, b) => Number(a.position) - Number(b.position));
  const winners = [];

  for (const prize of orderedPrizes) {
    const totalTickets = pool.reduce((sum, item) => sum + item.entries, 0);
    if (totalTickets <= 0) break;

    const seed = crypto.randomBytes(16).toString('hex');
    const winningTicket = crypto.randomInt(1, totalTickets + 1);

    let cumulative = 0;
    let winner = null;

    for (const item of pool) {
      cumulative += item.entries;
      if (winningTicket <= cumulative) {
        winner = item;
        break;
      }
    }

    if (!winner) {
      return { data: null, error: new Error('Failed to map ticket to winner') };
    }

    const { data: inserted, error: drawInsertError } = await insertRaffleDrawResult(
      {
        raffle_id: raffleId,
        user_id: winner.user_id,
        prize_id: prize.id,
        position: Number(prize.position) || (winners.length + 1),
        winning_ticket: winningTicket,
        total_tickets: totalTickets,
        rng_seed: seed,
        drawn_by: actorUserId,
        drawn_at: new Date().toISOString(),
      },
      orgId
    );

    if (drawInsertError) {
      return { data: null, error: drawInsertError };
    }

    const drawRow = inserted && inserted[0] ? inserted[0] : null;
    winners.push({
      ...drawRow,
      legal_name: winner.legal_name,
      prize_description: prize.description,
      prize_value: prize.value,
    });

    await insertAuditLog(
      {
        event_type: 'raffle_draw_position_completed',
        user_id: actorUserId,
        metadata: {
          raffle_id: raffleId,
          position: Number(prize.position) || (winners.length),
          user_id: winner.user_id,
          winning_ticket: winningTicket,
          total_tickets: totalTickets,
          rng_seed: seed,
        },
        entity_type: 'raffle',
        entity_id: raffleId,
      },
      orgId
    );

    const nextPool = pool.filter((item) => item.user_id !== winner.user_id);
    pool.length = 0;
    pool.push(...nextPool);
  }

  if (winners.length === 0) {
    return { data: null, error: new Error('No winners generated') };
  }

  await updateRaffle(raffleId, orgId, { status: 'drawn' });

  await insertAuditLog(
    {
      event_type: 'raffle_draw_completed',
      user_id: actorUserId,
      metadata: {
        raffle_id: raffleId,
        winners_count: winners.length,
      },
      entity_type: 'raffle',
      entity_id: raffleId,
    },
    orgId
  );

  let nextRaffle = null;
  let nextRaffleAlreadyExists = false;
  let autoRepeatError = null;

  if (normalizeRaffleRepeatFrequency(raffle.repeat_frequency) !== 'none') {
    const {
      data: createdOrExistingNextRaffle,
      alreadyExists,
      error: recurringError,
    } = await createNextRecurringRaffleIfNeeded({
      raffle,
      orgId,
      actorUserId,
    });

    nextRaffle = createdOrExistingNextRaffle || null;
    nextRaffleAlreadyExists = alreadyExists === true;
    if (recurringError) {
      autoRepeatError = recurringError.message || 'Failed to create next recurring raffle';
      console.error('Error auto-creating recurring raffle:', recurringError);
    }
  }

  return {
    data: {
      winners,
      nextRaffle,
      nextRaffleAlreadyExists,
      autoRepeatError,
    },
    error: null,
  };
}

async function getSessionUserId(req) {
  if (req?.session?.user?.user_id) {
    return req.session.user.user_id;
  }

  const userId = req?.session?.user?.id;
  if (!userId) return null;

  const orgId = getRequestOrgId(req);
  const { data: users } = await selectUserByUserId(userId, orgId);
  if (!users || users.length === 0) return null;

  req.session.user.user_id = users[0].id;
  return users[0].id;
}

async function selectTermsAcknowledgements(profileId, authUserId, orgId) {
  const candidateIds = [];
  const profileIdText = String(profileId || '').trim();
  const authUserIdText = String(authUserId || '').trim();

  if (profileIdText) candidateIds.push(profileIdText);
  if (authUserIdText && authUserIdText !== profileIdText) candidateIds.push(authUserIdText);

  let participantTerms = null;
  let commissionTerms = null;

  for (const candidateId of candidateIds) {
    if (!participantTerms) {
      const { data: participantTermsRows } = await selectRaffleParticipantTerms(candidateId, orgId);
      participantTerms = participantTermsRows && participantTermsRows[0] ? participantTermsRows[0] : null;
    }

    if (!commissionTerms) {
      const { data: commissionTermsRows } = await selectCommissionTermsAcceptance(candidateId, orgId);
      commissionTerms = commissionTermsRows && commissionTermsRows[0] ? commissionTermsRows[0] : null;
    }

    if (participantTerms && commissionTerms) {
      break;
    }
  }

  return { participantTerms, commissionTerms };
}

// ---------- Admin: Upload User Contract ----------
app.post(
  '/admin/users/:id/contract',
  requireRole('admin', 'subadmin'),
  upload.single('contract_file'),
  async (req, res) => {
    const userId = req.params.id;
    const orgId = getRequestOrgId(req);

    if (!req.file) {
      return res.redirect(
        `/admin/users/${userId}/view?error=No file uploaded`
      );
    }

    try {
      // 1) Make sure user exists
      const { data: user } = await selectUserById(
        userId,
        orgId
      );

      if (!user || user.length === 0) {
        console.error('Error finding user for contract upload');
        return res.status(404).send('User not found');
      }

      // 2) Upload file to S3
      const { data: filePath, error: uploadError } = await uploadUserContract(
        req.file.originalname,
        req.file.buffer,
        req.file.mimetype
      );

      if (uploadError) {
        console.error('Error uploading user contract file:', uploadError);
        return res.redirect(
          `/admin/users/${userId}/view?error=Could not upload contract file`
        );
      }

      // 3) Save storage path on the user record
      await updateUser(userId, orgId, {
        contract_file: filePath,
      });

      res.redirect(`/admin/users/${userId}/view`);
    } catch (err) {
      console.error('Unexpected error uploading user contract:', err);
      res.redirect(
        `/admin/users/${userId}/view?error=Unexpected error uploading contract`
      );
    }
  }
);

// ---------- Seed a default admin ----------
async function ensureDefaultAdmin() {
  try {
    const { data: existing } = await query(
      "SELECT * FROM sales.users WHERE role = 'admin' LIMIT 1"
    );

    if (existing && existing.length > 0) return;

    const email = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@example.com').trim().toLowerCase();
    const password = process.env.DEFAULT_ADMIN_PASSWORD || 'admin123';
    const hash = await bcrypt.hash(password, 10);

    const { error: createError } = await insertUser(
      {
        email,
        password_hash: hash,
        role: 'admin',
        full_name: 'Default Admin',
      },
      DEFAULT_ORG_ID
    );

    if (!createError) {
      console.log(
        `\nDefault admin created for ${email}. ` +
        'Set DEFAULT_ADMIN_EMAIL and DEFAULT_ADMIN_PASSWORD to change bootstrap credentials.\n'
      );
    }
  } catch (err) {
    console.error('Error ensuring default admin:', err);
  }
}

// ---------- Root ----------
app.get('/', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/login');
  }
  return res.redirect(getLandingPathForUser(req.session.user));
});

app.get('/dashboard', requireRole('admin', 'subadmin'), (req, res) => {
  res.redirect('/admin');
});

// ---------- Contact ----------
app.get('/contact', (req, res) => {
  const success = req.query.success === '1';
  const error = req.query.error ? String(req.query.error) : null;

  return res.render('contact', {
    success,
    error,
    form: {
      name: '',
      email: '',
      company: '',
      role: '',
      message: '',
    },
    currentPage: 'contact',
  });
});

app.post('/contact', (req, res) => {
  const form = {
    name: String(req.body?.name || '').trim(),
    email: String(req.body?.email || '').trim(),
    company: String(req.body?.company || '').trim(),
    role: String(req.body?.role || '').trim(),
    message: String(req.body?.message || '').trim(),
  };

  if (!form.name || !form.email || !form.message) {
    return res.status(400).render('contact', {
      success: false,
      error: 'Name, email and message are required.',
      form,
      currentPage: 'contact',
    });
  }

  return res.redirect('/contact?success=1');
});

// ---------- Auth Routes ----------
app.get('/login', (req, res) => {
  if (req.session.user) {
    return res.redirect(getLandingPathForUser(req.session.user));
  }
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const rawEmail = req.body && req.body.email;
  const rawPassword = req.body && req.body.password;
  const email = String(rawEmail || '').trim().toLowerCase();
  const password = String(rawPassword || '').trim();

  if (!email || !password) {
    return res.render('login', { error: 'Invalid email or password.' });
  }

  const { data: users } = await selectUserByEmail(email);

  if (!users || users.length === 0) {
    return res.render('login', { error: 'Invalid email or password.' });
  }

  const user = users[0];
  const match = await bcrypt.compare(password, user.password_hash || '');
  if (!match) {
    return res.render('login', { error: 'Invalid email or password.' });
  }

  req.session.user = {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    role: normalizeUserRole(user.role),
    org_id: user.org_id || DEFAULT_ORG_ID,
  };

  if (normalizeUserRole(user.role) === 'user') {
    const { data: users } = await selectUserByUserId(
      user.id,
      req.session.user.org_id,
      { includeTerminated: true }
    );

    if (!users || users.length === 0) {
      req.session.destroy(() => {
        res.render('login', { error: 'No active profile found for this account.' });
      });
      return;
    }

    if (users[0].is_terminated) {
      req.session.destroy(() => {
        res.render('login', { error: 'This employee account has been terminated. Contact admin.' });
      });
      return;
    }

    req.session.user.user_id = users[0].id;
    req.session.user.display_role =
      String(users[0].employment_type || 'employee').toLowerCase() === 'employee'
        ? 'employee'
        : 'user';
  }

  res.redirect(getLandingPathForUser(req.session.user));
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

// ---------- Admin Dashboard (/admin) ----------
app.get('/admin', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
  const { weekStart, weekEnd } = getWeekRange(weekOffset);
  const weekStartLabel = formatDateDDMMYYYY(weekStart);
  const weekEndLabel = formatDateDDMMYYYY(weekEnd);

  const { data: users } = await selectUsersByOrg(orgId);
  const { data: campaigns } = await selectCampaignsByOrg(orgId);
  const { data: teams } = await selectTeamsByOrg(orgId);
  const { data: weekSales } = await selectSalesByOrg(orgId, null, weekStart, weekEnd);
  const weekSalesByProfileId = buildSalesByProfileMap(users, weekSales);

  const rows = await Promise.all(
    (users || []).map(async (c) => {
      const campaign = (campaigns || []).find((cam) => cam.id === c.campaign_id) || null;
      const team = (teams || []).find((t) => t.id === c.team_id) || null;
      const userSales = weekSalesByProfileId.get(String(c.id)) || [];

      const {
        totalSales,
        revenue,
        cost,
        bondCalculated,
        bondBalance,
        profit,
        campaignBondHeld,
      } = calculateUserFinancials(c, campaign, userSales);

      const employmentType = c.employment_type || 'user';
      const isEmployee = employmentType === 'employee';
      
      // Fetch KPI indicators
      const { data: kpiIndicators } = await selectKpiIndicators(c.id, orgId);
      const primaryKpi = (kpiIndicators || []).find((k) => k.indicator_type === 'total_dollars');
      const kpiTarget = primaryKpi ? Number(primaryKpi.target) || 0 : 0;
      const kpiProgress = kpiTarget > 0 ? (totalSales / kpiTarget) * 100 : null;

      return {
        ...c,
        team_name: team ? team.name : null,
        campaign_name: campaign ? campaign.name : null,
        total_sales: totalSales,
        revenue,
        cost,
        bond_calculated: bondCalculated,
        bond_balance: bondBalance,
        profit,
        campaign_bond_held: campaignBondHeld,
        employment_type: employmentType,
        is_employee: isEmployee,
        kpi_target: kpiTarget,
        kpi_indicators: kpiIndicators || [],
        kpi_progress: kpiProgress,
      };
    })
  );

  const usersOnly = rows.filter((r) => !r.is_employee);
  const employeesOnly = rows.filter((r) => r.is_employee);

  const sortByTeamThenName = (a, b) => {
    const teamA = (a.team_name || 'Unassigned Team').toLowerCase();
    const teamB = (b.team_name || 'Unassigned Team').toLowerCase();
    const teamCompare = teamA.localeCompare(teamB);
    if (teamCompare !== 0) return teamCompare;

    const nameA = (a.legal_name || a.email || '').toLowerCase();
    const nameB = (b.legal_name || b.email || '').toLowerCase();
    return nameA.localeCompare(nameB);
  };

  const allPeopleSorted = [...rows].sort(sortByTeamThenName);
  const peopleByTeam = allPeopleSorted.reduce((acc, person) => {
    const teamName = person.team_name || 'Unassigned Team';
    if (!acc[teamName]) acc[teamName] = [];
    acc[teamName].push(person);
    return acc;
  }, {});

  const teamOrder = Object.keys(peopleByTeam);

  const totalSales = rows.reduce((sum, r) => sum + (r.total_sales || 0), 0);
  const totalCost = rows.reduce((sum, r) => sum + (r.cost || 0), 0);
  const totalProfit = rows.reduce((sum, r) => sum + (r.profit || 0), 0);
  const totalBond = rows.reduce((sum, r) => sum + (r.bond_balance || 0), 0);
  const totalCampaignBondHeld = rows.reduce((sum, r) => sum + (r.campaign_bond_held || 0), 0);
  const totalUserBondHeld = rows.reduce((sum, r) => sum + (r.bond_calculated || 0), 0);
  const totalMultiply = usersOnly.reduce((sum, r) => sum + (Number(r.compensation) || 0), 0);

  res.render('admin_dashboard', {
    users: usersOnly,
    employees: employeesOnly,
    peopleByTeam,
    teamOrder,
    totalSales,
    totalCost,
    totalProfit,
    totalBond,
    totalMultiply,
    totalCampaignBondHeld,
    totalUserBondHeld,
    weekStart: weekStartLabel,
    weekEnd: weekEndLabel,
    weekOffset,
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'dashboard',
  });
});

// ---------- Admin: Raffles ----------
app.get('/admin/raffles', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const { data: raffles } = await selectRafflesByOrg(orgId);

  res.render('admin_raffles', {
    raffles: raffles || [],
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'raffles',
  });
});

app.get('/admin/raffles/history', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const { data: historyRows } = await selectRaffleHistory(orgId, { limit: 500 });

  res.render('admin_raffle_history', {
    rows: historyRows || [],
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'raffles',
  });
});

app.post('/admin/raffles/save', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = req.session.user.id;
  const { id, name, start_date, end_date, draw_date, status, notes, repeat_frequency } = req.body;

  if (!name || !start_date || !end_date || !draw_date) {
    return res.redirect('/admin/raffles?statusError=' + encodeURIComponent('Name, start date, end date and draw date are required.'));
  }

  if (!isValidIsoDate(start_date) || !isValidIsoDate(end_date) || !isValidIsoDate(draw_date)) {
    const target = id ? `/admin/raffles/${id}` : '/admin/raffles';
    return res.redirect(`${target}?statusError=` + encodeURIComponent('Dates must use valid YYYY-MM-DD format.'));
  }

  if (end_date < start_date) {
    const target = id ? `/admin/raffles/${id}` : '/admin/raffles';
    return res.redirect(`${target}?statusError=` + encodeURIComponent('Entry end date must be on or after entry start date.'));
  }

  if (draw_date < end_date) {
    const target = id ? `/admin/raffles/${id}` : '/admin/raffles';
    return res.redirect(`${target}?statusError=` + encodeURIComponent('Draw date must be on or after entry end date.'));
  }

  const normalizedRepeatFrequency = normalizeRaffleRepeatFrequency(repeat_frequency);
  const entryPeriodDays = computeEntryPeriodDays(start_date, end_date);
  const drawDelayDays = computeDrawDelayDays(end_date, draw_date);

  const payload = {
    name: name.trim(),
    start_date,
    end_date,
    draw_date,
    status: status || 'draft',
    repeat_frequency: normalizedRepeatFrequency,
    entry_period_days: entryPeriodDays,
    draw_delay_days: drawDelayDays,
    notes: notes || null,
  };

  if (id) {
    const { data: updatedRows, error } = await updateRaffle(id, orgId, payload);
    if (error) {
      return res.redirect(`/admin/raffles/${id}?statusError=` + encodeURIComponent('Could not update raffle.'));
    }

    const updated = updatedRows && updatedRows[0] ? updatedRows[0] : null;
    if (!updated) {
      return res.redirect('/admin/raffles?statusError=' + encodeURIComponent('Raffle not found.'));
    }

    await insertAuditLog(
      {
        event_type: 'raffle_updated',
        user_id: userId,
        metadata: {
          raffle_id: updated.id,
          name: updated.name,
          status: updated.status,
          start_date: updated.start_date,
          end_date: updated.end_date,
          draw_date: updated.draw_date,
          repeat_frequency: updated.repeat_frequency || 'none',
        },
        entity_type: 'raffle',
        entity_id: updated.id,
      },
      orgId
    );

    return res.redirect(`/admin/raffles/${updated.id}?statusSuccess=` + encodeURIComponent('Raffle updated.'));
  }

  const { data, error } = await insertRaffle(
    {
      ...payload,
      created_by: userId,
    },
    orgId
  );

  if (error) {
    return res.redirect('/admin/raffles?statusError=' + encodeURIComponent('Could not create raffle.'));
  }

  const created = data && data[0] ? data[0] : null;
  if (!created) {
    return res.redirect('/admin/raffles?statusError=' + encodeURIComponent('Raffle creation returned no record.'));
  }

  await insertAuditLog(
    {
      event_type: 'raffle_created',
      user_id: userId,
      metadata: {
        raffle_id: created.id,
        name: created.name,
      },
      entity_type: 'raffle',
      entity_id: created.id,
    },
    orgId
  );

  res.redirect(`/admin/raffles/${created.id}?statusSuccess=${encodeURIComponent('Raffle created.')}`);
});

app.get('/admin/raffles/:id', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;

  const { data: raffleRows } = await selectRaffleById(raffleId, orgId);
  const raffle = raffleRows && raffleRows[0] ? raffleRows[0] : null;
  if (!raffle) {
    return res.status(404).send('Raffle not found');
  }

  const [prizesResult, leaderboardResult, drawResultsResult] = await Promise.all([
    selectRafflePrizes(raffleId, orgId),
    selectRaffleLeaderboard(raffleId, orgId),
    selectRaffleDrawResults(raffleId, orgId),
  ]);

  const prizes = prizesResult.data || [];
  const leaderboard = leaderboardResult.data || [];
  const drawResults = drawResultsResult.data || [];

  const totalEntries = leaderboard.reduce((sum, row) => sum + (Number(row.total_entries) || 0), 0);
  const participants = leaderboard.length;

  res.render('admin_raffle_view', {
    raffle,
    prizes,
    leaderboard,
    drawResults,
    totalEntries,
    participants,
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'raffles',
  });
});

app.post('/admin/raffles/:id/prizes/save', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;
  const { position, description, value } = req.body;

  if (!position || !description) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('Prize position and description are required.')}`);
  }

  const numericPosition = parseInt(position, 10);
  if (!Number.isFinite(numericPosition) || numericPosition <= 0) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('Prize position must be a positive number.')}`);
  }

  const { error } = await insertRafflePrize(
    {
      raffle_id: raffleId,
      position: numericPosition,
      description: String(description).trim(),
      value: parseFloat(value || '0') || 0,
    },
    orgId
  );

  if (error) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('Could not add prize (position may already exist).')}`);
  }

  res.redirect(`/admin/raffles/${raffleId}?statusSuccess=${encodeURIComponent('Prize added.')}`);
});

app.post('/admin/raffles/:id/prizes/:prizeId/delete', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;
  const prizeId = req.params.prizeId;

  await deleteRafflePrize(prizeId, raffleId, orgId);
  res.redirect(`/admin/raffles/${raffleId}?statusSuccess=${encodeURIComponent('Prize removed.')}`);
});

app.post('/admin/raffles/:id/generate-entries', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;
  const actorUserId = req.session.user.id;
  const goldenTicketUserIds = normalizeUuidList(req.body.golden_ticket_users);

  const { data, error } = await generateRaffleEntriesForPeriod({
    raffleId,
    orgId,
    actorUserId,
    goldenTicketUserIds,
  });

  if (error) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent(error.message || 'Failed to generate entries.')}`);
  }

  return res.redirect(
    `/admin/raffles/${raffleId}?statusSuccess=${encodeURIComponent(
      `Entries generated: ${data.totalEntries} across ${data.participants} participants. Excluded (terms not accepted): ${data.skippedNoTerms}.`
    )}`
  );
});

app.post('/admin/raffles/:id/draw', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;
  const actorUserId = req.session.user.id;

  const { data, error } = await runSecureRaffleDraw({ raffleId, orgId, actorUserId });
  if (error) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent(error.message || 'Failed to run draw.')}`);
  }

  const winners = data?.winners || [];
  let successMessage = `Draw completed with ${winners.length} winner(s).`;

  if (data?.nextRaffle && data?.nextRaffleAlreadyExists !== true) {
    successMessage += ` Next recurring draw created: ${data.nextRaffle.start_date} → ${data.nextRaffle.end_date} (Draw ${data.nextRaffle.draw_date}).`;
  } else if (data?.nextRaffleAlreadyExists) {
    successMessage += ' Next recurring draw already exists.';
  }

  if (data?.autoRepeatError) {
    successMessage += ` Auto-repeat warning: ${data.autoRepeatError}.`;
  }

  return res.redirect(
    `/admin/raffles/${raffleId}?statusSuccess=${encodeURIComponent(successMessage)}`
  );
});

app.post('/admin/raffles/:id/send-teams-summary', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.id;
  const actorUserId = req.session.user.id;
  const webhookUrl = process.env.TEAMS_WEBHOOK_URL;

  if (!webhookUrl) {
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('TEAMS_WEBHOOK_URL is not configured.')}`);
  }

  const { data: raffleRows } = await selectRaffleById(raffleId, orgId);
  const raffle = raffleRows && raffleRows[0] ? raffleRows[0] : null;
  if (!raffle) {
    return res.redirect('/admin/raffles?statusError=' + encodeURIComponent('Raffle not found'));
  }

  const { data: leaderboardRows } = await selectRaffleLeaderboard(raffleId, orgId);
  const message = buildTeamsSummaryMessage({ raffle, leaderboard: leaderboardRows || [] });

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message }),
    });

    if (!response.ok) {
      return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('Teams webhook call failed.')}`);
    }

    await insertAuditLog(
      {
        event_type: 'raffle_teams_summary_sent',
        user_id: actorUserId,
        metadata: {
          raffle_id: raffleId,
          leaderboard_count: (leaderboardRows || []).length,
        },
        entity_type: 'raffle',
        entity_id: raffleId,
      },
      orgId
    );

    return res.redirect(`/admin/raffles/${raffleId}?statusSuccess=${encodeURIComponent('Teams summary sent.')}`);
  } catch (err) {
    console.error('Error sending Teams summary:', err);
    return res.redirect(`/admin/raffles/${raffleId}?statusError=${encodeURIComponent('Error sending Teams summary.')}`);
  }
});

// ---------- Raffle API (v1) ----------
app.post('/api/v1/raffles', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = req.session.user.id;
  const { name, start_date, end_date, draw_date, repeat_frequency } = req.body || {};

  if (!name || !start_date || !end_date || !draw_date) {
    return res.status(400).json({ error: 'name, start_date, end_date and draw_date are required' });
  }

  if (!isValidIsoDate(start_date) || !isValidIsoDate(end_date) || !isValidIsoDate(draw_date)) {
    return res.status(400).json({ error: 'Dates must use valid YYYY-MM-DD format' });
  }

  if (end_date < start_date) {
    return res.status(400).json({ error: 'end_date must be on or after start_date' });
  }

  if (draw_date < end_date) {
    return res.status(400).json({ error: 'draw_date must be on or after end_date' });
  }

  const normalizedRepeatFrequency = normalizeRaffleRepeatFrequency(repeat_frequency);

  const { data, error } = await insertRaffle(
    {
      name: String(name).trim(),
      start_date,
      end_date,
      draw_date,
      status: 'draft',
      repeat_frequency: normalizedRepeatFrequency,
      entry_period_days: computeEntryPeriodDays(start_date, end_date),
      draw_delay_days: computeDrawDelayDays(end_date, draw_date),
      created_by: userId,
    },
    orgId
  );

  if (error) {
    return res.status(500).json({ error: 'Failed to create raffle' });
  }

  return res.status(201).json(data[0]);
});

app.post('/api/v1/sales', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const { employee_id, user_id, date, sales_units } = req.body || {};
  const userId = user_id || employee_id;

  if (!userId || !date) {
    return res.status(400).json({ error: 'employee_id/user_id and date are required' });
  }

  const units = Math.max(parseInt(sales_units || '0', 10) || 0, 0);
  const { data, error } = await insertSale(
    {
      user_id: userId,
      date,
      type: 'sale',
      applied_to: 'sales',
      amount: 0,
      sales_count: units,
      note: 'API v1 sales import',
    },
    orgId
  );

  if (error) {
    return res.status(500).json({ error: 'Failed to add sales entry' });
  }

  return res.status(201).json(data[0]);
});

app.post('/api/v1/raffles/:raffleId/generate-entries', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const actorUserId = req.session.user.id;
  const raffleId = req.params.raffleId;
  const goldenTicketUserIds = normalizeUuidList(req.body?.golden_ticket_users);

  const { data, error } = await generateRaffleEntriesForPeriod({
    raffleId,
    orgId,
    actorUserId,
    goldenTicketUserIds,
  });

  if (error) {
    return res.status(400).json({ error: error.message || 'Failed to generate entries' });
  }

  return res.json({
    raffle_id: raffleId,
    participants: data.participants,
    total_entries: data.totalEntries,
    inserted_rows: data.insertedRows,
    skipped_rows: data.skippedRows,
    skipped_no_terms: data.skippedNoTerms,
  });
});

app.get('/api/v1/raffles/:raffleId/leaderboard', requireRole(), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.raffleId;

  const { data, error } = await selectRaffleLeaderboard(raffleId, orgId);
  if (error) {
    return res.status(500).json({ error: 'Failed to fetch leaderboard' });
  }

  return res.json(
    (data || []).map((row) => ({
      employee: row.legal_name,
      entries: Number(row.total_entries) || 0,
      base_entries: Number(row.base_entries) || 0,
      bonus_entries: Number(row.bonus_entries) || 0,
      employee_id: row.user_id,
    }))
  );
});

app.post('/api/v1/raffles/:raffleId/draw', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const actorUserId = req.session.user.id;
  const raffleId = req.params.raffleId;

  const { data, error } = await runSecureRaffleDraw({ raffleId, orgId, actorUserId });
  if (error) {
    return res.status(400).json({ error: error.message || 'Failed to run draw' });
  }

  const winners = data?.winners || [];

  return res.json({
    raffle_id: raffleId,
    winners: winners.map((winner) => ({
      position: winner.position,
      employee: winner.legal_name,
      ticket: winner.winning_ticket,
      prize: winner.prize_description,
      value: winner.prize_value,
    })),
    next_raffle: data?.nextRaffle
      ? {
          id: data.nextRaffle.id,
          start_date: data.nextRaffle.start_date,
          end_date: data.nextRaffle.end_date,
          draw_date: data.nextRaffle.draw_date,
          already_exists: data.nextRaffleAlreadyExists === true,
        }
      : null,
    auto_repeat_error: data?.autoRepeatError || null,
  });
});

app.post('/api/v1/raffles/:raffleId/send-teams-summary', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const raffleId = req.params.raffleId;
  const webhookUrl = process.env.TEAMS_WEBHOOK_URL;

  if (!webhookUrl) {
    return res.status(400).json({ error: 'TEAMS_WEBHOOK_URL is not configured' });
  }

  const { data: raffleRows } = await selectRaffleById(raffleId, orgId);
  const raffle = raffleRows && raffleRows[0] ? raffleRows[0] : null;
  if (!raffle) {
    return res.status(404).json({ error: 'Raffle not found' });
  }

  const { data: leaderboardRows } = await selectRaffleLeaderboard(raffleId, orgId);
  const message = buildTeamsSummaryMessage({ raffle, leaderboard: leaderboardRows || [] });

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message }),
    });

    if (!response.ok) {
      return res.status(502).json({ error: 'Teams webhook call failed' });
    }

    return res.json({ success: true });
  } catch (err) {
    console.error('Error sending Teams summary:', err);
    return res.status(500).json({ error: 'Error sending Teams summary' });
  }
});

app.post('/api/v1/incentive-acceptance', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = await getSessionUserId(req);
  const { raffle_draw_result_id, accepted_terms } = req.body || {};

  if (!userId) {
    return res.status(400).json({ error: 'User profile not found' });
  }

  if (!raffle_draw_result_id) {
    return res.status(400).json({ error: 'raffle_draw_result_id is required' });
  }

  const { data: ownedResultRows } = await selectUserIncentiveResultById(
    userId,
    raffle_draw_result_id,
    orgId
  );
  if (!ownedResultRows || ownedResultRows.length === 0) {
    return res.status(403).json({ error: 'Result not available for this user' });
  }

  const accepted = accepted_terms === true;
  const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;

  const { data, error } = await upsertIncentiveAcceptance(
    {
      user_id: userId,
      raffle_draw_result_id,
      accepted_terms: accepted,
      accepted_at: accepted ? new Date().toISOString() : null,
      ip_address: String(ipAddress || '').split(',')[0] || null,
      user_agent: req.headers['user-agent'] || null,
    },
    orgId
  );

  if (error) {
    return res.status(500).json({ error: 'Failed to record acceptance' });
  }

  await insertAuditLog(
    {
      event_type: 'incentive_acceptance_recorded',
      user_id: userId,
      metadata: {
        user_id: userId,
        raffle_draw_result_id,
        accepted_terms: accepted,
      },
      entity_type: 'raffle_draw_result',
      entity_id: raffle_draw_result_id,
      source_ip: String(ipAddress || '').split(',')[0] || null,
    },
    orgId
  );

  return res.json({ success: true, acceptance: data[0] });
});

app.get('/my-incentives', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = await getSessionUserId(req);

  if (!userId) {
    return res.status(404).send('User profile not found');
  }

  const { data: results } = await selectUserIncentiveResults(userId, orgId);
  const { data: participantTermsRows } = await selectRaffleParticipantTerms(userId, orgId);
  const participantTerms = participantTermsRows && participantTermsRows[0] ? participantTermsRows[0] : null;
  const winnings = results || [];
  const pendingCount = winnings.filter((row) => row.accepted_terms !== true).length;

  res.render('user_incentives', {
    winnings,
    pendingCount,
    participantTermsAccepted: participantTerms
      ? participantTerms.accepted_terms === true && participantTerms.terms_version === RAFFLE_TERMS_VERSION
      : false,
    participantTermsAcceptedAt: participantTerms ? participantTerms.accepted_at : null,
    participantTermsVersion: participantTerms ? participantTerms.terms_version : RAFFLE_TERMS_VERSION,
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'incentives',
  });
});

app.post('/my-raffle-terms/accept', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const authUserId = req?.session?.user?.id ? String(req.session.user.id) : null;
  const sessionProfileId = req?.session?.user?.user_id ? String(req.session.user.user_id) : null;
  const redirectTo = normalizeInternalRedirectPath(req.body.redirect_to, '/user/');
  const hasAcknowledged = req.body.acknowledge_terms === 'on';

  let profile = null;
  if (sessionProfileId) {
    const { data: profileRowsById } = await selectUserById(sessionProfileId, orgId);
    profile = profileRowsById && profileRowsById[0] ? profileRowsById[0] : null;
  }

  if (!profile && authUserId) {
    const { data: profileRowsByAuth } = await selectUserByUserId(authUserId, orgId, { includeTerminated: true });
    profile = profileRowsByAuth && profileRowsByAuth[0] ? profileRowsByAuth[0] : null;
  }

  if (profile && req.session && req.session.user) {
    req.session.user.user_id = profile.id;
  }

  if (!profile) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('User profile not found.')}`);
  }

  const termsUserId = authUserId || String(profile.user_id || '').trim();
  if (!termsUserId) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('User profile is missing login linkage.')}`);
  }

  if (!hasAcknowledged) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('You must acknowledge the raffle terms and conditions.')}`);
  }

  const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
  const { error } = await upsertRaffleParticipantTerms(
    {
      contractor_id: profile.id,
      user_id: termsUserId,
      accepted_terms: true,
      terms_version: RAFFLE_TERMS_VERSION,
      accepted_at: new Date().toISOString(),
      ip_address: String(ipAddress || '').split(',')[0] || null,
      user_agent: req.headers['user-agent'] || null,
    },
    orgId
  );

  if (error) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('Could not save raffle terms acknowledgement.')}`);
  }

  await insertAuditLog(
    {
      event_type: 'raffle_participant_terms_accepted',
      user_id: termsUserId,
      metadata: {
        user_id: termsUserId,
        profile_id: profile.id,
        terms_version: RAFFLE_TERMS_VERSION,
      },
      entity_type: 'user',
      entity_id: termsUserId,
      source_ip: String(ipAddress || '').split(',')[0] || null,
    },
    orgId
  );

  return res.redirect(`${redirectTo}?statusSuccess=${encodeURIComponent('Raffle terms acknowledged. You are now eligible for raffle participation.')}`);
});

app.post('/my-commission-terms/accept', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const authUserId = req?.session?.user?.id ? String(req.session.user.id) : null;
  const sessionProfileId = req?.session?.user?.user_id ? String(req.session.user.user_id) : null;
  const redirectTo = normalizeInternalRedirectPath(req.body.redirect_to, '/user/');
  const hasAcknowledged = req.body.acknowledge_terms === 'on';

  let profile = null;
  if (sessionProfileId) {
    const { data: profileRowsById } = await selectUserById(sessionProfileId, orgId);
    profile = profileRowsById && profileRowsById[0] ? profileRowsById[0] : null;
  }

  if (!profile && authUserId) {
    const { data: profileRowsByAuth } = await selectUserByUserId(authUserId, orgId, { includeTerminated: true });
    profile = profileRowsByAuth && profileRowsByAuth[0] ? profileRowsByAuth[0] : null;
  }

  if (profile && req.session && req.session.user) {
    req.session.user.user_id = profile.id;
  }

  if (!profile) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('User profile not found.')}`);
  }

  if (String(profile.employment_type || 'user').toLowerCase() !== 'employee') {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('Commission terms apply to employee profiles only.')}`);
  }

  const termsUserId = authUserId || String(profile.user_id || '').trim();
  if (!termsUserId) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('User profile is missing login linkage.')}`);
  }

  if (!hasAcknowledged) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('You must acknowledge the commission structure terms and conditions.')}`);
  }

  const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
  const { error } = await upsertCommissionTermsAcceptance(
    {
      user_id: termsUserId,
      accepted_terms: true,
      terms_version: COMMISSION_TERMS_VERSION,
      accepted_at: new Date().toISOString(),
      ip_address: String(ipAddress || '').split(',')[0] || null,
      user_agent: req.headers['user-agent'] || null,
    },
    orgId
  );

  if (error) {
    return res.redirect(`${redirectTo}?statusError=${encodeURIComponent('Could not save commission terms acknowledgement.')}`);
  }

  await insertAuditLog(
    {
      event_type: 'commission_terms_accepted',
      user_id: termsUserId,
      metadata: {
        user_id: termsUserId,
        profile_id: profile.id,
        terms_version: COMMISSION_TERMS_VERSION,
      },
      entity_type: 'user',
      entity_id: termsUserId,
      source_ip: String(ipAddress || '').split(',')[0] || null,
    },
    orgId
  );

  return res.redirect(`${redirectTo}?statusSuccess=${encodeURIComponent('Commission terms acknowledged.')}`);
});

app.post('/my-incentives/:drawResultId/accept', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = await getSessionUserId(req);
  const drawResultId = req.params.drawResultId;

  if (!userId) {
    return res.redirect('/my-incentives?statusError=' + encodeURIComponent('User profile not found.'));
  }

  const { data: ownedResultRows } = await selectUserIncentiveResultById(
    userId,
    drawResultId,
    orgId
  );
  const ownedResult = ownedResultRows && ownedResultRows[0] ? ownedResultRows[0] : null;

  if (!ownedResult) {
    return res.redirect('/my-incentives?statusError=' + encodeURIComponent('Incentive result not found.'));
  }

  if (ownedResult.accepted_terms === true) {
    return res.redirect('/my-incentives?statusSuccess=' + encodeURIComponent('Terms already accepted.'));
  }

  const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
  const { error } = await upsertIncentiveAcceptance(
    {
      user_id: userId,
      raffle_draw_result_id: drawResultId,
      accepted_terms: true,
      accepted_at: new Date().toISOString(),
      ip_address: String(ipAddress || '').split(',')[0] || null,
      user_agent: req.headers['user-agent'] || null,
    },
    orgId
  );

  if (error) {
    return res.redirect('/my-incentives?statusError=' + encodeURIComponent('Could not save acceptance.'));
  }

  await insertAuditLog(
    {
      event_type: 'incentive_acceptance_recorded',
      user_id: userId,
      metadata: {
        user_id: userId,
        raffle_draw_result_id: drawResultId,
        accepted_terms: true,
      },
      entity_type: 'raffle_draw_result',
      entity_id: drawResultId,
      source_ip: String(ipAddress || '').split(',')[0] || null,
    },
    orgId
  );

  return res.redirect('/my-incentives?statusSuccess=' + encodeURIComponent('Incentive terms accepted.'));
});

// ---------- Admin: Teams ----------
app.get(
  '/admin/teams',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: users } = await selectUsersByOrg(orgId);
    const { data: campaigns } = await selectCampaignsByOrg(orgId);

    const teamsWithCounts = (teams || []).map((t) => {
      const memberCount = (users || []).filter((c) => c.team_id === t.id).length;
      const campaign = (campaigns || []).find((c) => c.id === t.campaign_id) || null;
      return {
        ...t,
        member_count: memberCount,
        campaign_name: campaign ? campaign.name : null,
      };
    });

    res.render('teams', {
      teams: teamsWithCounts,
      campaigns: campaigns || [],
      error: null,
      currentPage: 'teams',
    });
  }
);

app.get(
  '/admin/teams/:id/view',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const teamId = req.params.id;
    const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
    const { weekStart, weekEnd } = getWeekRange(weekOffset);

    const [teamResult, teamsResult, campaignsResult, usersResult, salesResult] = await Promise.all([
      selectTeamById(teamId, orgId),
      selectTeamsByOrg(orgId),
      selectCampaignsByOrg(orgId),
      selectUsersByOrg(orgId),
      selectSalesByOrg(orgId, null, weekStart, weekEnd),
    ]);

    const team = teamResult.data && teamResult.data[0] ? teamResult.data[0] : null;
    if (!team) {
      return res.redirect('/admin/teams');
    }

    const campaigns = campaignsResult.data || [];
    const users = usersResult.data || [];
    const weekSales = salesResult.data || [];
    const weekSalesByProfileId = buildSalesByProfileMap(users, weekSales);

    const teamCampaign = (campaigns || []).find((campaign) => String(campaign.id) === String(team.campaign_id)) || null;
    const teamMembers = (users || []).filter((user) => String(user.team_id || '') === String(teamId));

    const memberRows = (teamMembers || []).map((user) => {
      const campaign = (campaigns || []).find((row) => String(row.id) === String(user.campaign_id)) || null;
      const userSales = weekSalesByProfileId.get(String(user.id)) || [];
      const {
        totalSales,
        totalSalesCount,
        revenue,
        cost,
        profit,
        bondCalculated,
        bondBalance,
      } = calculateUserFinancials(user, campaign, userSales);

      return {
        id: user.id,
        legal_name: user.legal_name,
        employment_type: user.employment_type || 'user',
        campaign_name: campaign ? campaign.name : null,
        total_sales: totalSales,
        total_sales_count: totalSalesCount,
        revenue,
        cost,
        profit,
        bond_calculated: bondCalculated,
        bond_balance: bondBalance,
      };
    });

    memberRows.sort((a, b) => (Number(b.total_sales) || 0) - (Number(a.total_sales) || 0));

    const totals = memberRows.reduce(
      (acc, row) => {
        acc.totalSales += Number(row.total_sales) || 0;
        acc.totalSalesCount += Number(row.total_sales_count) || 0;
        acc.totalRevenue += Number(row.revenue) || 0;
        acc.totalCost += Number(row.cost) || 0;
        acc.totalProfit += Number(row.profit) || 0;
        return acc;
      },
      {
        totalSales: 0,
        totalSalesCount: 0,
        totalRevenue: 0,
        totalCost: 0,
        totalProfit: 0,
      }
    );

    res.render('admin_team_view', {
      team,
      teamCampaign,
      memberRows,
      totals,
      weekStart: formatDateDDMMYYYY(weekStart),
      weekEnd: formatDateDDMMYYYY(addDaysToIsoDate(weekEnd, -1)),
      weekOffset,
      currentPage: 'teams',
    });
  }
);

app.post(
  '/admin/teams',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id, name, description, campaign_id } = req.body;

    if (!name || !name.trim()) {
      return res.redirect('/admin/teams');
    }

    const payload = {
      name: name.trim(),
      description: description || null,
      campaign_id: campaign_id || null,
    };

    try {
      if (id) {
        await updateTeam(id, orgId, payload);
      } else {
        await insertTeam(payload, orgId);
      }
      res.redirect('/admin/teams');
    } catch (err) {
      console.error('Error saving team:', err);
      res.redirect('/admin/teams');
    }
  }
);

// ---------- Admin: Create User / Employee (GET) ----------
app.get(
  '/admin/users/new',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: campaigns } = await selectCampaignsByOrg(orgId);

    res.render('user_form', {
      user: null,
      teams: teams || [],
      campaigns: campaigns || [],
      error: null,
      currentPage: 'employees',
    });
  }
);

// ---------- Admin: Create User / Employee (POST) ----------
app.post(
  '/admin/users/new',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const {
      employment_type,
      login_email,
      password,
      sales_role,
      legal_name,
      team_id,
      campaign_id,
      abn,
      address,
      email,
      phone,
      start_date,
      bank_account_name,
      bank_bsb,
      bank_account_number,
      compensation,
      bond_percentage,
      hourly_rate,
    } = req.body;

    const type = employment_type === 'employee' ? 'employee' : 'user';

    if (!login_email || !password || !legal_name) {
      const { data: teams } = await selectTeamsByOrg(orgId);
      const { data: campaigns } = await selectCampaignsByOrg(orgId);

      return res.render('user_form', {
        user: null,
        teams: teams || [],
        campaigns: campaigns || [],
        error: 'Login email, password and legal name are required.',
        currentPage: 'employees',
      });
    }

    try {
      const hash = await bcrypt.hash(password, 10);
      const { data: createdAuthRows } = await insertUser(
        {
          email: login_email.toLowerCase(),
          password_hash: hash,
          role: 'contractor',
          full_name: legal_name,
        },
        orgId
      );

      const userId = createdAuthRows[0]?.id;

      const userProfileData = {
        user_id: userId,
        team_id: team_id || null,
        campaign_id: campaign_id || null,
        legal_name,
        abn: abn || null,
        address,
        email,
        phone,
        start_date: start_date || null,
        bank_account_name: type === 'user' ? bank_account_name || null : null,
        bank_bsb: type === 'user' ? bank_bsb || null : null,
        bank_account_number: type === 'user' ? bank_account_number || null : null,
        compensation: type === 'user' ? parseFloat(compensation || '0') : null,
        bond_percentage: type === 'user' ? parseFloat(bond_percentage || '0') : 0,
        hourly_rate: type === 'employee' ? parseFloat(hourly_rate || '0') : 0,
        sales_role: type === 'employee' ? (sales_role || 'junior_sales_representative') : null,
        employment_type: type,
      };

      await insertUser(userProfileData, orgId);
      res.redirect('/admin');
    } catch (err) {
      console.error('Error creating user/employee:', err);
      const { data: teams } = await selectTeamsByOrg(orgId);
      const { data: campaigns } = await selectCampaignsByOrg(orgId);

      res.render('user_form', {
        user: null,
        teams: teams || [],
        campaigns: campaigns || [],
        error: 'Could not create record. Please try again.',
        currentPage: 'employees',
      });
    }
  }
);

// Redirect old /admin/users/:id -> /view
app.get(
  '/admin/users/:id',
  requireRole('admin', 'subadmin'),
  (req, res) => {
    res.redirect(`/admin/users/${req.params.id}/view`);
  }
);

// ---------- Admin: View User / Employee ----------
app.get(
  '/admin/users/:id/view',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    const { data: users } = await selectUserById(id, orgId);

    if (!users || users.length === 0) {
      return res.status(404).send('User/Employee not found');
    }

    let user = users[0];

    if (user.contract_file) {
      user.contract_file = await getUserContractUrl(user.contract_file);
    }

    let team = null;
    if (user.team_id) {
      const { data: teamData } = await selectTeamById(user.team_id, orgId);
      team = teamData && teamData.length > 0 ? teamData[0] : null;
    }

    let campaign = null;
    if (user.campaign_id) {
      const { data: campaignData } = await selectCampaignById(user.campaign_id, orgId);
      campaign = campaignData && campaignData.length > 0 ? campaignData[0] : null;
    }

    user.team = team ? { name: team.name } : null;
    user.campaign = campaign
      ? {
          name: campaign.name,
          campaign_multiply: campaign.campaign_multiply,
          campaign_bond_percentage: campaign.campaign_bond_percentage,
        }
      : null;

    const { data: userSales } = await selectSalesByOrg(orgId, user.id);

    const {
      totalSales,
      revenue,
      cost,
      bondCalculated,
      bondBalance,
      profit,
      campaignBondHeld,
    } = calculateUserFinancials(user, user.campaign || null, userSales);

    user.total_sales = totalSales;
    const { weekStart: kpiWeekStart, weekEnd: kpiWeekEnd } = getCurrentWeekRange();
    const { data: userWeeklySales } = await selectSalesByOrg(orgId, user.id, kpiWeekStart, kpiWeekEnd);
    const { totalSales: kpiWeeklySales } = calculateUserFinancials(
      user,
      user.campaign || null,
      userWeeklySales || []
    );

    // Fetch KPI indicators
    const { data: kpiIndicators } = await selectKpiIndicators(user.id, orgId);
    const { participantTerms, commissionTerms } = await selectTermsAcknowledgements(user.id, user.user_id, orgId);

    const viewName =
      (user.employment_type || 'user') === 'employee'
        ? 'admin_employee_view'
        : 'admin_user_view';

    res.render(viewName, {
      user,
      authUser: req.session.user,
      kpiIndicators: kpiIndicators || [],
      sales: userSales,
      revenue,
      cost,
      bondCalculated,
      bondBalance,
      profit,
      campaignBondHeld,
      kpiWeeklySales,
      participantTermsAccepted: participantTerms
        ? participantTerms.accepted_terms === true && participantTerms.terms_version === RAFFLE_TERMS_VERSION
        : false,
      participantTermsAcceptedAt: participantTerms ? participantTerms.accepted_at : null,
      participantTermsVersion: participantTerms ? participantTerms.terms_version : RAFFLE_TERMS_VERSION,
      commissionTermsAccepted: commissionTerms
        ? commissionTerms.accepted_terms === true && commissionTerms.terms_version === COMMISSION_TERMS_VERSION
        : false,
      commissionTermsAcceptedAt: commissionTerms ? commissionTerms.accepted_at : null,
      commissionTermsVersion: commissionTerms ? commissionTerms.terms_version : COMMISSION_TERMS_VERSION,
      kpiError: req.query.kpiError || null,
      kpiSuccess: req.query.kpiSuccess || null,
      statusError: req.query.statusError || null,
      statusSuccess: req.query.statusSuccess || null,
      currentPage: 'employees',
    });
  }
);

// ---------- Admin: Edit User / Employee ----------
app.get(
  '/admin/users/:id/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    const { data: users } = await selectUserById(id, orgId);

    if (!users || users.length === 0) {
      return res.status(404).send('User/Employee not found');
    }

    let user = users[0];
    const { data: userRows } = await selectUserById(user.user_id, orgId);
    user.login_email = userRows && userRows.length > 0 ? userRows[0].email : (user.email || '');

    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: campaigns } = await selectCampaignsByOrg(orgId);

    res.render('user_form', {
      user,
      teams: teams || [],
      campaigns: campaigns || [],
      error: null,
      currentPage: 'employees',
    });
  }
);

app.post(
  '/admin/users/:id/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    const {
      employment_type,
      login_email,
      password,
      sales_role,
      legal_name,
      team_id,
      campaign_id,
      abn,
      address,
      email,
      phone,
      start_date,
      bank_account_name,
      bank_bsb,
      bank_account_number,
      compensation,
      bond_percentage,
      hourly_rate,
    } = req.body;

    const type = employment_type === 'employee' ? 'employee' : 'user';

    try {
      const { data: users } = await selectUserById(id, orgId);

      if (!users || users.length === 0) {
        return res.status(404).send('User/Employee not found');
      }

      const user = users[0];
      const { data: userRows } = await selectUserById(user.user_id, orgId);
      const existingEmail = userRows && userRows.length > 0 ? userRows[0].email : null;

      const authUserUpdate = {
        full_name: legal_name || null,
        email: login_email && login_email.trim() ? login_email.toLowerCase() : existingEmail,
      };

      if (password && password.trim().length > 0) {
        const hash = await bcrypt.hash(password, 10);
        authUserUpdate.password_hash = hash;
      }

      await updateUser(user.user_id, orgId, authUserUpdate);

      const userProfileUpdate = {
        employment_type: type,
        team_id: team_id || null,
        campaign_id: campaign_id || null,
        legal_name,
        abn: abn || null,
        address,
        email,
        phone,
        start_date: start_date || null,
        bank_account_name: type === 'user' ? bank_account_name || null : null,
        bank_bsb: type === 'user' ? bank_bsb || null : null,
        bank_account_number: type === 'user' ? bank_account_number || null : null,
        compensation: type === 'user' ? parseFloat(compensation || '0') : null,
        bond_percentage: type === 'user' ? parseFloat(bond_percentage || '0') : 0,
        hourly_rate: type === 'employee' ? parseFloat(hourly_rate || '0') : 0,
        sales_role: type === 'employee' ? (sales_role || 'junior_sales_representative') : null,
      };

      await updateUser(id, orgId, userProfileUpdate);
      res.redirect(`/admin/users/${id}/view`);
    } catch (err) {
      console.error('Error updating user/employee:', err);
      const { data: teams } = await selectTeamsByOrg(orgId);
      const { data: campaigns } = await selectCampaignsByOrg(orgId);

      res.render('user_form', {
        user: { id, employment_type, sales_role, legal_name, email, phone, address },
        teams: teams || [],
        campaigns: campaigns || [],
        error: 'Could not update record. Please try again.',
        currentPage: 'employees',
      });
    }
  }
);

// ---------- Admin: Terminate Employee ----------
app.post(
  '/admin/users/:id/status',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;
    const action = (req.body.action || '').trim().toLowerCase();
    const terminationNote = req.body.termination_note
      ? String(req.body.termination_note).trim()
      : null;

    if (action !== 'terminate') {
      return res.redirect(
        `/admin/users/${id}/view?statusError=${encodeURIComponent('Invalid status action')}`
      );
    }

    try {
      const { data: users } = await selectUserById(id, orgId);
      if (!users || users.length === 0) {
        return res.redirect(
          `/admin?statusError=${encodeURIComponent('Employee not found')}`
        );
      }

      const user = users[0];
      if ((user.employment_type || 'user') !== 'employee') {
        return res.redirect(
          `/admin/users/${id}/view?statusError=${encodeURIComponent('Only employees can be terminated from this action')}`
        );
      }

      if (user.is_terminated) {
        return res.redirect(
          `/admin/users/${id}/view?statusSuccess=${encodeURIComponent('Employee is already terminated')}`
        );
      }

      const { error } = await terminateUser(id, orgId, terminationNote || null);
      if (error) throw error;

      return res.redirect(
        `/admin/users/${id}/view?statusSuccess=${encodeURIComponent('Employee marked as terminated')}`
      );
    } catch (err) {
      console.error('Error terminating employee:', err);
      return res.redirect(
        `/admin/users/${id}/view?statusError=${encodeURIComponent('Could not terminate employee')}`
      );
    }
  }
);

// ---------- Admin: Delete Employee Permanently ----------
app.post(
  '/admin/users/:id/delete',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    try {
      const { data: users } = await selectUserById(id, orgId);
      if (!users || users.length === 0) {
        return res.redirect(
          `/admin?statusError=${encodeURIComponent('Employee not found')}`
        );
      }

      const user = users[0];
      if ((user.employment_type || 'user') !== 'employee') {
        return res.redirect(
          `/admin/users/${id}/view?statusError=${encodeURIComponent('Only employees can be deleted from this action')}`
        );
      }

      const { data: deletedRows, error: deleteError } = await deleteEmployeeById(id, orgId);
      if (deleteError) throw deleteError;

      const deletedCount = deletedRows && deletedRows.length > 0
        ? Number(deletedRows[0].deleted_count || 0)
        : 0;

      if (deletedCount < 1) {
        const { data: userDeleteRows, error: userDeleteError } = await query(
          `DELETE FROM sales.users
           WHERE id = $1
             AND org_id = $2
             AND COALESCE(employment_type, 'user') = 'employee'
           RETURNING id`,
          [id, orgId]
        );

        if (userDeleteError) throw userDeleteError;
        if (!userDeleteRows || userDeleteRows.length === 0) {
          return res.redirect(
            `/admin/users/${id}/view?statusError=${encodeURIComponent('Could not delete employee')}`
          );
        }
      }

      return res.redirect(
        `/admin?statusSuccess=${encodeURIComponent('Employee deleted permanently')}`
      );
    } catch (err) {
      console.error('Error deleting employee:', err);
      return res.redirect(
        `/admin/users/${id}/view?statusError=${encodeURIComponent('Could not delete employee')}`
      );
    }
  }
);

// ---------- Admin: KPI Update ----------
app.post(
  '/admin/users/:id/kpi',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;
    const { kpi_id, action, kpi_label, kpi_target, kpi_start_date, indicator_type } = req.body;

    try {
      const { data: users } = await selectUserById(id, orgId);
      if (!users || users.length === 0) {
        return res.redirect(`/admin?error=${encodeURIComponent('User not found')}`);
      }

      if (action === 'delete' && kpi_id) {
        // Deactivate KPI indicator
        const { error } = await deactivateKpiIndicator(kpi_id, orgId);
        if (error) throw error;

        return res.redirect(
          `/admin/users/${id}/view?kpiSuccess=${encodeURIComponent('KPI removed successfully')}`
        );
      } else if (kpi_id) {
        // Update existing KPI indicator
        const target = parseFloat(kpi_target || '0');
        const safeTarget = isNaN(target) || target < 0 ? 0 : target;

        const { error } = await updateKpiIndicator(kpi_id, orgId, {
          label: kpi_label || null,
          target: safeTarget,
          start_date: kpi_start_date || null,
        });
        if (error) throw error;

        return res.redirect(
          `/admin/users/${id}/view?kpiSuccess=${encodeURIComponent('KPI updated successfully')}`
        );
      } else {
        // Create new KPI indicator
        const target = parseFloat(kpi_target || '0');
        const safeTarget = isNaN(target) || target < 0 ? 0 : target;

        const { error } = await insertKpiIndicator(
          {
            label: kpi_label || 'KPI',
            target: safeTarget,
            indicator_type: indicator_type || 'total_dollars',
            start_date: kpi_start_date || null,
          },
          id,
          orgId
        );
        if (error) throw error;

        return res.redirect(
          `/admin/users/${id}/view?kpiSuccess=${encodeURIComponent('KPI saved successfully')}`
        );
      }
    } catch (err) {
      console.error('Error updating KPI:', err);
      res.redirect(
        `/admin/users/${id}/view?kpiError=${encodeURIComponent(err.message || 'Could not save KPI')}`
      );
    }
  }
);

// ---------- Admin: User / Employee Sales ----------
app.get(
  '/admin/users/:id/sales',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    const { data: users } = await selectUserById(id, orgId);

    if (!users || users.length === 0) {
      return res.status(404).send('User/Employee not found');
    }

    const user = users[0];
    const { data: salesData } = await selectSalesByOrg(orgId, user.id);
    const salesWithSource = (salesData || []).map((entry) => ({
      ...entry,
      entry_source: isAutoQuestionnaireSaleEntry(entry) ? 'questionnaire_auto' : 'manual',
    }));

    res.render('admin_user_sales', {
      user,
      sales: salesWithSource,
      error: req.query.error || null,
      success: req.query.success || null,
      currentPage: 'employees',
    });
  }
);

app.post(
  '/admin/users/:id/sales',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;
    const { date, amount, sales_count, type, applied_to, note, hours_worked } = req.body;

    const numericAmount = parseFloat(amount || '0');
    const numericSalesCount = parseInt(sales_count || '0', 10);
    const hours = parseFloat(hours_worked || '0');
    const safeHours = isNaN(hours) || hours < 0 ? 0 : hours;

    const entry = {
      user_id: id,
      date: date || new Date().toISOString().slice(0, 10),
      type: type === 'cancellation' ? 'cancellation' : 'sale',
      applied_to: applied_to || 'sales',
      amount: numericAmount,
      sales_count: numericSalesCount > 0 ? numericSalesCount : null,
      note: note || null,
      hours_worked: safeHours,
    };

    const { error } = await insertSale(entry, orgId);

    if (error) {
      console.error('Error inserting sale entry:', error);
      return res.redirect(`/admin/users/${id}/sales?error=Could not save entry`);
    }

    res.redirect(`/admin/users/${id}/sales?success=${encodeURIComponent('Sales entry added.')}`);
  }
);

app.post(
  '/admin/users/:id/sales/:saleId/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;
    const saleId = req.params.saleId;
    const { date, amount, sales_count, type, applied_to, note, hours_worked } = req.body;

    const numericAmount = parseFloat(amount || '0');
    const safeAmount = Number.isFinite(numericAmount) && numericAmount >= 0 ? numericAmount : 0;
    const numericSalesCount = parseInt(sales_count || '0', 10);
    const safeSalesCount = Number.isFinite(numericSalesCount) && numericSalesCount > 0 ? numericSalesCount : null;
    const numericHoursWorked = parseFloat(hours_worked || '0');
    const safeHoursWorked = Number.isFinite(numericHoursWorked) && numericHoursWorked >= 0 ? numericHoursWorked : 0;
    const safeType = type === 'cancellation' ? 'cancellation' : 'sale';
    const safeAppliedTo = applied_to === 'bond' ? 'bond' : 'sales';

    const { data: users } = await selectUserById(id, orgId);
    if (!users || users.length === 0) {
      return res.redirect('/admin?statusError=' + encodeURIComponent('User/Employee not found'));
    }

    const { data: userSales } = await selectSalesByOrg(orgId, id);
    const targetSale = (userSales || []).find((entry) => String(entry.id) === String(saleId));
    if (!targetSale) {
      return res.redirect(`/admin/users/${id}/sales?error=${encodeURIComponent('Sales entry not found for this user.')}`);
    }

    const { error } = await query(
      `UPDATE sales.sales
       SET date = $1,
           type = $2,
           applied_to = $3,
           amount = $4,
           sales_count = $5,
           hours_worked = $6,
           note = $7
       WHERE id = $8
         AND org_id = $9`,
      [
        date || targetSale.date || new Date().toISOString().split('T')[0],
        safeType,
        safeAppliedTo,
        safeAmount,
        safeSalesCount,
        safeHoursWorked,
        note || null,
        saleId,
        orgId,
      ]
    );

    if (error) {
      console.error('Error updating sale entry:', error);
      return res.redirect(`/admin/users/${id}/sales?error=${encodeURIComponent('Could not update sales entry.')}`);
    }

    return res.redirect(`/admin/users/${id}/sales?success=${encodeURIComponent('Sales entry updated.')}`);
  }
);

// ---------- Bulk Sales Entry ----------
app.get(
  '/admin/bulk-sales',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);

    const { data: users, error: usersError } = await selectUsersByOrg(orgId);

    if (usersError) {
      console.error('Error fetching users:', usersError);
      return res.status(500).render('error', { message: 'Failed to load users' });
    }

    res.render('admin_bulk_sales', {
      users: users || [],
      currentPage: 'bulk-sales',
    });
  }
);

app.post(
  '/admin/bulk-sales',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { date, sales } = req.body;

    if (!date || !sales) {
      return res.status(400).render('admin_bulk_sales', {
        error: 'Date and sales data are required',
        users: [],
        currentPage: 'bulk-sales',
      });
    }

    let successCount = 0;
    let errorCount = 0;

    for (const saleData of sales) {
      if (!saleData || (!saleData.amount && !saleData.sales_count && !saleData.hours_worked)) {
        continue; // Skip empty rows
      }

      const numericAmount = parseFloat(saleData.amount || '0');
      const numericSalesCount = parseInt(saleData.sales_count || '0', 10);
      const numericHours = parseFloat(saleData.hours_worked || '0');

      const entry = {
        user_id: saleData.user_id,
        date: date,
        type: 'sale',
        applied_to: 'sales',
        amount: numericAmount > 0 ? numericAmount : null,
        sales_count: numericSalesCount > 0 ? numericSalesCount : null,
        note: saleData.note || null,
        hours_worked: numericHours > 0 ? numericHours : null,
      };

      const { error } = await insertSale(entry, orgId);
      if (error) {
        console.error('Error inserting bulk sale:', error);
        errorCount++;
      } else {
        successCount++;
      }
    }

    const { data: users } = await selectUsersByOrg(orgId);

    res.render('admin_bulk_sales', {
      users: users || [],
      currentPage: 'bulk-sales',
      message: `Successfully added ${successCount} sale${successCount !== 1 ? 's' : ''}${errorCount > 0 ? ` (${errorCount} failed)` : ''}`,
    });
  }
);

// ---------- Bulk KPI Assignment ----------
app.get(
  '/admin/bulk-kpi',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);

    const { data: users, error: usersError } = await selectUsersByOrg(orgId);

    if (usersError) {
      console.error('Error fetching users:', usersError);
      return res.status(500).render('error', { message: 'Failed to load users' });
    }

    res.render('admin_bulk_kpi', {
      users: users || [],
      currentPage: 'bulk-kpi',
    });
  }
);

app.post(
  '/admin/bulk-kpi',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { indicator_type, target_value, kpi_label, period_start_date, user_ids, replace_existing } = req.body;

    if (!indicator_type || !target_value || !user_ids) {
      const { data: users } = await selectUsersByOrg(orgId);
      return res.status(400).render('admin_bulk_kpi', {
        error: 'KPI Type, Target Value, and at least one user are required',
        users: users || [],
        currentPage: 'bulk-kpi',
      });
    }

    // Ensure user_ids is an array
    const selectedUserIds = Array.isArray(user_ids) ? user_ids : [user_ids];

    let successCount = 0;
    let errorCount = 0;
    let replacedCount = 0;

    for (const userId of selectedUserIds) {
      // If replace mode is enabled, deactivate existing KPIs of this type first
      if (replace_existing === 'true') {
        const { data: existingKpis } = await selectKpiIndicators(userId, orgId);
        if (existingKpis && existingKpis.length > 0) {
          for (const existingKpi of existingKpis) {
            if (existingKpi.indicator_type === indicator_type && existingKpi.is_active) {
              await deactivateKpiIndicator(existingKpi.id, orgId);
              replacedCount++;
            }
          }
        }
      }

      const kpiData = {
        label: kpi_label || `${indicator_type === 'total_dollars' ? 'Sales Target' : indicator_type === 'sales_count' ? 'Sales Count Target' : 'Custom Target'}`,
        target: parseFloat(target_value),
        indicator_type: indicator_type,
        start_date: period_start_date || null,
      };

      const { error } = await insertKpiIndicator(kpiData, userId, orgId);
      if (error) {
        console.error('Error inserting bulk KPI:', error);
        errorCount++;
      } else {
        successCount++;
      }
    }

    const { data: users } = await selectUsersByOrg(orgId);

    let message = `Successfully assigned KPI to ${successCount} user${successCount !== 1 ? 's' : ''}`;
    if (replacedCount > 0) {
      message += ` (replaced ${replacedCount} existing KPI${replacedCount !== 1 ? 's' : ''})`;
    }
    if (errorCount > 0) {
      message += ` (${errorCount} failed)`;
    }

    res.render('admin_bulk_kpi', {
      users: users || [],
      currentPage: 'bulk-kpi',
      message: message,
    });
  }
);

// ---------- Admin: My Account & Sub-Admins ----------
// IMPORTANT: Admin routes must come BEFORE user routes to prevent route conflicts
app.get(
  '/admin/my-account',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { data: subAdmins } = await selectSubAdmins(orgId);

    res.render('admin_my_account', {
      currentUser: req.session.user,
      subAdmins: subAdmins || [],
      errorSelf: null,
      errorSub: null,
      currentPage: 'my-account',
    });
  }
);

// Create Sub-Admin
app.post(
  '/admin/my-account/subadmins/create',
  requireRole('admin'),
  async (req, res) => {
    const { full_name, email, password } = req.body;

    if (!email || !password) {
      return res.redirect('/admin/my-account');
    }

    try {
      const hash = await bcrypt.hash(password.trim(), 10);
      const orgId = getRequestOrgId(req);

      await insertUser(
        {
          email: email.toLowerCase(),
          password_hash: hash,
          role: 'subadmin',
          full_name: full_name || email,
        },
        orgId
      );

      res.redirect('/admin/my-account');
    } catch (err) {
      console.error('Error creating subadmin:', err);
      res.redirect('/admin/my-account');
    }
  }
);

// Admin updates own account
app.post(
  '/admin/my-account/self',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;
    const { full_name, email, new_password } = req.body;

    const update = {
      full_name: full_name || req.session.user.full_name,
      email: email ? email.toLowerCase() : req.session.user.email,
    };

    if (new_password && new_password.trim().length > 0) {
      const hash = await bcrypt.hash(new_password.trim(), 10);
      update.password_hash = hash;
    }

    try {
      await updateUser(userId, orgId, update);
      req.session.user.full_name = update.full_name;
      req.session.user.email = update.email;
      res.redirect('/admin/my-account');
    } catch (err) {
      console.error('Error updating admin account:', err);
      res.redirect('/admin/my-account');
    }
  }
);

app.post(
  '/admin/my-account/subadmins/update',
  requireRole('admin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { subadmin_id, full_name, email, new_password } = req.body;

    if (!subadmin_id || !email) {
      return res.redirect('/admin/my-account');
    }

    const update = {
      full_name: full_name || null,
      email: email.toLowerCase(),
    };

    if (new_password && new_password.trim().length > 0) {
      const hash = await bcrypt.hash(new_password.trim(), 10);
      update.password_hash = hash;
    }

    try {
      await updateUser(subadmin_id, orgId, update);
      res.redirect('/admin/my-account');
    } catch (err) {
      console.error('Error updating subadmin:', err);
      res.redirect('/admin/my-account');
    }
  }
);

// ---------- User Home Dashboard (Employee / User) ----------
app.get('/user/home', requireRole('user'), (_req, res) => {
  return res.redirect('/user/');
});

app.get('/user/', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = req.session.user.id;
  
  try {
    const { data: users } = await selectUserByUserId(userId, orgId);
    if (!users || users.length === 0) {
      return res.status(404).send('Profile not found');
    }
    
    const user = users[0];
    req.session.user.display_role =
      String(user.employment_type || 'employee').toLowerCase() === 'employee'
        ? 'employee'
        : 'user';
    const todayIso = new Date().toISOString().split('T')[0];
    
    // Get today's shift
    const { data: shifts } = await getUserShiftForDate(user.id, todayIso, orgId);
    const todayShift = shifts && shifts.length > 0 ? shifts[0] : null;
    
    // Get today's time tracking
    const { data: tracking } = await getTodayTimeTracking(user.id, orgId);
    const timeTracking = tracking && tracking.length > 0 ? tracking[0] : null;
    
    // Check if questionnaire completed today
    const today = new Date();
    const todayStart = today.toISOString().split('T')[0];
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const tomorrowStart = tomorrow.toISOString().split('T')[0];
    const { data: responses } = await selectQuestionnaireResponses(
      orgId,
      user.id,
      todayStart,
      tomorrowStart
    );
    const hasCompletedQuestionnaire = responses && responses.some(r => 
      new Date(r.submission_date).toDateString() === new Date().toDateString()
    );

    const [raffleSummary, generalLeaderboard, termsAcknowledgements] = await Promise.all([
      getUserRaffleSummary(user.id, orgId),
      getGeneralLeaderboardSnapshot(orgId, 3),
      selectTermsAcknowledgements(user.id, user.user_id, orgId),
    ]);

    const participantTerms = termsAcknowledgements ? termsAcknowledgements.participantTerms : null;
    const commissionTerms = termsAcknowledgements ? termsAcknowledgements.commissionTerms : null;
    
    res.render('user_home', {
      user: req.session.user,
      user,
      todayShift,
      timeTracking,
      hasCompletedQuestionnaire,
      raffleSummary,
      generalLeaderboard,
      participantTermsAccepted: participantTerms
        ? participantTerms.accepted_terms === true && participantTerms.terms_version === RAFFLE_TERMS_VERSION
        : false,
      participantTermsAcceptedAt: participantTerms ? participantTerms.accepted_at : null,
      participantTermsVersion: participantTerms ? participantTerms.terms_version : RAFFLE_TERMS_VERSION,
      commissionTermsAccepted: String(user.employment_type || 'user').toLowerCase() !== 'employee'
        ? true
        : (commissionTerms
          ? commissionTerms.accepted_terms === true && commissionTerms.terms_version === COMMISSION_TERMS_VERSION
          : false),
      commissionTermsAcceptedAt: commissionTerms ? commissionTerms.accepted_at : null,
      commissionTermsVersion: commissionTerms ? commissionTerms.terms_version : COMMISSION_TERMS_VERSION,
      statusSuccess: req.query.statusSuccess || null,
      statusError: req.query.statusError || null,
      currentPage: 'dashboard',
    });
  } catch (err) {
    console.error('Error loading user home:', err);
    res.status(500).send('Error loading dashboard');
  }
});

// ---------- Self "My Account" (User / Employee) ----------
app.get('/my-account', requireRole('user'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = req.session.user.id;

  const { data: users } = await selectUserByUserId(userId, orgId);

  if (!users || users.length === 0) {
    return res.status(404).send('Profile not found');
  }

  let user = users[0];
  req.session.user.display_role =
    String(user.employment_type || 'employee').toLowerCase() === 'employee'
      ? 'employee'
      : 'user';

  let team = null;
  if (user.team_id) {
    const { data: teamData } = await selectTeamById(user.team_id, orgId);
    team = teamData && teamData.length > 0 ? teamData[0] : null;
  }

  let campaign = null;
  if (user.campaign_id) {
    const { data: campaignData } = await selectCampaignById(user.campaign_id, orgId);
    campaign = campaignData && campaignData.length > 0 ? campaignData[0] : null;
  }

  user.team = team;
  user.campaign = campaign;

  const { data: salesData } = await selectSalesByOrg(orgId, user.id);

  const {
    totalSales,
    revenue,
    cost,
    bondCalculated,
    bondBalance,
    profit,
  } = calculateUserFinancials(user, campaign, salesData);

  user.total_sales = totalSales;
  const { weekStart: kpiWeekStart, weekEnd: kpiWeekEnd } = getCurrentWeekRange();
  const { data: weeklySalesData } = await selectSalesByOrg(orgId, user.id, kpiWeekStart, kpiWeekEnd);
  const { totalSales: weeklyKpiSales } = calculateUserFinancials(user, campaign, weeklySalesData || []);

  const kpiTarget = Number(user.kpi_target) || 0;
  const kpiLabel = user.kpi_label || null;
  const kpiProgress = kpiTarget > 0 ? (weeklyKpiSales / kpiTarget) * 100 : null;
  const atOrAboveKpi = kpiTarget > 0 && weeklyKpiSales >= kpiTarget;

  const [raffleSummary, generalLeaderboard, termsAcknowledgements] = await Promise.all([
    getUserRaffleSummary(user.id, orgId),
    getGeneralLeaderboardSnapshot(orgId, 3),
    selectTermsAcknowledgements(user.id, user.user_id, orgId),
  ]);

  const participantTerms = termsAcknowledgements ? termsAcknowledgements.participantTerms : null;

  const viewName =
    (user.employment_type || 'user') === 'employee'
      ? 'employee_my_account'
      : 'user_my_account';

  res.render(viewName, {
    user,
    sales: salesData || [],
    revenue,
    cost,
    bondCalculated,
    bondBalance,
    profit,
    kpiTarget,
    kpiLabel,
    kpiProgress,
    atOrAboveKpi,
    kpiWeeklySales: weeklyKpiSales,
    raffleSummary,
    generalLeaderboard,
    participantTermsAccepted: participantTerms
      ? participantTerms.accepted_terms === true && participantTerms.terms_version === RAFFLE_TERMS_VERSION
      : false,
    participantTermsAcceptedAt: participantTerms ? participantTerms.accepted_at : null,
    participantTermsVersion: participantTerms ? participantTerms.terms_version : RAFFLE_TERMS_VERSION,
    currentPage: 'my-account',
  });
});

// ---------- Campaigns: List ----------
app.get(
  '/admin/campaigns',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const [campaignsResult, usersResult, ownerUsersResult] = await Promise.all([
      selectCampaignsByOrg(orgId),
      selectUsersByOrg(orgId),
      selectOwnerUsersByOrg(orgId),
    ]);

    const campaigns = campaignsResult.data;
    const users = usersResult.data;
    const ownerUsers = ownerUsersResult.data;

    const campaignsWithCounts = await Promise.all(
      (campaigns || []).map(async (c) => {
        const userCount = (users || []).filter(
          (ctr) => ctr.campaign_id === c.id
        ).length;

        const ownerContractSigned = c.owner_contract_file
          ? await getCampaignContractUrl(c.owner_contract_file)
          : null;

        return {
          ...c,
          owner_contract_file: ownerContractSigned,
          user_count: userCount,
        };
      })
    );

    res.render('campaigns', {
      campaigns: campaignsWithCounts,
      ownerUsers: ownerUsers || [],
      error: req.query.error || null,
      currentPage: 'campaigns',
    });
  }
);

// ---------- Campaigns: Create / Update ----------
app.post(
  '/admin/campaigns',
  requireRole('admin', 'subadmin'),
  upload.single('owner_contract_file'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const rawName = (req.body.name || '').trim();

    const {
      id,
      owner_user_id,
      owner_business_name,
      owner_email,
      owner_password,
      campaign_multiply,
      campaign_bond_percentage,
      description,
      start_date,
      end_date,
    } = req.body;

    if (!rawName) {
      return res.redirect('/admin/campaigns?error=' + encodeURIComponent('Campaign name is required.'));
    }

    let ownerContractRef = null;
    if (req.file) {
      try {
        const { data: filePath } = await uploadCampaignContract(
          req.file.originalname,
          req.file.buffer,
          req.file.mimetype
        );
        ownerContractRef = filePath;
      } catch (err) {
        console.error('Error uploading owner contract file:', err);
      }
    }

    const ownerUserIdRaw = String(owner_user_id || '').trim();
    const normalizedOwnerBusinessName = owner_business_name && owner_business_name.trim()
      ? owner_business_name.trim()
      : null;
    let normalizedOwnerEmail = owner_email && owner_email.trim()
      ? owner_email.trim().toLowerCase()
      : null;

    let ownerUserId = null;
    const { data: ownerUsers } = await selectOwnerUsersByOrg(orgId);
    const selectedOwner = (ownerUsers || []).find((row) => String(row.id) === ownerUserIdRaw);

    if (selectedOwner) {
      ownerUserId = selectedOwner.id;
      normalizedOwnerEmail = selectedOwner.email || normalizedOwnerEmail;
    } else if (normalizedOwnerEmail) {
      const { data: existingUsers } = await selectUserByEmail(normalizedOwnerEmail);
      const sameOrgOwner = (existingUsers || []).find(
        (row) => row.org_id === orgId && row.role === 'owner'
      );

      if (sameOrgOwner) {
        ownerUserId = sameOrgOwner.id;
      } else if (owner_password && owner_password.trim()) {
        try {
          const hash = await bcrypt.hash(owner_password.trim(), 10);
          const { data: newUserData } = await insertUser(
            {
              email: normalizedOwnerEmail,
              password_hash: hash,
              role: 'owner',
              full_name: normalizedOwnerBusinessName || 'Campaign Owner',
            },
            orgId
          );

          if (newUserData && newUserData.length > 0) {
            ownerUserId = newUserData[0].id;
          }
        } catch (err) {
          console.error('Error creating new owner user:', err);
        }
      }
    }

    const ownerBusinessNameForCampaign =
      normalizedOwnerBusinessName ||
      (selectedOwner && selectedOwner.full_name) ||
      null;

    const payload = {
      name: rawName,
      description: description || null,
      campaign_multiply: parseFloat(campaign_multiply || '0'),
      campaign_bond_percentage: parseFloat(campaign_bond_percentage || '0'),
      start_date: start_date || null,
      end_date: end_date || null,
      owner_business_name: ownerBusinessNameForCampaign,
      owner_email: normalizedOwnerEmail,
      owner_user_id: ownerUserId,
    };

    if (ownerContractRef) {
      payload.owner_contract_file = ownerContractRef;
    }

    try {
      if (id) {
        await updateCampaign(id, orgId, payload);
      } else {
        await insertCampaign(payload, orgId);
      }
      res.redirect('/admin/campaigns');
    } catch (err) {
      console.error('Error saving campaign:', err);
      res.redirect('/admin/campaigns');
    }
  }
);

// ---------- Campaigns: View Single Campaign (Admin) ----------
app.get(
  '/admin/campaigns/:id/view',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    const { data: campaigns } = await selectCampaignById(id, orgId);

    if (!campaigns || campaigns.length === 0) {
      return res.status(404).send('Campaign not found');
    }

    let campaign = campaigns[0];

    if (campaign.owner_contract_file) {
      campaign.owner_contract_file = await getCampaignContractUrl(campaign.owner_contract_file);
    }

    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: users } = await selectUsersByOrg(orgId);
    const usersForCampaign = (users || []).filter((c) => c.campaign_id === id);

    let usersWithStats = [];
    if (usersForCampaign.length > 0) {
      const { data: allSales } = await selectSalesByOrg(orgId);
      const salesByProfileId = buildSalesByProfileMap(usersForCampaign, allSales);

      usersWithStats = usersForCampaign.map((ctr) => {
        const ctrSales = salesByProfileId.get(String(ctr.id)) || [];

        const {
          totalSales,
          revenue,
          cost,
          bondCalculated,
          bondBalance,
          profit,
          campaignBondHeld,
        } = calculateUserFinancials(ctr, campaign, ctrSales);

        const kpiTarget = Number(ctr.kpi_target) || 0;
        const kpiProgress = kpiTarget > 0 ? (totalSales / kpiTarget) * 100 : null;
        const onOrAboveKpi = kpiTarget > 0 && totalSales >= kpiTarget;

        return {
          ...ctr,
          total_sales: totalSales,
          revenue,
          cost,
          bond_calculated: bondCalculated,
          bond_balance: bondBalance,
          profit,
          campaign_bond_held: campaignBondHeld,
          kpi_target: kpiTarget,
          kpi_label: ctr.kpi_label || null,
          kpi_progress: kpiProgress,
          on_or_above_kpi: onOrAboveKpi,
        };
      });
    }

    res.render('campaign_view', {
      campaign,
      teams: teams || [],
      users: usersWithStats,
      currentPage: 'campaigns',
    });
  }
);

// ---------- Campaign Owner Area ----------
app.get(
  '/owner/my-account',
  requireRole('owner'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;

    try {
      const { data: users } = await selectUserById(userId, orgId);
      const currentUser = (users && users.length > 0) ? users[0] : req.session.user;

      res.render('owner_my_account', {
        currentUser,
        error: req.query.error || null,
        success: req.query.success || null,
        currentPage: 'my-account',
      });
    } catch (err) {
      console.error('Error loading owner account:', err);
      res.redirect('/owner/campaigns');
    }
  }
);

app.post(
  '/owner/my-account/self',
  requireRole('owner'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;
    const { full_name, email, new_password } = req.body;

    const normalizedEmail = (email || '').trim().toLowerCase();
    if (!normalizedEmail) {
      return res.redirect('/owner/my-account?error=' + encodeURIComponent('Email is required.'));
    }

    const update = {
      full_name: (full_name || '').trim() || req.session.user.full_name || normalizedEmail,
      email: normalizedEmail,
    };

    if (new_password && new_password.trim().length > 0) {
      const hash = await bcrypt.hash(new_password.trim(), 10);
      update.password_hash = hash;
    }

    try {
      await updateUser(userId, orgId, update);
      req.session.user.full_name = update.full_name;
      req.session.user.email = update.email;

      res.redirect('/owner/my-account?success=' + encodeURIComponent('Account updated successfully.'));
    } catch (err) {
      console.error('Error updating owner account:', err);
      res.redirect('/owner/my-account?error=' + encodeURIComponent('Could not update account.'));
    }
  }
);

app.get(
  '/owner/campaigns',
  requireRole('owner'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const ownerUserId = req.session.user.id;

    const [campaignsResult, usersResult, teamsResult, salesResult] = await Promise.all([
      selectCampaignsByOrg(orgId),
      selectUsersByOrg(orgId),
      selectTeamsByOrg(orgId),
      selectSalesByOrg(orgId),
    ]);

    const campaigns = campaignsResult.data || [];
    const users = usersResult.data || [];
    const teams = teamsResult.data || [];
    const allSales = salesResult.data || [];

    const ownerCampaigns = (campaigns || []).filter(
      (c) => String(c.owner_user_id || '') === String(ownerUserId)
    );

    const teamNameById = new Map(
      (teams || []).map((team) => [String(team.id), team.name])
    );

    const salesByProfileId = buildSalesByProfileMap(users, allSales);

    const campaignsWithCounts = await Promise.all(
      ownerCampaigns.map(async (c) => {
        const campaignPeople = (users || []).filter(
          (ctr) => String(ctr.campaign_id || '') === String(c.id)
        );

        const peopleWithStats = campaignPeople.map((person) => {
          const personSales = salesByProfileId.get(String(person.id)) || [];

          const {
            totalSales,
            campaignBondHeld,
            revenue,
            cost,
            profit,
            bondBalance,
          } = calculateUserFinancials(person, c, personSales);

          return {
            id: person.id,
            name: person.legal_name || '-',
            team_name: teamNameById.get(String(person.team_id || '')) || null,
            employment_type: String(person.employment_type || 'user').toLowerCase(),
            total_sales: totalSales,
            multiply: Number(person.compensation) || 0,
            bond_balance: bondBalance,
            campaign_bond_held: campaignBondHeld,
            revenue,
            cost,
            profit,
          };
        });

        const totalSales = peopleWithStats.reduce(
          (sum, person) => sum + (Number(person.total_sales) || 0),
          0
        );
        const projectedBond = peopleWithStats.reduce(
          (sum, person) => sum + (Number(person.campaign_bond_held) || 0),
          0
        );
        const totalRevenue = peopleWithStats.reduce(
          (sum, person) => sum + (Number(person.revenue) || 0),
          0
        );
        const totalCost = peopleWithStats.reduce(
          (sum, person) => sum + (Number(person.cost) || 0),
          0
        );
        const totalProfit = peopleWithStats.reduce(
          (sum, person) => sum + (Number(person.profit) || 0),
          0
        );

        const ownerContractSigned = c.owner_contract_file
          ? await getCampaignContractUrl(c.owner_contract_file)
          : null;

        return {
          ...c,
          owner_contract_file: ownerContractSigned,
          user_count: peopleWithStats.length,
          users: peopleWithStats,
          totalSales,
          projectedBond,
          totalRevenue,
          totalCost,
          totalProfit,
        };
      })
    );

    res.render('owner_campaigns', {
      campaigns: campaignsWithCounts,
      user: req.session.user,
      currentPage: 'campaigns',
    });
  }
);

// ---------- Leaderboard ----------
app.get(
  '/leaderboard',
  requireRole('admin', 'subadmin', 'user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const currentUser = req.session.user;

    const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
    const { weekStart, weekEnd } = getWeekRange(weekOffset);
    const formattedWeekStart = formatDateDDMMYYYY(weekStart);
    const formattedWeekEnd = formatDateDDMMYYYY(weekEnd);

    const { data: users } = await selectUsersByOrg(orgId);
    const { data: campaigns } = await selectCampaignsByOrg(orgId);
    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: allSales } = await selectSalesByOrg(orgId, null, weekStart, weekEnd);
    const salesByProfileId = buildSalesByProfileMap(users, allSales);

    const isAdmin = currentUser.role === 'admin' || currentUser.role === 'subadmin';

    let scopedUsers = users || [];
    let currentTeamName = null;

    if (!isAdmin) {
      const { data: me } = await selectUserByUserId(currentUser.id, orgId);

      if (!me || me.length === 0) {
        return res.status(404).send('Profile not found for leaderboard');
      }

      const myUser = me[0];
      const teamId = myUser.team_id;

      if (teamId) {
        scopedUsers = (users || []).filter((c) => c.team_id === teamId);
        const team = (teams || []).find((t) => t.id === teamId);
        currentTeamName = team ? team.name : null;
      } else {
        scopedUsers = (users || []).filter((c) => c.id === myUser.id);
      }
    }

    const entries = await Promise.all(
      scopedUsers.map(async (c) => {
        const campaign = (campaigns || []).find((cam) => cam.id === c.campaign_id) || null;
        const team = (teams || []).find((t) => t.id === c.team_id) || null;
        const userSales = salesByProfileId.get(String(c.id)) || [];

        const { totalSales, totalSalesCount, revenue, cost, bondCalculated, bondBalance, profit } =
          calculateUserFinancials(c, campaign, userSales);

        // Fetch KPI indicators
        const { data: kpiIndicators } = await selectKpiIndicators(c.id, orgId);
        
        // Calculate progress for each KPI individually
        const kpiIndicatorsWithProgress = (kpiIndicators || []).map((kpi) => {
          let progress = null;
          let onOrAbove = false;
          const target = Number(kpi.target) || 0;
          
          if (target > 0) {
            if (kpi.indicator_type === 'sales_count') {
              progress = (totalSalesCount / target) * 100;
              onOrAbove = totalSalesCount >= target;
            } else {
              progress = (totalSales / target) * 100;
              onOrAbove = totalSales >= target;
            }
          }
          
          return {
            ...kpi,
            progress: progress,
            onOrAbove: onOrAbove,
          };
        });
        
        // Use first KPI for primary status
        const primaryKpi = kpiIndicatorsWithProgress[0] || null;

        return {
          id: c.id,
          legal_name: c.legal_name,
          email: c.email,
          employment_type: c.employment_type || 'user',
          team_name: team ? team.name : null,
          campaign_name: campaign ? campaign.name : null,
          total_sales: totalSales,
          total_sales_count: totalSalesCount,
          profit,
          kpi_target: primaryKpi ? Number(primaryKpi.target) || 0 : 0,
          kpi_progress: primaryKpi ? primaryKpi.progress : null,
          kpi_indicators: kpiIndicatorsWithProgress,
          on_or_above_kpi: primaryKpi ? primaryKpi.onOrAbove : false,
        };
      })
    );

    entries.sort((a, b) => {
      const ap = a.kpi_progress || 0;
      const bp = b.kpi_progress || 0;
      if (bp !== ap) return bp - ap;
      const asales = a.total_sales || 0;
      const bsales = b.total_sales || 0;
      return bsales - asales;
    });

    res.render('leaderboard', {
      entries,
      isAdmin,
      currentTeamName,
      weekStart: formattedWeekStart,
      weekEnd: formattedWeekEnd,
      weekOffset,
      currentPage: 'leaderboard',
    });
  }
);

// ---------- Leaderboard CSV Export (Admins only) ----------
app.get(
  '/leaderboard/export',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);

    const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
    const { weekStart, weekEnd } = getWeekRange(weekOffset);
    const formattedWeekStart = formatDateDDMMYYYY(weekStart);
    const formattedWeekEnd = formatDateDDMMYYYY(weekEnd);

    const { data: users } = await selectUsersByOrg(orgId);
    const { data: campaigns } = await selectCampaignsByOrg(orgId);
    const { data: teams } = await selectTeamsByOrg(orgId);
    const { data: allSales } = await selectSalesByOrg(orgId, null, weekStart, weekEnd);
    const salesByProfileId = buildSalesByProfileMap(users, allSales);

    const entries = (users || []).map((c) => {
      const campaign = (campaigns || []).find((cam) => cam.id === c.campaign_id) || null;
      const team = (teams || []).find((t) => t.id === c.team_id) || null;
      const userSales = salesByProfileId.get(String(c.id)) || [];

      const {
        totalSales,
        revenue,
        cost,
        bondCalculated,
        bondBalance,
        profit,
      } = calculateUserFinancials(c, campaign, userSales);

      const primaryKpi = (c.kpi_indicators || [])[0] || null;
      const kpiTarget = primaryKpi ? Number(primaryKpi.target) || 0 : 0;
      const kpiProgress = kpiTarget > 0 ? (totalSales / kpiTarget) * 100 : null;
      const onOrAboveKpi = kpiTarget > 0 && totalSales >= kpiTarget;

      return {
        id: c.id,
        legal_name: c.legal_name,
        email: c.email,
        employment_type: c.employment_type || 'user',
        team_name: team ? team.name : '',
        campaign_name: campaign ? campaign.name : '',
        total_sales: totalSales,
        revenue,
        cost,
        bond_held: bondCalculated,
        bond_balance: bondBalance,
        profit,
        kpi_target: kpiTarget,
        kpi_progress: kpiProgress,
        on_or_above_kpi: onOrAboveKpi,
      };
    });

    entries.sort((a, b) => {
      const ap = a.kpi_progress || 0;
      const bp = b.kpi_progress || 0;
      if (bp !== ap) return bp - ap;
      const asales = a.total_sales || 0;
      const bsales = b.total_sales || 0;
      return bsales - asales;
    });

    const header = [
      'Rank',
      'Legal Name',
      'Email',
      'Employment Type',
      'Team',
      'Campaign',
      'Total Sales',
      'Revenue',
      'Cost',
      'Bond Held',
      'Bond Balance',
      'Profit',
      'KPI Target',
      'KPI Progress (%)',
      'On/Above KPI',
    ];

    const rows = entries.map((e, idx) => [
      idx + 1,
      escapeCsvValue(e.legal_name || ''),
      escapeCsvValue(e.email || ''),
      escapeCsvValue(e.employment_type || ''),
      escapeCsvValue(e.team_name || ''),
      escapeCsvValue(e.campaign_name || ''),
      escapeCsvValue((e.total_sales || 0).toFixed(2)),
      escapeCsvValue((e.revenue || 0).toFixed(2)),
      escapeCsvValue((e.cost || 0).toFixed(2)),
      escapeCsvValue((e.bond_held || 0).toFixed(2)),
      escapeCsvValue((e.bond_balance || 0).toFixed(2)),
      escapeCsvValue((e.profit || 0).toFixed(2)),
      escapeCsvValue((e.kpi_target || 0).toFixed(2)),
      escapeCsvValue(e.kpi_progress != null ? e.kpi_progress.toFixed(2) : ''),
      escapeCsvValue(e.on_or_above_kpi ? 'YES' : 'NO'),
    ]);

    const csvLines = [header.join(','), ...rows.map((r) => r.join(','))];
    const csvContent = csvLines.join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="leaderboard-${formattedWeekStart}-to-${formattedWeekEnd}.csv"`
    );
    res.send(csvContent);
  }
);

// ---------- Embedded Leaderboard ----------
async function loadEmbedScopeContext(token) {
  const { data: embedRows } = await selectLeaderboardEmbedByToken(token);
  if (!embedRows || embedRows.length === 0) {
    return null;
  }

  const embed = embedRows[0];
  const orgId = String(embed.org_id || 'default');
  const scopeType = normalizeEmbedScopeType(embed.scope_type);
  const scopeId = embed.scope_id ? String(embed.scope_id) : null;

  const [usersResult, campaignsResult, teamsResult] = await Promise.all([
    selectUsersByOrg(orgId),
    selectCampaignsByOrg(orgId),
    selectTeamsByOrg(orgId),
  ]);

  const allUsers = usersResult.data || [];
  const campaigns = campaignsResult.data || [];
  const teams = teamsResult.data || [];
  const scopedUsers = scopeUsersForEmbed(allUsers, scopeType, scopeId);

  return {
    embed,
    orgId,
    scopeType,
    scopeId,
    allUsers,
    scopedUsers,
    campaigns,
    teams,
  };
}

app.get('/leaderboard/embed', requireRole('admin', 'subadmin'), (_req, res) => {
  res.redirect('/admin/leaderboard-embeds');
});

app.get('/admin/leaderboard-embeds', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);

  const [teamsResult, campaignsResult, embedsResult] = await Promise.all([
    selectTeamsByOrg(orgId),
    selectCampaignsByOrg(orgId),
    selectLeaderboardEmbedsByOrg(orgId),
  ]);

  const teams = teamsResult.data || [];
  const campaigns = campaignsResult.data || [];
  const embeds = embedsResult.data || [];
  const baseUrl = `${req.protocol}://${req.get('host')}`;

  const embedsWithLabels = embeds.map((embed) => ({
    ...embed,
    scope_label: resolveEmbedScopeLabel(
      normalizeEmbedScopeType(embed.scope_type),
      embed.scope_id,
      teams,
      campaigns
    ),
    public_url: `${baseUrl}/leaderboard/embed/${embed.token}`,
  }));

  res.render('admin_leaderboard_embeds', {
    teams,
    campaigns,
    embeds: embedsWithLabels,
    createdToken: req.query.createdToken || null,
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    currentPage: 'leaderboard-embeds',
  });
});

app.post('/admin/leaderboard-embeds', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const userId = req.session.user.id;

  const label = String(req.body.label || '').trim();
  const scopeType = normalizeEmbedScopeType(req.body.scope_type);
  const rawScopeId = String(req.body.scope_id || '').trim();
  const scopeId = scopeType === 'all' ? null : rawScopeId;

  const [teamsResult, campaignsResult] = await Promise.all([
    selectTeamsByOrg(orgId),
    selectCampaignsByOrg(orgId),
  ]);
  const teams = teamsResult.data || [];
  const campaigns = campaignsResult.data || [];

  if (scopeType !== 'all' && !scopeId) {
    return res.redirect('/admin/leaderboard-embeds?statusError=' + encodeURIComponent('Please select a valid scope.'));
  }

  if (scopeType === 'team' && !(teams || []).some((team) => String(team.id) === scopeId)) {
    return res.redirect('/admin/leaderboard-embeds?statusError=' + encodeURIComponent('Selected team was not found.'));
  }

  if (scopeType === 'campaign' && !(campaigns || []).some((campaign) => String(campaign.id) === scopeId)) {
    return res.redirect('/admin/leaderboard-embeds?statusError=' + encodeURIComponent('Selected campaign was not found.'));
  }

  let insertedEmbed = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = crypto.randomBytes(24).toString('hex');
    const { data, error } = await insertLeaderboardEmbed(
      {
        token,
        label: label || null,
        scope_type: scopeType,
        scope_id: scopeId || null,
        is_active: true,
        created_by: userId,
      },
      orgId
    );

    if (!error && data && data[0]) {
      insertedEmbed = data[0];
      break;
    }

    const errorMessage = String(error?.message || '').toLowerCase();
    if (!errorMessage.includes('duplicate')) {
      break;
    }
  }

  if (!insertedEmbed) {
    return res.redirect('/admin/leaderboard-embeds?statusError=' + encodeURIComponent('Could not create embed link. Please try again.'));
  }

  return res.redirect(
    '/admin/leaderboard-embeds?statusSuccess=' + encodeURIComponent('Public embed link created.') +
      '&createdToken=' + encodeURIComponent(insertedEmbed.token)
  );
});

app.post('/admin/leaderboard-embeds/:id/deactivate', requireRole('admin', 'subadmin'), async (req, res) => {
  const orgId = getRequestOrgId(req);
  const { id } = req.params;

  const { error } = await updateLeaderboardEmbed(id, orgId, { is_active: false });
  if (error) {
    return res.redirect('/admin/leaderboard-embeds?statusError=' + encodeURIComponent('Could not deactivate embed link.'));
  }

  return res.redirect('/admin/leaderboard-embeds?statusSuccess=' + encodeURIComponent('Embed link deactivated.'));
});

app.get('/leaderboard/embed/:token', async (req, res) => {
  const { token } = req.params;
  const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;

  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.status(404).send('Embed link not found or inactive.');
  }

  const { orgId, scopeType, scopeId, scopedUsers, campaigns, teams, embed } = context;
  const { weekStart, weekEnd } = getWeekRange(weekOffset);

  const [weekSalesResult, rafflesResult, activeBoothResult, activeDayResult] = await Promise.all([
    selectSalesByOrg(orgId, null, weekStart, weekEnd),
    selectRafflesByOrg(orgId),
    query(
      `SELECT user_id, MAX(sign_in_time) AS signed_in_at
       FROM sales.booth_sign_sessions
       WHERE org_id = $1
         AND user_id = ANY($2::uuid[])
         AND sign_in_time IS NOT NULL
         AND sign_out_time IS NULL
       GROUP BY user_id`,
      [orgId, (scopedUsers || []).map((user) => user.id)]
    ),
    query(
      `SELECT DISTINCT ON (user_id)
         user_id,
         status,
         clock_in_time
       FROM sales.time_tracking
       WHERE org_id = $1
         AND user_id = ANY($2::uuid[])
         AND status != 'clocked_out'
       ORDER BY user_id, created_at DESC`,
      [orgId, (scopedUsers || []).map((user) => user.id)]
    ),
  ]);

  const weekSales = weekSalesResult.data || [];
  const weekSalesByProfileId = buildSalesByProfileMap(scopedUsers, weekSales);
  const raffles = rafflesResult.data || [];

  const activeRaffle = (raffles || []).find((raffle) =>
    ['active', 'entries_generated'].includes(String(raffle.status || '').toLowerCase())
  ) || null;

  let raffleEntriesByUserId = new Map();
  if (activeRaffle) {
    const { data: raffleRows } = await selectRaffleLeaderboard(activeRaffle.id, orgId);
    raffleEntriesByUserId = new Map(
      (raffleRows || []).map((row) => [String(row.user_id), Number(row.total_entries) || 0])
    );
  }

  const activeBoothByUserId = new Map(
    (activeBoothResult.data || []).map((row) => [String(row.user_id), row])
  );
  const activeDayByUserId = new Map(
    (activeDayResult.data || []).map((row) => [String(row.user_id), row])
  );

  const entries = await Promise.all(
    (scopedUsers || []).map(async (user) => {
      const campaign = (campaigns || []).find((row) => String(row.id) === String(user.campaign_id)) || null;
      const team = (teams || []).find((row) => String(row.id) === String(user.team_id)) || null;
      const userSales = weekSalesByProfileId.get(String(user.id)) || [];

      const { totalSales, totalSalesCount, profit } = calculateUserFinancials(
        user,
        campaign,
        userSales
      );

      const { data: kpiIndicators } = await selectKpiIndicators(user.id, orgId);
      const kpiIndicatorsWithProgress = (kpiIndicators || []).map((kpi) => {
        const target = Number(kpi.target) || 0;
        if (target <= 0) {
          return { ...kpi, progress: null, onOrAbove: false };
        }

        if (kpi.indicator_type === 'sales_count') {
          const progress = (totalSalesCount / target) * 100;
          return { ...kpi, progress, onOrAbove: totalSalesCount >= target };
        }

        const progress = (totalSales / target) * 100;
        return { ...kpi, progress, onOrAbove: totalSales >= target };
      });

      const primaryKpi = kpiIndicatorsWithProgress[0] || null;
      const activeBooth = activeBoothByUserId.get(String(user.id)) || null;
      const activeDay = activeDayByUserId.get(String(user.id)) || null;

      return {
        id: user.id,
        legal_name: user.legal_name,
        email: user.email,
        employment_type: user.employment_type || 'user',
        team_name: team ? team.name : null,
        campaign_name: campaign ? campaign.name : null,
        total_sales: totalSales,
        total_sales_count: totalSalesCount,
        profit,
        kpi_target: primaryKpi ? Number(primaryKpi.target) || 0 : 0,
        kpi_progress: primaryKpi ? primaryKpi.progress : null,
        kpi_indicators: kpiIndicatorsWithProgress,
        on_or_above_kpi: primaryKpi ? primaryKpi.onOrAbove : false,
        raffle_entries: raffleEntriesByUserId.get(String(user.id)) || 0,
        booth_signed_in: Boolean(activeBooth),
        booth_signed_in_at: activeBooth ? activeBooth.signed_in_at : null,
        day_started: Boolean(activeDay),
        day_started_at: activeDay ? activeDay.clock_in_time : null,
      };
    })
  );

  entries.sort((a, b) => {
    const ap = a.kpi_progress || 0;
    const bp = b.kpi_progress || 0;
    if (bp !== ap) return bp - ap;
    return (b.total_sales || 0) - (a.total_sales || 0);
  });

  res.render('leaderboard_public', {
    token,
    embedLabel: embed.label || null,
    scopeLabel: resolveEmbedScopeLabel(scopeType, scopeId, teams, campaigns),
    weekStart: formatDateDDMMYYYY(weekStart),
    weekEnd: formatDateDDMMYYYY(addDaysToIsoDate(weekEnd, -1)),
    weekOffset,
    entries,
    activeRaffleName: activeRaffle ? activeRaffle.name : null,
    statusSuccess: req.query.statusSuccess || null,
    statusError: req.query.statusError || null,
    hasQuestionnairePrompt: String(req.query.questionnaire || '') === '1',
    questionnaireFor: String(req.query.user_id || ''),
  });
});

app.post('/leaderboard/embed/:token/booth/sign-in', async (req, res) => {
  const { token } = req.params;
  const weekOffset = parseInt(req.body.weekOffset || '0', 10) || 0;
  const userId = String(req.body.user_id || '').trim();

  const redirectBase = `/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}`;
  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.redirect('/login');
  }

  const { orgId, scopeType, scopeId, allUsers, embed } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Invalid team member selection.')}`);
  }

  const activeSession = await getActiveBoothSignSession(userId, orgId);
  if (activeSession.data && activeSession.data.length > 0) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('This team member is already signed in at the booth.')}`);
  }

  const { error } = await insertBoothSignSession(
    {
      user_id: userId,
      embed_id: embed.id,
      sign_in_time: new Date().toISOString(),
    },
    orgId
  );

  if (error) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Could not record booth sign in.')}`);
  }

  return res.redirect(`${redirectBase}&statusSuccess=${encodeURIComponent(`${user.legal_name || 'Team member'} signed in at the booth.`)}`);
});

app.post('/leaderboard/embed/:token/booth/sign-out', async (req, res) => {
  const { token } = req.params;
  const weekOffset = parseInt(req.body.weekOffset || '0', 10) || 0;
  const userId = String(req.body.user_id || '').trim();

  const redirectBase = `/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}`;
  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.redirect('/login');
  }

  const { orgId, scopeType, scopeId, allUsers } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Invalid team member selection.')}`);
  }

  const activeSession = await getActiveBoothSignSession(userId, orgId);
  if (!activeSession.data || activeSession.data.length === 0) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('This team member is not currently signed in at the booth.')}`);
  }

  const { error } = await updateBoothSignSession(activeSession.data[0].id, orgId, {
    sign_out_time: new Date().toISOString(),
  });

  if (error) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Could not record booth sign out.')}`);
  }

  return res.redirect(`${redirectBase}&statusSuccess=${encodeURIComponent(`${user.legal_name || 'Team member'} signed out from the booth.`)}`);
});

app.post('/leaderboard/embed/:token/day/start', async (req, res) => {
  const { token } = req.params;
  const weekOffset = parseInt(req.body.weekOffset || '0', 10) || 0;
  const userId = String(req.body.user_id || '').trim();
  const latitude = Number.parseFloat(req.body.latitude);
  const longitude = Number.parseFloat(req.body.longitude);

  const redirectBase = `/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}`;
  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.redirect('/login');
  }

  const { orgId, scopeType, scopeId, allUsers } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Invalid team member selection.')}`);
  }

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Location is required to start the day.')}`);
  }

  const activeResult = await getActiveTimeTracking(userId, orgId);
  if (activeResult.data && activeResult.data.length > 0) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Day is already started for this team member.')}`);
  }

  const { error } = await insertTimeTracking(
    {
      user_id: userId,
      shift_id: null,
      clock_in_time: new Date().toISOString(),
      clock_in_latitude: latitude,
      clock_in_longitude: longitude,
      status: 'clocked_in',
    },
    orgId
  );

  if (error) {
    return res.redirect(`${redirectBase}&statusError=${encodeURIComponent('Could not record start of day.')}`);
  }

  return res.redirect(`${redirectBase}&statusSuccess=${encodeURIComponent(`${user.legal_name || 'Team member'} started the day.`)}`);
});

app.post('/leaderboard/embed/:token/day/end', async (req, res) => {
  const { token } = req.params;
  const weekOffset = parseInt(req.body.weekOffset || '0', 10) || 0;
  const userId = String(req.body.user_id || '').trim();
  const latitude = Number.parseFloat(req.body.latitude);
  const longitude = Number.parseFloat(req.body.longitude);

  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.redirect('/login');
  }

  const { orgId, scopeType, scopeId, allUsers } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('Invalid team member selection.')}`);
  }

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('Location is required to end the day.')}`);
  }

  const activeResult = await getActiveTimeTracking(userId, orgId);
  if (!activeResult.data || activeResult.data.length === 0) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('This team member has not started the day.')}`);
  }

  const tracking = activeResult.data[0];
  let totalBreakMinutes = Number(tracking.total_break_minutes) || 0;
  if (tracking.break_start_time && !tracking.break_end_time) {
    const breakStart = new Date(tracking.break_start_time);
    const now = new Date();
    totalBreakMinutes += Math.floor((now - breakStart) / 1000 / 60);
  }

  const { error } = await updateTimeTracking(tracking.id, orgId, {
    clock_out_time: new Date().toISOString(),
    clock_out_latitude: latitude,
    clock_out_longitude: longitude,
    total_break_minutes: totalBreakMinutes,
    status: 'clocked_out',
  });

  if (error) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('Could not record end of day.')}`);
  }

  try {
    await sendShiftEndQuestionnaireEmailForUser({ userId: user.id, orgId, req });
  } catch (emailErr) {
    console.error('Shift-end questionnaire email failed (embed day end):', emailErr);
  }

  return res.redirect(
    `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}`
  );
});

app.get('/leaderboard/embed/:token/questionnaire', async (req, res) => {
  const { token } = req.params;
  const userId = String(req.query.user_id || '').trim();
  const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;

  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.status(404).send('Embed link not found or inactive.');
  }

  const { orgId, scopeType, scopeId, allUsers } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('Invalid team member selection for questionnaire.')}`);
  }

  const { data: templates } = await selectQuestionnaireTemplates(orgId);
  const relevantTemplates = (templates || []).filter((template) => isQuestionnaireTemplateRelevant(template));

  const today = new Date().toISOString().split('T')[0];
  const tomorrow = addDaysToIsoDate(today, 1);
  const { data: existingResponses } = await selectQuestionnaireResponses(orgId, user.id, today, tomorrow);
  const hasSubmittedToday = Boolean(existingResponses && existingResponses.length > 0);

  res.render('leaderboard_embed_questionnaire', {
    token,
    weekOffset,
    user,
    templates: relevantTemplates,
    hasSubmittedToday,
    existingResponse: hasSubmittedToday ? existingResponses[0] : null,
    error: req.query.error || null,
    success: req.query.success || null,
  });
});

app.post('/leaderboard/embed/:token/questionnaire/submit', async (req, res) => {
  const { token } = req.params;
  const userId = String(req.body.user_id || '').trim();
  const weekOffset = parseInt(req.body.weekOffset || '0', 10) || 0;

  const context = await loadEmbedScopeContext(token);
  if (!context) {
    return res.status(404).send('Embed link not found or inactive.');
  }

  const { orgId, scopeType, scopeId, allUsers } = context;
  const user = (allUsers || []).find((row) => String(row.id) === userId) || null;
  if (!user || !userMatchesEmbedScope(user, scopeType, scopeId)) {
    return res.redirect(`/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusError=${encodeURIComponent('Invalid team member selection for questionnaire submission.')}`);
  }

  const { template_id, total_stops, sales_value, hours_worked, notes, ...responses } = req.body;
  if (!template_id) {
    return res.redirect(
      `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}&error=${encodeURIComponent('No questionnaire template selected.')}`
    );
  }

  const { data: templateRows } = await selectQuestionnaireTemplateById(template_id, orgId);
  const selectedTemplate = templateRows && templateRows.length > 0 ? templateRows[0] : null;
  if (!selectedTemplate) {
    return res.redirect(
      `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}&error=${encodeURIComponent('Selected questionnaire template was not found.')}`
    );
  }

  const submissionDate = new Date().toISOString().split('T')[0];
  const submissionDateEnd = addDaysToIsoDate(submissionDate, 1);
  const { data: existingResponses } = await selectQuestionnaireResponses(orgId, user.id, submissionDate, submissionDateEnd);
  if (existingResponses && existingResponses.length > 0) {
    return res.redirect(
      `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}&error=${encodeURIComponent('Questionnaire already submitted for today.')}`
    );
  }

  const templateQuestions = parseTemplateQuestions(selectedTemplate.questions);
  const resolvedMetrics = resolveQuestionnaireMetrics({
    templateQuestions,
    body: req.body,
  });

  const responseData = {
    template_id,
    contractor_id: user.id,
    user_id: user.id,
    submission_date: submissionDate,
    responses: JSON.stringify({
      ...responses,
      sales_value: sales_value || null,
      hours_worked_input: hours_worked || null,
      __resolved_metrics: resolvedMetrics,
    }),
    total_stops: resolvedMetrics.salesCount,
    hours_worked: resolvedMetrics.hoursWorked,
    notes: notes || null,
  };

  const { data: insertedResponses, error } = await insertQuestionnaireResponse(responseData, orgId);
  if (error) {
    return res.redirect(
      `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}&error=${encodeURIComponent('Failed to submit questionnaire.')}`
    );
  }

  const { error: salesError } = await insertSale(
    {
      user_id: user.id,
      date: submissionDate,
      type: 'sale',
      applied_to: 'sales',
      amount: resolvedMetrics.salesValue,
      sales_count: resolvedMetrics.salesCount > 0 ? resolvedMetrics.salesCount : null,
      hours_worked: resolvedMetrics.hoursWorked,
      note: 'Auto-imported from end-of-shift questionnaire',
    },
    orgId
  );

  if (salesError) {
    const insertedResponseId = insertedResponses && insertedResponses[0] ? insertedResponses[0].id : null;
    if (insertedResponseId) {
      await query('DELETE FROM sales.questionnaire_responses WHERE id = $1 AND org_id = $2', [insertedResponseId, orgId]);
    }

    return res.redirect(
      `/leaderboard/embed/${encodeURIComponent(token)}/questionnaire?user_id=${encodeURIComponent(userId)}&weekOffset=${encodeURIComponent(weekOffset)}&error=${encodeURIComponent('Questionnaire was not saved because sales auto-update failed.')}`
    );
  }

  return res.redirect(
    `/leaderboard/embed/${encodeURIComponent(token)}?weekOffset=${weekOffset}&statusSuccess=${encodeURIComponent(`${user.legal_name || 'Team member'} ended the day and submitted questionnaire.`)}`
  );
});

// ---------- Reports ----------
app.get(
  '/reports',
  requireRole('admin', 'subadmin', 'user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const currentUser = req.session.user;

    try {
      const reportContext = await buildReportContext({
        orgId,
        currentUser,
        queryParams: req.query,
      });

      res.render('reports', {
        ...reportContext,
        weekStart: formatDateDDMMYYYY(reportContext.dateRange.startDate),
        weekEnd: formatDateDDMMYYYY(reportContext.dateRange.endDate),
        startDate: reportContext.dateRange.startDate,
        endDate: reportContext.dateRange.endDate,
        currentPage: 'reports',
      });
    } catch (err) {
      if (err && err.message === 'Profile not found for reports') {
        return res.status(404).send('Profile not found for reports');
      }
      console.error('Error loading reports:', err);
      return res.status(500).send('Error loading reports');
    }
  }
);

app.get(
  '/reports/pdf',
  requireRole('admin', 'subadmin', 'user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const currentUser = req.session.user;

    try {
      const reportContext = await buildReportContext({
        orgId,
        currentUser,
        queryParams: req.query,
      });

      const reportTypeLabel =
        reportContext.reportBy === 'team'
          ? 'Team'
          : reportContext.reportBy === 'campaign'
            ? 'Campaign'
            : 'Individual';

      const safeScope = String(reportContext.selectedEntityLabel || 'all')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'all';

      const fileName = `capantra-report-${safeScope}-${reportContext.dateRange.startDate}-to-${reportContext.dateRange.endDate}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      const doc = new PDFDocument({ size: 'A4', margin: 40 });
      doc.pipe(res);

      const logoBuffer = await loadCapantraLogoBuffer();
      if (logoBuffer) {
        try {
          doc.image(logoBuffer, 40, 34, { fit: [150, 42] });
        } catch (_err) {
          doc.fontSize(20).fillColor('#111827').text('Capantra', 40, 42);
        }
      } else {
        doc.fontSize(20).fillColor('#111827').text('Capantra', 40, 42);
      }

      const bubbleText = `${String(currentUser.display_role || currentUser.role || 'user').toUpperCase()} • ${orgId}`;
      const bubbleWidth = Math.max(140, doc.widthOfString(bubbleText, { size: 9 }) + 18);
      const bubbleX = doc.page.width - bubbleWidth - 40;
      doc.roundedRect(bubbleX, 40, bubbleWidth, 22, 11).fillAndStroke('#eff6ff', '#bfdbfe');
      doc.fillColor('#1f2937').fontSize(9).text(bubbleText, bubbleX + 9, 47, { lineBreak: false });

      let y = 94;
      doc.fillColor('#111827').fontSize(18).text('Performance Report', 40, y);
      y += 24;

      doc.fontSize(10).fillColor('#4b5563');
      doc.text(`Scope: ${reportTypeLabel} — ${reportContext.selectedEntityLabel}`, 40, y);
      y += 14;
      doc.text(`Date Range: ${formatDateDDMMYYYY(reportContext.dateRange.startDate)} to ${formatDateDDMMYYYY(reportContext.dateRange.endDate)}`, 40, y);
      y += 14;
      doc.text(`Generated: ${new Date().toLocaleString()}`, 40, y);
      y += 24;

      doc.fillColor('#111827').fontSize(11);
      doc.text(`People Included: ${reportContext.entries.length}`, 40, y);
      y += 14;
      doc.text(`Total Sales Count: ${reportContext.totals.totalSalesCount}`, 40, y);
      y += 14;
      doc.text(`Total Sales: ${formatCurrency(reportContext.totals.totalSales)}`, 40, y);
      y += 14;
      doc.text(`Total Revenue: ${formatCurrency(reportContext.totals.totalRevenue)}`, 40, y);
      y += 14;
      doc.text(`Total Cost: ${formatCurrency(reportContext.totals.totalCost)}`, 40, y);
      y += 14;
      doc.text(`Total Profit: ${formatCurrency(reportContext.totals.totalProfit)}`, 40, y);
      y += 22;

      const trimText = (value, max = 24) => {
        const text = String(value || '');
        return text.length > max ? `${text.slice(0, max - 1)}…` : text;
      };
      const formatDateTime = (value) => {
        if (!value) return '—';
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleString();
      };

      const drawTableHeader = () => {
        doc.fontSize(9).fillColor('#111827');
        doc.text('Name', 40, y, { width: 130 });
        doc.text('Type', 175, y, { width: 45 });
        doc.text('Team / Campaign', 225, y, { width: 150 });
        doc.text('Sales', 385, y, { width: 55, align: 'right' });
        doc.text('Cost', 445, y, { width: 55, align: 'right' });
        doc.text('Profit', 505, y, { width: 50, align: 'right' });
        y += 13;
        doc.moveTo(40, y).lineTo(555, y).strokeColor('#d1d5db').stroke();
        y += 7;
      };

      const ensureRowSpace = (required = 16) => {
        if (y + required > doc.page.height - 45) {
          doc.addPage();
          y = 44;
          drawTableHeader();
        }
      };

      drawTableHeader();

      for (const row of reportContext.entries) {
        ensureRowSpace();
        const typeLabel = row.employment_type === 'employee' ? 'Employee' : 'User';
        const scopeText = `${trimText(row.team_name || '—', 14)} / ${trimText(row.campaign_name || '—', 14)}`;

        doc.fillColor('#111827').fontSize(9);
        doc.text(trimText(row.legal_name || row.email || 'Unnamed', 28), 40, y, { width: 130 });
        doc.text(typeLabel, 175, y, { width: 45 });
        doc.text(scopeText, 225, y, { width: 150 });
        doc.text(formatCurrency(row.total_sales), 385, y, { width: 55, align: 'right' });
        doc.text(formatCurrency(row.cost), 445, y, { width: 55, align: 'right' });
        doc.text(formatCurrency(row.profit), 505, y, { width: 50, align: 'right' });
        y += 14;
      }

      y += 10;
      ensureRowSpace(24);
      doc.fontSize(11).fillColor('#111827').text('Attendance & Day Activity', 40, y);
      y += 16;

      for (const row of reportContext.entries) {
        ensureRowSpace(34);
        const name = trimText(row.legal_name || row.email || 'Unnamed', 30);
        const boothIn = formatDateTime(row.booth_first_sign_in);
        const boothOut = formatDateTime(row.booth_last_sign_out);
        const dayStart = formatDateTime(row.first_day_start);
        const dayEnd = formatDateTime(row.last_day_end);

        doc.fontSize(9).fillColor('#111827').text(name, 40, y, { width: 200 });
        y += 11;
        doc
          .fontSize(8)
          .fillColor('#4b5563')
          .text(`Booth In: ${boothIn} | Booth Out: ${boothOut}`, 46, y, { width: 509 });
        y += 10;
        doc
          .fontSize(8)
          .fillColor('#4b5563')
          .text(`Day Start: ${dayStart} | Day End: ${dayEnd}`, 46, y, { width: 509 });
        y += 13;
      }

      doc.end();
    } catch (err) {
      if (err && err.message === 'Profile not found for reports') {
        return res.status(404).send('Profile not found for reports');
      }

      console.error('Error generating report PDF:', err);
      return res.status(500).send('Could not generate report PDF');
    }
  }
);

// ========== QUESTIONNAIRE ROUTES ==========

// ---------- Admin: Questionnaire Templates List ----------
app.get(
  '/admin/questionnaires',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { data: templates, error } = await selectQuestionnaireTemplates(orgId);

    if (error) {
      console.error('Error loading questionnaire templates:', error);
      return res.render('admin_questionnaires', {
        templates: [],
        success: null,
        error: 'Unable to load questionnaire templates right now.',
        currentPage: 'questionnaires',
      });
    }

    res.render('admin_questionnaires', {
      templates: templates || [],
      success: req.query.success || null,
      error: req.query.error || null,
      currentPage: 'questionnaires',
    });
  }
);

// ---------- Admin: Create/Edit Questionnaire Template ----------
app.get(
  '/admin/questionnaires/:id?/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    let template = null;
    if (id) {
      const { data: templates } = await selectQuestionnaireTemplateById(id, orgId);
      template = templates && templates.length > 0 ? templates[0] : null;
    }

    res.render('admin_questionnaire_form', {
      template,
      currentPage: 'questionnaires',
    });
  }
);

// ---------- Admin: Save Questionnaire Template ----------
app.post(
  '/admin/questionnaires/save',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id, name, description, questions_json, trigger_time, trigger_days } = req.body;

    try {
      if (!name || !name.trim()) {
        return res.redirect('/admin/questionnaires?error=' + encodeURIComponent('Template name is required.'));
      }

      const questions = JSON.parse(questions_json || '[]');
      if (!Array.isArray(questions)) {
        return res.redirect('/admin/questionnaires?error=' + encodeURIComponent('Questions format is invalid.'));
      }

      const normalizedQuestions = questions
        .map((question) => {
          if (question && typeof question === 'object' && !Array.isArray(question)) {
            return question;
          }

          if (typeof question === 'string') {
            try {
              const parsedQuestion = JSON.parse(question);
              if (parsedQuestion && typeof parsedQuestion === 'object' && !Array.isArray(parsedQuestion)) {
                return parsedQuestion;
              }
            } catch (_error) {
              return null;
            }
          }

          return null;
        })
        .filter((question) => question && String(question.text || '').trim().length > 0)
        .map((question) => ({
          text: String(question.text || '').trim(),
          type: String(question.type || 'text').trim() || 'text',
          required: question.required === true,
          options: Array.isArray(question.options)
            ? question.options.map((option) => String(option || '').trim()).filter(Boolean)
            : [],
          map_to_hours_worked: question.map_to_hours_worked === true,
          map_to_sales_count: question.map_to_sales_count === true,
          map_to_sales_value: question.map_to_sales_value === true,
        }));
      
      const payload = {
        name: name.trim(),
        description: description || null,
        questions: JSON.stringify(normalizedQuestions),
        trigger_time: trigger_time || '18:00:00',
        trigger_days: trigger_days || 'weekdays',
      };

      if (id) {
        const { error } = await updateQuestionnaireTemplate(id, orgId, payload);
        if (error) throw error;
      } else {
        const { error } = await insertQuestionnaireTemplate(payload, orgId);
        if (error) throw error;
      }

      res.redirect('/admin/questionnaires?success=' + encodeURIComponent('Questionnaire template saved successfully.'));
    } catch (err) {
      console.error('Error saving questionnaire template:', err);
      res.redirect('/admin/questionnaires?error=' + encodeURIComponent('Failed to save questionnaire template.'));
    }
  }
);

// ---------- Admin: View Questionnaire Responses ----------
app.get(
  '/admin/questionnaire-responses',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
    const { weekStart, weekEnd } = getWeekRange(weekOffset);

    const { data: responses } = await selectQuestionnaireResponses(orgId, null, weekStart, weekEnd);

    res.render('admin_questionnaire_responses', {
      responses: responses || [],
      weekStart: formatDateDDMMYYYY(weekStart),
      weekEnd: formatDateDDMMYYYY(weekEnd),
      weekOffset,
      currentPage: 'questionnaire-responses',
    });
  }
);

// ---------- User: Submit End-of-Shift Questionnaire ----------
app.get(
  '/my-questionnaire',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;

    const { data: users } = await selectUserByUserId(userId, orgId);
    if (!users || users.length === 0) {
      return res.status(404).send('Profile not found');
    }

    const user = users[0];
    const { data: templates, error: templatesError } = await selectQuestionnaireTemplates(orgId);
    if (templatesError) {
      console.error('Error loading questionnaire templates for user:', templatesError);
    }

    // Get today's date
    const today = new Date().toISOString().split('T')[0];

    // Check if already submitted today
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowIso = tomorrow.toISOString().split('T')[0];

    const { data: existingResponses, error: existingResponsesError } = await selectQuestionnaireResponses(
      orgId,
      user.id,
      today,
      tomorrowIso
    );
    if (existingResponsesError) {
      console.error('Error loading questionnaire responses for user:', existingResponsesError);
    }
    const hasSubmittedToday = existingResponses && existingResponses.length > 0;

    res.render('user_questionnaire', {
      user,
      templates: templates || [],
      hasSubmittedToday,
      existingResponse: hasSubmittedToday ? existingResponses[0] : null,
      success: req.query.success || null,
      error: req.query.error || null,
      currentPage: 'questionnaire',
    });
  }
);

// ---------- User: Submit Questionnaire Response ----------
app.post(
  '/my-questionnaire/submit',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;

    const { data: users } = await selectUserByUserId(userId, orgId);
    if (!users || users.length === 0) {
      return res.status(404).send('Profile not found');
    }

    const user = users[0];
    const { template_id, total_stops, sales_value, hours_worked, notes, ...responses } = req.body;

    try {
      if (!template_id) {
        return res.redirect('/my-questionnaire?error=' + encodeURIComponent('No questionnaire template selected.'));
      }

      const { data: templateRows } = await selectQuestionnaireTemplateById(template_id, orgId);
      const selectedTemplate = templateRows && templateRows.length > 0 ? templateRows[0] : null;
      if (!selectedTemplate) {
        return res.redirect('/my-questionnaire?error=' + encodeURIComponent('Selected questionnaire template was not found.'));
      }

      const submissionDate = new Date().toISOString().split('T')[0];
      const submissionDateEnd = addDaysToIsoDate(submissionDate, 1);
      const { data: existingResponses } = await selectQuestionnaireResponses(
        orgId,
        user.id,
        submissionDate,
        submissionDateEnd
      );

      if (existingResponses && existingResponses.length > 0) {
        return res.redirect('/my-questionnaire?error=' + encodeURIComponent('Questionnaire already submitted for today.'));
      }

      const templateQuestions = parseTemplateQuestions(selectedTemplate.questions);
      const resolvedMetrics = resolveQuestionnaireMetrics({
        templateQuestions,
        body: req.body,
      });

      const responseData = {
        template_id: template_id || null,
        contractor_id: user.id,
        user_id: user.id,
        submission_date: submissionDate,
        responses: JSON.stringify({
          ...responses,
          sales_value: sales_value || null,
          hours_worked_input: hours_worked || null,
          __resolved_metrics: resolvedMetrics,
        }),
        total_stops: resolvedMetrics.salesCount,
        hours_worked: resolvedMetrics.hoursWorked,
        notes: notes || null,
      };

      const { data: insertedResponses, error } = await insertQuestionnaireResponse(responseData, orgId);
      if (error) throw error;

      const { error: salesError } = await insertSale(
        {
          user_id: user.id,
          date: submissionDate,
          type: 'sale',
          applied_to: 'sales',
          amount: resolvedMetrics.salesValue,
          sales_count: resolvedMetrics.salesCount > 0 ? resolvedMetrics.salesCount : null,
          hours_worked: resolvedMetrics.hoursWorked,
          note: 'Auto-imported from end-of-shift questionnaire',
        },
        orgId
      );

      if (salesError) {
        const insertedResponseId = insertedResponses && insertedResponses[0] ? insertedResponses[0].id : null;
        if (insertedResponseId) {
          await query('DELETE FROM sales.questionnaire_responses WHERE id = $1 AND org_id = $2', [insertedResponseId, orgId]);
        }
        throw salesError;
      }

      res.redirect('/my-questionnaire?success=1');
    } catch (err) {
      console.error('Error submitting questionnaire:', err);
      res.redirect('/my-questionnaire?error=' + encodeURIComponent('Failed to submit questionnaire or auto-update sales. Please try again.'));
    }
  }
);

// ========== ROSTER ROUTES ==========

app.use(['/admin/roster', '/my-roster', '/api/roster'], (req, res) => {
  if (req.originalUrl.startsWith('/api/roster')) {
    return res.status(404).json({ error: 'Roster functionality has been removed' });
  }

  return res.status(404).send('Roster functionality has been removed');
});

// ---------- Admin: Roster Locations ----------
app.get(
  '/admin/roster/locations',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { data: locations } = await selectRosterLocations(orgId);

    res.render('admin_roster_locations', {
      locations: locations || [],
      currentPage: 'roster',
    });
  }
);

// ---------- Admin: Save Roster Location ----------
app.post(
  '/admin/roster/locations/save',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id, name, address, latitude, longitude, notes } = req.body;

    try {
      const payload = {
        name: name.trim(),
        address: address || null,
        latitude: latitude ? parseFloat(latitude) : null,
        longitude: longitude ? parseFloat(longitude) : null,
        notes: notes || null,
      };

      if (id) {
        await updateRosterLocation(id, orgId, payload);
      } else {
        await insertRosterLocation(payload, orgId);
      }

      res.redirect('/admin/roster/locations');
    } catch (err) {
      console.error('Error saving location:', err);
      res.redirect('/admin/roster/locations');
    }
  }
);

// ---------- Admin: Roster Shifts ----------
app.get(
  '/admin/roster/shifts',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);

    // Get date range (default to current week)
    const weekOffset = parseInt(req.query.weekOffset || '0', 10) || 0;
    const { weekStart, weekEnd } = getWeekRange(weekOffset);
    const weekEndInclusive = addDaysToIsoDate(weekEnd, -1);

    try {
      const { data: shifts } = await selectRosterShifts(orgId, null, weekStart, weekEndInclusive);
      const { data: users } = await selectUsersByOrg(orgId);
      const { data: locations } = await selectRosterLocations(orgId);
      const { data: teams } = await selectTeamsByOrg(orgId);

      return res.render('admin_roster_shifts_week', {
        shifts: shifts || [],
        users: users || [],
        locations: locations || [],
        teams: teams || [],
        weekStart: formatDateDDMMYYYY(weekStart),
        weekEnd: formatDateDDMMYYYY(weekEndInclusive),
        weekStartIso: weekStart,
        weekOffset,
        user: req.session.user,
        currentPage: 'roster',
      });
    } catch (err) {
      console.error('Error loading roster week view:', err);
      return res.render('admin_roster_shifts_week', {
        shifts: [],
        users: [],
        locations: [],
        teams: [],
        weekStart: formatDateDDMMYYYY(weekStart),
        weekEnd: formatDateDDMMYYYY(weekEndInclusive),
        weekStartIso: weekStart,
        weekOffset,
        user: req.session.user,
        currentPage: 'roster',
      });
    }
  }
);

// ---------- Admin: Save Roster Shift ----------
app.post(
  '/admin/roster/shifts/save',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id, user_id, team_id, location_id, shift_date, start_time, end_time, break_duration, role, notes, status, street_location, alternative_site_id } = req.body;

    try {
      const payload = {
        user_id: user_id || null,
        team_id: team_id || null,
        location_id: location_id || null,
        shift_date: shift_date,
        start_time: start_time,
        end_time: end_time,
        break_duration: parseInt(break_duration) || 0,
        role: role || null,
        notes: notes || null,
        status: status || 'scheduled',
        street_location: street_location || null,
        alternative_site_id: alternative_site_id || null
      };

      if (id) {
        await updateRosterShift(id, orgId, payload);
      } else {
        await insertRosterShift(payload, orgId);
      }

      res.redirect('/admin/roster/shifts' + (req.query.weekOffset ? `?weekOffset=${req.query.weekOffset}` : ''));
    } catch (err) {
      console.error('Error saving shift:', err);
      res.redirect('/admin/roster/shifts');
    }
  }
);

// ---------- Admin: Delete Roster Shift ----------
app.post(
  '/admin/roster/shifts/:id/delete',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const id = req.params.id;

    try {
      await deleteRosterShift(id, orgId);
      res.redirect('/admin/roster/shifts' + (req.query.weekOffset ? `?weekOffset=${req.query.weekOffset}` : ''));
    } catch (err) {
      console.error('Error deleting shift:', err);
      res.redirect('/admin/roster/shifts');
    }
  }
);

// ---------- Admin: Edit Team ----------
app.get(
  '/admin/teams/:id/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const teamId = req.params.id;

    try {
      const [teamResult, usersResult, campaignsResult] = await Promise.all([
        selectTeamById(teamId, orgId),
        selectUsersByOrg(orgId),
        selectCampaignsByOrg(orgId)
      ]);

      if (teamResult.error || !teamResult.data[0]) {
        return res.redirect('/admin/teams');
      }

      res.render('admin_team_edit', {
        team: teamResult.data[0],
        users: usersResult.data || [],
        campaigns: campaignsResult.data || [],
        user: req.session.user,
        currentPage: 'teams',
      });
    } catch (err) {
      console.error('Error loading team edit:', err);
      res.redirect('/admin/teams');
    }
  }
);

app.post(
  '/admin/teams/:id/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const teamId = req.params.id;
    const { team_name, description, assigned_users } = req.body;

    try {
      // Update team
      await updateTeam(teamId, orgId, {
        name: team_name,
        description
      });

      // Update team assignments for users
      const assignedIds = Array.isArray(assigned_users) 
        ? assigned_users 
        : (assigned_users ? [assigned_users] : []);

      // Get all users for this org
      const { data: users } = await selectUsersByOrg(orgId);
      
      // Update each user's team assignment
      for (const user of users || []) {
        const shouldBeAssigned = assignedIds.includes(user.id.toString());
        const currentTeam = user.team_id;

        if (shouldBeAssigned && String(currentTeam || '') !== String(teamId)) {
          await updateUser(user.id, orgId, { team_id: teamId });
        } else if (!shouldBeAssigned && String(currentTeam || '') === String(teamId)) {
          await updateUser(user.id, orgId, { team_id: null });
        }
      }

      res.redirect('/admin/teams');
    } catch (err) {
      console.error('Error updating team:', err);
      res.redirect(`/admin/teams/${teamId}/edit`);
    }
  }
);

// ---------- Admin: Edit Campaign ----------
app.get(
  '/admin/campaigns/:id/edit',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const campaignId = req.params.id;

    try {
      const [campaignResult, usersResult, ownerUsersResult] = await Promise.all([
        selectCampaignById(campaignId, orgId),
        selectUsersByOrg(orgId),
        selectOwnerUsersByOrg(orgId),
      ]);

      if (campaignResult.error || !campaignResult.data[0]) {
        return res.redirect('/admin/campaigns');
      }

      const campaign = campaignResult.data[0];
      if (campaign.owner_contract_file) {
        campaign.owner_contract_file = await getCampaignContractUrl(campaign.owner_contract_file);
      }

      res.render('admin_campaign_edit', {
        campaign,
        users: usersResult.data || [],
        ownerUsers: ownerUsersResult.data || [],
        user: req.session.user,
        currentPage: 'campaigns',
      });
    } catch (err) {
      console.error('Error loading campaign edit:', err);
      res.redirect('/admin/campaigns');
    }
  }
);

app.post(
  '/admin/campaigns/:id/edit',
  requireRole('admin', 'subadmin'),
  upload.single('owner_contract_file'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const campaignId = req.params.id;
    const {
      campaign_name,
      description,
      campaign_multiply,
      campaign_bond_percentage,
      start_date,
      end_date,
      owner_business_name,
      owner_user_id,
      owner_email,
      owner_password,
      assigned_users,
    } = req.body;

    try {
      const { data: campaignRows } = await selectCampaignById(campaignId, orgId);
      if (!campaignRows || campaignRows.length === 0) {
        return res.redirect('/admin/campaigns');
      }

      const currentCampaign = campaignRows[0];
      const rawName = (campaign_name || '').trim();
      if (!rawName) {
        return res.redirect(`/admin/campaigns/${campaignId}/edit`);
      }

      let ownerContractRef = null;
      if (req.file) {
        try {
          const { data: filePath } = await uploadCampaignContract(
            req.file.originalname,
            req.file.buffer,
            req.file.mimetype
          );
          ownerContractRef = filePath;
        } catch (err) {
          console.error('Error uploading owner contract file:', err);
        }
      }

      let ownerUserId = currentCampaign.owner_user_id || null;
      const ownerUserIdRaw = String(owner_user_id || '').trim();
      const normalizedOwnerBusinessName = owner_business_name && owner_business_name.trim()
        ? owner_business_name.trim()
        : null;
      let normalizedOwnerEmail = owner_email && owner_email.trim()
        ? owner_email.trim().toLowerCase()
        : null;

      const { data: ownerUsers } = await selectOwnerUsersByOrg(orgId);
      const selectedOwner = (ownerUsers || []).find((row) => String(row.id) === ownerUserIdRaw);

      if (selectedOwner) {
        ownerUserId = selectedOwner.id;
        normalizedOwnerEmail = selectedOwner.email || normalizedOwnerEmail;
      } else if (normalizedOwnerEmail) {
        const { data: existingUsers } = await selectUserByEmail(normalizedOwnerEmail);
        const sameOrgOwner = (existingUsers || []).find(
          (u) => u.org_id === orgId && u.role === 'owner'
        );

        if (sameOrgOwner) {
          ownerUserId = sameOrgOwner.id;
        } else if (owner_password && owner_password.trim()) {
          const hash = await bcrypt.hash(owner_password.trim(), 10);
          const { data: newUserData } = await insertUser(
            {
              email: normalizedOwnerEmail,
              password_hash: hash,
              role: 'owner',
              full_name: normalizedOwnerBusinessName || 'Campaign Owner',
            },
            orgId
          );

          if (newUserData && newUserData.length > 0) {
            ownerUserId = newUserData[0].id;
          }
        } else {
          ownerUserId = null;
        }
      } else {
        ownerUserId = null;
      }

      const ownerBusinessNameForCampaign =
        normalizedOwnerBusinessName ||
        (selectedOwner && selectedOwner.full_name) ||
        null;

      const multiply = parseFloat(campaign_multiply || '0');
      const bondPct = parseFloat(campaign_bond_percentage || '0');

      const campaignUpdate = {
        name: rawName,
        description: description || null,
        campaign_multiply: Number.isFinite(multiply) ? multiply : 0,
        campaign_bond_percentage: Number.isFinite(bondPct) ? bondPct : 0,
        start_date: start_date || null,
        end_date: end_date || null,
        owner_business_name: ownerBusinessNameForCampaign,
        owner_email: normalizedOwnerEmail,
        owner_user_id: ownerUserId,
      };

      if (ownerContractRef) {
        campaignUpdate.owner_contract_file = ownerContractRef;
      }

      // Update campaign
      await updateCampaign(campaignId, orgId, campaignUpdate);

      // Update campaign assignments for users
      const assignedIds = Array.isArray(assigned_users) 
        ? assigned_users 
        : (assigned_users ? [assigned_users] : []);

      // Get all users for this org
      const { data: users } = await selectUsersByOrg(orgId);
      
      // Update each user's campaign assignment
      for (const user of users || []) {
        const shouldBeAssigned = assignedIds.includes(user.id.toString());
        const currentCampaign = user.campaign_id;

        if (shouldBeAssigned && String(currentCampaign || '') !== String(campaignId)) {
          await updateUser(user.id, orgId, { campaign_id: campaignId });
        } else if (!shouldBeAssigned && String(currentCampaign || '') === String(campaignId)) {
          await updateUser(user.id, orgId, { campaign_id: null });
        }
      }

      res.redirect('/admin/campaigns');
    } catch (err) {
      console.error('Error updating campaign:', err);
      res.redirect(`/admin/campaigns/${campaignId}/edit`);
    }
  }
);

// ---------- Admin: Alternative Sites ----------
app.get(
  '/admin/roster/locations/:id/alternatives',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const locationId = req.params.id;

    try {
      const { selectRosterLocationById, selectAlternativeSites } = require('./lib/queries');
      const [locationResult, sitesResult] = await Promise.all([
        selectRosterLocationById(locationId, orgId),
        selectAlternativeSites(locationId, orgId)
      ]);

      if (locationResult.error || !locationResult.data[0]) {
        return res.redirect('/admin/roster/locations');
      }

      res.render('admin_alternative_sites', {
        location: locationResult.data[0],
        sites: sitesResult.data || [],
        user: req.session.user,
        currentPage: 'roster',
      });
    } catch (err) {
      console.error('Error loading alternative sites:', err);
      res.redirect('/admin/roster/locations');
    }
  }
);

app.post(
  '/admin/roster/locations/:id/alternatives/save',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const locationId = req.params.id;
    const { name, address, latitude, longitude } = req.body;

    try {
      const { insertAlternativeSite } = require('./lib/queries');
      await insertAlternativeSite({
        location_id: locationId,
        name,
        address,
        latitude: latitude ? parseFloat(latitude) : null,
        longitude: longitude ? parseFloat(longitude) : null
      }, orgId);

      res.redirect(`/admin/roster/locations/${locationId}/alternatives`);
    } catch (err) {
      console.error('Error saving alternative site:', err);
      res.redirect(`/admin/roster/locations/${locationId}/alternatives`);
    }
  }
);

app.post(
  '/admin/roster/locations/:locationId/alternatives/:id/delete',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { locationId, id } = req.params;

    try {
      const { deleteAlternativeSite } = require('./lib/queries');
      await deleteAlternativeSite(id, orgId);
      res.redirect(`/admin/roster/locations/${locationId}/alternatives`);
    } catch (err) {
      console.error('Error deleting alternative site:', err);
      res.redirect(`/admin/roster/locations/${locationId}/alternatives`);
    }
  }
);

// ---------- Time Tracking API ----------
app.post(
  '/api/time-tracking/clock-in',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = await getSessionUserId(req);
    const { shift_id, latitude, longitude } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User not found' });
    }

    try {
      const { getActiveTimeTracking, insertTimeTracking } = require('./lib/queries');
      
      // Check if already clocked in
      const activeResult = await getActiveTimeTracking(userId, orgId);
      if (activeResult.data && activeResult.data.length > 0) {
        return res.status(400).json({ error: 'Already clocked in' });
      }

      // Insert new time tracking record
      await insertTimeTracking({
        user_id: userId,
        shift_id: shift_id || null,
        clock_in_time: new Date().toISOString(),
        clock_in_latitude: latitude ? parseFloat(latitude) : null,
        clock_in_longitude: longitude ? parseFloat(longitude) : null,
        status: 'clocked_in'
      }, orgId);

      res.json({ success: true, message: 'Clocked in successfully' });
    } catch (err) {
      console.error('Error clocking in:', err);
      res.status(500).json({ error: 'Failed to clock in' });
    }
  }
);

app.post(
  '/api/time-tracking/clock-out',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = await getSessionUserId(req);
    const { latitude, longitude } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User not found' });
    }

    try {
      const { getActiveTimeTracking, updateTimeTracking } = require('./lib/queries');
      
      // Get active tracking
      const activeResult = await getActiveTimeTracking(userId, orgId);
      if (!activeResult.data || activeResult.data.length === 0) {
        return res.status(400).json({ error: 'Not clocked in' });
      }

      const tracking = activeResult.data[0];
      
      // Calculate total break time if any
      let totalBreakMinutes = tracking.total_break_minutes || 0;
      if (tracking.break_start_time && !tracking.break_end_time) {
        // Still on break, calculate and add this break
        const breakStart = new Date(tracking.break_start_time);
        const now = new Date();
        const breakMinutes = Math.floor((now - breakStart) / 1000 / 60);
        totalBreakMinutes += breakMinutes;
      }

      // Update tracking record
      await updateTimeTracking(tracking.id, orgId, {
        clock_out_time: new Date().toISOString(),
        clock_out_latitude: latitude ? parseFloat(latitude) : null,
        clock_out_longitude: longitude ? parseFloat(longitude) : null,
        total_break_minutes: totalBreakMinutes,
        status: 'clocked_out'
      });

      try {
        await sendShiftEndQuestionnaireEmailForUser({ userId, orgId, req });
      } catch (emailErr) {
        console.error('Shift-end questionnaire email failed (API clock-out):', emailErr);
      }

      res.json({ success: true, message: 'Clocked out successfully' });
    } catch (err) {
      console.error('Error clocking out:', err);
      res.status(500).json({ error: 'Failed to clock out' });
    }
  }
);

app.post(
  '/api/time-tracking/start-break',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = await getSessionUserId(req);

    if (!userId) {
      return res.status(400).json({ error: 'User not found' });
    }

    try {
      const { getActiveTimeTracking, updateTimeTracking } = require('./lib/queries');
      
      // Get active tracking
      const activeResult = await getActiveTimeTracking(userId, orgId);
      if (!activeResult.data || activeResult.data.length === 0) {
        return res.status(400).json({ error: 'Not clocked in' });
      }

      const tracking = activeResult.data[0];
      if (tracking.status === 'on_break') {
        return res.status(400).json({ error: 'Already on break' });
      }

      // Update tracking record
      await updateTimeTracking(tracking.id, orgId, {
        break_start_time: new Date().toISOString(),
        break_end_time: null,
        status: 'on_break'
      });

      res.json({ success: true, message: 'Break started' });
    } catch (err) {
      console.error('Error starting break:', err);
      res.status(500).json({ error: 'Failed to start break' });
    }
  }
);

app.post(
  '/api/time-tracking/end-break',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = await getSessionUserId(req);

    if (!userId) {
      return res.status(400).json({ error: 'User not found' });
    }

    try {
      const { getActiveTimeTracking, updateTimeTracking } = require('./lib/queries');
      
      // Get active tracking
      const activeResult = await getActiveTimeTracking(userId, orgId);
      if (!activeResult.data || activeResult.data.length === 0) {
        return res.status(400).json({ error: 'Not clocked in' });
      }

      const tracking = activeResult.data[0];
      if (tracking.status !== 'on_break') {
        return res.status(400).json({ error: 'Not on break' });
      }

      // Calculate break duration
      const breakStart = new Date(tracking.break_start_time);
      const breakEnd = new Date();
      const breakMinutes = Math.floor((breakEnd - breakStart) / 1000 / 60);
      const totalBreakMinutes = (tracking.total_break_minutes || 0) + breakMinutes;

      // Update tracking record
      await updateTimeTracking(tracking.id, orgId, {
        break_end_time: breakEnd.toISOString(),
        total_break_minutes: totalBreakMinutes,
        status: 'clocked_in'
      });

      res.json({ success: true, message: 'Break ended' });
    } catch (err) {
      console.error('Error ending break:', err);
      res.status(500).json({ error: 'Failed to end break' });
    }
  }
);

// ---------- API: Get Shift Details ----------
app.get(
  '/api/roster/shifts/:id',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id } = req.params;

    try {
      const { selectRosterShiftById } = require('./lib/queries');
      const result = await selectRosterShiftById(id, orgId);
      
      if (result.error || !result.data[0]) {
        return res.status(404).json({ error: 'Shift not found' });
      }

      res.json(result.data[0]);
    } catch (err) {
      console.error('Error fetching shift:', err);
      res.status(500).json({ error: 'Failed to fetch shift' });
    }
  }
);

// ---------- API: Move Shift (Drag & Drop) ----------
app.post(
  '/api/roster/shifts/:id/move',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id } = req.params;
    const { user_id, shift_date, team_id } = req.body;

    try {
      await updateRosterShift(id, orgId, {
        user_id: user_id,
        shift_date: shift_date,
        team_id: team_id
      });

      res.json({ success: true });
    } catch (err) {
      console.error('Error moving shift:', err);
      res.status(500).json({ error: 'Failed to move shift' });
    }
  }
);

// ---------- API: Get Alternative Sites ----------
app.get(
  '/api/roster/locations/:id/alternatives',
  requireRole('admin', 'subadmin'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const { id } = req.params;

    try {
      const result = await selectAlternativeSites(id, orgId);
      res.json(result.data || []);
    } catch (err) {
      console.error('Error fetching alternative sites:', err);
      res.status(500).json({ error: 'Failed to fetch sites' });
    }
  }
);

// ---------- User: View My Roster ----------
app.get(
  '/my-roster',
  requireRole('user'),
  async (req, res) => {
    const orgId = getRequestOrgId(req);
    const userId = req.session.user.id;

    const { data: users } = await selectUserByUserId(userId, orgId);
    if (!users || users.length === 0) {
      return res.status(404).send('Profile not found');
    }

    const user = users[0];
    
    // Get upcoming 2 weeks of shifts
    const today = new Date();
    const twoWeeksLater = new Date(today);
    twoWeeksLater.setDate(today.getDate() + 14);

    const { data: shifts } = await selectRosterShifts(
      orgId,
      user.id,
      today.toISOString().split('T')[0],
      twoWeeksLater.toISOString().split('T')[0]
    );

    res.render('user_roster', {
      user,
      shifts: shifts || [],
      currentPage: 'roster',
    });
  }
);

// ========== PWA & PUSH NOTIFICATION ROUTES ==========

// ---------- PWA Manifest ----------
app.get('/manifest.json', (req, res) => {
  const manifest = {
    name: 'CapantraSALES',
    short_name: 'CapantraSALES',
    description: 'Sales and field agent management system',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#3b82f6',
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
  };

  res.json(manifest);
});

// ---------- Service Worker ----------
app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Service-Worker-Allowed', '/');
  res.send(`
// Service Worker for CapantraSALES PWA
const CACHE_NAME = 'capantra-sales-static-v2';
const urlsToCache = [
  '/styles.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(urlsToCache))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.clients.claim()
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request));
    return;
  }

  event.respondWith(
    caches.match(event.request)
      .then((response) => response || fetch(event.request))
  );
});

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || 'CapantraSALES Reminder';
  const options = {
    body: data.body || 'Time to fill in your end-of-shift questionnaire!',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: data.url || '/',
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.openWindow(event.notification.data)
  );
});
  `);
});

// ---------- Subscribe to Push Notifications ----------
app.post('/api/push/subscribe', requireRole(), async (req, res) => {
  const userId = req.session.user.id;
  const orgId = getRequestOrgId(req);
  const { endpoint, keys } = req.body;

  try {
    await insertPushSubscription(userId, endpoint, keys, orgId);
    res.json({ success: true });
  } catch (err) {
    console.error('Error saving push subscription:', err);
    res.status(500).json({ success: false, error: 'Failed to save subscription' });
  }
});

// ---------- Unsubscribe from Push Notifications ----------
app.post('/api/push/unsubscribe', requireRole(), async (req, res) => {
  const userId = req.session.user.id;
  const orgId = getRequestOrgId(req);
  const { endpoint } = req.body;

  if (!endpoint) {
    return res.status(400).json({ success: false, error: 'endpoint is required' });
  }

  try {
    await deletePushSubscription(endpoint, userId, orgId);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting push subscription:', err);
    res.status(500).json({ success: false, error: 'Failed to delete subscription' });
  }
});

// ---------- Health Check Endpoint ----------
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use((err, req, res, _next) => {
  console.error('Unhandled route error:', err);

  if (res.headersSent) {
    return;
  }

  if (req.originalUrl && req.originalUrl.startsWith('/api/')) {
    return res.status(500).json({ error: 'Internal server error' });
  }

  return res.status(500).send('Internal server error');
});

// ---------- Start Server ----------
const PORT = process.env.PORT || 3000;

async function startServer() {
  const { error: operationalSchemaError } = await ensureOperationalTables();
  if (operationalSchemaError) {
    console.error('Error ensuring operational tables:', operationalSchemaError);
  }

  const { error: terminationSchemaError } = await ensureUserTerminationColumns();
  if (terminationSchemaError) {
    console.error('Error ensuring employee termination columns:', terminationSchemaError);
  }

  const server = app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Port ${PORT} is already in use. Stop the existing process or change PORT in .env, then restart.`
      );
      return process.exit(1);
    }

    console.error('Server startup error:', err);
    process.exit(1);
  });

  ensureDefaultAdmin().catch((err) => {
    console.error('Error setting up default admin:', err);
  });
}

startServer();
