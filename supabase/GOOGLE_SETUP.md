# Connecting Google and email (no Apps Script)

The admin talks to Google Calendar, Meet, Drive and Docs directly, and sends email through Resend.
Do these steps once. Nothing secret goes in this (public) repository: keys are pasted into the Supabase dashboard only.

Redirect URI used below: `https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/google-auth`

## 1. Google Cloud project (signed in as nidhi@samhithe.in)
1. Open https://console.cloud.google.com/projectcreate → Project name `Samhithe Admin` → **Create**. Make sure it is selected at the top.
2. **APIs & Services → Library**: search and **Enable** each of: **Google Calendar API**, **Google Drive API**, **Google Docs API**.
3. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding / Audience):
   - App name `Samhithe Admin`, support email nidhi@samhithe.in, developer contact nidhi@samhithe.in.
   - **Audience:** if samhithe.in is a Google Workspace domain choose **Internal** (no review, tokens never expire).
     Otherwise choose **External**, keep it in **Testing**, and under **Test users** add `nidhi@samhithe.in`.
     Note: in Testing mode Google expires the connection after **7 days**; to avoid reconnecting weekly, click
     **Publish app** (the "unverified app" warning is fine for your own account).
   - **Data access / Scopes:** add `.../auth/calendar.events`, `.../auth/calendar.freebusy`, `.../auth/drive`, `openid`, `email`.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID** → Application type **Web application**,
   name `Samhithe Admin`, **Authorised redirect URIs** → add the redirect URI above → **Create**.
   Copy the **Client ID** and **Client secret** (keep the window open for step 3).

## 2. Resend (email from @samhithe.in)
1. Sign up at https://resend.com (free: 3,000 emails/month, 100/day).
2. **Domains → Add domain** → `samhithe.in` (region: closest, e.g. Mumbai/ap-south-1 if offered).
3. Resend shows 3–4 DNS records (an MX + TXT for `send.samhithe.in`, a DKIM TXT `resend._domainkey`, optional DMARC).
   Add them exactly as shown at your domain registrar's DNS page, then click **Verify** in Resend (can take minutes to hours).
   Your existing Google Workspace mail records are not touched.
4. **API Keys → Create API key** → name `Samhithe Admin`, permission **Sending access**, domain `samhithe.in` → copy the key.

## 3. Supabase secrets
https://supabase.com/dashboard/project/phmbipzohczgvhsyfdth/functions/secrets → **Add new secret** for each:

| Name | Value |
|---|---|
| `GOOGLE_CLIENT_ID` | Client ID from step 1.4 |
| `GOOGLE_CLIENT_SECRET` | Client secret from step 1.4 |
| `RESEND_API_KEY` | API key from step 2.4 |
| `MAIL_FROM` | `Samhithe <hello@samhithe.in>` (any address on the verified domain) |

## 4. Connect Google
Sign in to the admin as an admin → Settings → **Connect Google** (opens
`…/functions/v1/google-auth?start=1&t=<your session>`), choose nidhi@samhithe.in, allow access.
You come back to the admin with “Google connected”. The `googleStatus` action shows the connected account and whether email is ready.

## 5. Keeping Google data fresh (optional)
The admin reads calendar events (2 min), transcripts (15 min), the marketing library (10 min) and thumbnails (30 min)
on demand and caches them. The admin action `refresh` re-reads all of them and files the Drive Inbox; it can be
scheduled every 15 minutes later if wanted.

## Folder ids carried over from Apps Script
The Drive folders are found by name (`Samhithe CRM`, `Clients`, `Schools`, `Inbox – drop files here`,
`Samhithe Marketing Content Master`) and remembered in the app_settings row `drive:folders`. To skip the lookup, copy the
old Script Properties `CRM_F_root`, `CRM_F_clients`, `CRM_F_schools`, `CRM_F_inbox`, `MKT_FOLDER_ID` into that row as
`{ "root": …, "clients": …, "schools": …, "inbox": …, "mkt": … }`.
