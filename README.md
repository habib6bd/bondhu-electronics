# বন্ধু ইলেকট্রনিক্স এন্ড ফার্নিচার — Shop Manager

Shop software for **Bondhu Electronics & Furniture** (বোর্ডমিল, কাঁঠালতলা, সফিপুর,
কালিয়াকৈর, গাজীপুর). It keeps the shop's sales, stock, instalment (কিস্তি) sales and
somitee (সমিতি) accounts in one place, and prints a cash memo for every sale.

The whole interface is in Bangla. The app runs on one computer in the shop, or on a host,
and needs no internet once installed: every stylesheet, script and font is served by the
app itself.

---

## What it does

| Area | What is there |
|---|---|
| **বিক্রি** (sales) | A till with a cart, discount, cash / bKash / Nagad / card, credit (বাকি), customer address, and an A4 cash memo to print or save as PDF |
| **কিস্তি** (instalments) | Instalment sales with a down payment, monthly amount and schedule; payment receipts, statements, and overdue alerts |
| **আদায়** (collections) | The day's cash: sales, due collected, instalments collected, refunds |
| **ক্রয়** (purchases) | Dealer purchases that add stock and update prices |
| **পণ্য ও স্টক** (stock) | Products with categories, barcodes, warranty, and low-stock alerts |
| **সিরিয়াল / IMEI** | Per-unit serial tracking for TVs, fridges, phones and so on |
| **ফেরত ও ওয়ারেন্টি** | Returns with refunds, warranty claims, faulty stock sent to suppliers |
| **সমিতি** (somitee) | Members, monthly চাঁদা, dues, withdrawals, and each member's ledger. This is capital and is kept out of sales and profit |
| **খরচ ও রিপোর্ট** | Expenses, sales, profit & loss, and stock reports |
| **ইউজার** | An admin account plus staff accounts with fewer permissions |

How কিস্তি and সমিতি work, in Bangla: [KISTI-SOMITEE.md](KISTI-SOMITEE.md).

---

## Quick start

Requires **Node.js 22 or newer** (the npm scripts use `--env-file-if-exists`).

```bash
npm install
cp .env.example .env    # then fill in JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
                        # and remove the DATABASE_URL line to use a local file
npm run dev             # builds CSS + vendor files, then starts the server
```

Open the address it prints (the port comes from `PORT` in `.env`, default 3000) and
log in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. That admin is created only while the
database has no admin yet; after that, change the password from the account menu.

With no `DATABASE_URL`, the data is kept in `shop.db` in this folder. To start over with
a clean database, stop the server and delete `shop.db`.

### Demo data

To see every memo and page filled in, load the sample shop into an **empty** database
while the server is running:

```bash
npm run seed:demo
```

It adds products (some with serials, one sold by the meter, one out of stock), cash and
credit sales, a return, a warranty claim, three instalment plans (overdue, on time and
paid off), expenses and five somitee members. It refuses to run on a shop that already
has products or sales. Set `BASE_URL` to seed a deployed site instead of localhost.

---

## npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | Build, then start. Use after pulling changes. |
| `npm start` | Start without rebuilding (uses the committed CSS). |
| `npm run build` | `vendor` + `build:css`. |
| `npm run build:css` | Compile `src/input.css` to `public/css/app.css`. |
| `npm run watch:css` | The same, rebuilding on every save. |
| `npm run vendor` | Copy Alpine and the Bangla font from `node_modules` into `public/`. |
| `npm run seed:demo` | Fill an empty shop with demo data. |
| `npm run package` | Build `bondhu-deploy.zip` for cPanel. |
| `npm run export-turso` | Copy a Turso database to a local `shop-from-turso.db`. |

When you add a Tailwind class to `index.html` or `app.js`, run `build:css` again.
`public/css/app.css` is generated and committed; never edit it by hand.

---

## How it is built

| Layer | Choice |
|---|---|
| Server | Node + Express 4, all in [server.js](server.js) |
| Database | SQLite through `@libsql/client`: local `shop.db`, or hosted Turso |
| Front end | One page, [public/index.html](public/index.html), with Alpine.js in [public/js/app.js](public/js/app.js) |
| Styling | Tailwind CSS 4, compiled ahead of time from [src/input.css](src/input.css) |
| Font | Noto Sans Bengali, served from `public/fonts/` |

There is no framework and no bundler. Pages are switched by the URL hash (`#/sales/new`,
`#/installments`, `#/somitee`…).

```
server.js               Express app, database setup, auth, every API route
api/index.js            the Vercel serverless entry (re-exports server.js)
vercel.json             routes every request to that entry
.env.example            the environment variables the app reads

public/index.html       the whole UI: login, every page, dialogs, memo, slips
public/js/app.js        state, API calls, money calculations, printing
public/js/shop-config.js  shop name, tagline, address, phones, memo terms
public/css/app.css      GENERATED from src/input.css
src/input.css           Tailwind source, components, memo and print styles

scripts/seed-demo.js    demo data
scripts/package.sh      cPanel zip
scripts/export-turso.js Turso → local SQLite copy
scripts/vendor.js       copies Alpine and fonts into public/
```

### Shop details

The shop's name, tagline, address, phone numbers and memo terms are all in
[public/js/shop-config.js](public/js/shop-config.js). Editing it needs no rebuild; reload
the page. The logo is `public/img/logo.svg`.

### Database changes

Tables are created in `setup()` in server.js, and new columns are added in `migrate()`.
Existing databases, including a hosted one, are upgraded automatically on start. **Bump
`SCHEMA_VERSION` with every schema change**, or databases already on the old version skip
the migration.

---

## Deploying

- **Client demo:** Vercel + Turso — [DEPLOY.md](DEPLOY.md).
- **The shop's real site:** cPanel shared hosting with a local SQLite file —
  [DEPLOY-CPANEL.md](DEPLOY-CPANEL.md) (in Bangla).

The overall plan and its status are in [PLAN.md](PLAN.md).

---

## Backups

`shop.db` holds the shop's entire record and is never committed to git. Back it up
regularly and keep copies off the shop's computer. While the server is running, use a
safe online copy rather than `cp`:

```bash
node -e "require('@libsql/client').createClient({url:'file:shop.db'}).execute(\"VACUUM INTO 'shop-backup.db'\")"
```

On cPanel, follow the backup steps in [DEPLOY-CPANEL.md](DEPLOY-CPANEL.md).

---

## Troubleshooting

**`EADDRINUSE` on start** — another copy of the server is already using that port. Stop it,
or set a different `PORT` in `.env`.

**The page looks unstyled** — `public/css/app.css` is missing. Run `npm run build`.

**A class I added has no effect** — run `npm run build:css`.

**The memo prints on two pages or without the green bands** — tick "Background graphics"
in the print dialog, and check the print rules at the bottom of `src/input.css`.

**Logged out after every restart** — `JWT_SECRET` is not set.

**Forgot the admin password** — `ADMIN_PASSWORD` is only used while no admin exists. To
reset, replace the hash in the `admin` table with a new bcrypt hash, or start from a fresh
database.
