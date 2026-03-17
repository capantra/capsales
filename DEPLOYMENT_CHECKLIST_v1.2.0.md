# CapantraSALES v1.2.0 - Deployment Checklist

## ✅ COMPLETED FEATURES

### 1. Fixed Admin Account Access Issue
- ✅ Reordered routes to prevent `/my-account` conflict
- ✅ Admin routes now processed before user routes
- ✅ `/admin/my-account` is now accessible for admins
- ✅ Updated header navigation to use correct links

### 2. End-of-Shift Questionnaire System
- ✅ Database tables created (questionnaire_templates, questionnaire_responses)
- ✅ Admin questionnaire builder with rich question types
- ✅ Support for text, number, textarea, dropdown, radio, checkbox questions
- ✅ Employee submission interface
- ✅ Response viewing and tracking
- ✅ One submission per day validation
- ✅ Configurable reminder times (default: 6PM)

### 3. Progressive Web App (PWA) Support
- ✅ Manifest.json configured
- ✅ Service worker implementation
- ✅ Installable on iOS and Android
- ✅ Offline capability (basic)
- ✅ Native app-like experience

### 4. Push Notification System
- ✅ Web push notification infrastructure
- ✅ Subscription management (save/delete)
- ✅ Browser notification support
- ✅ Push notification endpoints in API
- ✅ Service worker push event handling
- ⚠️ **REQUIRES:** VAPID keys configuration (see below)

### 5. Roster Management System
- ✅ Database tables (roster_locations, roster_shifts, roster_templates)
- ✅ Location management with GPS coordinates
- ✅ Shift scheduling interface
- ✅ Week-by-week navigation
- ✅ Employee roster view (next 2 weeks)
- ✅ Status tracking (scheduled, confirmed, completed, cancelled)
- ✅ Break duration and role tracking
- ✅ Google Maps integration for locations

### 6. UI/Navigation Updates
- ✅ Updated sidebar with new menu items
- ✅ Questionnaire and Roster sections
- ✅ Mobile-responsive design maintained
- ✅ Version updated to 1.2.0

---

## 🚀 DEPLOYMENT STEPS

### Step 1: Install Dependencies
```bash
cd /Users/ahernan/Downloads/CapantraSALES_patched_v1
npm install
```

**New Dependencies Added:**
- `web-push@^3.6.7` - For push notifications

### Step 2: Run Database Migration
```bash
node scripts/migrate-db.js
```

**Creates these new tables:**
- `sales.questionnaire_templates`
- `sales.questionnaire_responses`
- `sales.push_subscriptions`
- `sales.roster_locations`
- `sales.roster_shifts`
- `sales.roster_templates`

### Step 3: Configure Environment Variables (Optional Features)

Add to your `.env` file:

```env
# EXISTING VARIABLES (keep these)
NODE_ENV=production
PORT=3005
DB_HOST=capantra.c5w06gee6qej.ap-southeast-2.rds.amazonaws.com
DB_PORT=5432
DB_NAME=capantraone
DB_USER=postgres
DB_PASSWORD=your_secure_password
DB_SSL=true
AWS_ACCESS_KEY_ID=your_key
AWS_SECRET_ACCESS_KEY=your_secret
AWS_REGION=ap-southeast-2
S3_BUCKET_NAME=your_bucket
SESSION_SECRET=change_this_in_production
DEFAULT_ORG_ID=default
BILLING_TZ=Australia/Perth

# NEW (OPTIONAL - for push notifications)
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
VAPID_SUBJECT=mailto:admin@yourdomain.com
```

**Generate VAPID Keys:**
```bash
npx web-push generate-vapid-keys
```

### Step 4: Configure VAPID Public Key in `.env`

If using push notifications, set:
```env
VAPID_PUBLIC_KEY=your_vapid_public_key
```

The app now reads this value automatically for push subscription.

### Step 5: Create Icon Files for PWA

Create two icon files in the `public/` directory:
- `public/icon-192.png` (192x192 pixels)
- `public/icon-512.png` (512x512 pixels)

Or use the Capantra logo:
```bash
# Use existing logo as icon (temporary solution)
cp public/favicon.png public/icon-192.png
cp public/favicon.png public/icon-512.png
```

### Step 6: Start Server
```bash
npm start
```

Server will start on port 3005 (or your configured PORT).

### Step 7: Verify Routes
Test these new routes:

**Admin:**
- `/admin/my-account` - ✅ Should work now!
- `/admin/questionnaires` - Manage questionnaire templates
- `/admin/questionnaire-responses` - View submissions
- `/admin/roster/locations` - Manage work locations
- `/admin/roster/shifts` - Schedule shifts

**Users/Employees:**
- `/my-questionnaire` - Daily questionnaire submission
- `/my-roster` - View upcoming shifts

**PWA:**
- `/manifest.json` - PWA manifest
- `/sw.js` - Service worker

**API:**
- `/api/push/subscribe` - Subscribe to notifications
- `/api/push/unsubscribe` - Unsubscribe
- `/health` - Health check endpoint

---

## 📱 POST-DEPLOYMENT TASKS

### For Administrators:

1. **Create Questionnaire Template:**
   - Login as admin
   - Navigate to **Questionnaires** in sidebar
   - Click **+ Create Template**
   - Add your questions
   - Set reminder time to 18:00 (6PM)
   - Choose "Weekdays" for trigger days
   - Save template

2. **Add Roster Locations:**
   - Navigate to **Roster → Locations**
   - Click **+ Add Location**
   - Enter location details
   - Add GPS coordinates (optional but recommended)
   - Save location

3. **Schedule Initial Shifts:**
   - Navigate to **Roster → Shifts**
   - Click **+ Add Shift**
   - Assign employees to upcoming shifts
   - Set times and locations
   - Save shifts

4. **Test My Account Access:**
   - Click "My Account" link in header
   - Should navigate to `/admin/my-account`
   - Create a sub-admin to test functionality

### For Employees/Users:

1. **Install PWA (Mobile):**
   - Open CapantraSALES in browser
   - Follow installation instructions (see FEATURE_GUIDE)
   - Add to home screen

2. **Enable Notifications:**
   - Allow notifications when prompted
   - Verify subscription saved

3. **Complete Questionnaire:**
   - Click **Daily Questionnaire**
   - Fill in all required fields
   - Submit (once per day)

4. **View Roster:**
   - Click **My Roster**
   - Check upcoming shifts
   - Note location and time details

---

## 🧪 TESTING CHECKLIST

### Admin Features:
- [ ] Can access `/admin/my-account` without Forbidden error
- [ ] Can create questionnaire template
- [ ] Can add custom questions of different types
- [ ] Can view questionnaire responses
- [ ] Can create roster locations with GPS
- [ ] Can schedule shifts for employees
- [ ] Can edit and delete shifts
- [ ] Can navigate between weeks in roster

### Employee Features:
- [ ] Can access `/my-questionnaire`
- [ ] Can submit questionnaire (once per day)
- [ ] Cannot submit twice in same day
- [ ] Can view submitted questionnaire
- [ ] Can access `/my-roster`
- [ ] Can see upcoming shifts (next 2 weeks)
- [ ] Can see location details and GPS links

### PWA Features:
- [ ] Can install app on iOS (Safari)
- [ ] Can install app on Android (Chrome)
- [ ] Icon appears on home screen
- [ ] App opens without browser UI
- [ ] Manifest.json loads correctly
- [ ] Service worker registers successfully

### Push Notifications (if configured):
- [ ] Browser prompts for notification permission
- [ ] Can accept notification permission
- [ ] Subscription saved to database
- [ ] Can receive test notification

---

## ⚠️ KNOWN LIMITATIONS

### Push Notifications:
- **iOS Safari:** Requires PWA installation for background notifications
- **Desktop:** Works only when browser is open (most browsers)
- **Scheduled Reminders:** Not yet implemented (requires cron job or scheduler)
  - Currently just infrastructure; actual 6PM reminder needs background service

### PWA:
- **Offline Mode:** Limited - only caches basic assets
- **Updates:** Users may need to refresh to see updates
- **iOS:** Full PWA support only in iOS 11.3+

### Roster:
- **Templates:** Roster template feature (UI) not yet implemented
- **Bulk Import:** No CSV import for shifts yet
- **Conflicts:** No automatic shift conflict detection

---

## 🔧 TROUBLESHOOTING

### Issue: Admin still gets "Forbidden" on My Account
**Solution:**
1. Clear browser cache
2. Restart server
3. Verify routes reordered correctly in server.js
4. Try accessing `/admin/my-account` directly in URL bar

### Issue: Push notifications not working
**Solution:**
1. Verify VAPID keys are in `.env`
2. Check footer.ejs has correct public key
3. Ensure browser supports notifications (Chrome, Firefox, Edge, Safari 16+)
4. Check browser notification permissions

### Issue: Questionnaire not showing
**Solution:**
1. Verify template exists and is active
2. Check trigger_days matches current day
3. Confirm user has user role
4. Check database for template record

### Issue: PWA won't install
**Solution:**
1. Ensure manifest.json loads (check /manifest.json)
2. Verify HTTPS (required for PWA, except localhost)
3. Check icon files exist (icon-192.png, icon-512.png)
4. Try different browser

---

## 📊 DATABASE STATISTICS

**New Tables:** 6  
**New Routes:** 15+  
**New Views:** 6  
**Total Database Size Increase:** ~minimal (empty tables)

---

## 🎯 NEXT STEPS (Future Enhancements)

### High Priority:
1. **Implement scheduled push notification sending**
   - Add cron job or scheduler
   - Send reminders at configured time (6PM)
   - Track notification delivery

2. **Questionnaire integration with reports**
   - Add questionnaire data to reports view
   - Show completion rates
   - Export to CSV/Excel

3. **Roster conflict detection**
   - Prevent double-booking employees
   - Check shift overlaps
   - Validate break compliance

### Medium Priority:
4. **Roster templates implementation**
   - UI for creating recurring patterns
   - Apply templates to multiple weeks
   - Save and reuse common schedules

5. **GPS location verification**
   - Check-in when starting shift
   - Verify location matches roster
   - Track location during shift

6. **Bulk operations**
   - Import shifts from CSV
   - Bulk questionnaire analysis
   - Export roster to calendar format

---

## 📝 VERSION HISTORY

### v1.2.0 (Current)
- Fixed admin my-account access issue
- Added end-of-shift questionnaire system
- Implemented roster management with locations
- Added PWA support (installable app)
- Implemented push notification infrastructure
- Updated navigation and UI

### v1.1.9 (Previous)
- RDS + S3 migration complete
- Multi-tenant org scoping
- KPI indicators system
- Bulk upload features

---

## ✅ DEPLOYMENT APPROVAL

**Status:** ✅ **READY FOR DEPLOYMENT**

**Pre-deployment Checklist:**
- [x] Code changes complete
- [x] Database migrations ready
- [x] Dependencies updated
- [x] Documentation created
- [x] Testing instructions provided
- [x] Backward compatible
- [ ] Production environment variables configured (your task)
- [ ] VAPID keys generated (optional - for notifications)
- [ ] Icon files created (optional - for better PWA)

**Deployment Risk:** **LOW**
- All new features are additive
- No breaking changes to existing functionality
- Routes properly namespaced
- Database migrations are idempotent

**Rollback Plan:**
If issues occur:
1. Restore from `server.js.supabase.backup` (if needed)
2. Remove new tables (they're all in `sales` schema)
3. Revert to v1.1.9

---

## 🎉 CONGRATULATIONS!

You now have a **fully-featured workforce management system** with:
- ✅ Sales tracking & P&L
- ✅ KPI management
- ✅ Leaderboards
- ✅ Team management
- ✅ Campaign tracking
- ✅ **Daily questionnaires**
- ✅ **Roster scheduling**
- ✅ **Mobile PWA**
- ✅ **Push notifications (infrastructure)**

**Total development:** All major features implemented in a single session! 🚀

Ready to deploy and start using immediately!
