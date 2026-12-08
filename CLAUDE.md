# বন্ধু ইলেকট্রনিক্স এন্ড ফার্নিচার — shop software

Sales, stock, instalment and somitee accounts for one shop in Shafipur, Gazipur.
It started as a copy of NetBazar (`~/office-project/amader-bazar`), without that project's
git history, and uses the same stack. The full plan and its status are in [PLAN.md](PLAN.md).

## Stack

- **Server:** Node (ES modules) + Express 4, in one file, [server.js](server.js).
- **Database:** libSQL via `@libsql/client`. With no `DATABASE_URL`, the app uses `shop.db` in
  this folder. With `DATABASE_URL`, it uses Turso.
- **Front end:** one page, [public/index.html](public/index.html), with Alpine.js logic in
  [public/js/app.js](public/js/app.js). There is no framework and no bundler.
- **Styling:** Tailwind v4, built from [src/input.css](src/input.css) to `public/css/app.css`.
  The built CSS is committed.
- **Shop details** (name, address, phones, memo terms) live in
  [public/js/shop-config.js](public/js/shop-config.js).
- **Hosting:** Vercel for the demo ([api/index.js](api/index.js), [vercel.json](vercel.json)). The
  final home is cPanel; see [DEPLOY-CPANEL.md](DEPLOY-CPANEL.md).

Do not add new stack (frameworks, ORMs, build tools). The client asked for this to stay as
simple as NetBazar.

## Commands

```bash
npm install
npm run dev        # builds CSS + vendor files, then starts on http://localhost:3001 (PORT in .env)
npm start          # starts without rebuilding
npm run watch:css  # rebuild CSS on change while editing classes
npm run package    # cPanel upload zip (bondhu-deploy.zip)
```

`npm run dev` and `npm start` read `.env`, which is gitignored. It holds `JWT_SECRET` and the
first admin's `ADMIN_EMAIL` / `ADMIN_PASSWORD`. That admin is created only while the admin table
is empty. To start over with a clean database, stop the server and delete `shop.db`.

There are no automated tests. Verify by running the app and using it, or through the API with
curl and a cookie jar (`POST /api/login`, then the other routes).

## Conventions

- **The UI is in Bangla:** every label, button, toast and server error message. Product names
  are whatever the shop types, Bangla or English. Code, comments and identifiers stay in English.
- **Bangla digits on screen, ASCII digits in data.** Use `fmt()` for money, `fmtNum()`,
  `fmtDate()`, `fmtDateDMY()`, `fmtTime()` and `fmtQty()` for the rest, and `bn()` for a bare
  count or id in templates. Never convert stored values, inputs, phone numbers, serials,
  barcodes or emails.
- **Counting suffix:** write `bn(n) + 'টি পণ্য'`, with no space before টি.
- **Schema changes:** new tables go in `setup()`. New columns go through
  `addColumnIfMissing()` in `migrate()`. Bump `SCHEMA_VERSION` with every change, or existing
  databases skip the migration.
- **Settings** are stored in `app_meta` as `setting:<name>` rows. See `SETTING_DEFAULTS` and
  `readSettings()` in server.js. `scanner_enabled` is off by default, which hides the barcode
  boxes. Serial and warranty tracking are per product and work either way.
- **Admin-only** routes use `requireAdmin`. Pages use `adminOnly: true` in `PAGES` (app.js).
- **Commit messages:** short, with no Claude `Co-Authored-By` line. Commit or push only when
  asked.

## Status (2026-12-08)

- **Done:** steps 0–4 of PLAN.md.
  - Branding and the Bangla UI.
  - Categories: the settings page, product form, products filter, till chips and reports.
  - Customer address on the sale and the memo.
  - The optional scanner setting.
  - Step 3, কিস্তি: an instalment sale is an ordinary invoice with `sale_type = 'installment'`
    plus an `installment_plans` row. The down payment is the invoice's `paid_amount`, and later
    payments go in `installment_payments`. The schedule is computed (`planSchedule()` in
    app.js), not stored. `moneyOf()` gives these invoices no ordinary due, and they refuse
    returns and memo edits. `total_price − cash_price` counts as sales and profit on the sale
    date, through `invoiceAdjust()` in app.js.
  - Step 4, সমিতি: `members` and `member_transactions` (deposit / withdrawal / adjustment).
    These are capital and never reach sales or the P&L. Positive adjustments, such as an
    opening balance, fill the oldest unpaid months (`memberCoverage()`). The summary shows
    profit only; there is no distribution.
  - Non-memo printouts (instalment and চাঁদা receipts, statements, ledgers) go through one
    slip modal, `#slip-modal` / `openSlip()`.
- **Next:** step 5, the demo deploy (new Turso database and Vercel project, sample data).
  The profit-sharing rule is **not decided**; build no distribution until it is.
- **Still needed from the client:**
  - The shop's phone numbers.
  - A logo file. `public/img/logo.svg` is a placeholder.
  - Any terms to print on the memo.
  - The somitee member list and start date.
- **Known gap:** number inputs (`type="number"`) accept only ASCII digits, so Bangla-digit
  typing is not supported yet.
- `README.md`, `DEPLOY.md` and `DEPLOY-CPANEL.md` were rewritten for this shop on 2026-12-08.
