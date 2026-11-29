# Easily Distracted Invoices

A small, private invoicing dashboard for **Easily Distracted Games**. It tracks sponsor campaigns from *new* → *waiting for payment* → *paid*, makes PDF invoices in the house style, tracks revenue and URSSAF contributions, and keeps everything in **your own Google Drive**. You sign in with Google.

## How it stays private

You sign in with Google. Your data is one file, `Easily Distracted Invoices – data.json`, in **your own Google Drive**. The app asks only for Google's `drive.file` permission, so it can see the files it created and nothing else in your Drive. The same sign-in can read your AdSense payments (read-only).

The app runs entirely in your browser. There's no server: the page talks straight to Google. Anyone else who opens the app's address just sees the sign-in screen, with nothing behind it.

Google sign-ins in the browser last about an hour. When yours runs out, the sidebar shows **Not syncing · Sign in**. Your edits are kept on the device and saved as soon as you sign in again.

**Older setup: a private GitHub repo.** Still supported under "Use a GitHub repo instead" on the sign-in screen. If you're on it, **Settings → Data & sync → Move to Google Drive** copies everything across and leaves the repo untouched as a backup.

## Setup

Google Cloud project `easily-distracted-invoices` (account that owns the AdSense):

1. **APIs:** Google Drive API and AdSense Management API enabled.
2. **Google Auth Platform:** External, in **Testing**, with you as a test user. Scopes: `drive.file`, `adsense.readonly`, `openid`, `email`.
3. **Client:** Web application, authorised JavaScript origins `https://marcojhb.github.io` and `http://localhost:8000`. Its client ID is in `js/google.js`. It isn't a secret: it only works from those origins, and only for test users.

Because the app stays in Testing, Google shows an "unverified app" screen at sign-in. Click **Continue**.

To run it on your computer: `python3 -m http.server 8000` in this folder, then open http://localhost:8000.

## What it does

**Invoice tracker**
- Spreadsheet-style table: Invoice #, Status, Client, Campaign, Reference, Date, Due, Reminder, Total. Click a header to sort.
- Change the status right in the table. *Overdue* is worked out automatically from the due date.
- Summary cards: outstanding, overdue, paid this year (in EUR), and reminders due. Click a card to filter.
- Search, filters by status and year, "show totals in" invoice currency / EUR / USD, and CSV export.
- Row actions: download PDF, draft a reminder email, duplicate, delete (with undo).
- On a phone, the table turns into cards.

**Invoice editor**
- Live A4 preview next to the form. On phone or tablet, switch between Edit and Preview.
- Numbers run in sequence (A00021, A00022, …). Duplicate numbers are blocked.
- Payment terms chips (15/30/45/60) keep the due date in sync. Reminder date presets: on the due date, +7 days, or none.
- Line items with descriptions, reordering, and **saved items** (e.g. "Integrated Video (60-90s)" at your usual rate).
- **EUR ⇄ USD:** pick the invoice currency. When you switch, choose whether to *convert the amounts* at the rate or *keep the numbers*. The rate is the ECB reference rate for the invoice date (free Frankfurter API). You can type your own, and the rate used is saved with the invoice.
- **Mark as paid** asks for the date and the euros that actually reached your bank (one tap fills in the ECB rate for that day). That figure is what feeds your EUR totals, which is what URSSAF needs.
- **Reminder email:** opens your mail app with a friendly, pre-written reminder, and pushes the next reminder back 7 days.
- **PDF:** "PDF" downloads a file named from your template. "Print" uses the browser's print dialog, which gives selectable vector text and uses the same file name.

**Clients:** saved name, address, VAT number, SIREN, billing email, usual currency and payment terms, plus private notes. Each invoice keeps a copy of the client's details as they were on the day you billed, so editing a client later never rewrites old invoices.

**Settings:** your details (EI, SIRET, intra-EU VAT number), bank, numbering, defaults, legal text, signature (upload a photo with automatic background removal, or draw one with mouse, finger or pen), the PDF file-name template, saved items, and backup/restore.

## French invoice rules built in

These are on by default and editable in **Settings → Invoice & legal**:

- **"EI"** after your name, and your **SIRET**.
- **Service date** (date of the service) alongside the invoice date.
- **VAT franchise:** "TVA non applicable, art. L. 223-3 du CIBS". This is the updated reference that replaces art. 293 B du CGI.
- **EU business clients** (e.g. a Belgian or German sponsor): the app automatically switches to the **reverse-charge** mention (*autoliquidation*, art. 283-2 CGI). It also asks for **your intra-EU VAT number**, which you need for these clients even under the franchise. Request one from your SIE if you don't have it, and file the **DES** for those invoices.
- **Late-payment penalties / €40 recovery fee:** off by default, as you asked. There's a field in Settings if you ever want to add them. French rules expect them on B2B invoices, so it’s worth checking with your accountant.
- **Nature of the transaction:** services. This has been required since 1 Sept 2026.
- **Client SIREN** field for French business clients, also required since 1 Sept 2026.
- **Unbroken numbering.** The app warns you before you delete an invoice you've already sent.

*I'm not a lawyer or an accountant. Have your accountant check the wording once.*

## Revenue

The **Revenue** page tracks money coming in and what to set aside for URSSAF.

- **Monthly table:** AdSense, Sponsors, Total, BNC tax (AdSense), BIC tax (Sponsors), Tax total, plus bank fees and take-home. Click any amount to see the payments behind it.
- **Chart:** month-by-month revenue, split into AdSense and sponsors. AdSense estimates are hatched.
- **When received / When earned:** URSSAF counts money on the day it reaches your bank. AdSense earned in a month usually lands around the 21st of the next month.
- **URSSAF declaration helper:** the next period to declare, its deadline, and the exact amounts (whole euros) for the BIC and BNC boxes, with copy buttons. Tick a period off as declared.
- **Limits:** the VAT exemption threshold (€37,500 / €41,250) and the micro ceiling (€83,600), with a projection for the year.
- **Sync AdSense:** reads the payments Google actually made (AdSense → Payments) through the AdSense Management API, read-only, and replaces YouTube's estimates. Each payment counts as received on the day Google paid it, for the month before (Google pays a month's earnings around the 21st of the next month). If Google paid in another currency, the ECB rate for that day is used. If you typed a different figure in yourself, you choose which one to keep. It uses your Google sign-in; the first time, Google may ask you to allow AdSense access.
- **Import YouTube revenue:** drop the CSV from YouTube Studio (Analytics → Revenue → Advanced mode → by month → export). Each month becomes an AdSense estimate. Months that already hold a real paid amount are left alone.
- **Year filter:** 2026, 2025… or Lifetime, starting from the month you registered (Settings → Tax & URSSAF).
- **What's missing:** lists months with no AdSense, months not covered by a bank statement, estimates still waiting for the real payment, and gaps in your invoice numbers.
- **Import bank statement:** drop a CSV export. Sponsor payments, AdSense payments and the transfer fees linked to them are detected. Personal credits are skipped. Payments can be matched to unpaid invoices, which are then marked paid. Re-importing never duplicates anything.
- **Rates:** in Settings → Tax & URSSAF. The 2026 defaults are BNC 25.6% + 0.2% CFP and BIC services 21.2% + 0.1% CFP, with an optional versement libératoire (2.2% / 1.7%).

Paid invoices count as sponsor income automatically, so only add sponsor payments by hand when there's no invoice in the app.

## Files

```
index.html                 app shell
css/styles.css             app styles (white + greens)
css/invoice.css            the printable A4 invoice
js/app.js                  routing, connect screen, sync status
js/store.js                data model, sync (Google Drive or GitHub), offline cache
js/google.js               Google sign-in (token kept for about an hour)
js/gdrive.js               Google Drive file storage
js/github.js               GitHub Contents API (older setup + moving data over)
js/rates.js                ECB exchange rates (Frankfurter)
js/invoice.js              invoice template, PDF + print, file names
js/invoice-actions.js      paid / reminders / duplicate / delete
js/revenue.js              revenue maths, URSSAF periods, bank CSV parsing
js/adsense.js              AdSense payments via Google sign-in + AdSense API
js/view-*.js               the screens
js/signature.js            signature upload clean-up + drawing pad
vendor/html2pdf.bundle.min.js   PDF generation (MIT)
assets/                    logo + fonts (Open Sans, Manrope, OFL)
```

No build step and no dependencies to install.

## Keyboard shortcuts
- **N**: new invoice
- **/**: search
- **Ctrl/⌘ + S**: save the invoice you're editing
