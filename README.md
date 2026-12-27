# Samhithe – Child and Family Wellness

Website for [samhithe.in](https://samhithe.in), hosted on GitHub Pages.

## Structure
- `index.html` – the full single-page site (Home, About Nidhi, Services, Contact)
- `apps-script/Code.gs` – Google Apps Script backend for the contact form
- `booking/index.html` – the Book a Session page; the Book a Session flow
- `bookings/index.html` – redirects `/bookings` to `/booking/`
- `.nojekyll` – serve files as-is

## Enable GitHub Pages
Settings → Pages → Source: **Deploy from a branch** → Branch: `main` / `/ (root)` → Save.
The site goes live at `https://bharathprakash8.github.io/samhithe/`.

## Connect the contact form
1. Deploy `apps-script/Code.gs` as a web app (steps in the file header).
2. Paste the `/exec` URL into `SITE.FORM_ENDPOINT` in `index.html` and commit.

Until then, the form opens a pre-filled email to nidhi@samhithe.in.

## Booking page
`booking/index.html` is the full booking flow: date-wise slots, parent and child details, UPI payment
(QR code `booking/upi-qr.png`, PhonePe and Google Pay buttons) and a required payment screenshot.
The calendar is booked only when the form is submitted with the screenshot.

It runs on the Apps Script in `apps-script/booking/`. Follow `apps-script/booking/SETUP.md`, then paste the
web-app URL into `BOOKING_API` in `booking/index.html`. Until then the page the Book a Session flow.
Preview the flow with sample data at `/booking/?demo=1`.

## Point samhithe.in here (when ready)
1. Settings → Pages → Custom domain: `samhithe.in` (this adds a `CNAME` file).
2. At your domain registrar, add A records for `@` → `185.199.108.153`, `185.199.109.153`,
   `185.199.110.153`, `185.199.111.153`, and a CNAME for `www` → `bharathprakash8.github.io`.
3. Once DNS resolves, tick **Enforce HTTPS**.

## Admin portal (www.samhithe.in/admin)
`admin/index.html` + the Apps Script in `apps-script/admin/` (see its `SETUP.md`). Besides bookings, availability and
transcripts it is a small CRM for Nidhi: client profiles with every document in Drive, a pipeline with follow-ups,
school accounts, reminders, smart search, an Inbox folder that files documents automatically, and a
"Prep next session with Claude" pack. Documents are never stored twice in Drive.


## Blog
Posts reach the blog in two ways:
- **AgentGrow** adds teacher posts through `blog/posts.json`, `_post.html` and `_index.html`.
- **Our own posts** are written and approved in the admin (Marketing > Blog) and kept in the `blog_posts` table, never in this public repo.

`.github/workflows/blog.yml` runs `blog/_tools/build.py` about twice an hour. It asks the `blog` function for posts that
are approved and due, builds their pages, and refreshes the redirects, list and `sitemap.xml`. Change our posts in the
admin, not in the published folders, because the build writes over those.

`blog/views.js` counts views without cookies, as daily totals per post (`blog_views`).

## Analytics
The **Analytics** app in the admin adds up sales, marketing, website, blog and practice (`supabase/functions/api/analytics.ts`).
Website numbers come from the first part of `assets/analytics.js` and the `site` function: daily totals only, no cookies
(`site_counts`). Google Analytics is separate and counts only visitors who accept its cookies.
