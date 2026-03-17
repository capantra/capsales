Sales Incentive Reward Draw System

Technical Specification + UI Layout + Legal Terms (WA & NSW)

1. System Overview

This module will be implemented inside the User Management System.

Purpose:

Create an internal employee sales incentive program where:

sales generate raffle entries

draws occur every 14 days

prizes are awarded randomly

full auditability exists

no manipulation is possible

The program must comply with:

Western Australia gaming law

NSW trade promotion rules

Australian employment law

This is classified as:

Internal Employee Incentive Program

NOT a public raffle.

2. Program Timeline Logic

Draw cycles run every 14 days.

Example:

Phase	Example
Entry Start	9 March
Entry End	22 March
Draw Date	25 March

System configuration:

entry_period = 14 days
draw_delay = 3 days

The delay allows for sales verification and auditing.

3. Entry Calculation

Sales generate entries.

Rule:

1 sale = 1 raffle entry

Example:

Jane Doe
Sales today: 5
Entries: 5
4. Golden Ticket Multiplier

Golden ticket adds additional entries.

Example:

Sales = 5
Golden ticket bonus = +5
Total entries = 10

Database stores:

base_entries
bonus_entries
total_entries
5. Eligibility Rule

To win:

Employee must:

employment_status = active

at time of draw.

If employee leaves:

entries = void

Entries remain stored for audit history.

6. Sales Multiplier Incentive (Payroll)

Separate from raffle.

Weekly multiplier:

Units	Multiplier
350–400	1x
400–450	1.25x
450–500	1.5x
500–550	1.75x
550+	2x

This is calculated per week.

Stored in payroll system.

7. Database Schema (PostgreSQL)
employees
employees
---------
id (uuid)
first_name
last_name
employment_status
team
created_at
sales_entries
sales_entries
-------------
id (uuid)
employee_id
date
sales_units
created_by
created_at
raffles
raffles
-------
id
name
start_date
end_date
draw_date
status
created_by
created_at
raffle_prizes
raffle_prizes
-------------
id
raffle_id
position
description
value

Example:

1st prize
$300 voucher
raffle_entries
raffle_entries
--------------
id
raffle_id
employee_id
sales_entry_id
base_entries
bonus_entries
total_entries
created_at
raffle_draw_results
raffle_draw_results
-------------------
id
raffle_id
employee_id
position
winning_ticket
drawn_at
incentive_acceptance
incentive_acceptance
--------------------
id
employee_id
accepted_terms
accepted_at
ip_address
audit_logs
audit_logs
----------
id
event_type
user_id
metadata
created_at

Examples:

sales_entered
multiplier_applied
raffle_draw_triggered
8. API Specification

Base path:

/api/v1
Create Raffle
POST /raffles

Example body:

{
"name":"March Sales Draw",
"start_date":"2026-03-09",
"end_date":"2026-03-22",
"draw_date":"2026-03-25"
}
Add Sales
POST /sales
{
employee_id,
date,
sales_units
}
Generate Raffle Entries
POST /raffles/{raffleId}/generate-entries

System calculates:

entries = sales_units + bonus
Get Leaderboard
GET /raffles/{raffleId}/leaderboard

Response:

[
{
employee:"Jane Doe",
entries:52
}
]
Run Draw
POST /raffles/{raffleId}/draw

Response:

{
position:1,
employee:"Jane Doe",
ticket:284
}
9. Secure Randomisation (Anti-Tampering)

The draw must be cryptographically secure.

Rules:

draw executed server side

ticket pool generated from ledger

secure RNG used

seed logged

results immutable

Algorithm:

total_entries = sum(entries)

winning_ticket = crypto_random(1,total_entries)

map_ticket_to_employee()

Logged values:

seed
timestamp
draw_user
winning_ticket
total_entries

This ensures the draw cannot be manipulated.

10. Dashboard UI Layout
Header
Sales Incentive Program
Current Draw: March Sales Draw
Panel 1 — Overview

Displays:

Total Entries
Participants
Days Remaining
Draw Date

Example:

Entries: 482
Participants: 17
Days remaining: 5
Panel 2 — Leaderboard
Rank | Name | Entries
1 | Jane Doe | 52
2 | John Smith | 41
3 | Sarah Lee | 33
Panel 3 — Prize Display
1st Prize
$300 Gift Card

2nd Prize
$200 Gift Card
11. Live Draw Screen

When admin clicks Start Draw

Screen displays:

Ticket Range
1 — 482

Animation begins.

Then reveals:

Winning Ticket
284

Winner:

Jane Doe

Second prize:

Repeat process after removing winner entries.

12. Teams Notifications

Weekly message sent via webhook.

Example:

Sales Incentive Leaderboard

1️⃣ Jane Doe — 52 entries
2️⃣ John Smith — 41 entries
3️⃣ Sarah Lee — 33 entries

Next Draw
Wednesday 25 March

Send:

Monday 9am

Optional reminder:

Last day to earn entries
13. Prize History Page

Displays transparency.

Example:

Draw	Winner	Prize	Entries
March	Jane Doe	$300	52
March	John Smith	$200	41
14. Legal Terms & Conditions (Draft)
Eligibility

Participation is limited to active employees of the company.

Employees must remain employed at the time of the draw to be eligible.

Entry Method

Entries are allocated based on verified sales activity recorded in the company system.

1 sale unit = 1 entry unless otherwise specified.

Program Period

Each incentive period runs for fourteen (14) days.

Draws occur on the designated draw date.

Prize Draw

Prize winners are determined using a system-generated random selection process.

Prizes

Prizes may include gift cards, vouchers, or merchandise.

Prizes are not transferable and cannot be exchanged for cash.

Employee Exit

Employees who cease employment before the draw date automatically forfeit entries.

Disputes

All decisions regarding the program are final.

Compliance Statement

This program is an internal employee incentive program and is not open to the public.

15. Recommended Future Enhancements

Version 2 could add:

• probability of winning indicator
• animated spinning wheel draw (PLEASE ADD THIS NOW)
• mobile leaderboard (ENTIRE SYSTEM MUST BE MOBILE FRIENDLY)
• automatic sales imports
• AI fraud detection