# Samhithe Admin on Supabase

Project: `samhithe-admin` (ref `phmbipzohczgvhsyfdth`, region ap-south-1 / Mumbai), organisation "Samhithe".

Plan (move everything in one switch-over, Google Sheets stays live until the new system matches):
1. Database tables (`migrations/`) — done. Row level security is on for every table with no public policies:
   the browser can read nothing directly; every request goes through the `api` Edge Function, which checks the
   staff session and role permissions (same rules as the Apps Script backend).
2. `api` Edge Function: the same actions the admin page already calls (login, data, schools, mkt, studio…), so the
   page only changes its server address.
3. Google jobs stay in a slim Apps Script (Calendar/Meet invites, emails, Drive files, transcripts), called by `api`
   with a shared secret.
4. Data copy: an Apps Script `exportToSupabase()` run copies every sheet tab into the tables (data never leaves
   Google/Supabase). Run once to test, compare counts, then again just before switch-over.
5. Booking page and intake save to Supabase.
6. Nightly backup: a scheduled export of every table to a private Drive folder (free plan has no backups).
