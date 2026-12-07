import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createClient } from '@libsql/client';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Override with PORT=… to run a second instance (a test copy, say) alongside
// the one the shop is using.
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

/* ---------------------------------------------------------------------------
   Database — libSQL.

   One driver covers both deployments, because @libsql/client speaks the same
   SQLite dialect over a local file and over the network:

     no DATABASE_URL  ->  file:shop.db next to this file, exactly as before
     DATABASE_URL set ->  a hosted Turso database (libsql://…)

   The path is resolved against this file, not the working directory —
   otherwise starting the server from elsewhere silently creates a second,
   empty database.
   --------------------------------------------------------------------------- */
const DATABASE_URL = process.env.DATABASE_URL || `file:${path.join(__dirname, 'shop.db')}`;
const isRemote = !DATABASE_URL.startsWith('file:');

/* createClient throws synchronously if it cannot open a local file, which on a
   hosted platform means the module fails at import and the platform reports an
   opaque crash. The most likely cause by far is deploying before DATABASE_URL
   is set: the app falls back to a local file, and a serverless filesystem is
   read-only. Say that plainly rather than leaving a libSQL stack trace as the
   only clue. */
let db;
try {
  db = createClient({
    url: DATABASE_URL,
    authToken: process.env.DATABASE_AUTH_TOKEN,
  });
} catch (err) {
  console.error('\n=== Could not open the database ===');
  if (isRemote) {
    console.error('DATABASE_URL is set, so check it and DATABASE_AUTH_TOKEN are correct.');
  } else {
    console.error(
      (process.env.DATABASE_URL
        ? 'DATABASE_URL points at a local file, and that file is not writable.\n'
        : 'DATABASE_URL is not set, so the app fell back to a local file — and this\n' +
          'filesystem is not writable.\n') +
        'If this is a hosted deployment, set DATABASE_URL and DATABASE_AUTH_TOKEN to\n' +
        'your Turso database and redeploy. See DEPLOY.md.'
    );
  }
  console.error(`Tried: ${DATABASE_URL}`);
  console.error(`Underlying error: ${err.message}\n`);
  process.exit(1);
}

console.log(isRemote ? 'Connected to the hosted database.' : 'Connected to the local SQLite file.');

/* Promise wrappers.

   These keep the shape the routes were written against — `run` returning
   { lastID, changes }, `get` a single row, `all` an array — so swapping the
   driver did not ripple through every call site.

   One sharp edge worth the conversion: libSQL returns lastInsertRowid as a
   BigInt, and JSON.stringify throws outright on BigInt. Returning it raw would
   have made every successful insert respond with a 500. */
const run = async (sql, args = []) => {
  const r = await db.execute({ sql, args });
  return {
    lastID: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid),
    changes: r.rowsAffected,
  };
};

const get = async (sql, args = []) => {
  const r = await db.execute({ sql, args });
  return r.rows[0];
};

const all = async (sql, args = []) => {
  const r = await db.execute({ sql, args });
  return r.rows;
};

/* The shop's wall-clock time as HH:MM, 24-hour — the format fmtTime() on the
   client already parses, and what every existing row uses.

   The timezone is named explicitly rather than read from the process, because
   the process timezone cannot be relied on: Vercel runs functions in UTC and
   treats TZ as a reserved variable that cannot be set. Date#getHours() there
   would stamp a 12:53am sale as 6:53pm the previous evening.

   Intl carries its own timezone database, so this is correct wherever the
   server happens to run — the shop PC, a Vercel function, anywhere. Override
   with SHOP_TIMEZONE if the shop ever moves. */
const SHOP_TIMEZONE = process.env.SHOP_TIMEZONE || 'Asia/Dhaka';

function nowLocalTime() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: SHOP_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const part = (type) => parts.find((p) => p.type === type).value;
  // en-GB renders midnight as 24 in some ICU versions; normalise it to 00.
  const hour = part('hour') === '24' ? '00' : part('hour');
  return `${hour}:${part('minute')}`;
}

// The shop's calendar date as YYYY-MM-DD, same reasoning. en-CA formats in that
// order natively, so there is nothing to reassemble.
function todayLocal() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

// Adds a column to an existing table when it is not there yet. SQLite has no
// ADD COLUMN IF NOT EXISTS, so the current shape is read first.
//
// Note the constraints this operates under: ADD COLUMN cannot add a NOT NULL
// column without a constant default, and cannot add UNIQUE at all (see the
// barcode index in migrate()). `table`/`column`/`definition` are interpolated,
// so every caller must stay hardcoded — never pass user input.
async function addColumnIfMissing(table, column, definition) {
  const columns = await all(`PRAGMA table_info(${table})`);
  if (columns.some((c) => c.name === column)) return false;
  try {
    await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  } catch (err) {
    // On serverless, two cold instances can both read the old shape and both
    // try the ALTER; the loser gets "duplicate column name". The column exists
    // either way, so that is success, not a reason to refuse every request.
    if (/duplicate column name/i.test(err.message)) return false;
    throw err;
  }
  console.log(`Migrated: added ${table}.${column}`);
  return true;
}

/* Schema changes for existing databases, applied in order.

   The ordering is not cosmetic: the barcode index references inventory.barcode,
   so it must be issued strictly *after* that ALTER has completed. The previous
   callback version issued its ALTER from inside a PRAGMA callback — i.e. after
   the enclosing serialize() window had already closed — so an index created
   alongside it would fail with "no such column: barcode". Being IF NOT EXISTS
   with a logged-and-swallowed error, that failure would be silent, and
   duplicate barcodes would quietly become possible weeks later. */
async function migrate() {
  // Product categories (ফ্রিজ, টেবিল, রাউটার…). NULL means uncategorised.
  await addColumnIfMissing('inventory', 'category_id', 'INTEGER');
  // The customer's address, printed on the memo — needed for instalment sales.
  await addColumnIfMissing('invoices', 'customer_address', 'TEXT');

  await addColumnIfMissing('sales', 'customer_contact', 'TEXT');
  await addColumnIfMissing('sales', 'sale_time', 'TEXT');

  // Nullable on purpose: NULL means "recorded before warranties existed, or the
  // item was not in inventory", while 0 means "known product, no warranty".
  // Both print nothing, but the distinction is worth keeping in the data.
  await addColumnIfMissing('sales', 'warranty_months', 'INTEGER');

  /* Profit snapshots, both taken from the product at the moment of sale.

     cost_price is what makes profit history stable: restocking a product at a
     new buying price must not retroactively change what earlier sales earned.
     list_price is the selling price the shop had set at the time, kept so a
     sale made below it can be shown as a discount — the agent is allowed to
     come down from the set price, and the gap is worth seeing.

     Both nullable: sales recorded before this existed, and sales of an item
     that is not in inventory, have neither. */
  await addColumnIfMissing('sales', 'cost_price', 'REAL');
  await addColumnIfMissing('sales', 'list_price', 'REAL');

  // Optional private note on a sale — "paid half, rest due next week". Shown in
  // the dashboard only; deliberately never rendered on the customer's invoice.
  await addColumnIfMissing('sales', 'comment', 'TEXT');

  /* The unit's own serial / IMEI, captured by a second scan at the till and
     printed on the money receipt so a warranty claim can be tied to the exact
     piece that was sold. TEXT for the same reason as barcode, and one per line:
     each scanned serial gets its own qty-1 line (see splitForSerial() on the
     client), so a serial never has to describe two pieces at once.

     Deliberately NOT unique. A returned piece that is resold, or an invoice
     deleted and re-entered, would both hit a unique index at the till with no
     way past it; the client warns about a serial it has seen before instead. */
  await addColumnIfMissing('sales', 'serial_no', 'TEXT');

  // TEXT, not INTEGER: an INTEGER column would eat the leading zeros off an
  // EAN-13, and Code 39 barcodes are alphanumeric.
  await addColumnIfMissing('inventory', 'barcode', 'TEXT');
  await addColumnIfMissing('inventory', 'warranty_months', 'INTEGER NOT NULL DEFAULT 0');

  // The stand-in for the UNIQUE constraint ADD COLUMN cannot express. The WHERE
  // clause is what makes barcode-less products possible: SQLite already treats
  // each NULL in a unique index as distinct, but a second product saved with an
  // empty-string barcode would otherwise collide. (validateItem also normalises
  // '' to NULL, so both ends are covered.)
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_barcode
             ON inventory(barcode) WHERE barcode IS NOT NULL AND barcode != ''`);

  // Keep this line. It is the only cheap proof at boot that the index above
  // actually exists — its absence is otherwise invisible until two products end
  // up sharing a barcode.
  const indexes = await all(`PRAGMA index_list(inventory)`);
  console.log('Inventory indexes:', indexes.map((i) => i.name).join(', ') || '(none)');

  /* Multi-item invoices. A sale row is now one *line* of an invoice; the
     invoice carries the customer, date, time and comment once. Existing
     databases get the link columns here, then every older single-item sale
     is wrapped in an invoice of its own by linkLegacySales(). */
  await addColumnIfMissing('sales', 'invoice_id', 'INTEGER');
  await addColumnIfMissing('sales', 'line_no', 'INTEGER');
  await run(`CREATE INDEX IF NOT EXISTS idx_sales_invoice ON sales(invoice_id)`);

  /* How much of the invoice the customer has actually handed over. The rest is
     the due amount, and the receipt is labelled DUE or PAID accordingly.

     Nullable, and NULL does NOT mean "nothing paid" — it means "issued before
     the shop tracked dues". A NOT NULL DEFAULT 0 column would declare every
     invoice already in the ledger fully outstanding and invent a receivable
     that was never owed. The client reads NULL as settled and prints no label. */
  await addColumnIfMissing('invoices', 'paid_amount', 'REAL');

  // How the customer paid — see PAYMENT_METHODS. NULL means "issued before the
  // shop recorded it", and shows no method rather than inventing "cash".
  await addColumnIfMissing('invoices', 'payment_method', 'TEXT');

  // Every expense list is filtered by date, so that is what gets the index.
  // setup() creates the table before calling migrate(), so this can never
  // reference a table that does not exist yet.
  await run(`CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)`);

  /* Serial-tracked stock. A product becomes tracked the moment its first
     serial is registered (see POST /api/serials/receive) — there is no switch
     to forget. From then on its quantity is the count of its available
     serials, kept in step by syncSerialStock(), rather than a number anyone
     types. Cables, bulbs and the rest never get a serial and stay 0 here,
     selling exactly as they always have. */
  await addColumnIfMissing('inventory', 'track_serial', 'INTEGER NOT NULL DEFAULT 0');
  // The typed count a product had when its first serial was scanned in, kept
  // so undoing that scan gives the count back instead of leaving stock at 0.
  await addColumnIfMissing('inventory', 'pre_serial_quantity', 'INTEGER');

  // Set when the unit on this line comes back. The line itself stays: the
  // receipt was handed over and its Invoice No. has to keep meaning the same.
  await addColumnIfMissing('sales', 'returned_date', 'TEXT');

  /* The stand-in for "a serial can be registered once, and to one product".
     Global and case-insensitive: a scanner reads SN-a9f and SN-A9F from the
     same label depending on its settings, and they are the same unit. */
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_serial_no ON product_serials(serial_no COLLATE NOCASE)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_serial_product ON product_serials(product_id, status)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_serial_events ON serial_events(serial_id)`);

  /* Faulty units of goods that carry no serial: back from a customer, not
     sellable, and not counted in `quantity`. A serial-tracked product keeps
     the same fact on each unit instead (status 'defective'). */
  await addColumnIfMissing('inventory', 'defective_quantity', 'INTEGER NOT NULL DEFAULT 0');
  await run(`CREATE INDEX IF NOT EXISTS idx_returns_invoice ON returns(invoice_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_return_lines_sale ON return_lines(sale_id)`);

  // Set while a unit is out with a customer as a warranty replacement — the
  // claim it was given under. See the warranty_claims table.
  await addColumnIfMissing('product_serials', 'claim_id', 'INTEGER');
  await run(`CREATE INDEX IF NOT EXISTS idx_claims_sale ON warranty_claims(sale_id)`);

  // Goods without serials sent to the supplier for repair — the counterpart
  // of a serial's 'at_supplier' status. Not in stock, not lost.
  await addColumnIfMissing('inventory', 'supplier_quantity', 'INTEGER NOT NULL DEFAULT 0');

  /* Who an account is: 'admin' can do everything, 'staff' works the counter —
     sells, collects dues, takes returns and claims, adds expenses — but cannot
     add, edit or delete stock or records. See requireAdmin. The default makes
     every account that existed before roles an admin, which is what it was. */
  await addColumnIfMissing('admin', 'role', "TEXT NOT NULL DEFAULT 'admin'");

  // The person's name, printed on the receipts they issue. Nullable: an
  // account without one falls back to its email — see displayName().
  await addColumnIfMissing('admin', 'name', 'TEXT');

  /* Who made the sale, as their name read at that moment. A copy, not a link
     to the account: renaming or removing someone later must not change a
     receipt already in a customer's hand. NULL is a receipt from before this
     existed, and prints no name. */
  await addColumnIfMissing('invoices', 'sold_by', 'TEXT');

  /* How a product is counted: 'pcs' (whole pieces) or 'meter' (cable and the
     like, sold in fractions — 2.5 m). The quantity columns keep their INTEGER
     affinity: SQLite stores 2.5 in them as a REAL rather than truncating it, so
     no table has to be rebuilt. sales.unit is a snapshot like warranty_months;
     NULL is a line from before units and reads as pieces. */
  await addColumnIfMissing('inventory', 'unit', "TEXT NOT NULL DEFAULT 'pcs'");
  await addColumnIfMissing('sales', 'unit', 'TEXT');

  /* A round-off taken off the whole receipt — 1010 becomes 1000. Separate from
     the per-line "sold below list price" discount, which lives in the lines'
     own prices. Net = lines − returns − discount. See invoiceMoney(). */
  await addColumnIfMissing('invoices', 'discount', 'REAL NOT NULL DEFAULT 0');

  // Who last corrected the receipt through PUT /api/invoices/:id, and when.
  // Shown in the history, never printed.
  await addColumnIfMissing('invoices', 'edited_by', 'TEXT');
  await addColumnIfMissing('invoices', 'edited_at', 'TEXT');

  /* What the customer already owed on earlier receipts when this one was
     issued, and how much of the money handed over at this sale went to those
     older receipts. Both are snapshots, so a reprint matches the paper in the
     customer's hand. previous_due NULL is a receipt from before this existed
     and prints the old Paid / Due lines. */
  await addColumnIfMissing('invoices', 'previous_due', 'REAL');
  await addColumnIfMissing('invoices', 'applied_to_previous', 'REAL NOT NULL DEFAULT 0');

  /* Every taka collected against a due after the receipt was issued, one row
     per receipt it went to. Append-only: nothing updates or deletes a row, so a
     correction is a new row (an admin_edit with a negative amount), never a
     changed one. The money paid at the sale itself is the receipt's own and is
     not here.

     kind: 'collect'      — taken on the receipt through the Collect dialog
           'sale_overpay' — handed over at a later sale (source_invoice_id)
                            beyond that sale's bill, clearing this receipt
           'admin_edit'   — the admin changed the paid figure in Edit receipt

     The customer is a snapshot, like the receipt's: the daily collections
     list must still say who paid if the receipt is renamed later. due_before
     and due_after are this receipt's due either side of the payment. */
  await run(`CREATE TABLE IF NOT EXISTS due_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    customer_name TEXT,
    customer_contact TEXT,
    amount REAL NOT NULL,
    due_before REAL NOT NULL,
    due_after REAL NOT NULL,
    kind TEXT NOT NULL,
    source_invoice_id INTEGER,
    collected_by TEXT,
    date TEXT NOT NULL,
    time TEXT,
    note TEXT
  )`);
  await run(`CREATE INDEX IF NOT EXISTS idx_due_payments_date ON due_payments(date)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_due_payments_invoice ON due_payments(invoice_id)`);

  /* 'installment' marks an invoice sold on কিস্তি; NULL is an ordinary sale.
     An instalment invoice's balance lives in installment_plans, never in the
     ordinary due, so it is not counted twice. See moneyOf(). */
  await addColumnIfMissing('invoices', 'sale_type', 'TEXT');
  await run(`CREATE INDEX IF NOT EXISTS idx_inst_plans_invoice ON installment_plans(invoice_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_inst_payments_plan ON installment_payments(plan_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_inst_payments_date ON installment_payments(date)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_member_tx_member ON member_transactions(member_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_member_tx_month ON member_transactions(month)`);

  await linkLegacySales();
}

/* Wraps each sale recorded before invoices existed in an invoice of its own.

   The invoice takes the sale's own id wherever it is free, so every receipt
   already handed to a customer keeps the Invoice No. printed on it. Inserting
   explicit ids into an AUTOINCREMENT table also moves its counter past them,
   so new invoices continue numbering after the old ones instead of colliding.

   If that id is already taken — possible only if an old deployment wrote a
   sale after a newer one had started issuing invoices — the sale gets a fresh
   invoice number rather than being attached to a stranger's invoice.

   One write transaction for the lot. On serverless several cold instances can
   run this at once; the lock makes the second wait, and re-reading the unlinked
   rows inside the transaction means it then finds nothing left to do. */
async function linkLegacySales() {
  // A plain read first, so the write lock is only taken when there is actually
  // something to link — which, after the first successful run, is never.
  const pending = await get('SELECT COUNT(*) AS n FROM sales WHERE invoice_id IS NULL');
  if (Number(pending.n) === 0) return;

  const tx = await db.transaction('write');
  try {
    const orphans = (await tx.execute('SELECT * FROM sales WHERE invoice_id IS NULL ORDER BY id')).rows;
    const header = (sale) => [
      sale.customer_name,
      sale.customer_contact,
      sale.date,
      sale.sale_time,
      sale.comment,
    ];
    const link = (sale, invoiceId) =>
      tx.execute({ sql: 'UPDATE sales SET invoice_id = ?, line_no = 1 WHERE id = ?', args: [invoiceId, sale.id] });

    // Two passes, in this order on purpose. First, every sale whose own number
    // is still free keeps it. Only then do the rest get fresh numbers — done the
    // other way round, a sale needing a fresh number could be handed exactly the
    // number another stray sale had already printed on a customer's receipt.
    const needFresh = [];
    for (const sale of orphans) {
      const taken = (await tx.execute({ sql: 'SELECT 1 FROM invoices WHERE id = ?', args: [sale.id] })).rows.length;
      if (taken) {
        needFresh.push(sale);
        continue;
      }
      await tx.execute({
        sql: `INSERT INTO invoices (id, customer_name, customer_contact, date, sale_time, comment)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [sale.id, ...header(sale)],
      });
      await link(sale, Number(sale.id));
    }

    for (const sale of needFresh) {
      const r = await tx.execute({
        sql: `INSERT INTO invoices (customer_name, customer_contact, date, sale_time, comment)
              VALUES (?, ?, ?, ?, ?)`,
        args: header(sale),
      });
      const fresh = Number(r.lastInsertRowid);
      await link(sale, fresh);
      console.warn(`Sale ${sale.id} was numbered ${sale.id} when issued, but that invoice number was already taken; it is now invoice ${fresh}.`);
    }

    await tx.commit();
    if (orphans.length) {
      console.log(`Migrated: wrapped ${orphans.length} single-item sale(s) in invoices`);
    }
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

/* Create tables, migrate, seed the admin.

   Everything is awaited in order. The old code leaned on db.serialize() to
   sequence the CREATE TABLEs, which libSQL has no equivalent for — and does not
   need, since each awaited statement completes before the next is issued. */
/* Bump whenever setup() or migrate() gains a step. A database already at this
   version skips the whole migration on boot. */
const SCHEMA_VERSION = '2026-12-08-installments-somitee';

// One read instead of ~20 statements, several of which take a write lock even
// when they end up changing nothing. On Vercel every cold start runs this, each
// statement a network round trip to the database — and write locks taken for
// no reason are what made simultaneous cold starts trip over each other.
async function schemaIsCurrent() {
  try {
    const row = await get(`SELECT value FROM app_meta WHERE key = 'schema_version'`);
    return row?.value === SCHEMA_VERSION;
  } catch {
    return false; // no app_meta table yet: a database from before versioning
  }
}

async function setup() {
  if (await schemaIsCurrent()) {
    // An older deployment can still be serving traffic against a database this
    // build has already migrated — a production domain not yet switched over,
    // while a preview of the new build ran the migration. That old code writes
    // sales with no invoice. Link them on every boot, not only the first, or
    // once the version says "done" they would never be wrapped. When there is
    // nothing to link this is a single read.
    await linkLegacySales();
    // The admin check stays outside the fast path too: ADMIN_EMAIL may be set on
    // a later deploy of a database that was already migrated without one.
    await seedAdmin();
    return;
  }

  await run(`CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    cost_price REAL NOT NULL,
    selling_price REAL NOT NULL,
    barcode TEXT,
    warranty_months INTEGER NOT NULL DEFAULT 0,
    track_serial INTEGER NOT NULL DEFAULT 0,
    pre_serial_quantity INTEGER,
    defective_quantity INTEGER NOT NULL DEFAULT 0,
    supplier_quantity INTEGER NOT NULL DEFAULT 0,
    unit TEXT NOT NULL DEFAULT 'pcs'
  )`);

  // `sale_time` rather than `time`, because TIME is an SQL function name.
  // warranty_months, cost_price and list_price are all snapshotted from the
  // product at the moment of sale — see POST /api/sales — so editing a product
  // later never rewrites an invoice already issued, nor the profit already made.
  await run(`CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    customer_contact TEXT,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    total_price REAL NOT NULL,
    date TEXT NOT NULL,
    sale_time TEXT,
    warranty_months INTEGER,
    cost_price REAL,
    list_price REAL,
    comment TEXT,
    invoice_id INTEGER,
    line_no INTEGER,
    serial_no TEXT,
    returned_date TEXT,
    unit TEXT
  )`);

  // One row per money receipt. Its lines live in `sales`, joined by
  // sales.invoice_id; the customer, date, time and comment are stored here once
  // rather than repeated on every line.
  //
  // paid_amount is what the customer handed over; total − paid is the due. See
  // migrate() for why it is nullable and what NULL means.
  await run(`CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    customer_contact TEXT,
    date TEXT NOT NULL,
    sale_time TEXT,
    comment TEXT,
    paid_amount REAL,
    payment_method TEXT,
    sold_by TEXT,
    discount REAL NOT NULL DEFAULT 0,
    edited_by TEXT,
    edited_at TEXT,
    previous_due REAL,
    applied_to_previous REAL NOT NULL DEFAULT 0
  )`);

  await run(`CREATE TABLE IF NOT EXISTS dealer_purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dealer_name TEXT NOT NULL,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    total_cost REAL NOT NULL,
    date TEXT NOT NULL
  )`);

  /* The shop's running costs — rent, electricity, salary, tea, transport.
     Deliberately NOT stock buying: goods bought for resale go through
     dealer_purchases and are already counted inside each sale line's
     snapshotted cost_price, so recording them here would charge the shop twice.

     `category` is free text with no category table behind it: the form offers a
     datalist built from the heads already used, which needs no setup and lets a
     new head be invented mid-sentence. `amount` is the whole expense, not a
     unit price. `date` is the day the money went out and stays editable, while
     `created_time` records when the row was entered and never changes. */
  await run(`CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    note TEXT,
    date TEXT NOT NULL,
    created_time TEXT
  )`);

  /* One row per physical unit of a serial-tracked product.

     status is 'available' (on the shelf, counted in stock), 'sold' (with a
     customer), 'defective' (faulty — in the shop but not sellable),
     'at_supplier' (sent to the dealer for repair), 'written_off' (a loss),
     'exchanged' (the supplier gave a different unit in its place) or
     'returned_to_dealer' (sent back unsold, for a refund or credit). Only
     'available' counts as stock. Everything else about a unit lives in
     serial_events; the moves between the last five are in stock_movements.

     purchase_id is the dealer batch it arrived on, NULL when it was scanned in
     from the product screen (stock the shop already had). sale_id/invoice_id
     are set only while it is sold, and cleared by a return; the history of
     every sale it has been through stays in serial_events. */
  await run(`CREATE TABLE IF NOT EXISTS product_serials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    serial_no TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'available',
    purchase_id INTEGER,
    sale_id INTEGER,
    invoice_id INTEGER,
    received_date TEXT NOT NULL,
    received_time TEXT,
    claim_id INTEGER
  )`);

  // What happened to a unit, in order: received, sold, returned, sold again.
  await run(`CREATE TABLE IF NOT EXISTS serial_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serial_id INTEGER NOT NULL,
    event TEXT NOT NULL,
    date TEXT NOT NULL,
    time TEXT,
    invoice_id INTEGER,
    purchase_id INTEGER,
    note TEXT
  )`);

  /* Goods coming back from a customer. A return never edits the invoice it
     came from — the receipt was handed over and must keep meaning what it
     said. It is a dated record of its own that points back at it, which is
     what lets a return reduce the sales of the day it happened on while the
     invoice itself shows what was sold and what came back.

     refund_amount is the cash handed back. It is worked out, not typed: the
     customer is refunded exactly what they have paid beyond the invoice's
     new total, so a return on an invoice with money still due reduces the
     due first. See recordReturn(). */
  await run(`CREATE TABLE IF NOT EXISTS returns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    time TEXT,
    reason TEXT,
    refund_amount REAL NOT NULL DEFAULT 0
  )`);

  // One row per invoice line coming back. amount is this share of the line's
  // price and cost_price is copied from the line, so the profit reversed is
  // exactly the profit the sale recorded. condition is 'good' (back to stock)
  // or 'faulty' (defective, not sellable).
  await run(`CREATE TABLE IF NOT EXISTS return_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    return_id INTEGER NOT NULL,
    sale_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    amount REAL NOT NULL,
    cost_price REAL,
    serial_id INTEGER,
    serial_no TEXT,
    condition TEXT NOT NULL
  )`);

  /* A customer back with a faulty unit under warranty. Not a sale and not a
     return: no money moves, so nothing here can reach revenue or profit.

     The faulty unit comes in (serial → 'defective', or defective_quantity for
     goods without one). A replacement from stock goes out against the *same*
     sale line: it takes over the line's sale_id, so a later return or a second
     claim on that line acts on the unit the customer actually holds, and its
     warranty is the rest of the original's — warranty_until is copied from the
     sale when the claim is made.

     status: 'open' (unit taken in, nothing given yet), 'replaced', 'repaired'
     (the same unit handed back fixed) or 'rejected' (handed back, not covered). */
  await run(`CREATE TABLE IF NOT EXISTS warranty_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    sale_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    faulty_serial_id INTEGER,
    faulty_serial_no TEXT,
    date TEXT NOT NULL,
    time TEXT,
    problem TEXT,
    warranty_until TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    replacement_serial_id INTEGER,
    replacement_serial_no TEXT,
    resolved_date TEXT,
    resolved_time TEXT,
    resolution_note TEXT
  )`);

  /* Faulty stock moving on: kept aside, sent to the supplier, back into stock,
     or written off. One row per move, for serials (serial_id, quantity 1) and
     for goods without them (quantity n). Returns and warranty claims record
     their own moves in their own tables; these are the ones made by hand.

     States: 'stock' | 'defective' | 'supplier' | 'written_off' | 'dealer_return'.
     A move to 'written_off' is the one place stock becomes a loss, valued at
     cost_price — the product's buying price when it was written off — on the
     day it happened. A move to 'dealer_return' is unwanted stock sent back to
     the dealer for a refund or credit: not a loss, but it takes cost_price ×
     quantity off what was spent on purchases. party is the supplier a unit was
     sent to, or the dealer it was returned to. */
  await run(`CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    item_name TEXT NOT NULL,
    serial_id INTEGER,
    serial_no TEXT,
    quantity INTEGER NOT NULL,
    from_state TEXT NOT NULL,
    to_state TEXT NOT NULL,
    cost_price REAL,
    party TEXT,
    note TEXT,
    date TEXT NOT NULL,
    time TEXT
  )`);

  // Names are unique ignoring case, checked in the route so the message is clear.
  await run(`CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
  )`);

  /* A sale on কিস্তি. The invoice holds the goods at their cash price; this
     holds the instalment deal. total_price − cash_price is the extra charged
     for paying over time, counted as profit on the day of the sale.

     No schedule is stored: instalment n falls due on due_day of the month n
     months after start_date, and payments cover the instalments in order.
     That makes part payments and early payments need no bookkeeping.

     Balance = total_price − down_payment − every installment_payments row.
     At zero the plan closes by itself: status 'closed', closed_date set.
     The customer is a copy from the sale, so renaming them on another
     receipt never changes a plan already agreed. */
  await run(`CREATE TABLE IF NOT EXISTS installment_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    customer_contact TEXT,
    customer_address TEXT,
    guarantor_name TEXT,
    guarantor_contact TEXT,
    cash_price REAL NOT NULL,
    total_price REAL NOT NULL,
    down_payment REAL NOT NULL DEFAULT 0,
    months INTEGER NOT NULL,
    monthly_amount REAL NOT NULL,
    start_date TEXT NOT NULL,
    due_day INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    closed_date TEXT,
    created_by TEXT
  )`);

  // Money taken on a plan after the sale. The down payment is not here — it
  // was taken at the counter and is the invoice's paid_amount.
  await run(`CREATE TABLE IF NOT EXISTS installment_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    date TEXT NOT NULL,
    time TEXT,
    collected_by TEXT,
    note TEXT
  )`);

  /* সমিতি. Members put money into the business every month; that money is
     capital, not sales, so nothing here reaches revenue or profit. A member
     who leaves is marked inactive (left_date), never deleted — their ledger
     stays. */
  await run(`CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    address TEXT,
    join_date TEXT NOT NULL,
    monthly_amount REAL NOT NULL DEFAULT 2000,
    status TEXT NOT NULL DEFAULT 'active',
    left_date TEXT,
    note TEXT
  )`);

  /* type: 'deposit'    — চাঁদা, for the month in `month` (YYYY-MM)
           'withdrawal' — money paid back to the member, with the reason
           'adjustment' — an opening balance or a correction, + or −
     'profit_share' will join these once the sharing rule is decided. */
  await run(`CREATE TABLE IF NOT EXISTS member_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    amount REAL NOT NULL,
    month TEXT,
    date TEXT NOT NULL,
    time TEXT,
    note TEXT,
    received_by TEXT
  )`);

  await run(`CREATE TABLE IF NOT EXISTS admin (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    name TEXT
  )`);

  await migrate();
  await seedAdmin();

  // Stamped last, so an interrupted setup is simply run again next time.
  await run(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`);
  await run(
    `INSERT INTO app_meta (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [SCHEMA_VERSION]
  );
  console.log(`Schema is at version ${SCHEMA_VERSION}`);
}

/* The first admin comes from the environment, never from a literal in the
   source. A public deployment seeded with shop@admin.com / admin123 is owned by
   the first person who reads this repository.

   Passwords are stored as bcrypt hashes. Any plain-text password left over from
   the local-only era is upgraded in place on the owner's next successful login
   — see POST /api/login. */
async function seedAdmin() {
  const row = await get(`SELECT COUNT(*) AS count FROM admin`);
  if (Number(row.count) > 0) return;

  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn(
      'No admin account exists and ADMIN_EMAIL / ADMIN_PASSWORD are not set — ' +
        'nobody can log in. Set both and restart.'
    );
    return;
  }

  // Conditional insert: two instances seeding an empty database at once would
  // otherwise both pass the count check above and create the admin twice.
  await run(
    `INSERT INTO admin (email, password)
     SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM admin)`,
    [email.trim().toLowerCase(), bcrypt.hashSync(password, 12)]
  );
  console.log(`Seeded admin account for ${email}`);
}

// Kicked off at import time; every route awaits it, so a request that arrives
// mid-setup waits rather than hitting a table that does not exist yet. That
// matters on serverless, where a cold start and the first request are
// simultaneous.
/* Setup is safe to run more than once — every step is idempotent — so when
   another instance holds the database lock (two cold starts migrating at once,
   which is ordinary on serverless) it waits briefly and tries again rather than
   giving up. */
async function setupWithRetry(attempts = 10) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await setup();
    } catch (err) {
      const busy = /SQLITE_BUSY|database is locked/i.test(`${err.code} ${err.message}`);
      if (!busy || attempt >= attempts) throw err;
      // Jittered: instances that collided once and back off by the same fixed
      // amount collide again on every retry, in lockstep.
      const wait = 120 * attempt + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/* A failed setup must never take the process down. It used to be a single
   promise created at import: if it rejected before any request arrived, Node
   treated that as an unhandled rejection and exited — a crash on boot for what
   is usually a momentary lock. Now a failure is logged, forgotten, and retried
   by the next request, which gets a 503 in the meantime. */
let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = setupWithRetry().catch((err) => {
      console.error('Database setup failed:', err.message);
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

// Start at boot so the first visitor does not pay for the migration.
ensureReady().catch(() => {});

app.use(async (req, res, next) => {
  try {
    await ensureReady();
    next();
  } catch (err) {
    res.status(503).json({ error: 'ডাটাবেস পাওয়া যাচ্ছে না।' });
  }
});

/* ===========================================================================
   Authentication

   Until now `isLoggedIn` was a variable in the browser and the server checked
   nothing, which was defensible while the app only ever answered on localhost.
   It is not defensible on a public URL: anyone who found it could read every
   sale and customer phone number with a single curl.

   The session is a signed JWT in an httpOnly cookie rather than server-side
   session state, because serverless instances do not share memory — there is
   nowhere to keep a session table that every invocation can see.
   =========================================================================== */

const COOKIE = 'nb_session';
const SESSION_HOURS = 12;

// Without a secret, cookies signed by one instance cannot be verified by
// another, and a restart would silently log everyone out. Refusing to start is
// better than appearing to work and failing at random.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.warn(
    'JWT_SECRET is not set — logins will not survive a restart. ' +
      'Set it to a long random string before deploying.'
  );
}

function issueSession(res, admin) {
  const token = jwt.sign({ sub: admin.id, email: admin.email, role: admin.role }, JWT_SECRET || 'dev-only-insecure-secret', {
    expiresIn: `${SESSION_HOURS}h`,
  });
  res.cookie(COOKIE, token, {
    httpOnly: true,   // unreadable to page scripts
    // HTTPS-only once deployed. Vercel sets NODE_ENV=production itself and
    // refuses to let you set it by hand, so VERCEL is checked as well — a
    // cookie that is never marked secure would travel in clear text.
    secure: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
    sameSite: 'lax',
    maxAge: SESSION_HOURS * 60 * 60 * 1000,
  });
}

function readSession(req) {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET || 'dev-only-insecure-secret');
  } catch {
    return null;   // expired or tampered with
  }
}

/* The account behind a session, read fresh rather than trusted from the token.
   The token lives for SESSION_HOURS; without this, a staff account the admin
   deleted — or an admin demoted to staff — would keep its old powers until
   then. One primary-key read per request. */
async function sessionUser(req) {
  const session = readSession(req);
  if (!session) return null;
  const user = await get(`SELECT id, email, role, name FROM admin WHERE id = ?`, [session.sub]);
  return user ? { id: Number(user.id), email: user.email, role: user.role, name: user.name || null } : null;
}

// What a receipt calls this person: their name, or failing that the part of
// their email before the @, which is at least recognisable in the shop.
function displayName(user) {
  return String(user?.name ?? '').trim() || String(user?.email ?? '').split('@')[0] || null;
}

// Returns { error } or { name }. Required wherever it is set.
function validateName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'নাম দিতে হবে — এই ইউজারের দেওয়া মেমোতে নাম ছাপা হয়।' };
  if (name.length > 60) return { error: 'নাম অনেক লম্বা (সর্বোচ্চ ৬০ অক্ষর)।' };
  return { name };
}

async function requireAuth(req, res, next) {
  try {
    const user = await sessionUser(req);
    if (!user) {
      res.clearCookie(COOKIE);
      return res.status(401).json({ error: 'লগইন করা নেই।' });
    }
    req.admin = { sub: user.id, email: user.email };
    req.user = user;
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/* For the routes that add, edit or delete stock and records. Staff get a
   plain refusal; the buttons are hidden from them too, but this is the check
   that counts. Mounted after requireAuth, so req.user is always set. */
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'এটা শুধু অ্যাডমিন করতে পারেন।' });
  next();
}

// Slows down password guessing without needing a dependency. Per-process, so on
// serverless it resets with each cold start — a real rate limiter belongs in
// front of the app, but this removes the cheapest attack.
const attempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > 15 * 60 * 1000) {
    attempts.set(key, { count: 1, first: now });
    return false;
  }
  rec.count += 1;
  return rec.count > 10;
}

app.post('/api/login', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');

  if (tooManyAttempts(req.ip)) {
    return res.status(429).json({ success: false, message: 'অনেকবার চেষ্টা হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।' });
  }

  try {
    const admin = await get(`SELECT * FROM admin WHERE email = ? COLLATE NOCASE`, [email]);
    // Same response whether the email is unknown or the password is wrong, so
    // the endpoint cannot be used to discover which accounts exist.
    const fail = () => res.status(401).json({ success: false, message: 'ইমেইল বা পাসওয়ার্ড ভুল' });
    if (!admin) return fail();

    const stored = String(admin.password ?? '');
    const hashed = stored.startsWith('$2');   // bcrypt hashes all begin $2a/$2b/$2y

    let ok = false;
    if (hashed) {
      ok = bcrypt.compareSync(password, stored);
    } else {
      // Left over from when passwords were stored in plain text. Accept it once,
      // then immediately replace it with a hash so it is never read again.
      ok = stored === password;
      if (ok) {
        await run(`UPDATE admin SET password = ? WHERE id = ?`, [bcrypt.hashSync(password, 12), admin.id]);
        console.log(`Upgraded plain-text password to a hash for ${admin.email}`);
      }
    }

    if (!ok) return fail();

    attempts.delete(req.ip);
    issueSession(res, admin);
    res.json({ success: true, message: 'লগইন সফল', role: admin.role, name: admin.name || null });
  } catch (err) {
    res.status(500).json({ success: false, message: 'লগইন করা যায়নি।' });
  }
});

app.post('/api/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ success: true });
});

// Lets the browser find out whether its cookie is still good, so a restored tab
// shows the login screen instead of an empty dashboard full of failed requests.
app.get('/api/session', async (req, res) => {
  try {
    const user = await sessionUser(req);
    res.json({ authenticated: Boolean(user), email: user?.email ?? null, role: user?.role ?? null, name: user?.name ?? null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* Changing the password now requires being signed in AND knowing the current
   one. The old endpoint took an email and a new password from anyone on the
   network and changed the account — no old password, no token, no check of any
   kind. That is the single worst thing that could have been left exposed. */
app.post('/api/change-password', requireAuth, async (req, res) => {
  const current = String(req.body?.current_password ?? '');
  const next = String(req.body?.new_password ?? '');

  if (next.length < 8) {
    return res.status(400).json({ success: false, message: 'নতুন পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে।' });
  }

  try {
    const admin = await get(`SELECT * FROM admin WHERE id = ?`, [req.admin.sub]);
    if (!admin) return res.status(404).json({ success: false, message: 'অ্যাকাউন্ট পাওয়া যায়নি।' });

    const stored = String(admin.password ?? '');
    const ok = stored.startsWith('$2') ? bcrypt.compareSync(current, stored) : stored === current;
    if (!ok) return res.status(401).json({ success: false, message: 'বর্তমান পাসওয়ার্ড ভুল।' });

    await run(`UPDATE admin SET password = ? WHERE id = ?`, [bcrypt.hashSync(next, 12), admin.id]);
    res.json({ success: true, message: 'পাসওয়ার্ড বদলানো হয়েছে।' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'পাসওয়ার্ড বদলানো যায়নি।' });
  }
});

// Everything below this line needs a valid session. Declared once, here, rather
// than remembered on each new route.
app.use('/api', requireAuth);

// API: Get Dashboard Stats & Lists
app.get('/api/data', async (req, res) => {
  try {
    // The destructure order must match the Promise.all order exactly; getting it
    // wrong is the one silent way to break this — inventory would arrive as
    // expenses and every figure on the dashboard would be nonsense.
    const [inventory, invoices, sales, purchases, expenses, returns, returnLines, claims, movements, faultyUnits, duePayments, categories, settings,
      plans, planPayments, members, memberTx] = await Promise.all([
      // defective_serials is the faulty count of a serial-tracked product, the
      // counterpart of defective_quantity for goods without serials.
      all(`SELECT i.*,
                  (SELECT COUNT(*) FROM product_serials ps
                    WHERE ps.product_id = i.id AND ps.status = 'defective') AS defective_serials,
                  (SELECT COUNT(*) FROM product_serials ps
                    WHERE ps.product_id = i.id AND ps.status = 'at_supplier') AS supplier_serials
             FROM inventory i ORDER BY i.item_name COLLATE NOCASE`),
      all('SELECT * FROM invoices ORDER BY id DESC'),
      // `sales` are invoice lines; ordered so each invoice's lines arrive in
      // the serial order they were entered.
      all('SELECT * FROM sales ORDER BY invoice_id DESC, line_no, id'),
      all('SELECT * FROM dealer_purchases ORDER BY id DESC'),
      all('SELECT * FROM expenses ORDER BY date DESC, id DESC'),
      all('SELECT * FROM returns ORDER BY id'),
      all('SELECT * FROM return_lines ORDER BY id'),
      all('SELECT * FROM warranty_claims ORDER BY id'),
      all('SELECT * FROM stock_movements ORDER BY id'),
      // The faulty queue's serials. Few by nature — a unit leaves the queue
      // once it is back in stock or written off — so shipped whole.
      all(`SELECT ps.id, ps.serial_no, ps.status, ps.product_id, i.item_name,
                  (SELECT e.date FROM serial_events e WHERE e.serial_id = ps.id ORDER BY e.id DESC LIMIT 1) AS since
             FROM product_serials ps LEFT JOIN inventory i ON i.id = ps.product_id
            WHERE ps.status IN ('defective', 'at_supplier')
            ORDER BY ps.id`),
      // Payments on dues, newest first — each receipt's history and the
      // daily collections list read them.
      all('SELECT * FROM due_payments ORDER BY id DESC'),
      all('SELECT * FROM categories ORDER BY name COLLATE NOCASE'),
      readSettings(),
      all('SELECT * FROM installment_plans ORDER BY id DESC'),
      all('SELECT * FROM installment_payments ORDER BY id'),
      all('SELECT * FROM members ORDER BY name COLLATE NOCASE'),
      all('SELECT * FROM member_transactions ORDER BY date, id'),
    ]);
    res.json({
      inventory, invoices, sales, purchases, expenses, returns,
      return_lines: returnLines, warranty_claims: claims, stock_movements: movements, faulty_units: faultyUnits,
      due_payments: duePayments, categories, settings,
      installment_plans: plans, installment_payments: planPayments, members, member_transactions: memberTx,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* How much of an invoice has been paid. Returns { error } or { paid_amount }.

   Absent, empty or null means "not tracked" and is answered with null, so a
   page cached from before this feature keeps saving sales, and clearing the
   field on an old invoice puts it back the way it was.

   Overpayment is rejected rather than clamped: a figure above the total is a
   typo or the wrong invoice, and silently swallowing it would hide both. The
   epsilon is there because the total is a sum of floats — three lines of
   666.66 add up to 1999.9799999999998, and a customer paying "the full 1999.98"
   must not be told they are overpaying. */
const PAID_EPSILON = 0.005;

function validatePaidAmount(value, total) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return { paid_amount: null };
  }
  const paid = Number(value);
  if (!Number.isFinite(paid) || paid < 0) {
    return { error: 'পরিশোধের টাকা শূন্য বা তার বেশি সংখ্যা হতে হবে।' };
  }
  if (paid > total + PAID_EPSILON) {
    return { error: `পরিশোধের টাকা মেমোর মোট (${total.toFixed(2)})-এর বেশি হতে পারে না।` };
  }
  return { paid_amount: paid };
}

/* How the customer paid. Must match PAYMENT_METHODS in app.js.

   Absent or blank is read as cash, the default at the till, so a page cached
   from before this existed keeps saving sales. */
const PAYMENT_METHODS = ['cash', 'bkash', 'nagad', 'rocket', 'card'];

function validatePaymentMethod(value) {
  const method = String(value ?? '').trim().toLowerCase();
  if (method === '') return { payment_method: 'cash' };
  if (!PAYMENT_METHODS.includes(method)) {
    return { error: 'পেমেন্টের মাধ্যম হতে হবে ক্যাশ, বিকাশ, নগদ, রকেট বা কার্ড।' };
  }
  return { payment_method: method };
}

/* How a product is counted. Must match UNITS in app.js. A piece is always
   whole; a meter of cable can be cut at 2.5 or 0.75, to the centimetre. */
const UNITS = ['pcs', 'meter'];

function normalizeUnit(value) {
  return value === 'meter' ? 'meter' : 'pcs';
}

// A valid quantity of `unit`, or null. Meters are kept to two decimals so a
// float like 0.1 + 0.2 never reaches the stock count.
function validQty(value, unit) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (unit !== 'meter') return Number.isInteger(n) ? n : null;
  const r = Math.round(n * 100) / 100;
  return Math.abs(r - n) < 1e-9 ? r : null;
}

function qtyRule(unit) {
  return unit === 'meter' ? 'মিটার শূন্যের বেশি হতে হবে, দশমিকের পর সর্বোচ্চ দুই ঘর' : 'পরিমাণ পূর্ণ সংখ্যা হতে হবে, ১ বা তার বেশি';
}

/* ---------------------------------------------------------------------------
   Shared plumbing for the routes that write several rows at once.
   --------------------------------------------------------------------------- */

// A refusal the shopkeeper can act on, thrown from inside a transaction so the
// rollback and the message travel together. Anything else is a real failure.
class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The same run/get/all shape as the top-level wrappers, bound to a transaction,
// so a helper can be written once and called inside or outside one.
function onTx(tx) {
  const exec = (sql, args = []) => tx.execute({ sql, args });
  return {
    run: async (sql, args) => {
      const r = await exec(sql, args);
      return { lastID: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid), changes: r.rowsAffected };
    },
    get: async (sql, args) => (await exec(sql, args)).rows[0],
    all: async (sql, args) => (await exec(sql, args)).rows,
  };
}

// 'write' takes the lock up front — see the rename in PUT /api/inventory/:id
// for why a bare BEGIN would not do.
async function inWriteTx(fn) {
  const tx = await db.transaction('write');
  try {
    const out = await fn(onTx(tx));
    await tx.commit();
    return out;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

function sendFailure(res, err) {
  if (err instanceof Refusal) return res.status(err.status).json({ error: err.message });
  if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
    return res.status(409).json({ error: 'এই বারকোড বা সিরিয়াল আগেই আছে।' });
  }
  return res.status(500).json({ error: err.message });
}

/* ---------------------------------------------------------------------------
   Serial numbers

   The character set is wider than a barcode's on purpose — a barcode is
   machine-assigned and tidy, whereas serials printed on a carton carry dots,
   slashes and underscores often enough that rejecting them would force the
   shopkeeper to retype what they just scanned. Spaces stay out: a scanner
   emits none, so a space means two codes ran together.
   --------------------------------------------------------------------------- */
const SERIAL_PATTERN = /^[0-9A-Za-z/._-]{1,64}$/;
const SERIAL_RULE = 'সর্বোচ্চ ৬৪টি অক্ষর, অঙ্ক, / . _ বা -, কোনো space ছাড়া';

// A registered serial with the product it belongs to and, while sold, the
// invoice it went out on — everything a refusal message needs to be specific.
async function findSerial(q, code) {
  return q.get(
    `SELECT ps.*, i.item_name, v.customer_name, v.date AS sold_date
       FROM product_serials ps
       LEFT JOIN inventory i ON i.id = ps.product_id
       LEFT JOIN invoices v ON v.id = ps.invoice_id
      WHERE ps.serial_no = ? COLLATE NOCASE`,
    [code]
  );
}

// How a unit that is neither on the shelf nor sold is described to the shop.
const SERIAL_STATUS_TEXT = {
  defective: 'নষ্ট, আলাদা রাখা আছে',
  at_supplier: 'মেরামতের জন্য সাপ্লায়ারের কাছে',
  written_off: 'বাতিল করা হয়েছে',
  exchanged: 'সাপ্লায়ার অন্য পিসের সাথে বদলে দিয়েছে',
  returned_to_dealer: 'ডিলারকে ফেরত দেওয়া হয়েছে',
};

/* Why this serial cannot be taken in / sold as `product`, or null if it can.
   Worded for the person holding the scanner, not for a log. */
function serialClash(found, product, { forSale }) {
  if (!found) return null;
  const code = found.serial_no;
  if (found.product_id !== product.id) {
    return `${code} হলো ${found.item_name || 'মুছে ফেলা একটি পণ্যের'}, ${product.item_name}-এর নয়।`;
  }
  if (found.status === 'sold') {
    const who = found.customer_name ? `, ${found.customer_name}` : '';
    return `${code} আগেই বিক্রি হয়েছে — মেমো #${found.invoice_id}${who}। আবার বিক্রি করতে হলে আগে ফেরত নিন।`;
  }
  if (found.status !== 'available') {
    return `${code} ${SERIAL_STATUS_TEXT[found.status] || found.status}, স্টকে নেই।`;
  }
  return forSale ? null : `${code} আগেই ${product.item_name}-এর স্টকে আছে।`;
}

// A product barcode scanned into a serial box would otherwise become some
// fan's serial number. The client redirects those; this is the backstop.
async function refuseProductBarcode(q, code) {
  const owner = await q.get(`SELECT item_name FROM inventory WHERE barcode = ? COLLATE NOCASE`, [code]);
  if (owner) throw new Refusal(409, `${code} হলো ${owner.item_name}-এর বারকোড, সিরিয়াল নম্বর নয়।`);
}

/* The one place a tracked product's stock is written. Counting rather than
   adding or subtracting means a count can never drift from the serials it
   describes, whatever order the writes happened in. Untracked products are
   left alone by the WHERE, so calling this on a cable is harmless. */
async function syncSerialStock(q, productId) {
  await q.run(
    `UPDATE inventory
        SET quantity = (SELECT COUNT(*) FROM product_serials WHERE product_id = inventory.id AND status = 'available')
      WHERE id = ? AND track_serial = 1`,
    [productId]
  );
}

async function logSerialEvent(q, { serial_id, event, invoice_id = null, purchase_id = null, note = null, date = todayLocal() }) {
  await q.run(
    `INSERT INTO serial_events (serial_id, event, date, time, invoice_id, purchase_id, note) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [serial_id, event, date, nowLocalTime(), invoice_id, purchase_id, note]
  );
}

// Registers one unit. Tracking starts here: the first serial on a product is
// what turns it into a serial-tracked one.
async function registerSerial(q, product, code, { purchase_id = null, note = null } = {}) {
  const r = await q.run(
    `INSERT INTO product_serials (product_id, serial_no, status, purchase_id, received_date, received_time)
     VALUES (?, ?, 'available', ?, ?, ?)`,
    [product.id, code, purchase_id, todayLocal(), nowLocalTime()]
  );
  await logSerialEvent(q, { serial_id: r.lastID, event: 'received', purchase_id, note });
  await q.run(
    `UPDATE inventory SET track_serial = 1, pre_serial_quantity = quantity WHERE id = ? AND track_serial = 0`,
    [product.id]
  );
  return r.lastID;
}

/* Creates or updates the product a dealer purchase is for, and returns it.
   Shared by the quantity form (POST /api/dealer) and the serial scanner
   (POST /api/serials/receive) so both apply the same price, barcode and
   warranty rules. Restocking *updates* the product's prices; earlier sales
   keep their own snapshotted cost_price, so this never rewrites profit
   already earned. `addQty` is 0 for the scanner, whose stock is counted. */
async function upsertPurchasedProduct(q, body, addQty) {
  const name = String(body.item_name ?? '').trim();
  if (!name) throw new Refusal(400, 'পণ্যের নাম দিতে হবে।');

  const cost = Number(body.cost_price);
  if (!Number.isFinite(cost) || cost < 0) throw new Refusal(400, 'কেনা দাম শূন্য বা তার বেশি সংখ্যা হতে হবে।');

  const existing = await q.get(`SELECT * FROM inventory WHERE item_name = ?`, [name]);

  // Falls back to the product's current price, then to the old cost × 1.2
  // guess for a brand-new item whose page did not send one.
  const sell = body.selling_price !== undefined && body.selling_price !== '' && Number.isFinite(Number(body.selling_price))
    ? Number(body.selling_price)
    : existing
      ? existing.selling_price
      : cost * 1.2;
  if (!Number.isFinite(sell) || sell < 0) throw new Refusal(400, 'বিক্রির দাম শূন্য বা তার বেশি সংখ্যা হতে হবে।');

  const code = String(body.barcode ?? '').trim() || null;
  if (code && !/^[0-9A-Za-z-]{4,64}$/.test(code)) {
    throw new Refusal(400, 'বারকোড ৪–৬৪টি অক্ষর, অঙ্ক বা হাইফেন হতে হবে, কোনো space ছাড়া।');
  }
  if (code) {
    // The scan fills the item name in the form, so by submit time the two
    // agree. If they do not, the barcode belongs to something else and
    // silently moving it would be worse than refusing.
    const owner = await q.get(`SELECT item_name FROM inventory WHERE barcode = ? AND item_name != ?`, [code, name]);
    if (owner) throw new Refusal(409, `এই বারকোড আগেই "${owner.item_name}"-এ আছে।`);
  }

  const rawWarranty = body.warranty_months;
  const warranty = rawWarranty !== undefined && rawWarranty !== '' && Number.isFinite(Number(rawWarranty))
    ? Number(rawWarranty)
    : existing?.warranty_months ?? 0;
  if (!Number.isInteger(warranty) || warranty < 0 || warranty > 600) {
    throw new Refusal(400, 'ওয়ারেন্টি ০ থেকে ৬০০-এর মধ্যে পূর্ণ সংখ্যায় মাস হতে হবে।');
  }

  // A restock keeps the product's unit unless the form names one.
  const unit = body.unit === undefined || body.unit === '' ? normalizeUnit(existing?.unit) : normalizeUnit(body.unit);
  if (addQty && validQty(addQty, unit) === null) throw new Refusal(400, `Quantity: ${qtyRule(unit)}.`);

  if (existing) {
    await q.run(
      `UPDATE inventory
          SET quantity = quantity + ?, cost_price = ?, selling_price = ?,
              warranty_months = ?, barcode = COALESCE(?, barcode), unit = ?
        WHERE id = ?`,
      [addQty, cost, sell, warranty, code, unit, existing.id]
    );
  } else {
    await q.run(
      `INSERT INTO inventory (item_name, quantity, cost_price, selling_price, barcode, warranty_months, unit)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [name, addQty, cost, sell, code, warranty, unit]
    );
  }
  return { product: await q.get(`SELECT * FROM inventory WHERE item_name = ?`, [name]), cost };
}

/* Bangla digits for the messages below, which the shopkeeper reads as is:
   bnNum(1500) -> "১৫০০", bnMonth('2026-11') -> "নভেম্বর ২০২৬". */
const BN_MONTHS = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
const bnNum = (v) => String(typeof v === 'number' ? round2(v) : v).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
const bnMonth = (m) => `${BN_MONTHS[Number(String(m).slice(5, 7)) - 1] || m} ${bnNum(String(m).slice(0, 4))}`;

/* ===========================================================================
   কিস্তি — instalment sales.
   =========================================================================== */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/* Checks the instalment half of a sale. Returns { error } or the plan's
   fields. `payable` is the cash price after the round-off; the instalment
   price may not be below it, and what is above it is the profit on credit.
   Must agree with the sale form's own checks in app.js. */
function validateInstallment(raw, { payable, date, customer_name, customer_contact }) {
  if (!customer_name) return { error: 'কিস্তিতে বিক্রির জন্য কাস্টমারের নাম দিতে হবে।' };
  if (!customer_contact) return { error: 'কিস্তিতে বিক্রির জন্য কাস্টমারের মোবাইল নং দিতে হবে।' };

  const total = round2(Number(raw.total_price));
  const down = raw.down_payment == null || String(raw.down_payment).trim() === '' ? 0 : round2(Number(raw.down_payment));
  const months = Number(raw.months);
  if (!Number.isFinite(total) || total <= 0) return { error: 'কিস্তির মোট দাম দিতে হবে।' };
  if (total < payable - PAID_EPSILON) {
    return { error: `কিস্তির মোট দাম নগদ দামের (${bnNum(payable)}) চেয়ে কম হতে পারে না।` };
  }
  if (!Number.isFinite(down) || down < 0) return { error: 'ডাউন পেমেন্ট শূন্য বা তার বেশি হতে হবে।' };
  if (down >= total - PAID_EPSILON) return { error: 'ডাউন পেমেন্ট কিস্তির মোট দামের চেয়ে কম হতে হবে — নাহলে এটা নগদ বিক্রি।' };
  if (!Number.isInteger(months) || months < 1 || months > 60) return { error: 'কিস্তির মাস ১ থেকে ৬০-এর মধ্যে হতে হবে।' };

  const rest = round2(total - down);
  const auto = Math.ceil(rest / months);
  const monthly = raw.monthly_amount == null || String(raw.monthly_amount).trim() === '' ? auto : round2(Number(raw.monthly_amount));
  if (!Number.isFinite(monthly) || monthly <= 0) return { error: 'মাসিক কিস্তি শূন্যের বেশি হতে হবে।' };
  // Every instalment but the last is the monthly figure, and the last is
  // what is left — which has to be more than nothing and no more than it.
  if (monthly * months < rest - PAID_EPSILON) {
    return { error: `${bnNum(months)} মাসে ${bnNum(monthly)} করে দিলে বাকি ${bnNum(rest)} শোধ হয় না।` };
  }
  if (monthly * (months - 1) >= rest - PAID_EPSILON) {
    return { error: `মাসিক কিস্তি ${bnNum(monthly)} হলে ${bnNum(months)} মাস লাগে না — মাস কমান বা কিস্তি কমান।` };
  }

  const start = String(raw.start_date || date || todayLocal());
  if (!DATE_PATTERN.test(start)) return { error: 'কিস্তি শুরুর তারিখ সঠিক নয়।' };
  const dueDay = raw.due_day == null || String(raw.due_day).trim() === '' ? Number(start.slice(8, 10)) : Number(raw.due_day);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return { error: 'কিস্তির তারিখ (মাসের দিন) ১ থেকে ৩১-এর মধ্যে হতে হবে।' };

  return {
    total_price: total,
    down_payment: down,
    months,
    monthly_amount: monthly,
    start_date: start,
    due_day: dueDay,
    guarantor_name: String(raw.guarantor_name ?? '').trim().slice(0, 80) || null,
    guarantor_contact: String(raw.guarantor_contact ?? '').trim().slice(0, 30) || null,
  };
}

// A plan with what has been paid on it, inside the caller's transaction.
async function planMoney(q, planId) {
  const plan = await q.get(`SELECT * FROM installment_plans WHERE id = ?`, [planId]);
  if (!plan) return null;
  const row = await q.get(`SELECT COALESCE(SUM(amount), 0) AS paid FROM installment_payments WHERE plan_id = ?`, [planId]);
  const paid = round2(Number(row.paid));
  const balance = Math.max(0, round2(Number(plan.total_price) - Number(plan.down_payment) - paid));
  return { plan, paid, balance };
}

// Opens or closes a plan to match its balance — closed exactly when paid off.
async function syncPlanStatus(q, planId) {
  const m = await planMoney(q, planId);
  if (!m) return null;
  if (m.balance <= PAID_EPSILON && m.plan.status !== 'closed') {
    await q.run(`UPDATE installment_plans SET status = 'closed', closed_date = ? WHERE id = ?`, [todayLocal(), planId]);
  } else if (m.balance > PAID_EPSILON && m.plan.status === 'closed') {
    await q.run(`UPDATE installment_plans SET status = 'running', closed_date = NULL WHERE id = ?`, [planId]);
  }
  return planMoney(q, planId);
}

// API: Record a Sale — one invoice, any number of items
//
// The time of sale is stamped here, not sent by the browser. The form used to
// carry a time field pre-filled when the page loaded, which went stale the
// moment the dashboard sat open — open at 9am, sell at 3pm, invoice said 09:00.
// A client value is ignored outright rather than used as a fallback: the browser
// is the untrustworthy source here, and a PC with a wrong clock should not be
// able to stamp an invoice.
app.post('/api/sales', async (req, res) => {
  const body = req.body || {};

  const customer_name = String(body.customer_name ?? '').trim();
  const customer_contact = String(body.customer_contact ?? '').trim() || null;
  const customer_address = String(body.customer_address ?? '').trim().slice(0, 200) || null;
  // date is NOT NULL; fall back to the shop's own calendar date, not the server's.
  const date = body.date || todayLocal();
  const comment = String(body.comment ?? '').trim() || null;

  // A page cached from before multi-item invoices posts a single item at the top
  // level. Treat it as a one-line invoice rather than rejecting a sale from a
  // shop that has not reloaded.
  const rawItems = Array.isArray(body.items)
    ? body.items
    : [{ item_name: body.item_name, quantity: body.quantity, total_price: body.total_price }];

  if (rawItems.length === 0) return res.status(400).json({ error: 'মেমোতে অন্তত একটি পণ্য যোগ করুন।' });
  if (rawItems.length > 100) return res.status(400).json({ error: 'একটি মেমোতে সর্বোচ্চ ১০০টি পণ্য থাকতে পারে।' });

  const items = [];
  for (const [i, raw] of rawItems.entries()) {
    const item_name = String(raw?.item_name ?? '').trim();
    const quantity = Number(raw?.quantity);
    const total_price = Number(raw?.total_price);
    const n = i + 1;
    if (!item_name) return res.status(400).json({ error: `${n} নম্বর পণ্য: নাম দিতে হবে।` });
    // Only "a positive number" here: whether 2.5 is allowed depends on the
    // product's unit, which is checked in the transaction once it is known.
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return res.status(400).json({ error: `${n} নম্বর পণ্য (${item_name}): পরিমাণ শূন্যের বেশি হতে হবে।` });
    }
    if (!Number.isFinite(total_price) || total_price < 0) {
      return res.status(400).json({ error: `${n} নম্বর পণ্য (${item_name}): টাকা শূন্য বা তার বেশি হতে হবে।` });
    }

    /* The piece's own serial / IMEI. Only serial-tracked products need one —
       that is checked in the transaction below, where the product is known —
       and an older cached page does not send the field at all. See
       SERIAL_PATTERN for the character set. */
    const serial_no = String(raw?.serial_no ?? '').trim() || null;
    if (serial_no && !SERIAL_PATTERN.test(serial_no)) {
      return res.status(400).json({ error: `${n} নম্বর পণ্য (${item_name}): সিরিয়াল হতে হবে ${SERIAL_RULE}।` });
    }

    // Set by the till's "Sell anyway" on a serial that was never received —
    // a unit the shop had before it started scanning serials in.
    const serial_override = raw?.serial_override === true;

    // Only used for an item that is not in inventory; a known product's own
    // unit always wins.
    const unit = normalizeUnit(raw?.unit);

    items.push({ item_name, quantity, total_price, serial_no, serial_override, unit });
  }

  /* One serial identifies one piece, so the same one twice on a single invoice
     is always a mis-scan — usually the scanner firing twice on one label. Caught
     here rather than only on the client, since the client is where a stale page
     would have skipped the check. Serials sold on *earlier* invoices are checked
     against product_serials inside the transaction; a returned piece is back to
     available there, which is how it gets resold. */
  const seenSerials = new Map();
  for (const [i, item] of items.entries()) {
    if (!item.serial_no) continue;
    const key = item.serial_no.toLowerCase();
    if (seenSerials.has(key)) {
      return res.status(400).json({
        error: `সিরিয়াল ${item.serial_no} ${seenSerials.get(key)} আর ${i + 1} নম্বর পণ্য দুটোতেই আছে। প্রতিটি পিসের সিরিয়াল আলাদা।`,
      });
    }
    seenSerials.set(key, i + 1);
  }

  // Validated against the invoice's own total, which is only known now that
  // every line has been parsed.
  const invoiceTotal = items.reduce((sum, item) => sum + item.total_price, 0);

  // The round-off, 1010 → 1000. Anyone at the till may give it.
  const discount = body.discount == null || String(body.discount).trim() === '' ? 0 : Number(body.discount);
  if (!Number.isFinite(discount) || discount < 0) {
    return res.status(400).json({ error: 'ছাড় শূন্য বা তার বেশি সংখ্যা হতে হবে।' });
  }
  if (discount > invoiceTotal + PAID_EPSILON) {
    return res.status(400).json({ error: `ছাড় মেমোর মোট (${invoiceTotal.toFixed(2)})-এর বেশি হতে পারে না।` });
  }
  const payable = round2(invoiceTotal - discount);

  /* What the customer handed over. It may be more than this invoice when they
     are also paying off earlier dues — that ceiling is only known inside the
     transaction, so here it is checked as a number and nothing more. */
  const received = validatePaidAmount(body.paid_amount, Infinity);
  if (received.error) return res.status(400).json({ error: received.error });
  const method = validatePaymentMethod(body.payment_method);
  if (method.error) return res.status(400).json({ error: method.error });

  // A sale on কিস্তি. null for an ordinary sale.
  let installment = null;
  if (body.installment) {
    const plan = validateInstallment(body.installment, { payable, date, customer_name, customer_contact });
    if (plan.error) return res.status(400).json({ error: plan.error });
    installment = plan;
  }

  /* All or nothing. An invoice whose third line failed must not leave the first
     two recorded and their stock deducted — the shop would be short on stock
     with no receipt to show for it. Nor may a serial be marked sold on an
     invoice that then fails. */
  try {
    const invoiceId = await inWriteTx(async (q) => {
      const time = nowLocalTime();

      /* The customer's earlier receipts still owing money, read before this
         one exists. Their total is printed as Previous Balance. Money handed
         over beyond this invoice pays them off, oldest first. */
      // An instalment sale takes only its down payment at the counter and
      // touches no older receipt, so it carries no Previous Balance either.
      const owing = installment
        ? []
        : (await customerInvoices(q, customer_name, customer_contact)).filter((m) => m.due > PAID_EPSILON);
      const previousDue = installment ? null : round2(owing.reduce((sum, m) => sum + m.due, 0));

      let paidHere = installment ? installment.down_payment : received.paid_amount;
      let extra = 0;
      if (paidHere !== null && !installment) {
        if (paidHere > payable + previousDue + PAID_EPSILON) {
          throw new Refusal(
            400,
            previousDue > 0
              ? `নেওয়া টাকা এই মেমো (${payable.toFixed(2)}) আর আগের বাকি (${previousDue.toFixed(2)}) মিলিয়ে তার বেশি হতে পারে না।`
              : `পরিশোধের টাকা মেমোর মোট (${payable.toFixed(2)})-এর বেশি হতে পারে না।`
          );
        }
        extra = Math.max(0, round2(paidHere - payable));
        paidHere = Math.min(paidHere, payable);
      }

      // How much of the extra the older receipts can take, oldest first. Paid
      // to them below, once this invoice exists for the history to point at.
      const plan = [];
      let applied = 0;
      for (const m of owing) {
        if (extra - applied <= PAID_EPSILON) break;
        const give = round2(Math.min(m.due, extra - applied));
        plan.push({ m, give });
        applied = round2(applied + give);
      }

      const invoice = await q.run(
        `INSERT INTO invoices (customer_name, customer_contact, customer_address, date, sale_time, comment, paid_amount, payment_method, sold_by,
                               discount, previous_due, applied_to_previous, sale_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        // sold_by comes from the session, never the request: the till cannot
        // put someone else's name on a sale.
        [customer_name, customer_contact, customer_address, date, time, comment, paidHere, method.payment_method, displayName(req.user),
          round2(discount), previousDue, applied, installment ? 'installment' : null]
      );
      const invoiceId = invoice.lastID;

      if (installment) {
        await q.run(
          `INSERT INTO installment_plans (invoice_id, customer_name, customer_contact, customer_address, guarantor_name, guarantor_contact,
                                          cash_price, total_price, down_payment, months, monthly_amount, start_date, due_day, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [invoiceId, customer_name, customer_contact, customer_address, installment.guarantor_name, installment.guarantor_contact,
            payable, installment.total_price, installment.down_payment, installment.months, installment.monthly_amount,
            installment.start_date, installment.due_day, displayName(req.user)]
        );
      }

      for (const { m, give } of plan) {
        await q.run(`UPDATE invoices SET paid_amount = ? WHERE id = ?`, [round2(m.paidIn + give), m.id]);
        await recordDuePayment(q, {
          invoiceId: m.id, amount: give, dueBefore: m.due, dueAfter: m.due - give,
          kind: 'sale_overpay', sourceInvoiceId: invoiceId, user: req.user,
        });
      }

      for (const [i, item] of items.entries()) {
        const n = i + 1;
        /* Snapshot what the product was worth at this moment.

           Exact match, not COLLATE NOCASE, because the stock decrement below
           matches exactly too — two different notions of "the same product" in
           one request would let a line inherit a cost while never reducing stock.

           An item that is not in inventory leaves all three NULL, which is a real
           path: the item field is free text. NULL renders as no warranty line and
           excludes the line from profit, which is right — the shop cannot cost, or
           honour a warranty on, something it has no record of. */
        const product = await q.get(
          `SELECT id, item_name, cost_price, selling_price, warranty_months, track_serial, unit
             FROM inventory WHERE item_name = ?`,
          [item.item_name]
        );
        /* A serial or barcode in the item name is a scan that landed in the
           "add by name" box. Sold as free text it carries no cost, so no
           profit, takes no stock and leaves the unit unsold — receipt #291. */
        if (!product) {
          const asSerial = SERIAL_PATTERN.test(item.item_name) && await findSerial(q, item.item_name);
          if (asSerial) {
            throw new Refusal(400,
              `${n} নম্বর পণ্য: ${item.item_name} হলো ${asSerial.item_name || 'একটি পণ্যের'} সিরিয়াল, পণ্যের নাম নয়। এটা সিরিয়ালের ঘরে দিন।`);
          }
          const owner = await q.get(`SELECT item_name FROM inventory WHERE barcode = ? COLLATE NOCASE`, [item.item_name]);
          if (owner) {
            throw new Refusal(400, `${n} নম্বর পণ্য: ${item.item_name} হলো ${owner.item_name}-এর বারকোড, পণ্যের নাম নয়।`);
          }
        }
        const tracked = Boolean(product && Number(product.track_serial) === 1);

        const unit = product ? normalizeUnit(product.unit) : item.unit;
        const quantity = validQty(item.quantity, unit);
        if (quantity === null) throw new Refusal(400, `Item ${n} (${item.item_name}): ${qtyRule(unit)}.`);
        item.quantity = quantity;

        /* A serial-tracked unit has to be one the shop actually holds. Checked
           before the line is written so the refusal can say exactly why.
           Untracked goods skip all of this — a cable sells as it always has. */
        let serialRow = null;
        let serialCode = item.serial_no;
        if (tracked) {
          if (item.quantity !== 1) {
            throw new Refusal(400, `${n} নম্বর পণ্য (${item.item_name}): প্রতি লাইনে একটি পিস — প্রতিটির সিরিয়াল আলাদা।`);
          }
          if (!serialCode) {
            throw new Refusal(400, `${n} নম্বর পণ্যের (${item.item_name}) সিরিয়াল দিতে হবে।`);
          }
          serialRow = await findSerial(q, serialCode);
          const clash = serialClash(serialRow, product, { forSale: true });
          if (clash) throw new Refusal(409, `Item ${n}: ${clash}`);
          if (!serialRow && !item.serial_override) {
            throw new Refusal(
              409,
              `${n} নম্বর পণ্য: ${serialCode} ${product.item_name}-এর স্টকে নেই। লেবেল দেখুন, অথবা "তবুও বিক্রি করুন" ব্যবহার করুন।`
            );
          }
          if (!serialRow) await refuseProductBarcode(q, serialCode);
          // Printed as registered, so the receipt matches the stock record even
          // when the scanner read the label in a different case.
          if (serialRow) serialCode = serialRow.serial_no;
        }

        // Customer, date and time are repeated on each line so the sales table
        // still reads sensibly on its own; the invoice row is the source of truth.
        // The comment belongs to the invoice only.
        const line = await q.run(
          `INSERT INTO sales (invoice_id, line_no, customer_name, customer_contact, item_name,
                              quantity, total_price, date, sale_time,
                              warranty_months, cost_price, list_price, serial_no, unit)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            invoiceId,
            n,
            customer_name,
            customer_contact,
            item.item_name,
            item.quantity,
            item.total_price,
            date,
            time,
            product ? product.warranty_months : null,
            product ? product.cost_price : null,
            product ? product.selling_price : null,
            serialCode,
            unit,
          ]
        );

        if (!tracked) {
          // Matches on the exact item_name; a name that is not in stock silently
          // decrements nothing, which is long-standing behaviour (see README).
          await q.run(`UPDATE inventory SET quantity = quantity - ? WHERE item_name = ?`, [item.quantity, item.item_name]);
          continue;
        }

        // Sell anyway: the unit was on the shelf before serials were scanned
        // in, so it is received and sold in the same breath.
        const serialId = serialRow
          ? serialRow.id
          : await registerSerial(q, product, serialCode, { note: 'বিক্রির সময় যোগ হয়েছে (তবুও বিক্রি)' });

        // Guarded on status as well, so two tills selling the same unit at
        // once cannot both succeed — the second finds nothing to update.
        const sold = await q.run(
          `UPDATE product_serials SET status = 'sold', sale_id = ?, invoice_id = ?
            WHERE id = ? AND status = 'available'`,
          [line.lastID, invoiceId, serialId]
        );
        if (sold.changes !== 1) throw new Refusal(409, `${n} নম্বর পণ্য: ${serialCode} এইমাত্র বিক্রি হয়েছে।`);
        await logSerialEvent(q, { serial_id: serialId, event: 'sold', invoice_id: invoiceId });
        await syncSerialStock(q, product.id);
      }
      return invoiceId;
    });
    res.json({ id: invoiceId });
  } catch (err) {
    if (err instanceof Refusal) return res.status(err.status).json({ error: err.message });
    res.status(400).json({ error: err.message });
  }
});

/* API: Record Dealer Purchase — the shop's product-entry path for goods that
   are counted, not serial-numbered.

   This is where stock comes in, so it is also where prices are set: the form
   takes a buying price and a selling price per unit, and both are written onto
   the product — see upsertPurchasedProduct(). total_cost stays the stored
   figure on dealer_purchases, derived here from quantity × buying price so
   there is one source of truth.

   Serial-tracked products come in through POST /api/serials/receive instead,
   one scan per unit, and are refused here: a typed quantity of fans would add
   stock no serial stands behind. */
app.post('/api/dealer', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const dealer = String(body.dealer_name ?? '').trim();
  const qty = Number(body.quantity);

  if (!dealer) return res.status(400).json({ error: 'ডিলারের নাম দিতে হবে।' });
  if (!String(body.item_name ?? '').trim()) return res.status(400).json({ error: 'পণ্যের নাম দিতে হবে।' });
  // Whole or fractional depends on the product's unit — checked against it in
  // upsertPurchasedProduct().
  if (!Number.isFinite(qty) || qty <= 0) {
    return res.status(400).json({ error: 'পরিমাণ শূন্যের বেশি হতে হবে।' });
  }

  // A page cached from before per-unit prices still posts total_cost and no
  // prices. Derive the unit cost from it rather than rejecting the purchase of
  // a shop that has not reloaded yet.
  const fields = { ...body };
  if (!Number.isFinite(Number(body.cost_price)) && Number.isFinite(Number(body.total_cost))) {
    fields.cost_price = Number(body.total_cost) / qty;
  }

  try {
    const id = await inWriteTx(async (q) => {
      const tracked = await q.get(`SELECT item_name FROM inventory WHERE item_name = ? AND track_serial = 1`, [
        String(body.item_name).trim(),
      ]);
      if (tracked) {
        throw new Refusal(409, `${tracked.item_name} সিরিয়ালওয়ালা পণ্য — পরিমাণ না লিখে প্রতিটি পিসের সিরিয়াল দিন।`);
      }
      const { product, cost } = await upsertPurchasedProduct(q, fields, qty);
      const purchase = await q.run(
        `INSERT INTO dealer_purchases (dealer_name, item_name, quantity, total_cost, date) VALUES (?, ?, ?, ?, ?)`,
        [dealer, product.item_name, qty, cost * qty, body.date || todayLocal()]
      );
      return purchase.lastID;
    });
    res.json({ id });
  } catch (err) {
    if (err instanceof Refusal) return res.status(err.status).json({ error: err.message });
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'এই বারকোড অন্য পণ্যে ব্যবহার হয়েছে।' });
    }
    res.status(400).json({ error: err.message });
  }
});

/* ===========================================================================
   Serial / IMEI stock

   Receiving is one scan per unit, saved the moment it is scanned: there is no
   batch to lose if the browser closes, and no "Finish" to forget. The dealer
   purchase row for the batch is created by the first scan and grows by one
   with each one after, so the purchase history always matches what was
   actually scanned in.
   =========================================================================== */

/* API: Receive one unit.

   Two callers:
     - the Dealer Purchase form: dealer_name + the product's details, exactly
       as POST /api/dealer takes them, plus purchase_id from the previous scan
       of the same batch (absent on the first);
     - the product screen: product_id only, no dealer — the units the shop
       already had before it began scanning serials in. No purchase is
       recorded for those; they were bought long ago. */
app.post('/api/serials/receive', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const code = String(body.serial_no ?? '').trim();
  if (!code) return res.status(400).json({ error: 'সিরিয়াল নম্বর দিন।' });
  if (!SERIAL_PATTERN.test(code)) return res.status(400).json({ error: `সিরিয়াল হতে হবে ${SERIAL_RULE}।` });

  const dealer = String(body.dealer_name ?? '').trim();
  const productId = Number(body.product_id);
  if (!dealer && !productId) return res.status(400).json({ error: 'ডিলারের নাম দিতে হবে।' });

  try {
    const out = await inWriteTx(async (q) => {
      let product;
      let cost = null;
      if (dealer) {
        ({ product, cost } = await upsertPurchasedProduct(q, body, 0));
      } else {
        product = await q.get(`SELECT * FROM inventory WHERE id = ?`, [productId]);
        if (!product) throw new Refusal(404, 'এই পণ্যটি আর নেই।');
      }
      // A cut length of cable has no serial, and a tracked product's stock is
      // a count of units — the two cannot both be true.
      if (normalizeUnit(product.unit) === 'meter') {
        throw new Refusal(409, `${product.item_name} মিটারে বিক্রি হয়, তাই সিরিয়াল রাখা যায় না।`);
      }

      const clash = serialClash(await findSerial(q, code), product, { forSale: false });
      if (clash) throw new Refusal(409, clash);
      await refuseProductBarcode(q, code);

      let purchaseId = null;
      if (dealer) {
        const date = body.date || todayLocal();
        const prior = Number(body.purchase_id)
          ? await q.get(`SELECT * FROM dealer_purchases WHERE id = ?`, [Number(body.purchase_id)])
          : null;
        // Only the same batch keeps growing. A different product, dealer or
        // date starts a new purchase row, so none can absorb another's units.
        if (prior && prior.item_name === product.item_name && prior.dealer_name === dealer && prior.date === date) {
          await q.run(`UPDATE dealer_purchases SET quantity = quantity + 1, total_cost = total_cost + ? WHERE id = ?`, [
            cost,
            prior.id,
          ]);
          purchaseId = prior.id;
        } else {
          const r = await q.run(
            `INSERT INTO dealer_purchases (dealer_name, item_name, quantity, total_cost, date) VALUES (?, ?, 1, ?, ?)`,
            [dealer, product.item_name, cost, date]
          );
          purchaseId = r.lastID;
        }
      }

      const serialId = await registerSerial(q, product, code, { purchase_id: purchaseId });
      await syncSerialStock(q, product.id);
      return {
        purchase_id: purchaseId,
        serial: await q.get(`SELECT * FROM product_serials WHERE id = ?`, [serialId]),
        product: await q.get(`SELECT * FROM inventory WHERE id = ?`, [product.id]),
      };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* API: Undo a mis-scanned unit.

   Only while it is still on the shelf: a sold unit is on a customer's receipt
   and comes back through a return, never by being deleted. The unit's batch
   shrinks by one at that batch's own unit price, and a batch left empty goes
   with it. Nothing is kept of the serial — it never really arrived.

   If that was the product's last serial of any status, the product goes back
   to being untracked with the count it had before, so a cable given a serial
   by mistake is not stuck asking for serials at the till forever. */
app.delete('/api/serials/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  try {
    const product = await inWriteTx(async (q) => {
      const unit = await q.get(`SELECT * FROM product_serials WHERE id = ?`, [id]);
      if (!unit) throw new Refusal(404, 'এই সিরিয়াল তালিকায় নেই।');
      if (unit.status === 'sold') {
        throw new Refusal(409, `${unit.serial_no} বিক্রি হয়ে গেছে। স্টকে ফেরাতে "ফেরত" ব্যবহার করুন।`);
      }
      // Remove is for a mis-scan. A faulty unit really exists, and has a sale
      // and a return behind it that its history must keep.
      if (unit.status !== 'available') {
        throw new Refusal(409, `${unit.serial_no} ${SERIAL_STATUS_TEXT[unit.status] || unit.status}, তাই এর ইতিহাস আছে। এটা সরানো যাবে না।`);
      }

      if (unit.purchase_id) {
        const batch = await q.get(`SELECT * FROM dealer_purchases WHERE id = ?`, [unit.purchase_id]);
        if (batch && Number(batch.quantity) > 1) {
          await q.run(
            `UPDATE dealer_purchases SET quantity = quantity - 1, total_cost = total_cost - total_cost / quantity WHERE id = ?`,
            [batch.id]
          );
        } else if (batch) {
          await q.run(`DELETE FROM dealer_purchases WHERE id = ?`, [batch.id]);
        }
      }

      await q.run(`DELETE FROM serial_events WHERE serial_id = ?`, [id]);
      await q.run(`DELETE FROM product_serials WHERE id = ?`, [id]);
      const left = await q.get(`SELECT COUNT(*) AS n FROM product_serials WHERE product_id = ?`, [unit.product_id]);
      if (Number(left.n) === 0) {
        await q.run(
          `UPDATE inventory SET track_serial = 0, quantity = COALESCE(pre_serial_quantity, 0), pre_serial_quantity = NULL
            WHERE id = ?`,
          [unit.product_id]
        );
      } else {
        await syncSerialStock(q, unit.product_id);
      }
      return q.get(`SELECT * FROM inventory WHERE id = ?`, [unit.product_id]);
    });
    res.json({ success: true, product: product ?? null });
  } catch (err) {
    sendFailure(res, err);
  }
});

// API: What is this serial? One lookup per till scan, so the cashier hears
// the answer before the invoice is saved rather than after.
app.get('/api/serials/lookup', async (req, res) => {
  const code = String(req.query.code ?? '').trim();
  if (!code) return res.status(400).json({ error: 'সিরিয়াল নম্বর দিন।' });
  try {
    const found = await findSerial({ get }, code);
    if (!found) return res.status(404).json({ error: `${code} তালিকায় নেই।` });
    res.json(found);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* API: The Serial / IMEI list — search, filter, page.

   Server-side rather than shipped with /api/data: a shop that has sold phones
   for a year has thousands of serials, and the dashboard does not need any of
   them to load. */
app.get('/api/serials', async (req, res) => {
  const where = [];
  const args = [];
  const q = String(req.query.q ?? '').trim();
  if (q) {
    where.push(`(ps.serial_no LIKE ? OR i.item_name LIKE ? OR v.customer_name LIKE ?)`);
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (Number(req.query.product_id)) {
    where.push(`ps.product_id = ?`);
    args.push(Number(req.query.product_id));
  }
  if (['available', 'sold', 'defective', 'at_supplier', 'written_off', 'exchanged', 'returned_to_dealer'].includes(req.query.status)) {
    where.push(`ps.status = ?`);
    args.push(req.query.status);
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const from = `FROM product_serials ps
                LEFT JOIN inventory i ON i.id = ps.product_id
                LEFT JOIN invoices v ON v.id = ps.invoice_id
                LEFT JOIN dealer_purchases d ON d.id = ps.purchase_id
                ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
  try {
    const [rows, count] = await Promise.all([
      all(
        `SELECT ps.*, i.item_name, v.customer_name, v.customer_contact, v.date AS sold_date, d.dealer_name
           ${from}
          ORDER BY ps.id DESC LIMIT ? OFFSET ?`,
        [...args, limit, offset]
      ),
      get(`SELECT COUNT(*) AS n ${from}`, args),
    ]);
    res.json({ rows, total: Number(count.n) });
  } catch (err) {
    sendFailure(res, err);
  }
});

// API: Everything that has happened to one unit, oldest first.
app.get('/api/serials/:id/history', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const unit = await get(
      `SELECT ps.*, i.item_name FROM product_serials ps LEFT JOIN inventory i ON i.id = ps.product_id WHERE ps.id = ?`,
      [id]
    );
    if (!unit) return res.status(404).json({ error: 'এই সিরিয়াল তালিকায় নেই।' });
    const events = await all(
      `SELECT e.*, v.customer_name, v.customer_contact, d.dealer_name
         FROM serial_events e
         LEFT JOIN invoices v ON v.id = e.invoice_id
         LEFT JOIN dealer_purchases d ON d.id = e.purchase_id
        WHERE e.serial_id = ?
        ORDER BY e.id`,
      [id]
    );
    res.json({ serial: unit, events });
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Returns

   Goods coming back from a customer, full or partial, with or without a
   serial. One return is one dated record against one invoice, carrying every
   line that came back and the cash handed over the counter for it. The
   invoice itself is never edited — see the returns table in setup().
   =========================================================================== */

const round2 = (n) => Math.round(n * 100) / 100;

/* An invoice's money after any returns, in the one shape the client mirrors
   (invoiceNet / invoicePaid / invoiceDue in app.js):

     net  = what the lines came to, less what came back
     paid = what the customer has handed over, less what was refunded

   A NULL paid_amount is an invoice from before dues were tracked, read as
   settled in full — the same reading the client gives it. */
// Everything invoiceMoney() needs, one row per invoice, in a single query so a
// customer with a long history costs one round trip, not four per receipt.
const MONEY_SQL = `
  SELECT v.id, v.paid_amount, v.discount, v.sale_type,
         (SELECT COALESCE(SUM(total_price), 0) FROM sales WHERE invoice_id = v.id) AS gross,
         (SELECT COALESCE(SUM(rl.amount), 0) FROM return_lines rl JOIN returns r ON r.id = rl.return_id
           WHERE r.invoice_id = v.id) AS back,
         (SELECT COALESCE(SUM(refund_amount), 0) FROM returns WHERE invoice_id = v.id) AS refunded
    FROM invoices v`;

/* The money on one MONEY_SQL row. net is clamped at zero: a fully returned
   invoice with a round-off must not owe the customer the round-off as well.
   paidIn is everything handed over, refunds not taken off — what paid_amount
   stores. */
function moneyOf(row) {
  const gross = Number(row.gross);
  const back = Number(row.back);
  const discount = Number(row.discount || 0);
  const refunded = Number(row.refunded);
  const net = Math.max(0, gross - back - discount);
  const paidIn = row.paid_amount == null ? gross - discount : Number(row.paid_amount);
  const paid = paidIn - refunded;
  // An instalment invoice owes nothing here: its balance is the plan's.
  const installment = row.sale_type === 'installment';
  const due = installment ? 0 : Math.max(0, round2(net - paid));
  return { id: Number(row.id), gross, back, discount, refunded, net, paidIn, paid, due, installment };
}

async function invoiceMoney(q, invoiceId) {
  const row = await q.get(`${MONEY_SQL} WHERE v.id = ?`, [invoiceId]);
  return row ? moneyOf(row) : null;
}

/* The earlier receipts of the customer named on a sale, oldest first, with
   their money. Identity mirrors the Customers page (app.js, get customers): a
   phone number is the customer whatever the name was typed as; without one,
   the name is, among receipts that have no phone either. A walk-in with
   neither has no history. */
async function customerInvoices(q, name, contact) {
  if (contact) return (await q.all(`${MONEY_SQL} WHERE v.customer_contact = ? ORDER BY v.id`, [contact])).map(moneyOf);
  if (!name) return [];
  return (await q.all(
    `${MONEY_SQL} WHERE (v.customer_contact IS NULL OR v.customer_contact = '') AND v.customer_name = ? COLLATE NOCASE ORDER BY v.id`,
    [name]
  )).map(moneyOf);
}

// Who customerInvoices() would take a receipt to belong to, as one string —
// the same key the Customers page builds. null is a walk-in.
function customerKey(name, contact) {
  const c = String(contact ?? '').trim();
  const n = String(name ?? '').trim();
  return c ? `c:${c}` : n ? `n:${n.toLowerCase()}` : null;
}

/* Appends one due_payments row, inside the caller's transaction — the same one
   that moved paid_amount, so the history and the receipt cannot disagree.
   Takes the customer from the receipt as it stands. */
async function recordDuePayment(q, { invoiceId, amount, dueBefore, dueAfter, kind, sourceInvoiceId = null, user, note = null }) {
  const inv = await q.get(`SELECT customer_name, customer_contact FROM invoices WHERE id = ?`, [invoiceId]);
  await q.run(
    `INSERT INTO due_payments (invoice_id, customer_name, customer_contact, amount, due_before, due_after, kind,
                               source_invoice_id, collected_by, date, time, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [invoiceId, inv?.customer_name ?? null, inv?.customer_contact ?? null, round2(amount), round2(dueBefore), round2(dueAfter),
      kind, sourceInvoiceId, displayName(user), todayLocal(), nowLocalTime(), note]
  );
}

/* Records one return against `invoiceId`, inside the caller's transaction.
   `lines` is [{ sale_id, quantity, condition }]. Returns { id, refund_amount }.

   Per line, in the same breath as the return row:
     - a unit with a serial goes back to 'available' (good) or 'defective'
       (faulty), is unlinked from the sale, and gets a history event;
     - goods without one go back into quantity (good) or defective_quantity
       (faulty) on the product of the same name — the same exact-name match
       the sale used to take them out.

   Nothing here can return more than was sold: each line's earlier returns are
   read inside the same write transaction, so two returns racing each other
   cannot both take the last unit. */
async function recordReturn(q, invoiceId, rawLines, reason) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) throw new Refusal(400, 'ফেরতের জন্য অন্তত একটি পণ্য বেছে নিন।');
  if (rawLines.length > 100) throw new Refusal(400, 'একবারে সর্বোচ্চ ১০০টি লাইন ফেরত নেওয়া যায়।');

  const money = await invoiceMoney(q, invoiceId);
  if (!money) throw new Refusal(404, 'এই মেমোটি আর নেই।');
  // The plan was agreed on these goods; taking one back would need the plan
  // renegotiated, which this does not do.
  if (money.installment) throw new Refusal(409, 'কিস্তির মেমোর পণ্য ফেরত নেওয়া যায় না।');

  const lines = [];
  const seen = new Set();
  for (const raw of rawLines) {
    const saleId = Number(raw?.sale_id);
    const condition = raw?.condition === 'faulty' ? 'faulty' : raw?.condition === 'good' ? 'good' : null;
    if (!Number.isInteger(saleId) || seen.has(saleId)) throw new Refusal(400, 'একবারের ফেরতে প্রতিটি পণ্য একবারই দেওয়া যাবে।');
    seen.add(saleId);

    const line = await q.get(`SELECT * FROM sales WHERE id = ? AND invoice_id = ?`, [saleId, invoiceId]);
    if (!line) throw new Refusal(400, `এই পণ্য মেমো #${invoiceId}-এ নেই।`);
    if (!condition) throw new Refusal(400, `${line.item_name}: ভালো না নষ্ট অবস্থায় ফেরত এসেছে বলুন।`);

    const prev = await q.get(
      `SELECT COALESCE(SUM(quantity), 0) AS qty, COALESCE(SUM(amount), 0) AS amount FROM return_lines WHERE sale_id = ?`,
      [saleId]
    );
    // Rounded, since a meter line returned in pieces leaves float dust behind.
    const left = round2(Number(line.quantity) - Number(prev.qty));
    const unit = normalizeUnit(line.unit);
    const quantity = validQty(raw?.quantity, unit);
    if (quantity === null) throw new Refusal(400, `${line.item_name}: ${qtyRule(unit)}.`);
    // Units already in the shop on an open warranty claim are not the
    // customer's to return; the claim has to be settled first.
    const held = await openClaimQty(q, saleId);
    if (held > 0 && quantity > left - held) {
      throw new Refusal(409, `${line.item_name}: ${held}টি খোলা ওয়ারেন্টি ক্লেইমে দোকানে আছে। আগে ক্লেইমের নিষ্পত্তি করুন।`);
    }
    if (quantity > left) {
      throw new Refusal(
        409,
        left > 0
          ? `${line.item_name}: ${line.quantity}টির মধ্যে শুধু ${left}টি ফেরত নেওয়া বাকি।`
          : `${line.item_name}: ${line.quantity}টিই আগে ফেরত এসেছে।`
      );
    }

    // The last units take whatever of the line's price is left, so rounding
    // on earlier partial returns can never leave a paisa stranded on it.
    const amount = quantity === left
      ? round2(Number(line.total_price) - Number(prev.amount))
      : round2((Number(line.total_price) * quantity) / Number(line.quantity));

    lines.push({ line, quantity, condition, amount, fullyBack: quantity === left });
  }

  // The customer gets back exactly what they have paid beyond the new total:
  // a fully paid invoice refunds the returned amount, one with money still
  // due has the due reduced first.
  // Clamped like moneyOf(): with everything back, the round-off is void too.
  const newNet = Math.max(0, money.gross - money.back - money.discount - lines.reduce((sum, l) => sum + l.amount, 0));
  const over = round2(money.paid - newNet);
  const refund = over > PAID_EPSILON ? over : 0;

  const date = todayLocal();
  const r = await q.run(
    `INSERT INTO returns (invoice_id, date, time, reason, refund_amount) VALUES (?, ?, ?, ?, ?)`,
    [invoiceId, date, nowLocalTime(), reason, refund]
  );
  const returnId = r.lastID;

  for (const { line, quantity, condition, amount, fullyBack } of lines) {
    // The unit sold on this line, if it carries a serial the shop tracks.
    const unit = await q.get(`SELECT * FROM product_serials WHERE sale_id = ? AND status = 'sold'`, [line.id]);

    await q.run(
      `INSERT INTO return_lines (return_id, sale_id, item_name, quantity, amount, cost_price, serial_id, serial_no, condition)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [returnId, line.id, line.item_name, quantity, amount, line.cost_price, unit?.id ?? null, unit?.serial_no ?? line.serial_no ?? null, condition]
    );

    if (unit) {
      await q.run(
        `UPDATE product_serials SET status = ?, sale_id = NULL, invoice_id = NULL WHERE id = ?`,
        [condition === 'good' ? 'available' : 'defective', unit.id]
      );
      const note = [condition === 'faulty' ? 'Faulty' : null, reason].filter(Boolean).join(' — ') || null;
      await logSerialEvent(q, { serial_id: unit.id, event: 'returned', invoice_id: invoiceId, note });
      await syncSerialStock(q, unit.product_id);
    } else {
      // track_serial = 0 only: a tracked product's stock is counted from its
      // serials, so adding to it by hand would be undone at the next count.
      await q.run(
        condition === 'good'
          ? `UPDATE inventory SET quantity = quantity + ? WHERE item_name = ? AND track_serial = 0`
          : `UPDATE inventory SET defective_quantity = defective_quantity + ? WHERE item_name = ? AND track_serial = 0`,
        [quantity, line.item_name]
      );
    }

    // Kept for the "(returned)" labels, which predate partial returns.
    if (fullyBack) await q.run(`UPDATE sales SET returned_date = ? WHERE id = ?`, [date, line.id]);
  }

  return { id: returnId, refund_amount: refund };
}

// API: Record a return against an invoice — any lines, any quantities.
app.post('/api/invoices/:id/returns', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'মেমো সঠিক নয়।' });
  const reason = String(req.body?.reason ?? '').trim().slice(0, 200) || null;
  try {
    const out = await inWriteTx((q) => recordReturn(q, id, req.body?.lines, reason));
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* API: One sold unit back, in good condition — what the serial list's Return
   button posted before returns had a dialog of their own. Kept so a page
   cached from then still records a proper return, refund and all. */
app.post('/api/serials/:id/return', async (req, res) => {
  const id = Number(req.params.id);
  const note = String(req.body?.note ?? '').trim().slice(0, 200) || null;
  try {
    const product = await inWriteTx(async (q) => {
      const unit = await q.get(`SELECT * FROM product_serials WHERE id = ?`, [id]);
      if (!unit) throw new Refusal(404, 'এই সিরিয়াল তালিকায় নেই।');
      if (unit.status !== 'sold') throw new Refusal(409, `${unit.serial_no} বিক্রি হয়নি — ফেরত নেওয়ার কিছু নেই।`);
      if (!unit.sale_id || !unit.invoice_id) throw new Refusal(409, `${unit.serial_no} কোনো মেমোর সাথে যুক্ত নয়।`);

      await recordReturn(q, unit.invoice_id, [{ sale_id: unit.sale_id, quantity: 1, condition: 'good' }], note);
      return q.get(`SELECT * FROM inventory WHERE id = ?`, [unit.product_id]);
    });
    res.json({ success: true, product: product ?? null });
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Warranty claims

   A faulty unit in, and — now or later — a replacement from stock out, the
   same unit handed back repaired, or handed back as not covered. No money
   moves and no sale is written, so a replacement can never show up as
   revenue. See the warranty_claims table in setup().
   =========================================================================== */

// The same month arithmetic as addMonths() in app.js, which prints the
// warranty on the receipt; the two must agree on when a warranty ends.
function addMonthsTo(dateStr, months) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  const n = Number(months);
  if (!m || months == null || !Number.isFinite(n) || n <= 0) return null;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(year, month, 0).getDate();
  const pad = (x) => String(x).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(Math.min(Number(m[3]), lastDay))}`;
}

// Units of a sale line sitting in the shop on claims not yet settled.
async function openClaimQty(q, saleId) {
  const row = await q.get(
    `SELECT COALESCE(SUM(quantity), 0) AS n FROM warranty_claims WHERE sale_id = ? AND status = 'open'`,
    [saleId]
  );
  return Number(row.n);
}

/* Hands a replacement out against an open claim and closes it as 'replaced'.
   A serial product needs `code`: an available unit of the same product, which
   goes out linked to the original sale line. Goods without serials come off
   the shelf count. Refuses rather than lets stock go below zero. */
async function giveReplacement(q, claim, line, product, code) {
  if (!product) throw new Refusal(409, `${line.item_name} স্টকের কোনো পণ্য নয়, তাই স্টক থেকে দেওয়া যাবে না।`);
  let replacement = { id: null, serial_no: null };

  if (Number(product.track_serial) === 1) {
    if (!code) throw new Refusal(400, `যে ${product.item_name} দিচ্ছেন তার সিরিয়াল দিন।`);
    if (!SERIAL_PATTERN.test(code)) throw new Refusal(400, `সিরিয়াল হতে হবে ${SERIAL_RULE}।`);
    const found = await findSerial(q, code);
    if (!found) throw new Refusal(409, `${code} স্টকে নেই। আগে "নতুন ক্রয়" বা পণ্যের এডিট পেজ থেকে যোগ করুন।`);
    const clash = serialClash(found, product, { forSale: true });
    if (clash) throw new Refusal(409, clash);

    const out = await q.run(
      `UPDATE product_serials SET status = 'sold', sale_id = ?, invoice_id = ?, claim_id = ?
        WHERE id = ? AND status = 'available'`,
      [line.id, line.invoice_id, claim.id, found.id]
    );
    if (out.changes !== 1) throw new Refusal(409, `${found.serial_no} এইমাত্র বিক্রি হয়েছে।`);
    const faulty = claim.faulty_serial_no ? ` for ${claim.faulty_serial_no}` : '';
    await logSerialEvent(q, {
      serial_id: found.id,
      event: 'replacement_out',
      invoice_id: line.invoice_id,
      note: `ওয়ারেন্টিতে বদল${faulty} — ক্লেইম #${claim.id}`,
    });
    await syncSerialStock(q, product.id);
    replacement = found;
  } else {
    const taken = await q.run(
      `UPDATE inventory SET quantity = quantity - ? WHERE id = ? AND quantity >= ?`,
      [claim.quantity, product.id, claim.quantity]
    );
    if (taken.changes !== 1) {
      throw new Refusal(409, `${claim.quantity}টি বদলে দেওয়ার মতো ${product.item_name} স্টকে নেই। বরং ক্লেইমটি খোলা রেখে সেভ করুন।`);
    }
  }

  await q.run(
    `UPDATE warranty_claims
        SET status = 'replaced', replacement_serial_id = ?, replacement_serial_no = ?, resolved_date = ?, resolved_time = ?
      WHERE id = ?`,
    [replacement.id, replacement.serial_no, todayLocal(), nowLocalTime(), claim.id]
  );
}

/* API: A customer brings a unit back under warranty.

   Body: { sale_id, quantity?, problem?, replace_now?, replacement_serial_no? }

   Serial lines claim the one unit the customer holds on that line — the
   original, or an earlier replacement. Other lines claim a quantity, up to
   what has not been returned or already claimed. An expired warranty is not
   refused: honouring one anyway is the shop's call, and the dialog warns. */
app.post('/api/warranty-claims', async (req, res) => {
  const body = req.body || {};
  const saleId = Number(body.sale_id);
  const problem = String(body.problem ?? '').trim().slice(0, 200) || null;
  const code = String(body.replacement_serial_no ?? '').trim() || null;
  try {
    const claim = await inWriteTx(async (q) => {
      const line = await q.get(`SELECT * FROM sales WHERE id = ?`, [saleId]);
      if (!line || !line.invoice_id) throw new Refusal(404, 'মেমোর এই লাইনটি আর নেই।');
      const product = await q.get(`SELECT * FROM inventory WHERE item_name = ?`, [line.item_name]);

      // The unit with the customer on this line, if serials are tracked.
      const unit = await q.get(`SELECT * FROM product_serials WHERE sale_id = ? AND status = 'sold'`, [line.id]);
      /* Without a tracked unit — goods with no serial, or a line sold before
         its product was serial-tracked — a quantity is claimed, up to what is
         still with the customer: not returned, and not already in on a claim. */
      let quantity = 1;
      if (!unit) {
        const back = await q.get(`SELECT COALESCE(SUM(quantity), 0) AS n FROM return_lines WHERE sale_id = ?`, [line.id]);
        const held = await openClaimQty(q, line.id);
        const free = Number(line.quantity) - Number(back.n) - held;
        quantity = body.quantity == null || body.quantity === '' ? 1 : Number(body.quantity);
        if (!Number.isInteger(quantity) || quantity < 1) throw new Refusal(400, 'পরিমাণ পূর্ণ সংখ্যা হতে হবে, ১ বা তার বেশি।');
        if (quantity > free) {
          throw new Refusal(
            409,
            free > 0
              ? `এই লাইনের ${line.item_name}-এর শুধু ${free}টি ক্লেইম করা যাবে।`
              : held
                ? `এই লাইনের ${line.item_name} আগেই খোলা ক্লেইমে দোকানে আছে।`
                : `এই লাইনের কোনো মাল আর কাস্টমারের কাছে নেই।`
          );
        }
      }

      const r = await q.run(
        `INSERT INTO warranty_claims (invoice_id, sale_id, item_name, quantity, faulty_serial_id, faulty_serial_no,
                                      date, time, problem, warranty_until, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
        [
          line.invoice_id, line.id, line.item_name, quantity,
          unit?.id ?? null, unit?.serial_no ?? line.serial_no ?? null,
          todayLocal(), nowLocalTime(), problem, addMonthsTo(line.date, line.warranty_months),
        ]
      );
      const claim = await q.get(`SELECT * FROM warranty_claims WHERE id = ?`, [r.lastID]);

      // The faulty unit comes in and is kept aside, not for sale.
      if (unit) {
        await q.run(
          `UPDATE product_serials SET status = 'defective', sale_id = NULL, invoice_id = NULL, claim_id = NULL WHERE id = ?`,
          [unit.id]
        );
        await logSerialEvent(q, {
          serial_id: unit.id,
          event: 'claimed',
          invoice_id: line.invoice_id,
          note: [`ওয়ারেন্টি ক্লেইম #${claim.id}`, problem].filter(Boolean).join(' — '),
        });
        await syncSerialStock(q, unit.product_id);
      } else if (product) {
        // For a tracked product this is a unit that never had its serial
        // registered; it is counted with the faulty serials — see faultyCount().
        await q.run(`UPDATE inventory SET defective_quantity = defective_quantity + ? WHERE id = ?`, [quantity, product.id]);
      }

      if (body.replace_now) await giveReplacement(q, claim, line, product, code);
      return q.get(`SELECT * FROM warranty_claims WHERE id = ?`, [claim.id]);
    });
    res.json(claim);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* API: Settle an open claim.

   Body: { action: 'replace' | 'repaired' | 'rejected', replacement_serial_no?, note? }

   'replace' hands out a unit from stock, as replace_now does above.
   'repaired' and 'rejected' both give the customer's own unit back — fixed,
   or as it was — so it leaves the faulty pile and is with them again. */
app.post('/api/warranty-claims/:id/resolve', async (req, res) => {
  const id = Number(req.params.id);
  const action = String(req.body?.action ?? '');
  const note = String(req.body?.note ?? '').trim().slice(0, 200) || null;
  const code = String(req.body?.replacement_serial_no ?? '').trim() || null;
  if (!['replace', 'repaired', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'বদল, মেরামত বা ওয়ারেন্টিতে পড়ে না — একটি বেছে নিন।' });
  }
  try {
    const claim = await inWriteTx(async (q) => {
      const claim = await q.get(`SELECT * FROM warranty_claims WHERE id = ?`, [id]);
      if (!claim) throw new Refusal(404, 'এই ক্লেইমটি আর নেই।');
      if (claim.status !== 'open') throw new Refusal(409, `ক্লেইম #${id}-এর আগেই নিষ্পত্তি হয়েছে।`);
      const line = await q.get(`SELECT * FROM sales WHERE id = ?`, [claim.sale_id]);
      if (!line) throw new Refusal(409, 'এই ক্লেইমের মেমো-লাইনটি আর নেই।');
      const product = await q.get(`SELECT * FROM inventory WHERE item_name = ?`, [line.item_name]);

      if (action === 'replace') {
        await giveReplacement(q, claim, line, product, code);
      } else {
        if (claim.faulty_serial_id) {
          const unit = await q.get(`SELECT * FROM product_serials WHERE id = ?`, [claim.faulty_serial_id]);
          if (!unit) throw new Refusal(409, `${claim.faulty_serial_no} আর তালিকায় নেই।`);
          if (unit.status !== 'defective') {
            throw new Refusal(409, `${unit.serial_no} আর নষ্ট মালের তালিকায় নেই, তাই ফেরত দেওয়া যাবে না।`);
          }
          await q.run(
            `UPDATE product_serials SET status = 'sold', sale_id = ?, invoice_id = ? WHERE id = ?`,
            [line.id, line.invoice_id, unit.id]
          );
          await logSerialEvent(q, {
            serial_id: unit.id,
            event: action === 'repaired' ? 'repaired' : 'claim_rejected',
            invoice_id: line.invoice_id,
            note: [`Claim #${id}`, note].filter(Boolean).join(' — '),
          });
          await syncSerialStock(q, unit.product_id);
        } else if (product) {
          await q.run(
            `UPDATE inventory SET defective_quantity = MAX(0, defective_quantity - ?) WHERE id = ?`,
            [claim.quantity, product.id]
          );
        }
        await q.run(
          `UPDATE warranty_claims SET status = ?, resolved_date = ?, resolved_time = ? WHERE id = ?`,
          [action, todayLocal(), nowLocalTime(), id]
        );
      }
      if (note) await q.run(`UPDATE warranty_claims SET resolution_note = ? WHERE id = ?`, [note, id]);
      return q.get(`SELECT * FROM warranty_claims WHERE id = ?`, [id]);
    });
    res.json(claim);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Faulty stock

   Where a faulty unit goes after it is kept aside: to the supplier, back into
   stock, or written off. A unit on the shelf can also be marked faulty —
   dropped, damaged in the shop. Each move is one stock_movements row; see the
   table in setup().
   =========================================================================== */

// A serial's status for each state, and back.
const STATE_STATUS = {
  stock: 'available', defective: 'defective', supplier: 'at_supplier', written_off: 'written_off',
  dealer_return: 'returned_to_dealer',
};
const STATUS_STATE = { available: 'stock', defective: 'defective', at_supplier: 'supplier' };

// The moves the shop can make, and the serial event each one writes.
const MOVES = {
  'stock>defective': 'marked_faulty',
  'defective>supplier': 'sent_to_supplier',
  'defective>stock': 'fixed_in_shop',
  'defective>written_off': 'written_off',
  'supplier>stock': 'back_from_supplier',
  'supplier>defective': 'back_from_supplier_faulty',
  'supplier>written_off': 'written_off',
  'stock>dealer_return': 'returned_to_dealer',
};

// The inventory column holding each state's count, for goods without serials.
const STATE_COLUMN = { stock: 'quantity', defective: 'defective_quantity', supplier: 'supplier_quantity' };

/* API: Move faulty stock on.

   Body, for a serial:  { serial_id, to_state, party?, note?, new_serial_no? }
   Body, for goods without serials:
                        { product_id, from_state, to_state, quantity, party?, note? }

   new_serial_no is for a supplier that sends back a different unit: the new
   one is received into stock and the old one is marked 'exchanged', which is
   not a loss — the shop is whole again.

   A return to the dealer names the dealer as party, and may carry a date: a
   return made before this screen existed is recorded on the day it really
   happened. Never a future one. */
app.post('/api/stock-movements', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const to = String(body.to_state ?? '');
  const party = String(body.party ?? '').trim().slice(0, 80) || null;
  const note = String(body.note ?? '').trim().slice(0, 200) || null;
  const newCode = String(body.new_serial_no ?? '').trim() || null;
  const rawDate = String(body.date ?? '').trim();
  if (to === 'dealer_return') {
    if (!party) return res.status(400).json({ error: 'ডিলারের নাম দিতে হবে।' });
    if (rawDate && (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate) || Number.isNaN(Date.parse(rawDate)))) {
      return res.status(400).json({ error: 'সঠিক তারিখ দিন।' });
    }
    if (rawDate > todayLocal()) return res.status(400).json({ error: 'ফেরতের তারিখ ভবিষ্যতের হতে পারে না।' });
  }
  const date = (to === 'dealer_return' && rawDate) || todayLocal();
  try {
    const movement = await inWriteTx(async (q) => {
      let product;
      let from;
      let quantity = 1;
      let unit = null;

      if (body.serial_id != null) {
        unit = await q.get(`SELECT * FROM product_serials WHERE id = ?`, [Number(body.serial_id)]);
        if (!unit) throw new Refusal(404, 'এই সিরিয়াল তালিকায় নেই।');
        from = STATUS_STATE[unit.status];
        if (!from) throw new Refusal(409, `${unit.serial_no} is ${unit.status === 'sold' ? 'with a customer' : SERIAL_STATUS_TEXT[unit.status] || unit.status}.`);
        product = await q.get(`SELECT * FROM inventory WHERE id = ?`, [unit.product_id]);
      } else {
        product = await q.get(`SELECT * FROM inventory WHERE id = ?`, [Number(body.product_id)]);
        if (!product) throw new Refusal(404, 'এই পণ্যটি আর নেই।');
        from = String(body.from_state ?? '');
        const unitOf = normalizeUnit(product.unit);
        quantity = validQty(body.quantity, unitOf);
        if (quantity === null) {
          const rule = qtyRule(unitOf);
          throw new Refusal(400, `${rule[0].toUpperCase()}${rule.slice(1)}.`);
        }
        // A tracked product's stock is its serials; moving a count in or out of
        // it by hand would be undone at the next count.
        if (Number(product.track_serial) === 1 && (from === 'stock' || to === 'stock')) {
          throw new Refusal(400, `${product.item_name} সিরিয়ালওয়ালা পণ্য — সিরিয়াল ধরে সরান।`);
        }
      }

      const key = `${from}>${to}`;
      if (!MOVES[key]) throw new Refusal(400, 'এভাবে সরানো যাবে না।');
      if (newCode && key !== 'supplier>stock') throw new Refusal(400, 'নতুন সিরিয়াল শুধু সাপ্লায়ার থেকে ফেরত আসা পিসের জন্য।');
      const itemName = product?.item_name || unit?.item_name || '(মুছে ফেলা পণ্য)';

      if (unit) {
        if (newCode) {
          if (!product) throw new Refusal(409, 'এই পিস যে পণ্যের, সেটা আর নেই।');
          if (!SERIAL_PATTERN.test(newCode)) throw new Refusal(400, `সিরিয়াল হতে হবে ${SERIAL_RULE}।`);
          await refuseProductBarcode(q, newCode);
          const taken = await findSerial(q, newCode);
          if (taken) throw new Refusal(409, `${taken.serial_no} আগেই ${taken.item_name || 'অন্য পণ্যের'} নামে আছে।`);
          await registerSerial(q, product, newCode, { note: `${unit.serial_no}-এর বদলে সাপ্লায়ার থেকে` });
          await q.run(`UPDATE product_serials SET status = 'exchanged' WHERE id = ?`, [unit.id]);
          await logSerialEvent(q, { serial_id: unit.id, event: 'exchanged', note: [`সাপ্লায়ার এর বদলে ${newCode} দিয়েছে`, note].filter(Boolean).join(' — ') });
        } else {
          await q.run(`UPDATE product_serials SET status = ? WHERE id = ?`, [STATE_STATUS[to], unit.id]);
          await logSerialEvent(q, { serial_id: unit.id, event: MOVES[key], note: [party, note].filter(Boolean).join(' — ') || null, date });
        }
        await syncSerialStock(q, unit.product_id);
      } else {
        const src = STATE_COLUMN[from];
        const took = await q.run(
          `UPDATE inventory SET ${src} = ${src} - ? WHERE id = ? AND ${src} >= ?`,
          [quantity, product.id, quantity]
        );
        if (took.changes !== 1) {
          throw new Refusal(409, `${product.item_name} ${from === 'stock' ? 'স্টকে' : from === 'supplier' ? 'সাপ্লায়ারের কাছে' : 'নষ্ট তালিকায়'} ${quantity}টি নেই।`);
        }
        if (STATE_COLUMN[to]) {
          await q.run(`UPDATE inventory SET ${STATE_COLUMN[to]} = ${STATE_COLUMN[to]} + ? WHERE id = ?`, [quantity, product.id]);
        }
      }

      const r = await q.run(
        `INSERT INTO stock_movements (product_id, item_name, serial_id, serial_no, quantity, from_state, to_state,
                                      cost_price, party, note, date, time)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product?.id ?? null, itemName, unit?.id ?? null, unit?.serial_no ?? null, quantity, from, to,
          product ? product.cost_price : null, party,
          [newCode ? `${newCode}-এর সাথে বদল` : null, note].filter(Boolean).join(' — ') || null,
          date, nowLocalTime(),
        ]
      );
      return q.get(`SELECT * FROM stock_movements WHERE id = ?`, [r.lastID]);
    });
    res.json(movement);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Products (inventory)

   Until these existed, a product could only be created as a side effect of a
   dealer purchase, and a typo'd name, a wrong price or a miscounted stock
   level could never be corrected except by editing shop.db by hand.
   =========================================================================== */

// Shared shape check for POST and PUT, so both agree on what a product is.
// Returns { error } or { item }.
function validateItem(body = {}) {
  const item_name = String(body.item_name ?? '').trim();
  if (!item_name) return { error: 'পণ্যের নাম দিতে হবে।' };
  if (item_name.length > 120) return { error: 'পণ্যের নাম অনেক লম্বা (সর্বোচ্চ ১২০ অক্ষর)।' };

  const unit = normalizeUnit(body.unit);
  // Zero stock is a valid product, so validQty (which wants > 0) only judges
  // a non-zero count.
  const quantity = Number(body.quantity);
  if (!(quantity === 0 || validQty(quantity, unit) !== null)) {
    return { error: unit === 'meter' ? 'স্টকের মিটার শূন্য বা তার বেশি হতে হবে, দশমিকের পর সর্বোচ্চ দুই ঘর।' : 'পরিমাণ শূন্য বা তার বেশি পূর্ণ সংখ্যা হতে হবে।' };
  }

  const cost_price = Number(body.cost_price);
  const selling_price = Number(body.selling_price);
  if (!Number.isFinite(cost_price) || cost_price < 0) {
    return { error: 'কেনা দাম শূন্য বা তার বেশি সংখ্যা হতে হবে।' };
  }
  if (!Number.isFinite(selling_price) || selling_price < 0) {
    return { error: 'বিক্রির দাম শূন্য বা তার বেশি সংখ্যা হতে হবে।' };
  }

  const warranty_months =
    body.warranty_months === '' || body.warranty_months == null ? 0 : Number(body.warranty_months);
  if (!Number.isInteger(warranty_months) || warranty_months < 0 || warranty_months > 600) {
    return { error: 'ওয়ারেন্টি ০ থেকে ৬০০-এর মধ্যে পূর্ণ সংখ্যায় মাস হতে হবে।' };
  }

  // Normalised to NULL when blank so the partial unique index never sees an
  // empty string, and so many barcode-less products can coexist.
  const raw = String(body.barcode ?? '').trim();
  const barcode = raw === '' ? null : raw;
  if (barcode && !/^[0-9A-Za-z-]{4,64}$/.test(barcode)) {
    return { error: 'বারকোড ৪–৬৪টি অক্ষর, অঙ্ক বা হাইফেন হতে হবে, কোনো space ছাড়া।' };
  }

  // Blank means uncategorised. That the id exists is checked by the route.
  const category_id =
    body.category_id === '' || body.category_id == null ? null : Number(body.category_id);
  if (category_id !== null && !(Number.isInteger(category_id) && category_id > 0)) {
    return { error: 'ক্যাটাগরি সঠিক নয়।' };
  }

  return { item: { item_name, quantity: Math.round(quantity * 100) / 100, cost_price, selling_price, warranty_months, barcode, unit, category_id } };
}

// Name and barcode must each identify one product. Name uniqueness is checked
// here rather than with a second unique index because a UNIQUE ... COLLATE
// NOCASE index would fail to create if the live database already held a
// case-variant pair — and that failure would be silent.
async function findConflict(item, excludeId = null) {
  if (item.category_id !== null && item.category_id !== undefined) {
    const cat = await get('SELECT id FROM categories WHERE id = ?', [item.category_id]);
    if (!cat) return 'এই ক্যাটাগরিটি আর নেই। পেজ রিফ্রেশ করে আবার বেছে নিন।';
  }
  const params = excludeId ? [item.item_name, excludeId] : [item.item_name];
  const byName = await get(
    `SELECT id FROM inventory WHERE item_name = ? COLLATE NOCASE${excludeId ? ' AND id != ?' : ''}`,
    params
  );
  if (byName) return `"${item.item_name}" নামে পণ্য আগেই আছে।`;

  if (item.barcode) {
    const byCode = await get(
      `SELECT item_name FROM inventory WHERE barcode = ?${excludeId ? ' AND id != ?' : ''}`,
      excludeId ? [item.barcode, excludeId] : [item.barcode]
    );
    if (byCode) return `এই বারকোড আগেই "${byCode.item_name}"-এ আছে।`;
  }
  return null;
}

/* ===========================================================================
   Categories — ফ্রিজ, টেবিল, রাউটার… Only the admin manages them. A category
   that still has products cannot be deleted, so no product is left pointing
   at nothing.
   =========================================================================== */
function validateCategoryName(body = {}) {
  const name = String(body.name ?? '').trim();
  if (!name) return { error: 'ক্যাটাগরির নাম দিতে হবে।' };
  if (name.length > 60) return { error: 'ক্যাটাগরির নাম অনেক লম্বা (সর্বোচ্চ ৬০ অক্ষর)।' };
  return { name };
}

app.post('/api/categories', requireAdmin, async (req, res) => {
  const { error, name } = validateCategoryName(req.body);
  if (error) return res.status(400).json({ error });
  try {
    if (await get('SELECT id FROM categories WHERE name = ? COLLATE NOCASE', [name])) {
      return res.status(409).json({ error: `"${name}" নামে ক্যাটাগরি আগেই আছে।` });
    }
    const result = await run('INSERT INTO categories (name) VALUES (?)', [name]);
    res.json({ id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/categories/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { error, name } = validateCategoryName(req.body);
  if (error) return res.status(400).json({ error });
  try {
    if (!(await get('SELECT id FROM categories WHERE id = ?', [id]))) {
      return res.status(404).json({ error: 'এই ক্যাটাগরিটি আর নেই।' });
    }
    if (await get('SELECT id FROM categories WHERE name = ? COLLATE NOCASE AND id != ?', [name, id])) {
      return res.status(409).json({ error: `"${name}" নামে ক্যাটাগরি আগেই আছে।` });
    }
    await run('UPDATE categories SET name = ? WHERE id = ?', [name, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/categories/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  try {
    const used = await get('SELECT COUNT(*) AS n FROM inventory WHERE category_id = ?', [id]);
    if (Number(used?.n) > 0) {
      return res.status(409).json({ error: `এই ক্যাটাগরিতে ${String(used.n).replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[d])}টি পণ্য আছে। আগে পণ্যগুলো অন্য ক্যাটাগরিতে সরান।` });
    }
    await run('DELETE FROM categories WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ===========================================================================
   Shop settings, kept in app_meta as setting:<name> rows.

   scanner_enabled — off by default. Off, the till sells by picking products
   from a list and the barcode / serial fields stay hidden; on, the scanner
   flow works as before. Per-product serial and warranty tracking is separate
   and works either way.
   =========================================================================== */
const SETTING_DEFAULTS = { scanner_enabled: false };

async function readSettings() {
  const rows = await all(`SELECT key, value FROM app_meta WHERE key LIKE 'setting:%'`);
  const out = { ...SETTING_DEFAULTS };
  for (const r of rows) {
    const name = String(r.key).slice('setting:'.length);
    if (name in SETTING_DEFAULTS) out[name] = r.value === '1';
  }
  return out;
}

app.put('/api/settings', requireAdmin, async (req, res) => {
  try {
    for (const name of Object.keys(SETTING_DEFAULTS)) {
      if (req.body?.[name] === undefined) continue;
      await run(
        `INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [`setting:${name}`, req.body[name] ? '1' : '0']
      );
    }
    res.json(await readSettings());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Create a product
//
// `serials` is optional: the units of a new serial-tracked product, scanned in
// the Add Product form before it existed. They are registered in the same
// transaction as the product, so a serial that turns out to be taken leaves
// no half-created product behind. With serials, stock is their count and any
// typed quantity is ignored.
app.post('/api/inventory', requireAdmin, async (req, res) => {
  const { error, item } = validateItem(req.body);
  if (error) return res.status(400).json({ error });

  const serials = Array.isArray(req.body?.serials)
    ? req.body.serials.map((c) => String(c ?? '').trim()).filter(Boolean)
    : [];
  if (serials.length > 1000) return res.status(400).json({ error: 'একবারে সর্বোচ্চ ১০০০টি সিরিয়াল।' });
  const seen = new Set();
  for (const code of serials) {
    if (!SERIAL_PATTERN.test(code)) return res.status(400).json({ error: `সিরিয়াল ${code} হতে হবে ${SERIAL_RULE}।` });
    if (seen.has(code.toLowerCase())) return res.status(400).json({ error: `সিরিয়াল ${code} দুইবার দেওয়া হয়েছে।` });
    seen.add(code.toLowerCase());
  }

  if (serials.length && item.unit === 'meter') {
    return res.status(400).json({ error: 'মিটারে বিক্রি হওয়া পণ্যে সিরিয়াল রাখা যায় না।' });
  }

  try {
    const conflict = await findConflict(item);
    if (conflict) return res.status(409).json({ error: conflict });

    const id = await inWriteTx(async (q) => {
      const result = await q.run(
        `INSERT INTO inventory (item_name, quantity, cost_price, selling_price, barcode, warranty_months, unit, category_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        // 0 rather than the typed count when serials come along: that is the
        // count an undo of every serial would fall back to.
        [item.item_name, serials.length ? 0 : item.quantity, item.cost_price, item.selling_price, item.barcode, item.warranty_months, item.unit, item.category_id]
      );
      const product = { id: result.lastID, item_name: item.item_name };
      for (const code of serials) {
        const clash = serialClash(await findSerial(q, code), product, { forSale: false });
        if (clash) throw new Refusal(409, clash);
        if (item.barcode && code.toLowerCase() === item.barcode.toLowerCase()) {
          throw new Refusal(409, `${code} এই পণ্যের বারকোড, সিরিয়াল নম্বর নয়।`);
        }
        await refuseProductBarcode(q, code);
        await registerSerial(q, product, code);
      }
      if (serials.length) await syncSerialStock(q, product.id);
      return product.id;
    });
    res.json({ id });
  } catch (err) {
    if (err instanceof Refusal) return res.status(err.status).json({ error: err.message });
    // The partial index is the actual guarantee; the pre-check above only
    // exists to produce a message a shopkeeper can act on.
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'এই বারকোড অন্য পণ্যে ব্যবহার হয়েছে।' });
    }
    res.status(500).json({ error: err.message });
  }
});

// API: Update a product, cascading a rename through its history
app.put('/api/inventory/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { error, item } = validateItem(req.body);
  if (error) return res.status(400).json({ error });

  try {
    const existing = await get(`SELECT * FROM inventory WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ error: 'এই পণ্যটি আর নেই।' });

    const conflict = await findConflict(item, id);
    if (conflict) return res.status(409).json({ error: conflict });

    // A page cached from before units sends none; keep what the product has.
    if (req.body?.unit === undefined) item.unit = normalizeUnit(existing.unit);
    // Likewise a caller that sends no category keeps the one the product has.
    if (req.body?.category_id === undefined) item.category_id = existing.category_id ?? null;

    // A serial-tracked product's stock is its count of available serials, so
    // a typed quantity is ignored rather than allowed to disagree with them.
    if (Number(existing.track_serial) === 1) {
      item.quantity = Number(existing.quantity);
      if (item.unit === 'meter') return res.status(409).json({ error: 'এই পণ্যে সিরিয়াল আছে, তাই পিসে গোনা হয়।' });
    }

    const oldName = existing.item_name;
    const renamed = oldName !== item.item_name;
    const fields = [
      item.item_name,
      item.quantity,
      item.cost_price,
      item.selling_price,
      item.barcode,
      item.warranty_months,
      item.unit,
      item.category_id,
      id,
    ];
    const updateItem = `UPDATE inventory
         SET item_name = ?, quantity = ?, cost_price = ?, selling_price = ?,
             barcode = ?, warranty_months = ?, unit = ?, category_id = ?
       WHERE id = ?`;

    if (!renamed) {
      await run(updateItem, fields);
      return res.json({ success: true, renamed: 0 });
    }

    /* item_name is the only link between a product and its history, so a
       rename has to carry the history with it or the past sales are orphaned
       on a string nothing explains.

       Note this deliberately does change what an already-issued invoice
       reprints — which is the opposite of the warranty and cost snapshots
       above, and for a reason: a rename is a *correction* (the typo was on the
       customer's copy too), whereas a price or warranty change is a new
       decision that must not rewrite a promise already made.

       Driven through the client's own transaction API rather than by issuing
       BEGIN / COMMIT as statements. libSQL manages transactions itself, and a
       bare `BEGIN IMMEDIATE` is rejected — it would have left this running as
       three separate unprotected writes, which is exactly the failure this
       block exists to prevent. 'write' is the equivalent of BEGIN IMMEDIATE:
       it takes the write lock up front rather than upgrading at COMMIT. */
    const tx = await db.transaction('write');
    try {
      await tx.execute({ sql: updateItem, args: fields });
      const s = await tx.execute({
        sql: `UPDATE sales SET item_name = ? WHERE item_name = ?`,
        args: [item.item_name, oldName],
      });
      const p = await tx.execute({
        sql: `UPDATE dealer_purchases SET item_name = ? WHERE item_name = ?`,
        args: [item.item_name, oldName],
      });
      const r = await tx.execute({
        sql: `UPDATE return_lines SET item_name = ? WHERE item_name = ?`,
        args: [item.item_name, oldName],
      });
      const w = await tx.execute({
        sql: `UPDATE warranty_claims SET item_name = ? WHERE item_name = ?`,
        args: [item.item_name, oldName],
      });
      const m = await tx.execute({
        sql: `UPDATE stock_movements SET item_name = ? WHERE item_name = ?`,
        args: [item.item_name, oldName],
      });
      await tx.commit();
      res.json({ success: true, renamed: s.rowsAffected + p.rowsAffected + r.rowsAffected + w.rowsAffected + m.rowsAffected });
    } catch (txErr) {
      await tx.rollback().catch(() => {});
      throw txErr;
    }
  } catch (err) {
    if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'এই বারকোড অন্য পণ্যে ব্যবহার হয়েছে।' });
    }
    res.status(500).json({ error: err.message });
  }
});

// API: Delete a product
//
// Allowed even when sales reference it. The commonest reason to delete is a
// typo'd product auto-created by a dealer purchase, which always has history
// attached — refusing those would block the very case this exists for. Nothing
// on a printed invoice is lost: each sale snapshots the name, price, cost and
// warranty it was issued with. The UI confirms with the reference count first.
//
// Its registered serials go with it: they describe units of a product that no
// longer exists. Receipts already printed keep the serial on their own line.
app.delete('/api/inventory/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  try {
    await inWriteTx(async (q) => {
      await q.run(
        `DELETE FROM serial_events WHERE serial_id IN (SELECT id FROM product_serials WHERE product_id = ?)`,
        [id]
      );
      await q.run(`DELETE FROM product_serials WHERE product_id = ?`, [id]);
      const result = await q.run(`DELETE FROM inventory WHERE id = ?`, [id]);
      if (result.changes === 0) throw new Refusal(404, 'এই পণ্যটি আর নেই।');
    });
    res.json({ success: true });
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Expenses (খরচ)

   The shop's running costs. Sales tell it what it earned on goods; without
   these, "profit" is not what it actually made at the end of the month.

   Deliberately separate from dealer_purchases: stock bought for resale is
   already inside each sale line's snapshotted cost_price, so counting it here
   as well would subtract it twice. The form says so; the server cannot tell
   "মাল কেনা" from "মাল আনার ভাড়া" and does not try.
   =========================================================================== */

// Returns { error } or { expense }.
function validateExpense(body = {}) {
  const category = String(body.category ?? '').trim();
  if (!category) return { error: 'খরচের খাত দিতে হবে — যেমন দোকান ভাড়া, বিদ্যুৎ, বেতন।' };
  if (category.length > 60) return { error: 'খরচের খাত অনেক লম্বা (সর্বোচ্চ ৬০ অক্ষর)।' };

  // Zero is rejected here, unlike a sale's total_price: a zero expense is only
  // ever a blank form submitted by accident.
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: 'টাকা শূন্যের বেশি হতে হবে।' };
  }

  const note = String(body.note ?? '').trim() || null;
  if (note && note.length > 200) return { error: 'নোট অনেক লম্বা (সর্বোচ্চ ২০০ অক্ষর)।' };

  const raw = String(body.date ?? '').trim();
  if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return { error: 'সঠিক তারিখ দিন।' };
  }
  // A future date is allowed on purpose — rent paid in advance is a real entry.
  const date = raw || todayLocal();

  return { expense: { category, amount, note, date } };
}

// API: Record an expense
app.post('/api/expenses', async (req, res) => {
  const { error, expense } = validateExpense(req.body);
  if (error) return res.status(400).json({ error });

  try {
    const result = await run(
      `INSERT INTO expenses (category, amount, note, date, created_time) VALUES (?, ?, ?, ?, ?)`,
      [expense.category, expense.amount, expense.note, expense.date, nowLocalTime()]
    );
    res.json({ id: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* API: Correct an expense.
   No 409 anywhere in this file's expense routes: `expenses` has no uniqueness
   constraint, and inventing one — same head, same day, same amount — would
   refuse the second cup of tea on the same afternoon. */
app.put('/api/expenses/:id', requireAdmin, async (req, res) => {
  const { error, expense } = validateExpense(req.body);
  if (error) return res.status(400).json({ error });

  try {
    const existing = await get(`SELECT id FROM expenses WHERE id = ?`, [Number(req.params.id)]);
    if (!existing) return res.status(404).json({ error: 'এই খরচটি আর নেই।' });

    // created_time is left alone: it records when the row was entered, which
    // correcting it later does not change.
    await run(
      `UPDATE expenses SET category = ?, amount = ?, note = ?, date = ? WHERE id = ?`,
      [expense.category, expense.amount, expense.note, expense.date, Number(req.params.id)]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Delete an expense. Nothing references it, so there is nothing to cascade.
app.delete('/api/expenses/:id', requireAdmin, async (req, res) => {
  try {
    const result = await run(`DELETE FROM expenses WHERE id = ?`, [Number(req.params.id)]);
    if (result.changes === 0) return res.status(404).json({ error: 'এই খরচটি আর নেই।' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ===========================================================================
   Money receipt payments

   The only write path to an invoice, and it touches one column. A due receipt
   becomes a paid one by having its paid_amount raised to the invoice total —
   the customer settling up weeks later is an edit to the receipt already
   issued, not a new document, so the Invoice No. the customer holds keeps
   meaning what it meant.

   Staff use this to collect a due, so for them it only goes up: lowering what
   was recorded as paid is a correction, and corrections are the admin's — see
   PUT /api/invoices/:id below, which can also change the customer, the
   round-off and the method. The lines are never editable; a wrong item comes
   off through a return, which keeps stock and serials right.
   =========================================================================== */
app.put('/api/invoices/:id/payment', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'মেমো সঠিক নয়।' });
  const body = req.body || {};

  try {
    const out = await inWriteTx(async (q) => {
      // Summed from the lines and returns, never taken from the request: the
      // client's idea of the total is exactly what the ceiling below has to be
      // checked against.
      const money = await invoiceMoney(q, id);
      if (!money) throw new Refusal(404, 'এই মেমোটি আর নেই।');
      if (money.installment) throw new Refusal(409, 'এটা কিস্তির মেমো — টাকা নিন কিস্তির পাতা থেকে।');

      let paid_amount;
      if (body.amount !== undefined) {
        /* What the customer handed over just now — the Collect dialog. It goes
           on top of what was already paid, and cannot be more than is owed. */
        const amount = Number(body.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new Refusal(400, 'নেওয়া টাকা শূন্যের বেশি হতে হবে।');
        if (amount > money.due + PAID_EPSILON) {
          throw new Refusal(400, `নেওয়া টাকা বাকির (${money.due.toFixed(2)}) চেয়ে বেশি হতে পারে না।`);
        }
        paid_amount = round2(money.paidIn + amount);
      } else {
        /* A page cached from before amounts sends the new paid total instead.
           paid_amount is everything the customer has handed over, refunds not
           taken off — so after a return its ceiling is the new total plus what
           was already given back. */
        const v = validatePaidAmount(body.paid_amount, money.net + money.refunded);
        if (v.error) throw new Refusal(400, v.error);
        paid_amount = v.paid_amount;
      }
      if (req.user.role !== 'admin' && (paid_amount === null || paid_amount < money.paidIn - PAID_EPSILON)) {
        throw new Refusal(403, 'পেমেন্ট কমাতে পারেন শুধু অ্যাডমিন।');
      }

      // payment_method is not touched: it is chosen once, at the sale.
      await q.run(`UPDATE invoices SET paid_amount = ? WHERE id = ?`, [paid_amount, id]);
      await recordMoneyChange(q, id, money, req.user);
      return { id, paid_amount };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* Writes the due_payments row for a receipt whose money was just changed in
   place: `before` is its invoiceMoney() read before the UPDATE. Money taken in
   is a 'collect'; anything the admin lowered, or moved through the round-off,
   is an 'admin_edit' — written even when no money changed hands, so a due
   that was forgiven still says who forgave it. Nothing is written when
   neither the paid figure nor the due moved. */
async function recordMoneyChange(q, id, before, user, kind = null) {
  const after = await invoiceMoney(q, id);
  const amount = round2(after.paidIn - before.paidIn);
  const dueMoved = Math.abs(after.due - before.due) > PAID_EPSILON;
  if (Math.abs(amount) <= PAID_EPSILON && !dueMoved) return;

  const notes = [];
  if (Math.abs(after.discount - before.discount) > PAID_EPSILON) {
    notes.push(`Round-off ${before.discount.toFixed(2)} → ${after.discount.toFixed(2)}`);
  }
  await recordDuePayment(q, {
    invoiceId: id,
    amount,
    dueBefore: before.due,
    dueAfter: after.due,
    kind: kind || (amount > PAID_EPSILON ? 'collect' : 'admin_edit'),
    user,
    note: notes.join('; ') || null,
  });
}

/* API: Edit a money receipt — admin only.

   Body: { customer_name, customer_contact, discount, paid_amount,
           payment_method, comment }, all of them sent, as the edit dialog shows
   them. For the customer who comes back weeks later and pays a little less
   than they owe: the admin records what was paid and takes the rest off as a
   discount, and the receipt reads settled.

   paid_amount is on the same footing as the payment route: everything handed
   over, refunds not taken off. previous_due and applied_to_previous describe
   the day of the sale and are left alone — unless the edit makes it a
   different customer's receipt. That is how a receipt saved without the phone
   gets its phone added afterwards, and the Previous Balance it was issued with
   (none, for a stranger) belongs to nobody then: it is worked out again from
   that customer's earlier receipts. A receipt whose money already cleared the
   old customer's dues cannot change hands — that would need those undoing. */
app.put('/api/invoices/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'মেমো সঠিক নয়।' });
  const body = req.body || {};

  const customer_name = String(body.customer_name ?? '').trim();
  const customer_contact = String(body.customer_contact ?? '').trim() || null;
  // undefined = a caller that does not know about addresses: keep the stored one.
  const customer_address =
    body.customer_address === undefined ? undefined : String(body.customer_address ?? '').trim().slice(0, 200) || null;
  const comment = String(body.comment ?? '').trim() || null;
  const discount = String(body.discount ?? '').trim() === '' ? 0 : Number(body.discount);
  if (!Number.isFinite(discount) || discount < 0) return res.status(400).json({ error: 'ছাড় শূন্য বা তার বেশি সংখ্যা হতে হবে।' });
  const method = validatePaymentMethod(body.payment_method);
  if (method.error) return res.status(400).json({ error: method.error });

  try {
    const out = await inWriteTx(async (q) => {
      const money = await invoiceMoney(q, id);
      if (!money) throw new Refusal(404, 'এই মেমোটি আর নেই।');
      if (money.installment) throw new Refusal(409, 'কিস্তির মেমো এডিট করা যায় না।');
      const was = await q.get(
        `SELECT customer_name, customer_contact, previous_due, applied_to_previous FROM invoices WHERE id = ?`, [id]
      );

      let previousDue = was.previous_due;
      if (customerKey(was.customer_name, was.customer_contact) !== customerKey(customer_name, customer_contact)) {
        if (Number(was.applied_to_previous) > PAID_EPSILON) {
          throw new Refusal(409,
            `এই মেমোর পেমেন্ট থেকে কাস্টমারের আগের বাকির ${Number(was.applied_to_previous).toFixed(2)} টাকা শোধ হয়েছে, ` +
            'তাই এটা অন্য কাস্টমারে সরানো যাবে না।');
        }
        // A receipt from before running balances keeps printing Paid / Due.
        if (previousDue !== null) {
          const earlier = (await customerInvoices(q, customer_name, customer_contact)).filter((m) => m.id < id);
          previousDue = round2(earlier.reduce((sum, m) => sum + m.due, 0));
        }
      }

      const afterReturns = money.gross - money.back;
      if (discount > afterReturns + PAID_EPSILON) {
        throw new Refusal(400, `ছাড় মেমোর মোট (${afterReturns.toFixed(2)})-এর বেশি হতে পারে না।`);
      }
      const net = Math.max(0, afterReturns - discount);
      const paid = validatePaidAmount(body.paid_amount, net + money.refunded);
      if (paid.error) throw new Refusal(400, paid.error);

      await q.run(
        `UPDATE invoices
            SET customer_name = ?, customer_contact = ?, customer_address = COALESCE(?, CASE WHEN ? THEN NULL ELSE customer_address END),
                comment = ?, discount = ?, paid_amount = ?,
                payment_method = ?, edited_by = ?, edited_at = ?, previous_due = ?
          WHERE id = ?`,
        [customer_name, customer_contact, customer_address ?? null, customer_address === null ? 1 : 0,
          comment, round2(discount), paid.paid_amount, method.payment_method,
          displayName(req.user), `${todayLocal()} ${nowLocalTime()}`, previousDue, id]
      );
      // The lines repeat the customer; keep them saying the same thing.
      await q.run(`UPDATE sales SET customer_name = ?, customer_contact = ? WHERE invoice_id = ?`, [customer_name, customer_contact, id]);
      await recordMoneyChange(q, id, money, req.user);
      return { id, paid_amount: paid.paid_amount, discount: round2(discount), previous_due: previousDue };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   কিস্তি আদায় — money taken on an instalment plan after the sale. Anyone at
   the counter may collect; only the admin can remove a payment entered by
   mistake. The plan closes itself when the balance reaches zero, and opens
   again if a removed payment leaves something owing.
   =========================================================================== */
app.post('/api/installments/:id/payments', async (req, res) => {
  const id = Number(req.params.id);
  const amount = round2(Number(req.body?.amount));
  const note = String(req.body?.note ?? '').trim().slice(0, 200) || null;
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'কিস্তি সঠিক নয়।' });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'টাকা শূন্যের বেশি হতে হবে।' });

  try {
    const out = await inWriteTx(async (q) => {
      const m = await planMoney(q, id);
      if (!m) throw new Refusal(404, 'এই কিস্তিটি আর নেই।');
      if (m.balance <= PAID_EPSILON) throw new Refusal(409, 'এই কিস্তি পুরো শোধ হয়ে গেছে।');
      if (amount > m.balance + PAID_EPSILON) {
        throw new Refusal(400, `টাকা কিস্তির বাকির (${bnNum(m.balance)}) চেয়ে বেশি হতে পারে না।`);
      }
      const r = await q.run(
        `INSERT INTO installment_payments (plan_id, amount, date, time, collected_by, note) VALUES (?, ?, ?, ?, ?, ?)`,
        [id, amount, todayLocal(), nowLocalTime(), displayName(req.user), note]
      );
      const after = await syncPlanStatus(q, id);
      return { id: r.lastID, balance: after.balance, status: after.plan.status };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

app.delete('/api/installment-payments/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  try {
    const out = await inWriteTx(async (q) => {
      const p = await q.get(`SELECT * FROM installment_payments WHERE id = ?`, [id]);
      if (!p) throw new Refusal(404, 'এই আদায়টি আর নেই।');
      await q.run(`DELETE FROM installment_payments WHERE id = ?`, [id]);
      const after = await syncPlanStatus(q, p.plan_id);
      return { balance: after?.balance ?? 0 };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

// The guarantor and the due day can change after the sale; the money cannot.
app.put('/api/installments/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const body = req.body || {};
  const dueDay = Number(body.due_day);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
    return res.status(400).json({ error: 'কিস্তির তারিখ (মাসের দিন) ১ থেকে ৩১-এর মধ্যে হতে হবে।' });
  }
  try {
    const r = await run(
      `UPDATE installment_plans SET guarantor_name = ?, guarantor_contact = ?, customer_address = ?, due_day = ? WHERE id = ?`,
      [String(body.guarantor_name ?? '').trim().slice(0, 80) || null, String(body.guarantor_contact ?? '').trim().slice(0, 30) || null,
        String(body.customer_address ?? '').trim().slice(0, 200) || null, dueDay, id]
    );
    if (!r.changes) return res.status(404).json({ error: 'এই কিস্তিটি আর নেই।' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ===========================================================================
   সমিতি — members, their monthly চাঁদা, withdrawals.

   Capital = deposits + adjustments − withdrawals. The চাঁদা owed is counted
   from the month a member joined to this month (or the month they left), at
   their monthly amount, less deposits and adjustments. Withdrawals do not
   create dues: money paid back is not চাঁদা missed.

   Adding, editing, withdrawals, adjustments and removing an entry are the
   admin's. Collecting চাঁদা is anyone's at the counter.
   =========================================================================== */
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MEMBER_TX_TYPES = ['deposit', 'withdrawal', 'adjustment'];

function validateMember(body = {}) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { error: 'সদস্যের নাম দিতে হবে।' };
  if (name.length > 80) return { error: 'নাম অনেক লম্বা (সর্বোচ্চ ৮০ অক্ষর)।' };
  const join_date = String(body.join_date ?? '').trim();
  if (!DATE_PATTERN.test(join_date)) return { error: 'যোগদানের তারিখ দিতে হবে।' };
  const monthly = body.monthly_amount == null || String(body.monthly_amount).trim() === '' ? 2000 : Number(body.monthly_amount);
  if (!Number.isFinite(monthly) || monthly <= 0) return { error: 'মাসিক চাঁদা শূন্যের বেশি হতে হবে।' };
  const active = body.status !== 'inactive';
  const left_date = active ? null : String(body.left_date || todayLocal());
  if (left_date && !DATE_PATTERN.test(left_date)) return { error: 'ছাড়ার তারিখ সঠিক নয়।' };
  if (left_date && left_date < join_date) return { error: 'ছাড়ার তারিখ যোগদানের আগে হতে পারে না।' };
  return {
    member: {
      name,
      phone: String(body.phone ?? '').trim().slice(0, 30) || null,
      address: String(body.address ?? '').trim().slice(0, 200) || null,
      join_date,
      monthly_amount: round2(monthly),
      status: active ? 'active' : 'inactive',
      left_date,
      note: String(body.note ?? '').trim().slice(0, 300) || null,
    },
  };
}

app.post('/api/members', requireAdmin, async (req, res) => {
  const { error, member } = validateMember(req.body);
  if (error) return res.status(400).json({ error });
  try {
    if (member.phone && (await get(`SELECT id FROM members WHERE phone = ?`, [member.phone]))) {
      return res.status(409).json({ error: 'এই মোবাইল নম্বরে আগেই একজন সদস্য আছেন।' });
    }
    const r = await run(
      `INSERT INTO members (name, phone, address, join_date, monthly_amount, status, left_date, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [member.name, member.phone, member.address, member.join_date, member.monthly_amount, member.status, member.left_date, member.note]
    );
    res.json({ id: r.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/members/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { error, member } = validateMember(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const was = await get(`SELECT * FROM members WHERE id = ?`, [id]);
    if (!was) return res.status(404).json({ error: 'এই সদস্য আর নেই।' });
    if (member.phone && (await get(`SELECT id FROM members WHERE phone = ? AND id != ?`, [member.phone, id]))) {
      return res.status(409).json({ error: 'এই মোবাইল নম্বরে আগেই একজন সদস্য আছেন।' });
    }
    // A member kept inactive keeps the day they left, not the day of this edit.
    const leftDate = member.status === 'inactive' && was.status === 'inactive' && !req.body?.left_date ? was.left_date : member.left_date;
    await run(
      `UPDATE members SET name = ?, phone = ?, address = ?, join_date = ?, monthly_amount = ?, status = ?, left_date = ?, note = ? WHERE id = ?`,
      [member.name, member.phone, member.address, member.join_date, member.monthly_amount, member.status, leftDate, member.note, id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* চাঁদা for one or more months: { member_id, months: ['2026-11', '2026-12'],
   note }. One row per month at the member's monthly amount — or `amount` per
   month when given, for a part payment. A month already paid in full is
   refused rather than paid twice. */
app.post('/api/members/deposits', async (req, res) => {
  const body = req.body || {};
  const memberId = Number(body.member_id);
  const months = [...new Set(Array.isArray(body.months) ? body.months.map(String) : [])].sort();
  const note = String(body.note ?? '').trim().slice(0, 200) || null;
  if (!months.length) return res.status(400).json({ error: 'অন্তত একটি মাস বেছে নিন।' });
  if (months.length > 36) return res.status(400).json({ error: 'একবারে সর্বোচ্চ ৩৬ মাসের চাঁদা নেওয়া যায়।' });
  if (months.some((m) => !MONTH_PATTERN.test(m))) return res.status(400).json({ error: 'মাস সঠিক নয়।' });

  try {
    const out = await inWriteTx(async (q) => {
      const member = await q.get(`SELECT * FROM members WHERE id = ?`, [memberId]);
      if (!member) throw new Refusal(404, 'এই সদস্য আর নেই।');
      const monthly = Number(member.monthly_amount);
      const amount = body.amount == null || String(body.amount).trim() === '' ? monthly : round2(Number(body.amount));
      if (!Number.isFinite(amount) || amount <= 0) throw new Refusal(400, 'টাকা শূন্যের বেশি হতে হবে।');

      const ids = [];
      for (const month of months) {
        if (month < String(member.join_date).slice(0, 7)) throw new Refusal(400, `${bnMonth(month)} মাসে ${member.name} সদস্য ছিলেন না।`);
        const row = await q.get(
          `SELECT COALESCE(SUM(amount), 0) AS paid FROM member_transactions WHERE member_id = ? AND type = 'deposit' AND month = ?`,
          [memberId, month]
        );
        const left = round2(monthly - Number(row.paid));
        if (left <= PAID_EPSILON) throw new Refusal(409, `${member.name}-এর ${bnMonth(month)} মাসের চাঁদা আগেই পুরো দেওয়া আছে।`);
        if (amount > left + PAID_EPSILON) {
          throw new Refusal(400, `${member.name}-এর ${bnMonth(month)} মাসের বাকি চাঁদা ${bnNum(left)}, এর বেশি নেওয়া যাবে না।`);
        }
        const r = await q.run(
          `INSERT INTO member_transactions (member_id, type, amount, month, date, time, note, received_by) VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?)`,
          [memberId, amount, month, todayLocal(), nowLocalTime(), note, displayName(req.user)]
        );
        ids.push(r.lastID);
      }
      return { ids };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* A withdrawal or an adjustment, admin only, always with the reason. A
   withdrawal cannot take out more than the member has in. An adjustment may
   be negative — a correction — or positive, such as an opening balance from
   before the software. */
app.post('/api/members/:id/transactions', requireAdmin, async (req, res) => {
  const memberId = Number(req.params.id);
  const body = req.body || {};
  const type = String(body.type ?? '');
  const amount = round2(Number(body.amount));
  const note = String(body.note ?? '').trim().slice(0, 300);
  const date = String(body.date || todayLocal());
  if (!MEMBER_TX_TYPES.includes(type) || type === 'deposit') return res.status(400).json({ error: 'লেনদেনের ধরন সঠিক নয়।' });
  if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'টাকা দিতে হবে।' });
  if (type === 'withdrawal' && amount < 0) return res.status(400).json({ error: 'উত্তোলনের টাকা শূন্যের বেশি হতে হবে।' });
  if (!note) return res.status(400).json({ error: 'কারণ লিখতে হবে।' });
  if (!DATE_PATTERN.test(date)) return res.status(400).json({ error: 'তারিখ সঠিক নয়।' });

  try {
    const out = await inWriteTx(async (q) => {
      const member = await q.get(`SELECT * FROM members WHERE id = ?`, [memberId]);
      if (!member) throw new Refusal(404, 'এই সদস্য আর নেই।');
      const row = await q.get(
        `SELECT COALESCE(SUM(CASE WHEN type = 'withdrawal' THEN -amount ELSE amount END), 0) AS balance
           FROM member_transactions WHERE member_id = ?`,
        [memberId]
      );
      const balance = round2(Number(row.balance));
      if (type === 'withdrawal' && amount > balance + PAID_EPSILON) {
        throw new Refusal(400, `${member.name}-এর জমা ${bnNum(balance)}, এর বেশি তোলা যাবে না।`);
      }
      if (type === 'adjustment' && balance + amount < -PAID_EPSILON) {
        throw new Refusal(400, `এই সমন্বয়ে ${member.name}-এর জমা শূন্যের নিচে নেমে যায়।`);
      }
      const r = await q.run(
        `INSERT INTO member_transactions (member_id, type, amount, month, date, time, note, received_by) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
        [memberId, type, amount, date, nowLocalTime(), note, displayName(req.user)]
      );
      return { id: r.lastID };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

// For an entry made by mistake. The ledger then reads as if it never was.
app.delete('/api/member-transactions/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  try {
    const out = await inWriteTx(async (q) => {
      const t = await q.get(`SELECT * FROM member_transactions WHERE id = ?`, [id]);
      if (!t) throw new Refusal(404, 'এই লেনদেন আর নেই।');
      // Removing a deposit must not leave the member having taken out more
      // than they have in.
      if (t.type !== 'withdrawal') {
        const row = await q.get(
          `SELECT COALESCE(SUM(CASE WHEN type = 'withdrawal' THEN -amount ELSE amount END), 0) AS balance
             FROM member_transactions WHERE member_id = ?`,
          [t.member_id]
        );
        if (Number(row.balance) - Number(t.amount) < -PAID_EPSILON) {
          throw new Refusal(409, 'এটা মুছলে সদস্যের জমা শূন্যের নিচে নেমে যায় — আগে উত্তোলনটি মুছুন।');
        }
      }
      await q.run(`DELETE FROM member_transactions WHERE id = ?`, [id]);
      return { success: true };
    });
    res.json(out);
  } catch (err) {
    sendFailure(res, err);
  }
});

/* ===========================================================================
   Users — the admin adds staff, resets their passwords, removes them.

   The table is still called `admin`, from when there was only one kind of
   account; renaming it would buy nothing but a migration. Passwords never
   leave the server, and there is always at least one admin left, so the shop
   cannot lock itself out of its own settings.
   =========================================================================== */
const ROLES = ['admin', 'staff'];

// Anyone signed in can set their own name — the admin who set the shop up has
// none yet, and should not need a second admin to get one.
app.put('/api/me', async (req, res) => {
  const named = validateName(req.body?.name);
  if (named.error) return res.status(400).json({ error: named.error });
  try {
    await run(`UPDATE admin SET name = ? WHERE id = ?`, [named.name, req.user.id]);
    res.json({ name: named.name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function adminCount() {
  const row = await get(`SELECT COUNT(*) AS n FROM admin WHERE role = 'admin'`);
  return Number(row.n);
}

app.get('/api/users', requireAdmin, async (req, res) => {
  try {
    res.json(await all(`SELECT id, email, role, name FROM admin ORDER BY role, COALESCE(name, email) COLLATE NOCASE`));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/users', requireAdmin, async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const role = String(req.body?.role ?? 'staff');
  const named = validateName(req.body?.name);
  if (named.error) return res.status(400).json({ error: named.error });
  if (!/^\S+@\S+$/.test(email)) return res.status(400).json({ error: 'সঠিক ইমেইল দিন।' });
  if (password.length < 8) return res.status(400).json({ error: 'পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে।' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'ভূমিকা অ্যাডমিন বা স্টাফ হতে হবে।' });

  try {
    const taken = await get(`SELECT id FROM admin WHERE email = ? COLLATE NOCASE`, [email]);
    if (taken) return res.status(409).json({ error: 'এই ইমেইলে আগেই অ্যাকাউন্ট আছে।' });
    const r = await run(`INSERT INTO admin (email, password, role, name) VALUES (?, ?, ?, ?)`, [
      email,
      bcrypt.hashSync(password, 12),
      role,
      named.name,
    ]);
    res.json({ id: r.lastID, email, role, name: named.name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Body: { password?, role?, name? } — reset a password, change a role, rename.
app.put('/api/users/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const password = req.body?.password == null ? '' : String(req.body.password);
  const role = req.body?.role == null ? null : String(req.body.role);
  if (password && password.length < 8) return res.status(400).json({ error: 'পাসওয়ার্ড অন্তত ৮ অক্ষরের হতে হবে।' });
  if (role && !ROLES.includes(role)) return res.status(400).json({ error: 'ভূমিকা অ্যাডমিন বা স্টাফ হতে হবে।' });
  const named = req.body?.name == null ? null : validateName(req.body.name);
  if (named?.error) return res.status(400).json({ error: named.error });

  try {
    const user = await get(`SELECT id, role FROM admin WHERE id = ?`, [id]);
    if (!user) return res.status(404).json({ error: 'এই অ্যাকাউন্টটি আর নেই।' });
    if (role === 'staff' && user.role === 'admin') {
      if (id === req.user.id) return res.status(409).json({ error: 'নিজের অ্যাডমিন ভূমিকা সরাতে পারবেন না।' });
      if ((await adminCount()) <= 1) return res.status(409).json({ error: 'অন্তত একজন অ্যাডমিন থাকতেই হবে।' });
    }
    if (password) await run(`UPDATE admin SET password = ? WHERE id = ?`, [bcrypt.hashSync(password, 12), id]);
    if (role) await run(`UPDATE admin SET role = ? WHERE id = ?`, [role, id]);
    if (named) await run(`UPDATE admin SET name = ? WHERE id = ?`, [named.name, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/users/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(409).json({ error: 'নিজের অ্যাকাউন্ট মুছতে পারবেন না।' });
  try {
    const user = await get(`SELECT id, role FROM admin WHERE id = ?`, [id]);
    if (!user) return res.status(404).json({ error: 'এই অ্যাকাউন্টটি আর নেই।' });
    if (user.role === 'admin' && (await adminCount()) <= 1) {
      return res.status(409).json({ error: 'অন্তত একজন অ্যাডমিন থাকতেই হবে।' });
    }
    await run(`DELETE FROM admin WHERE id = ?`, [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* On Vercel the platform imports this module and calls the exported handler per
   request — there is no long-running process to listen on a port, and calling
   listen() there would bind nothing and confuse the build. Locally there is no
   VERCEL variable, so the shop's PC still gets an ordinary server. */
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

export default app;