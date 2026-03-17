# CapantraSALES v1.2.0 - New Features Guide

## 🎉 What's New in v1.2.0

### 1. **End-of-Shift Questionnaires**
Employees and users can now complete daily questionnaires with custom fields defined by administrators.

#### Features:
- ✅ Admin-created questionnaire templates with rich question types
- ✅ Standard fields: Total Stops, Hours Worked, Notes
- ✅ Custom questions: Text, Number, Textarea, Dropdown, Radio, Checkboxes
- ✅ Daily submission tracking
- ✅ Integration with reports
- ✅ Scheduled reminders (6PM by default)

#### Admin Usage:
1. Navigate to **Questionnaires** in sidebar
2. Click **+ Create Template**
3. Enter template details and custom questions
4. Set reminder time (default: 18:00)
5. Choose trigger days (Weekdays, Daily, Weekend)
6. Save template

#### Employee Usage:
1. Click **Daily Questionnaire** in sidebar
2. Fill in standard fields (stops, hours, notes)
3. Answer custom questions
4. Submit (once per day)

---

### 2. **Roster Management System**
Full-featured roster scheduling with location-based assignments.

#### Features:
- ✅ Location management with GPS coordinates
- ✅ Shift scheduling with date/time ranges
- ✅ Break duration tracking
- ✅ Role/position assignment
- ✅ Shift status tracking (Scheduled, Confirmed, Completed, Cancelled)
- ✅ Employee roster view (next 2 weeks)
- ✅ Week-by-week navigation

#### Admin Usage:
1. **Manage Locations:**
   - Navigate to **Roster → Locations**
   - Add locations with addresses and GPS coordinates
   - Locations appear on Google Maps

2. **Schedule Shifts:**
   - Navigate to **Roster → Shifts**
   - Click **+ Add Shift**
   - Select employee, location, date, and times
   - Set break duration and role
   - Save shift

3. **View & Edit:**
   - Use week navigation to view different periods
   - Edit or delete shifts as needed
   - Update shift status

#### Employee Usage:
1. Click **My Roster** in sidebar
2. View upcoming shifts (next 2 weeks)
3. See location details, times, and notes

---

### 3. **Progressive Web App (PWA) Support**
Install CapantraSALES on mobile devices as a native-like app.

#### Features:
- ✅ Install to home screen (iOS/Android)
- ✅ Offline capability
- ✅ Native app experience
- ✅ Push notification support (for questionnaire reminders)

#### Installation:
**iOS (Safari):**
1. Open CapantraSALES in Safari
2. Tap Share button
3. Scroll down and tap "Add to Home Screen"
4. Tap "Add"

**Android (Chrome):**
1. Open CapantraSALES in Chrome
2. Tap menu (three dots)
3. Tap "Install app" or "Add to Home Screen"
4. Confirm installation

---

### 4. **Push Notifications**
Daily reminders for employees to complete questionnaires.

#### Features:
- ✅ Browser push notifications
- ✅ Configurable reminder time per questionnaire
- ✅ Works when browser is closed (requires PWA)
- ✅ Automatic scheduling

#### Setup (Requires VAPID Keys):
1. Generate VAPID keys:
   ```bash
   npx web-push generate-vapid-keys
   ```

2. Add to `.env`:
   ```env
   VAPID_PUBLIC_KEY=your_public_key
   VAPID_PRIVATE_KEY=your_private_key
   VAPID_SUBJECT=mailto:admin@yourdomain.com
   ```

3. Update `footer.ejs` with your public key (replace placeholder)

4. Employees will be prompted to allow notifications on first login

---

## 📊 Database Changes

### New Tables:
1. **questionnaire_templates** - Admin-created questionnaire forms
2. **questionnaire_responses** - Employee submissions
3. **push_subscriptions** - Web push notification endpoints
4. **roster_locations** - Work locations with GPS coordinates
5. **roster_shifts** - Scheduled shifts for employees
6. **roster_templates** - Reusable roster patterns (future use)

### Migration:
Run the migration script to create new tables:
```bash
node scripts/migrate-db.js
```

---

## 🚀 Quick Setup Guide

### 1. Install Dependencies
```bash
npm install
```

### 2. Run Database Migration
```bash
node scripts/migrate-db.js
```

### 3. Configure Environment Variables (Optional)
```env
# Push Notifications (Optional - for reminders)
VAPID_PUBLIC_KEY=your_public_key
VAPID_PRIVATE_KEY=your_private_key
VAPID_SUBJECT=mailto:admin@yourdomain.com
```

### 4. Start Server
```bash
npm start
```

### 5. Create Your First Questionnaire
1. Login as admin
2. Navigate to **Questionnaires**
3. Create a template
4. Set reminder time to 6:00 PM (18:00)

### 6. Add Roster Locations
1. Navigate to **Roster → Locations**
2. Add your work locations
3. Include GPS coordinates for map integration

### 7. Schedule Shifts
1. Navigate to **Roster → Shifts**
2. Assign employees to shifts
3. Employees can view in "My Roster"

---

## 🔧 Navigation Changes

### Admin Sidebar (New Items):
- **📝 Questionnaires** - Manage templates and view responses
- **📅 Roster** - Manage locations and shifts

### Employee/User Sidebar (New Items):
- **📝 Daily Questionnaire** - Complete end-of-shift form
- **📅 My Roster** - View upcoming shifts

---

## 📱 Mobile Usage Tips

### Best Practices:
1. **Install as PWA** - Better experience, works offline
2. **Enable Notifications** - Get reminders for questionnaires
3. **Check Roster Daily** - Stay updated on shift changes
4. **Submit Questionnaire Daily** - Complete before end of shift

---

## 🐛 Troubleshooting

### Questionnaires Not Showing?
- Ensure template is set to "Active"
- Check trigger days match current day
- Verify employee has user role

### Push Notifications Not Working?
- Check VAPID keys are configured
- Verify browser supports notifications (Chrome, Firefox, Edge)
- Ensure notifications are allowed in browser settings
- iOS Safari requires PWA installation for background notifications

### Roster Not Displaying?
- Verify shifts are scheduled for upcoming dates
- Check employee is assigned to shifts
- Ensure user_id matches logged-in user

### Admin Can't Access My Account?
- Issue fixed in v1.2.0 - routes reordered
- Use `/admin/my-account` URL if link doesn't work
- Clear browser cache if issues persist

---

## 📈 Integration with Existing Features

### Reports Enhancement:
- Questionnaire responses will appear in weekly reports
- Total stops and hours from questionnaires supplement sales data
- Filter reports by questionnaire completion status

### KPI Tracking:
- Questionnaire data can inform KPI metrics
- Track completion rates as additional KPI
- Hours worked validation against roster

---

## 🔐 Security Notes

### Data Privacy:
- Questionnaire responses are org-scoped
- Only admins can view all responses
- Employees see only their own submissions

### Push Notifications:
- Endpoints are encrypted
- Subscriptions are user-specific
- Can be disabled per-user

---

## 🚧 Future Enhancements

### Planned Features:
- [ ] Roster templates for recurring schedules
- [ ] Bulk shift creation (import CSV)
- [ ] GPS location verification on shift start
- [ ] Mobile app (native iOS/Android)
- [ ] Advanced questionnaire analytics
- [ ] Export questionnaire responses to Excel
- [ ] Automated roster generation based on availability
- [ ] Shift swap requests between employees

---

## 📞 Support

For issues or questions:
- **Email:** support@capantra.com
- **Documentation:** See README files in project root
- **Issues:** Create detailed bug reports with screenshots

---

## 🎯 Summary

CapantraSALES v1.2.0 transforms your sales management system into a comprehensive workforce management platform with:
- Daily questionnaire tracking
- Location-based roster scheduling
- Mobile-first PWA experience
- Push notification reminders

All while maintaining the powerful P&L, KPI, and leaderboard features you rely on.

**Ready to deploy!**
