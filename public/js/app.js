/* Bondhu Electronics — dashboard logic (Alpine.js component).
   Loaded after shop-config.js and before alpine.min.js, so both SHOP and
   shopApp() exist when Alpine boots. */

// Stock at or below this count is flagged as low.
const LOW_STOCK_THRESHOLD = 5;

// Rows a long table shows before it is expanded. Each list has a page of its
// own, so this is a screenful rather than a teaser — but still a limit, so a
// shop with a thousand invoices does not render every row to open the page.
const ROWS_COLLAPSED = 25;

// Below this, a remaining balance is float noise rather than money owed. Must
// match PAID_EPSILON in server.js, which validates the paid amount the same way.
const PAID_EPSILON = 0.005;

// How a customer can pay, in the order the till shows them. Cash is the
// default. The ids must match PAYMENT_METHODS in server.js.
const PAYMENT_METHODS = [
  { id: 'cash', label: 'ক্যাশ' },
  { id: 'bkash', label: 'বিকাশ' },
  { id: 'nagad', label: 'নগদ' },
  { id: 'rocket', label: 'রকেট' },
  { id: 'card', label: 'কার্ড' },
];

/* How a product is counted. The ids must match UNITS in server.js. A piece is
   always whole; a meter of cable can be 2.5 or 0.75, to two decimals. */
const UNITS = [
  { id: 'pcs', label: 'পিস', short: 'পিস' },
  { id: 'meter', label: 'মিটার', short: 'মি' },
];

function unitId(value) {
  return value === 'meter' ? 'meter' : 'pcs';
}

// The same rule as validQty() in server.js: a valid quantity, or null.
function validQty(value, unit) {
  const n = Number(value);
  if (value === '' || !Number.isFinite(n) || n <= 0) return null;
  if (unitId(unit) !== 'meter') return Number.isInteger(n) ? n : null;
  const r = Math.round(n * 100) / 100;
  return Math.abs(r - n) < 1e-9 ? r : null;
}

const round2 = (n) => Math.round(n * 100) / 100;

// Local calendar date as YYYY-MM-DD. Deliberately not toISOString(), which is
// UTC — in Bangladesh (UTC+6) that returns yesterday's date until 6am.
function todayLocal() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* The dates a preset covers, as YYYY-MM-DD strings. Shared by setDateRange()
   and the activePreset getter, so the buttons and the highlight can never
   disagree about what "This Week" means. Built from local date parts, never
   toISOString() — see todayLocal() above. */
function rangeFor(preset) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (x) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;

  if (preset === 'today') return { from: iso(d), to: iso(d) };

  // Rolling windows, today included, whatever the day of the week or month:
  // This Week is the last 7 days and This Month the last 30.
  const lastDays = (n) => {
    const start = new Date(d);
    start.setDate(d.getDate() - (n - 1));
    return { from: iso(start), to: iso(d) };
  };

  if (preset === 'week') return lastDays(7);
  if (preset === 'month') return lastDays(30);

  return { from: '', to: '' }; // 'all'
}

// ---------------------------------------------------------------- numbers
// Bangla has a separate word for every number from 1 to 99, so they are listed
// rather than built from tens and ones.
const BN_WORDS = (
  ' এক দুই তিন চার পাঁচ ছয় সাত আট নয় দশ' +
  ' এগারো বারো তেরো চৌদ্দ পনেরো ষোলো সতেরো আঠারো উনিশ বিশ' +
  ' একুশ বাইশ তেইশ চব্বিশ পঁচিশ ছাব্বিশ সাতাশ আঠাশ ঊনত্রিশ ত্রিশ' +
  ' একত্রিশ বত্রিশ তেত্রিশ চৌত্রিশ পঁয়ত্রিশ ছত্রিশ সাঁইত্রিশ আটত্রিশ ঊনচল্লিশ চল্লিশ' +
  ' একচল্লিশ বিয়াল্লিশ তেতাল্লিশ চুয়াল্লিশ পঁয়তাল্লিশ ছেচল্লিশ সাতচল্লিশ আটচল্লিশ ঊনপঞ্চাশ পঞ্চাশ' +
  ' একান্ন বাহান্ন তিপ্পান্ন চুয়ান্ন পঞ্চান্ন ছাপ্পান্ন সাতান্ন আটান্ন ঊনষাট ষাট' +
  ' একষট্টি বাষট্টি তেষট্টি চৌষট্টি পঁয়ষট্টি ছেষট্টি সাতষট্টি আটষট্টি ঊনসত্তর সত্তর' +
  ' একাত্তর বাহাত্তর তিয়াত্তর চুয়াত্তর পঁচাত্তর ছিয়াত্তর সাতাত্তর আটাত্তর ঊনআশি আশি' +
  ' একাশি বিরাশি তিরাশি চুরাশি পঁচাশি ছিয়াশি সাতাশি আটাশি ঊননব্বই নব্বই' +
  ' একানব্বই বিরানব্বই তিরানব্বই চুরানব্বই পঁচানব্বই ছিয়ানব্বই সাতানব্বই আটানব্বই নিরানব্বই'
).split(' ');

// 0–99 in words.
function twoDigitWords(n) {
  return BN_WORDS[n] || '';
}

// 0–999 in words.
function threeDigitWords(n) {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts = [];
  if (hundreds) parts.push(`${BN_WORDS[hundreds]} শত`);
  if (rest) parts.push(twoDigitWords(rest));
  return parts.join(' ');
}

// Whole taka in words on the South Asian scale: কোটি, লক্ষ, হাজার.
function integerWords(n) {
  if (n === 0) return 'শূন্য';
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;

  const parts = [];
  if (crore) parts.push(`${integerWords(crore)} কোটি`);
  if (lakh) parts.push(`${twoDigitWords(lakh)} লক্ষ`);
  if (thousand) parts.push(`${twoDigitWords(thousand)} হাজার`);
  if (rest) parts.push(threeDigitWords(rest));
  return parts.join(' ');
}

// ASCII digits to Bangla digits. Everything shown on screen or on paper goes
// through this; what is stored and sent to the server stays ASCII.
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
function bnDigits(value) {
  return String(value ?? '').replace(/[0-9]/g, (d) => BN_DIGITS[d]);
}

// Bangla digits typed into a text field back to ASCII, so either keyboard works.
function asciiDigits(value) {
  return String(value ?? '').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

// 1234567.5 -> "১২,৩৪,৫৬৭.৫" — lakh grouping, decimals only when there are any.
function bnNumber(v) {
  return bnDigits(v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }));
}

/* Remembers that the browser believes it is signed in, so a refresh does not
   flash the login screen before the server answers. localStorage rather than
   sessionStorage so it survives closing the tab.

   This is a *hint*, not authentication. The real session is an httpOnly cookie
   the page cannot read, and every /api route is checked server-side — clearing
   or forging this flag gets you an empty dashboard and a string of 401s, not
   access to anything. init() confirms it against /api/session on load. */
const SESSION_KEY = 'shop-session';

// Storage access throws outright in some contexts (private windows, browsers
// set to block site data), so never let it take the app down.
function readSession() {
  try {
    return localStorage.getItem(SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSession(active) {
  try {
    if (active) localStorage.setItem(SESSION_KEY, '1');
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing to do — the user just logs in again next visit */
  }
}

/* Whether the desktop sidebar is folded down to its icons, remembered per
   browser. Purely cosmetic: losing it costs nothing, which is why every access
   is wrapped rather than guarded. */
const SIDEBAR_KEY = 'shop-sidebar';

function readSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(collapsed) {
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_KEY, 'collapsed');
    else localStorage.removeItem(SIDEBAR_KEY);
  } catch {
    /* nothing to do — the sidebar simply opens full width next visit */
  }
}

/* ---------------------------------------------------------------- pages

   Every screen of the app, keyed by the name the markup tests (`page === …`),
   with the address it lives at. Hash routing rather than paths: the server
   serves one index.html and needs no route of its own per page, and a hash
   survives a refresh, so a shopkeeper reloading the till stays on the till.

   Each page is an x-show panel, never x-if — the cart, a half-filled dealer
   form and the scanner's refs must all survive a trip to another page. */
const PAGES = {
  dashboard: { hash: '', title: 'ড্যাশবোর্ড' },
  sale: { hash: 'sales/new', title: 'নতুন বিক্রি', group: 'sales' },
  sales: { hash: 'sales', title: 'বিক্রির তালিকা', group: 'sales' },
  collections: { hash: 'sales/collections', title: 'আদায়', group: 'sales' },
  installments: { hash: 'installments', title: 'কিস্তি' },
  // adminOnly: staff are sent to the dashboard, and the sidebar leaves it out.
  purchase: { hash: 'purchases/new', title: 'নতুন ক্রয়', group: 'purchases', adminOnly: true },
  purchases: { hash: 'purchases', title: 'ক্রয়ের তালিকা', group: 'purchases' },
  products: { hash: 'products', title: 'পণ্য', group: 'stock' },
  lowstock: { hash: 'products/low-stock', title: 'স্টক কম', group: 'stock' },
  customers: { hash: 'customers', title: 'কাস্টমার' },
  suppliers: { hash: 'suppliers', title: 'সাপ্লায়ার' },
  expenses: { hash: 'expenses', title: 'খরচ' },
  serials: { hash: 'serials', title: 'সিরিয়াল / IMEI' },
  warranty: { hash: 'warranty', title: 'ওয়ারেন্টি ক্লেইম' },
  faulty: { hash: 'faulty', title: 'নষ্ট মাল ও সাপ্লায়ার' },
  rsales: { hash: 'reports/sales', title: 'বিক্রির রিপোর্ট', group: 'reports' },
  rpnl: { hash: 'reports/profit-loss', title: 'লাভ-ক্ষতি', group: 'reports' },
  rstock: { hash: 'reports/stock', title: 'স্টক রিপোর্ট', group: 'reports' },
  rexpenses: { hash: 'reports/expenses', title: 'খরচের রিপোর্ট', group: 'reports' },
  msummary: { hash: 'somitee', title: 'সমিতির সারাংশ', group: 'somitee' },
  members: { hash: 'somitee/members', title: 'সমিতির সদস্য', group: 'somitee' },
  mdues: { hash: 'somitee/dues', title: 'মাসিক চাঁদা', group: 'somitee' },
  users: { hash: 'users', title: 'ইউজার', adminOnly: true },
  settings: { hash: 'settings', title: 'সেটিং', adminOnly: true },
};

// hash → page name, for reading the address bar.
const PAGE_BY_HASH = Object.fromEntries(Object.entries(PAGES).map(([name, p]) => [p.hash, name]));

// The page an address points at; anything unknown is the dashboard.
function pageFromHash(hash) {
  const key = String(hash || '').replace(/^#\/?/, '').replace(/\/+$/, '');
  return PAGE_BY_HASH[key] ?? 'dashboard';
}

/* The sidebar, built from the pages above. Only what the app really does is
   listed — no menu item leads to a placeholder. `emoji` is the colourful
   glyph the menu shows (drawn by the system's emoji font, nothing to load). */
const NAV = [
  { page: 'dashboard', label: 'ড্যাশবোর্ড', emoji: '🏠' },
  { group: 'sales', label: 'বিক্রি', emoji: '🛒', children: ['sale', 'sales', 'collections'] },
  { page: 'installments', label: 'কিস্তি', emoji: '📅' },
  { group: 'purchases', label: 'ক্রয়', emoji: '🚚', children: ['purchase', 'purchases'] },
  { group: 'stock', label: 'পণ্য ও স্টক', emoji: '📦', children: ['products', 'lowstock'] },
  { page: 'customers', label: 'কাস্টমার', emoji: '👥' },
  { page: 'suppliers', label: 'সাপ্লায়ার', emoji: '🏭' },
  { page: 'expenses', label: 'খরচ', emoji: '💸' },
  { page: 'serials', label: 'সিরিয়াল / IMEI', emoji: '#️⃣' },
  { page: 'warranty', label: 'ওয়ারেন্টি ক্লেইম', emoji: '🛡️' },
  { page: 'faulty', label: 'নষ্ট মাল ও সাপ্লায়ার', emoji: '🛠️' },
  { group: 'reports', label: 'রিপোর্ট', emoji: '📊', children: ['rsales', 'rpnl', 'rstock', 'rexpenses'] },
  { group: 'somitee', label: 'সমিতি', emoji: '🤝', children: ['msummary', 'members', 'mdues'] },
  { page: 'users', label: 'ইউজার', emoji: '👤' },
  { page: 'settings', label: 'সেটিং', emoji: '⚙️' },
];

// Header emoji for pages that share a sidebar group but are not the same
// thing — see pageEmoji(). Everything else takes its sidebar emoji.
const PAGE_EMOJI = {
  sales: '🧾',
  collections: '💵',
  purchases: '📋',
  lowstock: '⚠️',
  rsales: '📈',
  rpnl: '💰',
  rstock: '📦',
  rexpenses: '💸',
  msummary: '🤝',
  members: '🧑‍🤝‍🧑',
  mdues: '🗓️',
};

/* ---------------------------------------------------------------- icons

   One outline set (Heroicons-style, 24px grid, drawn with the text colour),
   inlined so the app keeps working with no internet. The markup asks for one
   by name with x-html="icon('cart')"; nothing reactive goes into it, so each
   is rendered once. */
const ICONS = {
  home: 'm2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25',
  cart: 'M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 0 0-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 0 0-16.536-1.84M7.5 14.25 5.106 5.272M6 20.25a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Zm12.75 0a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z',
  truck: 'M8.25 18.75a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m3 0h6m-9 0H3.375a1.125 1.125 0 0 1-1.125-1.125V14.25m17.25 4.5a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m3 0h1.125c.621 0 1.129-.504 1.09-1.124a17.902 17.902 0 0 0-3.213-9.193 2.056 2.056 0 0 0-1.58-.86H14.25M16.5 18.75h-2.25m0-11.177v-.958c0-.568-.422-1.048-.987-1.106a48.554 48.554 0 0 0-10.026 0 1.106 1.106 0 0 0-.987 1.106v7.635m12-6.677v6.677m0 4.5v-4.5m0 0h-12',
  cube: 'm21 7.5-9-5.25L3 7.5m18 0-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9',
  users: 'M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z',
  store: 'M13.5 21v-7.5a.75.75 0 0 1 .75-.75h3a.75.75 0 0 1 .75.75V21m-4.5 0H2.36m11.14 0H18m0 0h3.64m-1.39 0V9.349M3.75 21V9.349m0 0a3.001 3.001 0 0 0 3.75-.615A2.993 2.993 0 0 0 9.75 9.75c.896 0 1.7-.393 2.25-1.016a2.993 2.993 0 0 0 2.25 1.016c.896 0 1.7-.393 2.25-1.015a3.001 3.001 0 0 0 3.75.614m-16.5 0a3.004 3.004 0 0 1-.621-4.72l1.189-1.19A1.5 1.5 0 0 1 5.378 3h13.243a1.5 1.5 0 0 1 1.06.44l1.19 1.189a3 3 0 0 1-.621 4.72M6.75 18h3.75a.75.75 0 0 0 .75-.75V13.5a.75.75 0 0 0-.75-.75H6.75a.75.75 0 0 0-.75.75v3.75c0 .414.336.75.75.75Z',
  banknotes: 'M2.25 18.75a60.07 60.07 0 0 1 15.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 0 1 3 6h-.75m0 0v-.375c0-.621.504-1.125 1.125-1.125H20.25M2.25 6v9m18-10.5v.75c0 .414.336.75.75.75h.75m-1.5-1.5h.375c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125h-.375m1.5-1.5H21a.75.75 0 0 0-.75.75v.75m0 0H3.75m0 0h-.375a1.125 1.125 0 0 1-1.125-1.125V15m1.5 1.5v-.75A.75.75 0 0 0 3 15h-.75M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm3 0h.008v.008H18V10.5Zm-12 0h.008v.008H6V10.5Z',
  hashtag: 'M5.25 8.25h15m-16.5 7.5h15m-1.8-13.5-3.9 19.5m-2.1-19.5-3.9 19.5',
  shield: 'M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z',
  wrench: 'M11.42 15.17 17.25 21A2.652 2.652 0 0 0 21 17.25l-5.877-5.877M11.42 15.17l2.496-3.03c.317-.384.74-.626 1.208-.766M11.42 15.17l-4.655 5.653a2.548 2.548 0 1 1-3.586-3.586l6.837-5.63m5.108-.233c.55-.164 1.163-.188 1.743-.14a4.5 4.5 0 0 0 4.486-6.336l-3.276 3.277a3.004 3.004 0 0 1-2.25-2.25l3.276-3.276a4.5 4.5 0 0 0-6.336 4.486c.091 1.076-.071 2.264-.904 2.95l-.102.085m-1.745 1.437L5.909 7.5H4.5L2.25 3.75l1.5-1.5L7.5 4.5v1.409l4.26 4.26m-1.745 1.437 1.745-1.437m6.615 8.206L15.75 15.75M4.867 19.125h.008v.008h-.008v-.008Z',
  chart: 'M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z',
  search: 'm21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z',
  menu: 'M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5',
  chevronDown: 'm19.5 8.25-7.5 7.5-7.5-7.5',
  chevronRight: 'm8.25 4.5 7.5 7.5-7.5 7.5',
  collapse: 'm18.75 4.5-7.5 7.5 7.5 7.5m-6-15L5.25 12l7.5 7.5',
  expand: 'm5.25 4.5 7.5 7.5-7.5 7.5m6-15 7.5 7.5-7.5 7.5',
  close: 'M6 18 18 6M6 6l12 12',
  plus: 'M12 4.5v15m7.5-7.5h-15',
  logout: 'M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15m3 0 3-3m0 0-3-3m3 3H9',
  key: 'M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z',
  warning: 'M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z',
  check: 'M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  error: 'm9.75 9.75 4.5 4.5m0-4.5-4.5 4.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  info: 'm11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z',
  dots: 'M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z',
  printer: 'M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0 1 10.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0 .229 2.523a1.125 1.125 0 0 1-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0 0 21 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 0 0-1.913-.247M6.34 18H5.25A2.25 2.25 0 0 1 3 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 0 1 1.913-.247m10.5 0a48.536 48.536 0 0 0-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18 10.5h.008v.008H18V10.5Zm-3 0h.008v.008H15V10.5Z',
  doc: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z',
  trend: 'M2.25 18 9 11.25l4.306 4.306a11.95 11.95 0 0 1 5.814-5.518l2.74-1.22m0 0-5.94-2.281m5.94 2.28-2.28 5.941',
  undo: 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3',
  edit: 'm16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10',
  trash: 'm14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0',
  refresh: 'M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99',
  barcode: 'M3.75 4.5v15m3-15v15m3.75-15v15m2.25-15v15m3.75-15v15m3.75-15v15',
  user: 'M17.982 18.725A7.488 7.488 0 0 0 12 15.75a7.488 7.488 0 0 0-5.982 2.975m11.963 0a9 9 0 1 0-11.963 0m11.963 0A8.966 8.966 0 0 1 12 21a8.966 8.966 0 0 1-5.982-2.275M15 9.75a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  inbox: 'M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z',
  clock: 'M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  arrowRight: 'M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3',
  eye: 'M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  eyeOff: 'M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.773 3.162 10.065 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88',
};

/* Where a row menu goes: under the button that opened it, right-aligned to
   it, flipped above when there is no room below, and never off-screen. The
   menus are fixed elements at the end of <body> — inside a table they would be
   clipped by its scroll box. */
function menuPosition(anchor, width, height) {
  const r = anchor.getBoundingClientRect();
  const below = r.bottom + 4;
  const top = below + height > window.innerHeight ? Math.max(8, r.top - 4 - height) : below;
  const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
  return { top, left };
}

function iconSvg(name, cls = 'h-5 w-5') {
  const d = ICONS[name];
  if (!d) return '';
  return `<svg class="${cls}" fill="none" viewBox="0 0 24 24" stroke-width="1.6" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
}

// The invoice header. Items live in the cart, one entry per line.
//
// No sale_time here on purpose — the server stamps it at the moment of insert.
// A value seeded on the client would be the time the form was created, not the
// time of the sale.
/* `paid_amount` blank means the customer paid in full — submitSale() sends the
   cart total for it. The ordinary cash sale is the common one and should cost
   no typing; a credit sale is where the shopkeeper stops to enter a figure. */
function blankSale() {
  return {
    customer_name: '',
    customer_contact: '',
    customer_address: '',
    date: todayLocal(),
    comment: '',
    paid_amount: '',
    payment_method: 'cash',
    // The round-off, 1010 → 1000. Blank is none.
    discount: '',
    // 'cash' or 'installment' (কিস্তি). The inst_* fields are the plan; blank
    // total means the cash price, blank monthly means worked out, blank start
    // means the sale date and blank due day that date's day of the month.
    mode: 'cash',
    inst_total: '',
    inst_down: '',
    inst_months: 6,
    inst_monthly: '',
    inst_start: '',
    inst_due_day: '',
    guarantor_name: '',
    guarantor_contact: '',
  };
}

// The current month as YYYY-MM, local time.
function thisMonth() {
  return todayLocal().slice(0, 7);
}

// YYYY-MM plus n months.
function addMonthKey(month, n) {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

// Months from a to b inclusive, as YYYY-MM; empty when b is before a.
function monthsBetween(a, b) {
  const out = [];
  for (let m = a; m <= b && out.length < 600; m = addMonthKey(m, 1)) out.push(m);
  return out;
}

/* The date instalment n falls due: due_day of the month n months after the
   plan's start, or that month's last day when it is shorter. Must match the
   description of installment_plans in server.js. */
function installmentDate(start, n, dueDay) {
  const month = addMonthKey(String(start).slice(0, 7), n);
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  return `${month}-${String(Math.min(Number(dueDay) || 1, last)).padStart(2, '0')}`;
}

const BN_MONTH_NAMES = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];

// The "add an item" row above the cart. Price is per piece, matching the
// invoice's "Price/ Unit" column; the line amount is derived, never typed.
function blankLine() {
  return { item_name: '', quantity: 1, unit_price: '', serial_no: '' };
}

// The units scanned in on the Dealer form for one product, newest first.
// purchase_id is the dealer_purchases row the server grows with each scan.
function blankBatch() {
  return { purchase_id: null, item_name: '', units: [] };
}

/* Serial receiving is one POST per scan, and a scanner can fire the next scan
   before the last reply is back. Chaining them keeps them in order, which is
   what lets each scan carry the purchase id the one before it created.

   Module-level, not a component property: Alpine wraps component state in a
   reactive Proxy, and calling .then on a proxied Promise throws. */
let scanQueue = Promise.resolve();
function queueScan(task) {
  const next = scanQueue.then(task, task);
  scanQueue = next.catch(() => {});
  return next;
}

/* A short tone for each scan, so the cashier knows the result without looking
   up: one high beep for OK, two low ones for a refusal. Web Audio, no sound
   file to load; a browser that refuses audio simply stays silent. */
let audioCtx = null;
function beep(ok) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const tones = ok ? [[880, 0]] : [[220, 0], [220, 0.16]];
    for (const [freq, at] of tones) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = freq;
      osc.type = ok ? 'sine' : 'square';
      gain.gain.value = 0.08;
      osc.connect(gain).connect(audioCtx.destination);
      const start = audioCtx.currentTime + at;
      osc.start(start);
      osc.stop(start + 0.12);
    }
  } catch {
    /* no audio — the toast still says it */
  }
}

// Same code, case aside — how serials are compared everywhere, matching the
// server's COLLATE NOCASE index.
function sameCode(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/* Groups invoice lines under their invoices.

   The server sends both flat; doing the join once per load keeps every list and
   total that follows a simple walk over invoices, instead of re-grouping all
   lines on each render.

   A line that references no known invoice cannot occur after migration, but if
   one ever did it would silently vanish from the history — so it is shown as an
   invoice of its own instead.

   Returns are hung on the same walk: each invoice gets its `returns` (each
   with its own `lines`), and each sale line the `returned_qty` and
   `returned_amount` that came back against it, so no total below has to
   search the returns again. Warranty claims likewise: `claims` on both the
   invoice and the line, oldest first. */
function buildInvoices(invoices, lines, returns = [], returnLines = [], claims = []) {
  const byId = new Map();
  for (const inv of invoices) byId.set(Number(inv.id), { ...inv, key: `i${inv.id}`, lines: [], returns: [], claims: [] });
  for (const c of claims) byId.get(Number(c.invoice_id))?.claims.push(c);
  const claimsBySale = new Map();
  for (const c of claims) {
    const list = claimsBySale.get(Number(c.sale_id)) || [];
    list.push(c);
    claimsBySale.set(Number(c.sale_id), list);
  }

  const returnsById = new Map();
  for (const r of returns) {
    const ret = { ...r, lines: [] };
    returnsById.set(Number(r.id), ret);
    byId.get(Number(r.invoice_id))?.returns.push(ret);
  }
  const backBySale = new Map();
  for (const rl of returnLines) {
    const ret = returnsById.get(Number(rl.return_id));
    if (!ret) continue;
    ret.lines.push(rl);
    const back = backBySale.get(Number(rl.sale_id)) || { qty: 0, amount: 0 };
    back.qty += Number(rl.quantity || 0);
    back.amount += Number(rl.amount || 0);
    backBySale.set(Number(rl.sale_id), back);
  }
  for (const line of lines) {
    const back = backBySale.get(Number(line.id));
    line.returned_qty = back ? back.qty : 0;
    line.returned_amount = back ? back.amount : 0;
    line.claims = claimsBySale.get(Number(line.id)) || [];
  }

  const orphans = [];
  for (const line of lines) {
    const inv = byId.get(Number(line.invoice_id));
    if (inv) inv.lines.push(line);
    else orphans.push({ ...line, key: `o${line.id}`, lines: [line], returns: [], claims: [] });
  }

  const byLine = (a, b) => (Number(a.line_no) || 0) - (Number(b.line_no) || 0) || Number(a.id) - Number(b.id);
  const grouped = [...byId.values()].filter((inv) => inv.lines.length > 0);
  for (const inv of grouped) inv.lines.sort(byLine);

  return [...grouped, ...orphans].sort((a, b) => Number(b.id) - Number(a.id));
}

// Dealer purchases are how stock and prices both enter the shop, so the form
// carries the product's full detail, not just a total cost.
function blankDealer() {
  return {
    dealer_name: '',
    barcode: '',
    item_name: '',
    quantity: '',
    cost_price: '',
    selling_price: '',
    warranty_months: '',
    unit: 'pcs',
    date: todayLocal(),
  };
}

/* One running cost. `category` is the খরচের খাত — free text, offered back as a
   suggestion next time. `amount` is the whole expense, not a unit price. */
function blankExpense() {
  return { id: null, category: '', amount: '', note: '', date: todayLocal() };
}

function blankProduct() {
  return {
    id: null,
    item_name: '',
    barcode: '',
    quantity: '',
    cost_price: '',
    selling_price: '',
    warranty_months: 0,
    unit: 'pcs',
    category_id: '',
  };
}

/* Adds N months to a YYYY-MM-DD date, clamping to the end of the target month
   so 31 Jan + 1 month is 28 Feb (29 in a leap year) rather than spilling into
   March. Used for warranty expiry.

   new Date(y, mo, 0) is the last day of month `mo`: the constructor's month
   argument is 0-based, so `mo` names the *following* month and day 0 steps back
   one day from it. Leap years included, with no lookup table. Building from
   numbers also avoids the UTC parsing trap that todayLocal() warns about. */
function addMonths(dateStr, months) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  // Guarded against null explicitly: Number(null) is 0, which is finite, so a
  // missing warranty would otherwise return the sale date unchanged.
  if (!m || months == null || months === '') return '';
  const n = Number(months);
  if (!Number.isFinite(n) || n <= 0) return '';

  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(year, month, 0).getDate();
  const pad = (x) => String(x).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(Math.min(Number(m[3]), lastDay))}`;
}

function shopApp() {
  return {
    // ---------------------------------------------------------------- auth
    isLoggedIn: false,
    authView: 'login',
    loginEmail: '',
    loginPassword: '',
    loginError: '',
    showLoginPassword: false,
    loggingIn: false,

    // Change password (signed in only) — replaces the old public reset flow.
    isPasswordOpen: false,
    currentPassword: '',
    newPassword: '',
    resetError: '',
    resetSuccess: '',
    showResetPassword: false,
    resetting: false,

    // Shop identity — name, address, contacts. See js/shop-config.js.
    shop: window.SHOP,

    // Who is signed in, from /api/session or the login form. Shown in the
    // profile menu; the server's cookie is what actually authorises.
    userEmail: '',
    // 'admin' or 'staff'. Only decides what is shown; every admin-only route
    // is refused by the server for staff regardless.
    userRole: '',
    // The signed-in person's name, printed on the receipts they issue.
    // Empty until they set one; the server then uses their email instead.
    userName: '',

    // The Users page (admin only).
    users: [],
    userDraft: { name: '', email: '', password: '', role: 'staff' },
    userError: '',
    savingUser: false,

    // ---------------------------------------------------------------- shell
    page: pageFromHash(location.hash),
    pages: PAGES,
    // Sidebar groups unfolded right now. Reassigned, never pushed to: a
    // change inside a nested value was once missed here (the old collapsing
    // sections), while a new top-level value is always picked up.
    navOpenGroups: [],
    sidebarCollapsed: readSidebarCollapsed(),
    // The phone/tablet drawer.
    navOpen: false,
    profileOpen: false,
    alertsOpen: false,

    // Global search (Ctrl+K), over what /api/data has already loaded.
    searchQuery: '',
    searchOpen: false,
    searchIndex: 0,
    // One colour per day on the dashboard's 7-day chart, oldest first; the
    // last is today's, the shop's own green.
    chartColors: [
      ['#4ade80', '#16a34a'], ['#60a5fa', '#2563eb'], ['#c084fc', '#7c3aed'], ['#fbbf24', '#f59e0b'],
      ['#2dd4bf', '#0d9488'], ['#fb923c', '#ea580c'], ['#22c55e', '#166534'],
    ],
    // A field to focus on arriving at the next page, set by a jump (Restock).
    pendingFocus: '',

    // ------------------------------------------------------------ dashboard
    inventory: [],
    sales: [],
    purchases: [],
    loading: false,
    loadError: '',

    invSearch: '',
    saleSearch: '',
    dealerSearch: '',
    // Which money receipts the sales history lists: 'all' | 'due' | 'paid'.
    saleStatus: 'all',
    // Buying price and Margin (Products & Stock) and Profit (Sales History)
    // start blurred — a customer glancing at the screen should not read the
    // shop's costs or margins off it. marginVisible covers both Buying and
    // Margin, since either one gives the other away. Never persisted: every
    // fresh visit starts hidden again.
    marginVisible: false,
    profitVisible: false,
    /* The desktop sales table's actions menu (Paid / Return / Warranty),
       opened from the arrow beside Print: { inv, top, left } or null.
       One menu for the whole table, positioned under the arrow that opened
       it — see openActionsMenu(). */
    actionsMenu: null,
    // Both start collapsed to five rows; "Show all" opens them fully.
    invLimit: ROWS_COLLAPSED,
    salesLimit: ROWS_COLLAPSED,
    expensesLimit: ROWS_COLLAPSED,
    purchasesLimit: ROWS_COLLAPSED,
    // Exposed so the markup can use the constant instead of repeating the
    // literal 5 — those copies do not follow when the constant changes.
    rowsCollapsed: ROWS_COLLAPSED,

    // Products page: which stock to list — 'all', 'low', 'out' or 'serial'.
    invFilter: 'all',
    // The products table's row menu, placed like actionsMenu: { item, top, left }.
    productMenu: null,

    // Filters on the derived Customers and Suppliers pages.
    customerSearch: '',
    customerDueOnly: false,
    // Due Collections page: search over customer, phone, receipt and staff.
    collectionSearch: '',
    supplierSearch: '',

    sale: blankSale(),
    paymentMethods: PAYMENT_METHODS,
    units: UNITS,
    // The invoice being built: [{ key, item_name, quantity, unit_price, serial_no }].
    cart: [],
    line: blankLine(),
    cartSeq: 0,
    // Invoices with their lines attached — see buildInvoices().
    invoices: [],
    // Returns as the server sends them, flat. buildInvoices() also hangs each
    // on its invoice; these copies are for the date-range totals.
    returns: [],
    returnLines: [],
    /* The Return dialog: { invoice, rows, reason, scan, error, saving } or null.
       Each row is one invoice line: { line, left, qty, condition }. */
    returnDraft: null,
    // Warranty claims, flat as the server sends them; buildInvoices() also
    // hangs each on its invoice and its line.
    claims: [],
    /* The warranty dialog. New claim:
         { kind: 'new', invoice, saleId, qty, problem, replaceNow, code, error, saving }
       Settling an open one:
         { kind: 'resolve', claim, invoice, action, code, note, error, saving } */
    claimDraft: null,
    // Warranty section: every claim, or only the open ones.
    claimFilter: 'open',
    // Faulty stock moved on by hand, and the serials now faulty or at the
    // supplier — see the stock_movements table in server.js.
    movements: [],
    faultyUnits: [],
    /* Money collected on dues after the receipt was issued, newest first, as
       the server sends it — see the due_payments table in server.js. */
    duePayments: [],
    /* The faulty-stock dialog: { row, to, qty, party, note, newSerial,
       productId, error, saving } or null. `row` is a faultyQueue entry, or
       null when marking shelf stock faulty, where productId picks the product. */
    moveDraft: null,
    dealer: blankDealer(),
    savingSale: false,
    savingDealer: false,

    // Barcode scanning. A USB scanner types the code then presses Enter, so
    // there is no need to detect fast typing — see scanBarcode().
    scanCode: '',
    unknownBarcode: '',
    dealerScanCode: '',

    /* Serial scanning is the second half of a till scan: the product barcode
       says *what* was sold, the serial says *which piece*. serialTarget is the
       cart line the next scanned serial belongs to — the line just added — so
       the shopkeeper never has to point at a row. */
    serialCode: '',
    serialTarget: null,
    // An unregistered serial scanned for a tracked line, waiting on the
    // cashier's "Sell anyway": { code, key } or null.
    serialOverride: null,
    // The last code each scan box took, and when — see repeatScan().
    lastScan: {},

    // Dealer form, serial receiving — see scanDealerSerial().
    dealerSerialCode: '',
    dealerBatch: blankBatch(),

    // Sale form: the in-stock serials of each tracked product in the cart, by
    // product id — picked from a list when the scanner is not to hand.
    saleSerials: {},
    saleSerialsLoading: false,

    // Product screen: the available serials of the product being edited.
    productSerials: [],
    productSerialCode: '',
    productSerialsLoading: false,

    // Serial / IMEI page. Fetched page by page from the server, never
    // shipped with /api/data — a year of phones is thousands of rows.
    serialQuery: '',
    serialStatus: 'all',
    serialProductId: '',
    serialRows: [],
    serialTotal: 0,
    serialLoading: false,
    serialLoaded: false,
    // History / remove dialog: { mode, row, events, note, error, saving, loading }.
    // Return opens the invoice's Return dialog instead — see openReturnForSerial().
    serialDialog: null,

    // Expenses — the form panel, the list, and the edit dialog.
    expenses: [],
    expense: blankExpense(),
    savingExpense: false,
    expenseSearch: '',
    isExpenseOpen: false,
    expenseDraft: blankExpense(),
    expenseError: '',
    savingExpenseEdit: false,
    confirmExpenseDelete: false,

    // Product manager
    isProductOpen: false,
    productMode: 'add',
    product: blankProduct(),

    // Product categories and shop settings, both from /api/data.
    categories: [],
    settings: { scanner_enabled: false },
    // The till's category filter for the product picker; '' = all.
    saleCategory: '',
    // Products page filter by category; '' = all, 'none' = uncategorised.
    invCategory: '',
    // Settings page: the category being added or renamed.
    categoryDraft: { id: null, name: '' },
    savingCategory: false,
    savingProduct: false,
    productError: '',
    confirmDelete: false,

    /* Date filter, shared by the sales and expense lists so that
       net = profit − expenses is a true subtraction rather than two ranges
       compared by accident. Starts on today; setDateRange('all') clears both
       back to '', which means all time. */
    dateFrom: todayLocal(),
    dateTo: todayLocal(),

    isReceiptOpen: false,
    currentReceipt: {},
    baseTitle: document.title,

    /* Recording a payment against an invoice already issued. `paymentDraft`
       holds a copy, never the live invoice — see openPayment(). */
    isPaymentOpen: false,
    // Asked before saving a sale with no contact number — see submitSale().
    isPhoneAlertOpen: false,
    paymentDraft: { id: null, edit: false, base: 0, discount: '', refunded: 0, paid_amount: '', amount: '', paidBefore: 0, dueNow: 0 },
    paymentError: '',
    savingPayment: false,

    // ------------------------------------------------------------- কিস্তি
    // Plans and their payments as the server sends them. Each invoice sold on
    // কিস্তি also gets its plan as inv.plan — see loadData().
    installmentPlans: [],
    installmentPayments: [],
    // The installments page: 'running' | 'month' | 'overdue' | 'closed' | 'all'.
    instFilter: 'running',
    instSearch: '',
    // The plan dialog: { id, amount, note, error, saving, edit } or null.
    planDialog: null,

    // ------------------------------------------------------------- সমিতি
    members: [],
    memberTx: [],
    memberSearch: '',
    memberShowInactive: false,
    // The month the মাসিক চাঁদা page shows, YYYY-MM.
    duesMonth: thisMonth(),
    // Add / edit a member: { id, name, phone, address, join_date,
    // monthly_amount, status, note, error, saving } or null.
    memberDraft: null,
    // A member's ledger on screen: the member's id, or null.
    memberViewId: null,
    // চাঁদা for several months: { member, months, amount, note, error, saving }.
    depositDraft: null,
    // A withdrawal or adjustment: { member, type, amount, date, note, error, saving }.
    memberTxDraft: null,
    // Collecting one month in one click — the id being saved, so the button
    // can say so and a double click does not pay twice.
    collectingMember: null,

    // A printable slip (instalment receipt, statement, চাঁদা receipt, member
    // ledger) — see openSlip(). Printed on its own, like the memo.
    isSlipOpen: false,
    slip: null,

    toast: { show: false, message: '', type: 'success' },
    toastTimer: null,
    refreshTimer: null,

    async init() {
      // Restore the tab title after the print/save-as-PDF dialog closes.
      window.addEventListener('afterprint', () => {
        document.title = this.baseTitle;
      });

      // Show the dashboard immediately if this browser was signed in, so a
      // refresh does not flash the login card, then confirm with the server.
      // The cookie can have expired while the tab was closed, and only the
      // server knows that.
      if (readSession()) this.isLoggedIn = true;

      // The address bar is the router: back/forward and a pasted link both
      // arrive here.
      window.addEventListener('hashchange', () => this.enterPage(pageFromHash(location.hash)));
      this.enterPage(this.page, { initial: true });

      try {
        const res = await fetch('/api/session');
        const data = await res.json().catch(() => ({}));
        if (data.authenticated) {
          this.isLoggedIn = true;
          this.userEmail = data.email || '';
          this.userRole = data.role || '';
          this.userName = data.name || '';
          writeSession(true);
          // The page in the address bar was entered before the role was known.
          this.enterPage(this.page, { initial: true });
          this.loadData();
        } else {
          this.isLoggedIn = false;
          writeSession(false);
        }
      } catch {
        // Offline or the server is down. Keep whatever the local hint said and
        // let loadData surface the real error rather than logging the shop out
        // of a till that is working fine.
        if (this.isLoggedIn) this.loadData();
      }
    },

    // The emoji on a page's header chip: its sidebar emoji, or its group's,
    // except where a page in a group deserves one of its own.
    pageEmoji(name) {
      if (PAGE_EMOJI[name]) return PAGE_EMOJI[name];
      const hit = NAV.find((n) => n.page === name) || NAV.find((n) => n.children?.includes(name));
      return hit?.emoji || '📄';
    },

    get isAdmin() {
      return this.userRole === 'admin';
    },

    // The sidebar for whoever is signed in: admin-only pages are left out for
    // staff, and a group left with no pages goes too.
    get nav() {
      const allowed = (name) => this.isAdmin || !PAGES[name].adminOnly;
      return NAV.map((item) => (item.children ? { ...item, children: item.children.filter(allowed) } : item)).filter(
        (item) => (item.children ? item.children.length > 0 : allowed(item.page))
      );
    },

    /* ---------------------------------------------------------------- shell */

    // Navigate. Goes through the address bar so back/forward work, except
    // when already on the page — the hash would not change, and the caller
    // (a jump from another page, say) still wants the page entered afresh.
    go(name) {
      if (!PAGES[name]) name = 'dashboard';
      this.navOpen = false;
      this.profileOpen = false;
      this.alertsOpen = false;
      if (name === this.page) {
        this.enterPage(name);
        return;
      }
      location.hash = `#/${PAGES[name].hash}`;
    },

    // Everything that happens on arriving at a page, however it was reached.
    enterPage(name, { initial = false } = {}) {
      this.page = PAGES[name] ? name : 'dashboard';
      // Before the session answers the role is unknown (''), so nothing is
      // redirected yet; init() enters the page again once it is.
      if (PAGES[this.page].adminOnly && this.userRole && !this.isAdmin) {
        this.page = 'dashboard';
        history.replaceState(null, '', '#/');
      }
      this.navOpen = false;
      this.actionsMenu = null;
      this.productMenu = null;
      // The page's own group unfolds, and the ones it left fold away, so the
      // sidebar never grows into a list of every page visited.
      const group = PAGES[this.page].group;
      if (group) this.navOpenGroups = [group];
      this.baseTitle = `${PAGES[this.page].title} — ${this.shop?.name || 'বন্ধু ইলেকট্রনিক্স'}`;
      if (!this.isReceiptOpen) document.title = this.baseTitle;
      if (!initial) window.scrollTo({ top: 0 });

      // The serial list is fetched on demand, not with the dashboard — see
      // GET /api/serials — so arriving on its page is what loads it.
      if (this.page === 'serials' && !this.serialLoaded && this.isLoggedIn) this.loadSerials();
      if (this.page === 'users' && this.isAdmin) this.loadUsers();

      // The two tills open ready for the scanner: a shopkeeper with a box in
      // one hand should never have to click into the barcode field first. A
      // jump that already knows the next field (Restock) names it instead.
      // Without a scanner the till opens on the product picker instead.
      const focus =
        this.pendingFocus ||
        { sale: this.settings.scanner_enabled ? 'scanInput' : 'lineItem', purchase: this.settings.scanner_enabled ? 'dealerScan' : '' }[this.page];
      this.pendingFocus = '';
      if (focus) this.focusWhenShown(focus);
    },

    /* Focus a ref once its page is on screen. x-show reveals a panel on the
       next animation frame (setTimeout in a background tab), after nextTick,
       and focus() on a field that is still display:none does nothing — so
       wait for it to have a box, a few frames at most. */
    focusWhenShown(ref, tries = 10) {
      this.$nextTick(() => {
        const step = (left) => {
          const el = this.$refs[ref];
          if (!el) return;
          if (el.offsetParent !== null) el.focus();
          else if (left > 0) (document.visibilityState === 'visible' ? requestAnimationFrame : setTimeout)(() => step(left - 1));
        };
        step(tries);
      });
    },

    pageTitle(name) {
      return PAGES[name]?.title || '';
    },

    // The group a page sits in, for highlighting its parent in the sidebar.
    pageGroup(name) {
      return PAGES[name]?.group || '';
    },

    toggleNavGroup(group) {
      this.navOpenGroups = this.navOpenGroups.includes(group)
        ? this.navOpenGroups.filter((g) => g !== group)
        : [...this.navOpenGroups, group];
    },

    // A folded sidebar has no room for a group's children, so its icon goes
    // straight to the group's first page instead.
    openNavGroup(item) {
      if (this.sidebarCollapsed && window.matchMedia('(min-width: 1024px)').matches) {
        this.go(item.children[0]);
        return;
      }
      this.toggleNavGroup(item.group);
    },

    toggleSidebar() {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      writeSidebarCollapsed(this.sidebarCollapsed);
    },

    // A count beside a menu item, only where something is waiting on the shop.
    navCount(name) {
      if (name === 'lowstock') return this.lowStockItems.length;
      if (name === 'warranty') return this.openClaimCount;
      if (name === 'faulty') return this.faultyQueue.length;
      if (name === 'installments') return this.overduePlans.length;
      return 0;
    },

    icon: iconSvg,

    // Dashboard quick action: the expense form, ready to type.
    newExpense() {
      this.pendingFocus = 'expCategory';
      this.go('expenses');
    },

    // ------------------------------------------------------------- helpers
    today: todayLocal,

    fmt(n) {
      const v = Number(n);
      if (!Number.isFinite(v)) return '৳ ০';
      return '৳ ' + bnNumber(v);
    },

    // "৭ ডিসে, ২০২৬"
    fmtDate(d) {
      if (!d) return '—';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
      const dt = new Date(`${d}T00:00:00`);
      if (Number.isNaN(dt.getTime())) return d;
      return dt.toLocaleDateString('bn-BD', { day: 'numeric', month: 'short', year: 'numeric' });
    },

    // Plain number, no currency mark — the memo's amount columns carry the
    // taka sign once in the header instead of on every row.
    fmtNum(n) {
      const v = Number(n);
      if (!Number.isFinite(v)) return '০';
      return bnNumber(v);
    },

    // Any number or id shown as is, in Bangla digits: memo no., counts.
    bn(value) {
      return bnDigits(value);
    },

    // DD-MM-YYYY, the format the printed memo uses.
    fmtDateDMY(d) {
      if (!d) return '—';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
      const [y, m, day] = d.split('-');
      return bnDigits(`${day}-${m}-${y}`);
    },

    // "16:02" -> "বিকাল ০৪:০২". Sales recorded before times were stored print
    // an em dash rather than a made-up one.
    fmtTime(t) {
      if (!t) return '—';
      const match = /^(\d{1,2}):(\d{2})/.exec(t);
      if (!match) return t;
      const hours = Number(match[1]);
      if (!Number.isFinite(hours) || hours > 23) return t;
      const part =
        hours < 4 ? 'রাত' : hours < 12 ? 'সকাল' : hours < 15 ? 'দুপুর' : hours < 18 ? 'বিকাল' : hours < 20 ? 'সন্ধ্যা' : 'রাত';
      const hour12 = hours % 12 || 12;
      return `${part} ${bnDigits(String(hour12).padStart(2, '0'))}:${bnDigits(match[2])}`;
    },

    // Price per unit. Stored sales keep the total, so older rows — and any row
    // whose total was edited directly in the database — still show a sensible
    // per-unit figure.
    unitPrice(row) {
      const qty = Number(row?.quantity);
      const total = Number(row?.total_price);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(total)) return 0;
      return total / qty;
    },

    // Amount spelled out under the totals, as invoices here are expected to.
    amountInWords(n) {
      const v = Number(n);
      if (!Number.isFinite(v) || v < 0) return '—';
      const taka = Math.floor(v);
      // Rounded, not truncated, so 0.999 reads as one taka rather than 99 paisa.
      const paisa = Math.round((v - taka) * 100);
      if (paisa === 100) return `${integerWords(taka + 1)} টাকা মাত্র`;
      const words = `${integerWords(taka)} টাকা`;
      return paisa ? `${words} ${twoDigitWords(paisa)} পয়সা মাত্র` : `${words} মাত্র`;
    },

    /* Turns a failed response into something the shopkeeper can act on.

       The case worth naming: if the server process is still running a build
       from before these routes existed, Express answers with an HTML 404 page.
       res.json() then throws, leaving no `error` field, and the old code fell
       back to a blank "could not save" that gave no clue the real fix was to
       restart the server. */
    async describeFailure(res, fallback) {
      const body = await res.text().catch(() => '');
      try {
        const data = JSON.parse(body);
        if (data && data.error) return data.error;
      } catch {
        /* not JSON — handled below */
      }
      if (res.status === 404 && /<!DOCTYPE|<html/i.test(body)) {
        return 'সার্ভার এখনো আপডেট হয়নি — অ্যাপ restart করে আবার চেষ্টা করুন।';
      }
      return `${fallback} (সার্ভার কোড ${res.status})`;
    },

    notify(message, type = 'success') {
      this.toast = { show: true, message, type };
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        this.toast.show = false;
      }, 3500);
    },

    // Live "Amount" preview under the sale form, and the figure actually
    // saved as the sale total.
    lineTotal(l) {
      const qty = Number(l?.quantity);
      const unit = Number(l?.unit_price);
      if (!Number.isFinite(qty) || !Number.isFinite(unit)) return 0;
      return qty * unit;
    },

    // Amount of the row being typed, before it is added.
    get lineAmount() {
      return this.lineTotal(this.line);
    },

    get cartTotal() {
      return this.cart.reduce((sum, l) => sum + this.lineTotal(l), 0);
    },

    // Pieces only: meters of cable are not pieces, and are counted apart.
    get cartPieces() {
      return this.cart.filter((l) => unitId(l.unit) === 'pcs').reduce((sum, l) => sum + (Number(l.quantity) || 0), 0);
    },

    get cartMeters() {
      return round2(this.cart.filter((l) => unitId(l.unit) === 'meter').reduce((sum, l) => sum + (Number(l.quantity) || 0), 0));
    },

    // "3 pcs", "3 pcs · 12.5 m", "12.5 m" — for the cart header and total card.
    get cartCountText() {
      const parts = [];
      if (this.cartPieces || !this.cartMeters) parts.push(`${bnDigits(this.cartPieces)} পিস`);
      if (this.cartMeters) parts.push(`${this.fmtQty(this.cartMeters)} মিটার`);
      return parts.join(' · ');
    },

    // A quantity as printed: whole numbers bare, meters to at most 2 decimals.
    fmtQty(n) {
      const v = Number(n);
      if (!Number.isFinite(v)) return '';
      return bnDigits(round2(v));
    },

    // "2.5 m" for a meter line, the bare number for pieces.
    qtyText(row) {
      return unitId(row?.unit) === 'meter' ? `${this.fmtQty(row.quantity)} মি` : this.fmtQty(row?.quantity);
    },

    unitOfName(name) {
      return unitId(this.productByName(name)?.unit);
    },

    /* --------------------------------------------- the sale's money

       Total is what the lines come to; the round-off comes off it to give the
       payable. What the customer hands over may be more than the payable when
       they are clearing older dues as well — the server applies the extra to
       their oldest receipts. */
    get saleRoundOff() {
      const d = Number(this.sale.discount);
      return this.sale.discount === '' || !Number.isFinite(d) || d < 0 ? 0 : Math.min(d, this.cartTotal);
    },

    get salePayable() {
      return round2(Math.max(0, this.cartTotal - this.saleRoundOff));
    },

    // Knocks the odd taka off: 1010 → 1000, 605 → 600, 1234 → 1230.
    roundOffSale() {
      const off = round2(this.cartTotal % 10);
      this.sale.discount = off > 0 ? off : '';
    },

    // What the customer hands over now. Blank is the payable, in full.
    get saleReceived() {
      if (this.sale.paid_amount === '') return this.salePayable;
      const paid = Number(this.sale.paid_amount);
      return Number.isFinite(paid) && paid >= 0 ? paid : 0;
    },

    /* What the customer would still owe on the invoice being built. The
       shopkeeper types only what was handed over; the due follows from it, and
       is shown before the receipt is printed rather than after. */
    get saleDue() {
      return Math.max(0, round2(this.salePayable - this.saleReceived));
    },

    /* What this customer owes on earlier receipts, found the way the Customers
       page and the server find them: by phone if one is typed, else by name.
       0 for a walk-in, or a customer with nothing owing. */
    get salePreviousDue() {
      const contact = String(this.sale.customer_contact || '').trim();
      const name = String(this.sale.customer_name || '').trim();
      const key = contact ? `c:${contact}` : name ? `n:${name.toLowerCase()}` : null;
      if (!key) return 0;
      const row = this.customers.find((c) => c.key === key);
      return row && row.due > PAID_EPSILON ? round2(row.due) : 0;
    },

    /* A name typed with no phone that belongs to exactly one customer who has
       a phone — on any of their receipts, under that name. The sale form
       offers the number, because without it the sale is a stranger's and
       finds none of their dues. null when there is a phone, no name, or the
       name is shared by several customers. */
    get saleCustomerByName() {
      const name = String(this.sale.customer_name || '').trim().toLowerCase();
      if (!name || String(this.sale.customer_contact || '').trim()) return null;
      const contacts = new Set();
      for (const inv of this.invoices) {
        const contact = String(inv.customer_contact || '').trim();
        if (contact && String(inv.customer_name || '').trim().toLowerCase() === name) contacts.add(contact);
      }
      if (contacts.size !== 1) return null;
      const [contact] = contacts;
      return this.customers.find((c) => c.key === `c:${contact}`) || null;
    },

    // The phone alert's three ways out.
    phoneAlertAddNumber() {
      this.isPhoneAlertOpen = false;
      this.$nextTick(() => document.getElementById('sale-contact')?.focus());
    },

    // Back to the form with the number filled, so the previous due shows
    // before anything is saved — the Paid box now means something else.
    phoneAlertUseMatch() {
      const match = this.saleCustomerByName;
      if (match) this.sale.customer_contact = match.contact;
      this.isPhoneAlertOpen = false;
    },

    phoneAlertSaveAnyway() {
      this.isPhoneAlertOpen = false;
      this.submitSale({ withoutPhone: true });
    },

    // A phone typed for a customer the shop knows, with the name left blank:
    // the name from their latest receipt.
    // The address too, from the latest receipt that has one.
    fillSaleCustomerName() {
      const contact = String(this.sale.customer_contact || '').trim();
      if (!contact) return;
      if (!String(this.sale.customer_name || '').trim()) {
        const row = this.customers.find((c) => c.key === `c:${contact}`);
        if (row?.name) this.sale.customer_name = row.name;
      }
      if (!String(this.sale.customer_address || '').trim()) {
        const last = this.invoices.find((inv) => inv.customer_contact === contact && inv.customer_address);
        if (last) this.sale.customer_address = last.customer_address;
      }
    },

    /* ----------------------------------------------- the sale on কিস্তি

       The same rules as validateInstallment() in server.js, worked out as the
       shopkeeper types so the plan is visible before it is saved. */
    get isInstallmentSale() {
      return this.sale.mode === 'installment';
    },

    // Blank is the cash price: a plan with no extra charged.
    get instTotal() {
      const t = Number(this.sale.inst_total);
      return this.sale.inst_total === '' || !Number.isFinite(t) ? this.salePayable : round2(t);
    },

    get instDown() {
      const d = Number(this.sale.inst_down);
      return this.sale.inst_down === '' || !Number.isFinite(d) ? 0 : round2(d);
    },

    get instRest() {
      return Math.max(0, round2(this.instTotal - this.instDown));
    },

    get instMonths() {
      const m = Number(this.sale.inst_months);
      return Number.isInteger(m) && m > 0 ? m : 0;
    },

    get instMonthlyAuto() {
      return this.instMonths ? Math.ceil(this.instRest / this.instMonths) : 0;
    },

    get instMonthly() {
      const m = Number(this.sale.inst_monthly);
      return this.sale.inst_monthly === '' || !Number.isFinite(m) ? this.instMonthlyAuto : round2(m);
    },

    // The last instalment takes what is left, so it can be smaller.
    get instLast() {
      return round2(this.instRest - this.instMonthly * (this.instMonths - 1));
    },

    // The profit on credit: what the plan charges above the cash price.
    get instExtra() {
      return Math.max(0, round2(this.instTotal - this.salePayable));
    },

    get instStart() {
      return this.sale.inst_start || this.sale.date || todayLocal();
    },

    get instDueDay() {
      const d = Number(this.sale.inst_due_day);
      return this.sale.inst_due_day === '' || !Number.isInteger(d) ? Number(this.instStart.slice(8, 10)) : d;
    },

    get instFirstDate() {
      return installmentDate(this.instStart, 1, this.instDueDay);
    },

    get instLastDate() {
      return installmentDate(this.instStart, this.instMonths || 1, this.instDueDay);
    },

    // Why the plan cannot be saved as it stands, or ''.
    get instError() {
      if (!this.cart.length) return '';
      if (this.instTotal < this.salePayable - PAID_EPSILON) return `কিস্তির মোট দাম নগদ দামের (${this.fmt(this.salePayable)}) চেয়ে কম হতে পারে না।`;
      if (this.instDown < 0) return 'ডাউন পেমেন্ট শূন্য বা তার বেশি হতে হবে।';
      if (this.instDown >= this.instTotal - PAID_EPSILON) return 'ডাউন পেমেন্ট কিস্তির মোট দামের চেয়ে কম হতে হবে।';
      if (!this.instMonths || this.instMonths > 60) return 'কিস্তির মাস ১ থেকে ৬০-এর মধ্যে হতে হবে।';
      if (!(this.instMonthly > 0)) return 'মাসিক কিস্তি শূন্যের বেশি হতে হবে।';
      if (this.instMonthly * this.instMonths < this.instRest - PAID_EPSILON) {
        return `${bnDigits(this.instMonths)} মাসে ${this.fmt(this.instMonthly)} করে দিলে ${this.fmt(this.instRest)} শোধ হয় না।`;
      }
      if (this.instLast <= PAID_EPSILON) return `মাসিক ${this.fmt(this.instMonthly)} হলে ${bnDigits(this.instMonths)} মাস লাগে না — মাস বা কিস্তি কমান।`;
      if (!(this.instDueDay >= 1 && this.instDueDay <= 31)) return 'কিস্তির তারিখ (মাসের দিন) ১ থেকে ৩১-এর মধ্যে হতে হবে।';
      return '';
    },

    // The customer's whole balance once this sale is saved.
    get saleCurrentBalance() {
      return Math.max(0, round2(this.salePreviousDue + this.salePayable - this.saleReceived));
    },

    /* ------------------------------------------------------------- warranty */

    // "Warranty: 12 months (valid to 10-09-2027)", or '' when there is none.
    // Reads the sale's own snapshot, so editing the product later never changes
    // what an already-issued invoice says.
    warrantyText(row) {
      const n = Number(row?.warranty_months);
      if (!Number.isFinite(n) || n <= 0) return '';
      const unit = 'মাস';
      const until = addMonths(row.date, n);
      return until
        ? `ওয়ারেন্টি: ${bnDigits(n)} ${unit} (${this.fmtDateDMY(until)} পর্যন্ত)`
        : `Warranty: ${n} ${unit}`;
    },

    // The cart line the next scanned serial will name, for the hint under the
    // serial box. Null once every piece on the invoice has been named.
    get serialTargetLine() {
      if (this.serialTarget === null) return null;
      return this.cart.find((l) => l.key === this.serialTarget) || null;
    },

    // "Serial: SN-A9F2210034", or '' for the goods that carry none. Kept beside
    // warrantyText because they print together and for the same reason.
    serialText(row) {
      // A receipt row standing for several units lists every one of them, one
      // to a line and numbered, so a unit is easy to find on a claim.
      if (row?.serials?.length > 1) {
        return row.serials
          .map((s, i) => `Serial${i + 1}: ${s.code}${s.returned_date ? ' (returned)' : ''}`)
          .join('\n');
      }
      const code = String(row?.serial_no || '').trim();
      if (!code) return '';
      return row.returned_date ? `Serial: ${code} (returned ${this.fmtDateDMY(row.returned_date)})` : `Serial: ${code}`;
    },

    /* The receipt's rows. Each serial-tracked unit is stored as its own qty-1
       line — a return or a warranty claim is about one piece — but the
       customer should read "Router, Qty 3" with the three serials under it,
       not the same router three times.

       Only units of the same product at the same price and warranty merge, so
       Qty × Price/Unit is still the Amount printed beside them. Goods without
       a serial pass through untouched: addToCart() already merged those. A row
       takes the place of its first unit, keeping the order they were entered. */
    receiptRows(inv) {
      const rows = [];
      const groups = new Map();
      for (const l of inv?.lines || []) {
        const code = String(l.serial_no || '').trim();
        if (!code) {
          rows.push(l);
          continue;
        }
        const key = [l.item_name, this.unitPrice(l).toFixed(2), l.warranty_months ?? ''].join('\u0000');
        let row = groups.get(key);
        if (!row) {
          row = {
            id: `g${l.id}`, item_name: l.item_name, date: l.date, warranty_months: l.warranty_months,
            quantity: 0, total_price: 0, returned_qty: 0, returned_amount: 0, serials: [], claims: [], lines: [],
          };
          groups.set(key, row);
          rows.push(row);
        }
        row.lines.push(l);
        row.quantity += Number(l.quantity || 0);
        row.total_price += Number(l.total_price || 0);
        row.returned_qty += Number(l.returned_qty || 0);
        row.returned_amount += Number(l.returned_amount || 0);
        row.serials.push({ code, returned_date: l.returned_date });
        row.claims.push(...(l.claims || []));
      }
      // A group of one is just that line, printed exactly as it always was.
      return rows.map((r) => (r.lines?.length === 1 && r.serials ? r.lines[0] : r));
    },

    /* --------------------------------------------------------------- profit

       Two different questions, deliberately kept apart:

       Expected profit is what the stock on hand is worth if it all sells at the
       price set on entry — a projection, useful before anything is sold.

       Actual profit is what sales really earned, using the cost snapshotted
       onto each sale. It can be lower than expected because the agent is
       allowed to come down from the set price; that gap is the discount. */

    // Per-unit margin set at entry.
    itemMargin(item) {
      return Number(item?.selling_price || 0) - Number(item?.cost_price || 0);
    },

    // Profit sitting in the stock room if everything sells at the set price.
    get expectedProfit() {
      return this.inventory.reduce(
        (sum, i) => sum + this.itemMargin(i) * Number(i.quantity || 0),
        0
      );
    },

    get stockValue() {
      return this.inventory.reduce(
        (sum, i) => sum + Number(i.cost_price || 0) * Number(i.quantity || 0),
        0
      );
    },

    // What a sale actually earned. Sales with no cost snapshot (recorded before
    // this existed, or of an item never in inventory) return null rather than 0
    // — the shop does not know what they cost, and guessing zero would inflate
    // profit to the full sale price.
    saleProfit(row) {
      // The null check has to come first: Number(null) is 0, which is finite,
      // so testing only isFinite would treat "cost unknown" as "cost nothing"
      // and report the entire sale price as profit.
      if (row?.cost_price == null || row.cost_price === '') return null;
      const cost = Number(row.cost_price);
      if (!Number.isFinite(cost)) return null;
      return Number(row.total_price || 0) - cost * Number(row.quantity || 0);
    },

    // Amount given away against the set price, or 0. Same null-before-isFinite
    // reasoning as above.
    saleDiscount(row) {
      if (row?.list_price == null || row.list_price === '') return 0;
      const list = Number(row.list_price);
      if (!Number.isFinite(list)) return 0;
      const atList = list * Number(row.quantity || 0);
      const diff = atList - Number(row.total_price || 0);
      return diff > 0 ? diff : 0;
    },

    // Sum of saleProfit over a list, skipping the unknowns.
    profitOf(rows) {
      return rows.reduce((sum, r) => sum + (this.saleProfit(r) ?? 0), 0);
    },

    // True when some row in the list has no cost snapshot, so the totals above
    // are understated and the UI should say so rather than quietly mislead.
    hasUnknownCost(rows) {
      return rows.some((r) => this.saleProfit(r) === null);
    },

    /* ---------------------------------------------------------- date filter */

    setDateRange(preset) {
      const { from, to } = rangeFor(preset);
      this.dateFrom = from;
      this.dateTo = to;
      this.onDateEdit();
    },

    // Both lists fold back to five rows whenever the range changes, however it
    // changed — a preset button or the From/To boxes.
    onDateEdit() {
      this.salesLimit = ROWS_COLLAPSED;
      this.expensesLimit = ROWS_COLLAPSED;
    },

    /* Which preset button to highlight, worked out from the dates rather than
       stored alongside them. A stored value would have to be cleared in every
       path that writes a date — two @change handlers, four buttons, and the
       "show all time" escape hatch — and one missed path would leave the
       highlight claiming a range that is not on screen. Deriving it also gets
       the nice case right: type today's date into both boxes by hand and Today
       lights up, because it is today's range. '' means a custom range, where
       no button is highlighted and rangeLabel spells the dates out. The
       presets are 1, 7 and 30 days long, so no two ever share a range. */
    get activePreset() {
      if (!this.dateFrom && !this.dateTo) return 'all';
      for (const preset of ['today', 'week', 'month']) {
        const r = rangeFor(preset);
        if (r.from === this.dateFrom && r.to === this.dateTo) return preset;
      }
      return '';
    },

    get isDateFiltered() {
      return Boolean(this.dateFrom || this.dateTo);
    },

    // Both bounds inclusive. YYYY-MM-DD sorts lexicographically, so plain
    // string comparison is correct and avoids constructing dates per row.
    inDateRange(row) {
      if (this.dateFrom && (row.date || '') < this.dateFrom) return false;
      if (this.dateTo && (row.date || '') > this.dateTo) return false;
      return true;
    },

    get rangeLabel() {
      if (!this.isDateFiltered) return 'সব সময়';
      if (this.dateFrom && this.dateTo) {
        return this.dateFrom === this.dateTo
          ? this.fmtDate(this.dateFrom)
          : `${this.fmtDate(this.dateFrom)} — ${this.fmtDate(this.dateTo)}`;
      }
      return this.dateFrom ? `${this.fmtDate(this.dateFrom)} থেকে` : `${this.fmtDate(this.dateTo)} পর্যন্ত`;
    },

    // -------------------------------------------------------- derived stats
    get todaysSales() {
      const t = todayLocal();
      return this.invoices.filter((inv) => inv.date === t);
    },

    // Today's sales less today's returns, whichever day those were sold.
    get todaysRevenue() {
      return this.todaysSales.reduce((sum, inv) => sum + this.invoiceTotal(inv) - this.invoiceAdjust(inv), 0) - this.todaysReturns;
    },

    get todaysReturns() {
      const t = todayLocal();
      const today = new Set(this.returns.filter((r) => r.date === t).map((r) => Number(r.id)));
      return this.returnLines
        .filter((rl) => today.has(Number(rl.return_id)))
        .reduce((sum, rl) => sum + Number(rl.amount || 0), 0);
    },

    /* ----------------------------------------------------------- invoices */

    // What the lines came to when sold — the receipt's Sub Total. Returns never
    // change it; they are taken off below it, as invoiceNet().
    invoiceTotal(inv) {
      return (inv?.lines || []).reduce((sum, l) => sum + Number(l.total_price || 0), 0);
    },

    /* ------------------------------------------------------------ returns

       One definition of an invoice's money after returns, mirrored by
       invoiceMoney() on the server:
         net  = sold − returned
         paid = handed over − refunded
         due  = net − paid */

    invoiceReturned(inv) {
      return (inv?.lines || []).reduce((sum, l) => sum + Number(l.returned_amount || 0), 0);
    },

    invoiceRefunded(inv) {
      return (inv?.returns || []).reduce((sum, r) => sum + Number(r.refund_amount || 0), 0);
    },

    invoiceHasReturns(inv) {
      return (inv?.returns || []).length > 0;
    },

    /* Less the receipt's round-off (1010 → 1000), clamped at zero like the
       server's moneyOf(): once everything is back, the round-off is void too. */
    invoiceNet(inv) {
      return Math.max(0, this.invoiceTotal(inv) - this.invoiceReturned(inv) - Number(inv?.discount || 0));
    },

    /* The round-off actually taken off this receipt — its discount, except on
       a receipt returned down below it. Every revenue and profit sum takes
       this off, so a 1010 sale rounded to 1000 counts as 1000 everywhere. */
    invoiceRoundOff(inv) {
      return this.invoiceTotal(inv) - this.invoiceReturned(inv) - this.invoiceNet(inv);
    },

    // Units on a line not yet returned.
    lineLeft(l) {
      return Number(l.quantity || 0) - Number(l.returned_qty || 0);
    },

    // Nothing left to return: every unit on every line came back.
    invoiceFullyReturned(inv) {
      return (inv?.lines || []).every((l) => this.lineLeft(l) <= 0);
    },

    /* Opens the actions menu under the arrow that was clicked, or closes it
       if that row's menu is already open.

       The menu lives at the top of <body>, not in the row: the table scrolls
       sideways inside an overflow box that would clip anything hanging out of
       it, and the sections' rise animation leaves a transform behind that
       would pin a `fixed` element to the section instead of the viewport. So
       it is placed from the arrow's on-screen position, and flips above the
       arrow when there is no room below. */
    openActionsMenu(inv, event) {
      if (Number(this.actionsMenu?.inv.id) === Number(inv.id)) {
        this.actionsMenu = null;
        return;
      }
      this.productMenu = null;
      // Three items; the height is used only to decide on flipping.
      this.actionsMenu = { inv, ...menuPosition(event.currentTarget, 160, 130) };
    },

    closeActionsMenu() {
      this.actionsMenu = null;
    },

    // The products table's ⋯ menu, on the same footing as the one above.
    openProductMenu(item, event) {
      if (Number(this.productMenu?.item.id) === Number(item.id)) {
        this.productMenu = null;
        return;
      }
      this.actionsMenu = null;
      this.productMenu = { item, ...menuPosition(event.currentTarget, 176, 170) };
    },

    runProductMenu(name) {
      const item = this.productMenu?.item;
      this.productMenu = null;
      if (!item) return;
      if (name === 'delete') {
        this.openEditProduct(item);
        this.confirmDelete = true;
      } else if (name === 'markFaulty' || name === 'returnToDealer') {
        // Counted goods only; the dialog's product picker starts on this one.
        if (name === 'markFaulty') this.openMarkFaulty();
        else this.openReturnToDealer();
        this.moveDraft.productId = String(item.id);
      } else {
        this[name](item);
      }
    },

    // Runs a menu item on the menu's invoice, closing the menu first. Takes
    // the method's name, not the method, so it is called with `this` intact.
    runMenuAction(name) {
      const inv = this.actionsMenu?.inv;
      this.actionsMenu = null;
      if (inv) this[name](inv);
    },

    // The profit a return takes back: what that share of the line earned. Null
    // when the line's cost is unknown, since its profit was never counted.
    returnLineProfit(rl) {
      if (rl?.cost_price == null || rl.cost_price === '') return null;
      const cost = Number(rl.cost_price);
      if (!Number.isFinite(cost)) return null;
      return Number(rl.amount || 0) - cost * Number(rl.quantity || 0);
    },

    returnProfitOf(rows) {
      return rows.reduce((sum, rl) => sum + (this.returnLineProfit(rl) ?? 0), 0);
    },

    // "Returned 8" under a line on the receipt and in the history.
    returnedText(l) {
      const n = Number(l?.returned_qty || 0);
      if (!n) return '';
      return n >= Number(l.quantity || 0) ? 'ফেরত' : `${bnDigits(l.quantity)}টির মধ্যে ${bnDigits(n)}টি ফেরত`;
    },

    // Profit on the lines whose cost is known, less what returns took back;
    // null when none of the lines are costed.
    invoiceProfit(inv) {
      const known = (inv?.lines || []).map((l) => this.saleProfit(l)).filter((p) => p !== null);
      if (!known.length) return null;
      const back = (inv.returns || []).reduce((sum, r) => sum + this.returnProfitOf(r.lines), 0);
      return known.reduce((a, b) => a + b, 0) - back - this.invoiceAdjust(inv);
    },

    // Below-list-price on the lines, plus the receipt's round-off.
    invoiceDiscount(inv) {
      return (inv?.lines || []).reduce((sum, l) => sum + this.saleDiscount(l), 0) + this.invoiceRoundOff(inv);
    },

    /* ---------------------------------------------------- due / paid money

       An invoice with no paid_amount was issued before the shop tracked dues.
       That is not the same as "nothing has been paid", so it is read as settled
       and carries no DUE or PAID label on its receipt — the app does not know,
       and should not stamp a claim on paper that it cannot stand behind. */
    invoiceTracksPayment(inv) {
      return inv?.paid_amount !== null && inv?.paid_amount !== undefined;
    },

    // "bKash", or '' for an invoice from before methods were recorded.
    paymentMethodLabel(inv) {
      return PAYMENT_METHODS.find((m) => m.id === inv?.payment_method)?.label || '';
    },

    // Everything the customer has handed over, refunds not taken off. This is
    // what paid_amount stores, and what the payment endpoint takes.
    invoicePaidIn(inv) {
      return this.invoiceTracksPayment(inv) ? Number(inv.paid_amount) : this.invoiceTotal(inv) - Number(inv?.discount || 0);
    },

    // What the shop has kept: paid in, less refunds.
    invoicePaid(inv) {
      return this.invoicePaidIn(inv) - this.invoiceRefunded(inv);
    },

    // An instalment invoice owes nothing here: its balance is its plan's,
    // and counting it twice would put it in the বাকি lists as well.
    invoiceDue(inv) {
      if (inv?.sale_type === 'installment') return 0;
      return Math.max(0, this.invoiceNet(inv) - this.invoicePaid(inv));
    },

    /* What a sale on কিস্তি earned above its cash price. Counted as sales and
       as profit on the day of the sale, like any credit sale — see
       invoiceAdjust(). 0 for every other invoice. */
    installmentExtra(inv) {
      const p = inv?.plan;
      return p ? Math.max(0, round2(Number(p.total_price) - Number(p.cash_price))) : 0;
    },

    /* What comes off the lines to give the invoice's real takings: the
       round-off, less any instalment extra. Every revenue and profit sum
       subtracts this; discount totals keep using invoiceRoundOff(). */
    invoiceAdjust(inv) {
      return this.invoiceRoundOff(inv) - this.installmentExtra(inv);
    },

    // Same epsilon as the server's validatePaidAmount: a total summed from
    // floats leaves a few thousandths behind, and a receipt settled to the last
    // taka must not sit in the Due list forever because of them.
    isInvoiceDue(inv) {
      return this.invoiceDue(inv) > PAID_EPSILON;
    },

    /* ------------------------------------------- the customer's running balance

       Receipts issued since previous balances were tracked carry a snapshot of
       what the customer owed on earlier receipts that day (previous_due), and
       how much of the money handed over went to those (applied_to_previous).
       Older receipts have previous_due NULL and print the old Paid / Due. */
    invoiceShowsBalance(inv) {
      return inv?.previous_due !== null && inv?.previous_due !== undefined;
    },

    invoicePreviousDue(inv) {
      return Number(inv?.previous_due || 0);
    },

    // Everything taken at the counter for this receipt: what stayed on it,
    // plus what went to the customer's older receipts.
    invoiceReceived(inv) {
      return this.invoicePaid(inv) + Number(inv?.applied_to_previous || 0);
    },

    // Previous balance, less what this sale paid off, plus this receipt's own
    // due as it stands now — collecting this receipt later brings it down.
    invoiceCurrentBalance(inv) {
      return Math.max(0, round2(this.invoicePreviousDue(inv) - Number(inv?.applied_to_previous || 0) + this.invoiceDue(inv)));
    },

    /* ------------------------------------------------- payments on dues

       Every change to a receipt's money after the sale, one due_payments row
       each — see server.js. Rows are never edited or deleted, so a
       correction shows as its own line. */

    // A receipt's payments after the sale, oldest first.
    invoicePayments(inv) {
      const id = Number(inv?.id);
      return this.duePayments.filter((p) => Number(p.invoice_id) === id).reverse();
    },

    // How a payment came in, in a word or two.
    paymentKindLabel(p) {
      if (p.kind === 'sale_overpay') return `বিক্রির সাথে #${bnDigits(p.source_invoice_id)}`;
      if (p.kind === 'admin_edit') {
        if (Number(p.amount) < -PAID_EPSILON) return 'পেমেন্ট কমানো হয়েছে';
        return Number(p.due_after) < Number(p.due_before) ? 'বাকি মাফ' : 'সমন্বয়';
      }
      return 'আদায়';
    },

    // The Due Collections page: the payments in the shared date range,
    // searched by customer, phone, receipt number or who collected.
    get filteredCollections() {
      const q = this.collectionSearch.trim().toLowerCase().replace(/^#/, '');
      return this.duePayments.filter((p) => {
        if (!this.inDateRange(p)) return false;
        if (!q) return true;
        return [p.customer_name, p.customer_contact, String(p.invoice_id), p.collected_by]
          .some((v) => String(v || '').toLowerCase().includes(q));
      });
    },

    // Corrections are negative, so this is the money actually kept.
    get collectionsTotal() {
      return round2(this.filteredCollections.reduce((sum, p) => sum + Number(p.amount), 0));
    },

    get collectionsReceiptCount() {
      return new Set(this.filteredCollections.map((p) => Number(p.invoice_id))).size;
    },

    // Same customer key as the Customers page: phone, else name.
    get collectionsCustomerCount() {
      return new Set(this.filteredCollections.map((p) => {
        const contact = String(p.customer_contact || '').trim();
        return contact ? `c:${contact}` : `n:${String(p.customer_name || '').trim().toLowerCase()}`;
      })).size;
    },

    // Who collected how much in the range, biggest first — for closing the till.
    get collectionsByStaff() {
      const byName = new Map();
      for (const p of this.filteredCollections) {
        const name = p.collected_by || '—';
        const row = byName.get(name) || { name, amount: 0, count: 0 };
        row.amount = round2(row.amount + Number(p.amount));
        row.count += 1;
        byName.set(name, row);
      }
      return [...byName.values()].sort((a, b) => b.amount - a.amount);
    },

    get dueCollectedToday() {
      const today = todayLocal();
      return round2(this.duePayments.filter((p) => p.date === today).reduce((sum, p) => sum + Number(p.amount), 0));
    },

    showReceiptById(id) {
      const inv = this.invoices.find((i) => Number(i.id) === Number(id));
      if (inv) this.showReceipt(inv);
      else this.notify(`মেমো #${bnDigits(id)} তালিকায় নেই।`, 'error');
    },

    /* The one-word state of an invoice for the status column. An invoice from
       before dues were tracked gets no word at all — see invoiceTracksPayment
       — rather than a PAID the shop cannot stand behind. */
    invoiceStatus(inv) {
      if (inv?.plan) {
        return inv.plan.status === 'closed'
          ? { label: 'কিস্তি শোধ', tone: 'is-success' }
          : { label: this.planOverdue(inv.plan) > PAID_EPSILON ? 'কিস্তি বকেয়া' : 'কিস্তি', tone: this.planOverdue(inv.plan) > PAID_EPSILON ? 'is-danger' : 'is-warning' };
      }
      if (this.invoiceFullyReturned(inv)) return { label: 'ফেরত', tone: 'is-neutral' };
      if (this.isInvoiceDue(inv)) return { label: 'বাকি', tone: 'is-danger' };
      if (this.invoiceTracksPayment(inv)) return { label: 'পরিশোধিত', tone: 'is-success' };
      return null;
    },

    // "Router ×2" or "Router ×2 +3 more", for the history table.
    invoiceSummary(inv) {
      const lines = inv?.lines || [];
      if (!lines.length) return '—';
      const first = `${lines[0].item_name} ×${lines[0].quantity}`;
      return lines.length > 1 ? `${first} +আরও ${bnDigits(lines.length - 1)}টি` : first;
    },

    // The serials on an invoice, joined for the history row. Blank for an
    // invoice of goods that carry none, which keeps the row from growing an
    // empty second line under every cable sale.
    invoiceSerials(inv) {
      return (inv?.lines || [])
        .filter((l) => String(l.serial_no || '').trim())
        .map((l) => `${String(l.serial_no).trim()}${l.returned_date ? ' (returned)' : ''}`)
        .join(', ');
    },

    get totalRevenue() {
      return this.sales.reduce((sum, s) => sum + Number(s.total_price || 0), 0)
        - this.returnLines.reduce((sum, rl) => sum + Number(rl.amount || 0), 0)
        - this.invoices.reduce((sum, inv) => sum + this.invoiceAdjust(inv), 0);
    },

    // What was bought, less what went back to the dealer for a refund or
    // credit. A return to the dealer is not a loss, so it never reaches profit.
    get dealerSpend() {
      return this.purchases.reduce((sum, p) => sum + Number(p.total_cost || 0), 0) - this.totalDealerReturns;
    },

    // Stock sent back to the dealer, valued at the buying price snapshotted on
    // the move.
    dealerReturnValue(m) {
      if (m?.to_state !== 'dealer_return' || m.cost_price == null || m.cost_price === '') return 0;
      return Number(m.cost_price) * Number(m.quantity || 0);
    },

    // Newest first, for the list on the Purchase History page.
    get dealerReturns() {
      return this.movements.filter((m) => m.to_state === 'dealer_return').reverse();
    },

    // The returns the Purchase History search matches, by dealer or item.
    get filteredDealerReturns() {
      const q = this.dealerSearch.trim().toLowerCase();
      if (!q) return this.dealerReturns;
      return this.dealerReturns.filter(
        (m) => String(m.party || '').toLowerCase().includes(q) || String(m.item_name || '').toLowerCase().includes(q)
      );
    },

    get totalDealerReturns() {
      return this.dealerReturns.reduce((sum, m) => sum + this.dealerReturnValue(m), 0);
    },

    get lowStockItems() {
      return this.inventory.filter((i) => Number(i.quantity) < LOW_STOCK_THRESHOLD);
    },

    isLowStock(item) {
      return Number(item.quantity) < LOW_STOCK_THRESHOLD;
    },

    /* ------------------------------------------------------ list lengths */

    // Number.MAX_SAFE_INTEGER rather than the row count, so rows added after
    // expanding (a new sale, a search cleared) stay visible instead of the list
    // silently re-truncating.
    get inventoryExpanded() {
      return this.invLimit > ROWS_COLLAPSED;
    },

    toggleInventoryRows() {
      this.invLimit = this.inventoryExpanded ? ROWS_COLLAPSED : Number.MAX_SAFE_INTEGER;
    },

    get visibleInventory() {
      return this.filteredInventory.slice(0, this.invLimit);
    },

    get salesExpanded() {
      return this.salesLimit > ROWS_COLLAPSED;
    },

    toggleSalesRows() {
      this.salesLimit = this.salesExpanded ? ROWS_COLLAPSED : Number.MAX_SAFE_INTEGER;
    },

    // ------------------------------------------------------ filtered lists
    // Matches the barcode too, which makes this a second scanning surface: the
    // shopkeeper can scan into the search box to check stock and price without
    // starting a sale. Being a plain search input outside any <form>, the
    // scanner's trailing Enter does nothing here.
    // The till's product picker: in-stock first, narrowed by the chosen category.
    get saleItemOptions() {
      return this.inventory
        .filter((i) => !this.saleCategory || String(i.category_id) === this.saleCategory)
        .slice()
        .sort((a, b) => (Number(b.quantity) > 0) - (Number(a.quantity) > 0));
    },

    /* ------------------------------------------------------------ settings */

    async saveCategory() {
      const d = this.categoryDraft;
      const name = String(d.name || '').trim();
      if (!name) return;
      this.savingCategory = true;
      try {
        const res = await fetch(d.id ? `/api/categories/${d.id}` : '/api/categories', {
          method: d.id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        if (!res.ok) {
          this.notify(await this.describeFailure(res, 'ক্যাটাগরি সেভ করা যায়নি।'), 'error');
          return;
        }
        this.notify(d.id ? 'ক্যাটাগরির নাম বদলানো হয়েছে।' : `ক্যাটাগরি "${name}" যোগ হয়েছে।`);
        this.categoryDraft = { id: null, name: '' };
        await this.loadData({ quiet: true });
      } finally {
        this.savingCategory = false;
      }
    },

    async deleteCategory(c) {
      if (!window.confirm(`"${c.name}" ক্যাটাগরি মুছবেন?`)) return;
      const res = await fetch(`/api/categories/${c.id}`, { method: 'DELETE' });
      if (!res.ok) {
        this.notify(await this.describeFailure(res, 'ক্যাটাগরি মোছা যায়নি।'), 'error');
        return;
      }
      this.notify('ক্যাটাগরি মুছে ফেলা হয়েছে।');
      await this.loadData({ quiet: true });
    },

    async saveSettings(patch) {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        this.notify(await this.describeFailure(res, 'সেটিং সেভ করা যায়নি।'), 'error');
        return;
      }
      this.settings = { ...this.settings, ...(await res.json()) };
      this.notify('সেটিং সেভ হয়েছে।');
    },

    // A product's category name, or '' when it has none.
    categoryName(id) {
      if (!id) return '';
      return this.categories.find((c) => Number(c.id) === Number(id))?.name || '';
    },

    // How many products are in each category, for the filter and settings.
    categoryProductCount(id) {
      return this.inventory.filter((i) => Number(i.category_id) === Number(id)).length;
    },

    get filteredInventory() {
      const q = this.invSearch.trim().toLowerCase();
      return this.inventory.filter((i) => {
        if (this.invFilter === 'low' && !this.isLowStock(i)) return false;
        if (this.invFilter === 'out' && Number(i.quantity) > 0) return false;
        if (this.invFilter === 'serial' && !this.serialTracked(i)) return false;
        if (this.invCategory === 'none' && i.category_id) return false;
        if (this.invCategory && this.invCategory !== 'none' && String(i.category_id) !== this.invCategory) return false;
        if (!q) return true;
        return (
          (i.item_name || '').toLowerCase().includes(q) ||
          String(i.barcode || '').toLowerCase().includes(q)
        );
      });
    },

    // In stock / Low / Out, as a word and a badge tone.
    stockStatus(item) {
      const qty = Number(item?.quantity || 0);
      if (qty <= 0) return { label: 'স্টক শেষ', tone: 'is-danger' };
      if (this.isLowStock(item)) return { label: 'স্টক কম', tone: 'is-warning' };
      return { label: 'স্টকে আছে', tone: 'is-success' };
    },

    // Fewest units first: the most urgent restock at the top.
    get lowStockSorted() {
      return [...this.lowStockItems].sort((a, b) => Number(a.quantity) - Number(b.quantity) || a.item_name.localeCompare(b.item_name));
    },

    // Search matches the invoice number, customer, phone, comment, or any item
    // or serial on the invoice — "who bought the ONU modem last week?" has to
    // work, and so does a customer turning up with a dead fan and its serial.
    get filteredInvoices() {
      return this.invoices.filter((inv) => this.inDateRange(inv) && this.matchesSaleFilters(inv));
    },

    // The search box and the Due / Paid chips — everything but the dates, so
    // returns can be matched by their own date and still follow the rest.
    matchesSaleFilters(inv) {
      // The Due / Paid chips. Left out of the search box on purpose: typing
      // "due" should still find a customer's note that says so.
      if (this.saleStatus === 'due' && !this.isInvoiceDue(inv)) return false;
      if (this.saleStatus === 'paid' && this.isInvoiceDue(inv)) return false;
      const q = this.saleSearch.trim().toLowerCase();
      if (!q) return true;
      const hay = [inv.id, inv.customer_name || 'সাধারণ ক্রেতা', inv.customer_contact, inv.comment]
        .map((v) => String(v ?? '').toLowerCase());
      return (
        hay.some((v) => v.includes(q)) ||
        inv.lines.some(
          (l) =>
            (l.item_name || '').toLowerCase().includes(q) ||
            String(l.serial_no || '').toLowerCase().includes(q)
        ) ||
        // A customer holding a warranty replacement has that unit's serial,
        // not the one printed at the sale.
        (inv.claims || []).some((c) => String(c.replacement_serial_no || '').toLowerCase().includes(q))
      );
    },

    /* Returns made inside the date range, dated by the day the goods came back
       rather than the day they were sold. That is what keeps a past day's
       figures from changing: yesterday's sale stays yesterday's, and today
       shows the return — even when that takes today below zero, which is
       then what really happened at the counter. */
    get filteredReturns() {
      return this.invoices
        .filter((inv) => inv.returns.length && this.matchesSaleFilters(inv))
        .flatMap((inv) => inv.returns.filter((r) => this.inDateRange(r)));
    },

    get rangeReturns() {
      return this.filteredReturns.reduce((sum, r) => sum + r.lines.reduce((s, rl) => s + Number(rl.amount || 0), 0), 0);
    },

    get rangeRefunds() {
      return this.filteredReturns.reduce((sum, r) => sum + Number(r.refund_amount || 0), 0);
    },

    get rangeNetSales() {
      return this.rangeRevenue - this.rangeReturns;
    },

    get visibleInvoices() {
      return this.filteredInvoices.slice(0, this.salesLimit);
    },

    get filteredLines() {
      return this.filteredInvoices.flatMap((inv) => inv.lines);
    },

    // Totals for whatever the filter currently shows — the answer to "how much
    // did I sell on this day".
    get rangeRevenue() {
      return this.filteredLines.reduce((sum, l) => sum + Number(l.total_price || 0), 0)
        - this.filteredInvoices.reduce((sum, inv) => sum + this.invoiceAdjust(inv), 0);
    },

    // Less the profit on anything returned in the range — see filteredReturns.
    get rangeProfit() {
      return this.profitOf(this.filteredLines) - this.filteredReturns.reduce((sum, r) => sum + this.returnProfitOf(r.lines), 0)
        - this.filteredInvoices.reduce((sum, inv) => sum + this.invoiceAdjust(inv), 0);
    },

    get rangeDiscount() {
      return this.filteredLines.reduce((sum, l) => sum + this.saleDiscount(l), 0)
        + this.filteredInvoices.reduce((sum, inv) => sum + this.invoiceRoundOff(inv), 0);
    },

    // What the shop is still owed over this range. Summed over invoices, not
    // filteredLines: a due is owed on the receipt as a whole, and no line on it
    // is the one that went unpaid.
    get rangeDue() {
      return this.filteredInvoices.reduce((sum, inv) => sum + this.invoiceDue(inv), 0);
    },

    get rangeHasUnknownCost() {
      return this.hasUnknownCost(this.filteredLines);
    },

    /* ---------------------------------------------------------------- খরচ

       Expenses share the sales date range on purpose. Net profit is
       profit − expenses, and subtracting two figures measured over different
       periods would produce a number that looks precise and is simply wrong. */

    // Heads the shop has actually used, commonest first — the datalist source.
    get expenseCategories() {
      const counts = new Map();
      for (const e of this.expenses) {
        const name = String(e.category || '').trim();
        if (name) counts.set(name, (counts.get(name) || 0) + 1);
      }
      return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name]) => name);
    },

    get filteredExpenses() {
      const q = this.expenseSearch.trim().toLowerCase();
      return this.expenses.filter((e) => {
        if (!this.inDateRange(e)) return false;
        if (!q) return true;
        return (
          (e.category || '').toLowerCase().includes(q) ||
          (e.note || '').toLowerCase().includes(q)
        );
      });
    },

    get visibleExpenses() {
      return this.filteredExpenses.slice(0, this.expensesLimit);
    },

    get expensesExpanded() {
      return this.expensesLimit > ROWS_COLLAPSED;
    },

    toggleExpenseRows() {
      this.expensesLimit = this.expensesExpanded ? ROWS_COLLAPSED : Number.MAX_SAFE_INTEGER;
    },

    get rangeExpenses() {
      return this.filteredExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    },

    // What the shop actually made over the selected range. Inherits the
    // understatement rangeProfit carries when a sale has no cost snapshot,
    // which is why the same warning is shown beside it.
    get rangeNetProfit() {
      return this.rangeProfit - this.rangeExpenses - this.rangeWriteOffs;
    },

    // What a move cost the shop: only a write-off does, at the buying price
    // snapshotted on the move. Anything else is stock changing place.
    movementLoss(m) {
      if (m?.to_state !== 'written_off' || m.cost_price == null || m.cost_price === '') return 0;
      return Number(m.cost_price) * Number(m.quantity || 0);
    },

    // Stock written off in the range, on the day it was written off.
    get rangeWriteOffs() {
      return this.movements.filter((m) => this.inDateRange(m)).reduce((sum, m) => sum + this.movementLoss(m), 0);
    },

    get totalWriteOffs() {
      return this.movements.reduce((sum, m) => sum + this.movementLoss(m), 0);
    },

    // Where the money went, over the range — biggest head first.
    get expenseByCategory() {
      const totals = new Map();
      for (const e of this.filteredExpenses) {
        const name = String(e.category || '').trim() || '—';
        totals.set(name, (totals.get(name) || 0) + Number(e.amount || 0));
      }
      return [...totals.entries()]
        .map(([category, amount]) => ({ category, amount }))
        .sort((a, b) => b.amount - a.amount);
    },

    // All-time figures, for the summary card.
    get totalExpenses() {
      return this.expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    },

    get netProfit() {
      return this.totalSalesProfit - this.totalExpenses - this.totalWriteOffs;
    },

    // Profit on every sale ever, less what returns took back.
    get totalSalesProfit() {
      return this.profitOf(this.sales) - this.returnProfitOf(this.returnLines)
        - this.invoices.reduce((sum, inv) => sum + this.invoiceAdjust(inv), 0);
    },

    // Softly flags a head that sounds like stock buying, which belongs in Dealer
    // Purchase. A hint, never a refusal: "মাল আনার ভাড়া" is a genuine expense
    // that contains the word.
    get expenseLooksLikeStock() {
      return /(মাল|স্টক|stock|purchase|dealer|কেনা)/i.test(this.expense.category || '');
    },

    get filteredPurchases() {
      const q = this.dealerSearch.trim().toLowerCase();
      if (!q) return this.purchases;
      return this.purchases.filter(
        (p) =>
          (p.dealer_name || '').toLowerCase().includes(q) ||
          (p.item_name || '').toLowerCase().includes(q)
      );
    },

    get purchasesExpanded() {
      return this.purchasesLimit > ROWS_COLLAPSED;
    },

    togglePurchaseRows() {
      this.purchasesLimit = this.purchasesExpanded ? ROWS_COLLAPSED : Number.MAX_SAFE_INTEGER;
    },

    get visiblePurchases() {
      return this.filteredPurchases.slice(0, this.purchasesLimit);
    },

    /* ---------------------------------------------------- derived pages

       Customers, Suppliers and the reports are views over data /api/data has
       already loaded — there is no customer or supplier table behind them.
       Every figure goes through the same invoice and range functions the
       sales list uses, so a report can never disagree with the ledger. */

    /* One row per customer, as the invoices name them. A phone number is the
       firmest identity a walk-in shop has, so invoices sharing one are one
       customer whatever the name was typed as; without a phone, the name is.
       Invoices with neither are the walk-in counter trade, kept as one row. */
    get customers() {
      const byKey = new Map();
      for (const inv of this.invoices) {
        const name = String(inv.customer_name || '').trim();
        const contact = String(inv.customer_contact || '').trim();
        const key = contact ? `c:${contact}` : name ? `n:${name.toLowerCase()}` : 'walk-in';
        let row = byKey.get(key);
        if (!row) {
          row = { key, name: '', contact, walkIn: key === 'walk-in', invoices: 0, total: 0, paid: 0, due: 0, last: '' };
          byKey.set(key, row);
        }
        row.invoices += 1;
        row.total += this.invoiceNet(inv) + this.installmentExtra(inv);
        row.paid += this.invoicePaid(inv);
        row.due += this.invoiceDue(inv);
        // The name on their most recent invoice.
        if ((inv.date || '') >= row.last) {
          row.last = inv.date || '';
          if (name) row.name = name;
        }
      }
      return [...byKey.values()].sort((a, b) => b.last.localeCompare(a.last) || b.total - a.total);
    },

    get filteredCustomers() {
      const q = this.customerSearch.trim().toLowerCase();
      return this.customers.filter((c) => {
        if (this.customerDueOnly && c.due <= PAID_EPSILON) return false;
        if (!q) return true;
        return (c.name || 'walk-in').toLowerCase().includes(q) || c.contact.toLowerCase().includes(q);
      });
    },

    get customersDueTotal() {
      return this.customers.reduce((sum, c) => sum + c.due, 0);
    },

    // A customer's invoices, on the sales page: searched by phone if there is
    // one (the name may be spelled several ways), over all time, any status.
    openCustomerSales(c) {
      this.saleSearch = c.walkIn ? 'সাধারণ ক্রেতা' : c.contact || c.name;
      this.saleStatus = 'all';
      this.setDateRange('all');
      this.go('sales');
    },

    // One row per dealer name, as the purchases record it. Purchases carry no
    // paid amount, so there is no supplier due to show — only what was bought.
    get suppliers() {
      const byKey = new Map();
      for (const p of this.purchases) {
        const name = String(p.dealer_name || '').trim();
        if (!name) continue;
        const key = name.toLowerCase();
        let row = byKey.get(key);
        if (!row) {
          row = { key, name, batches: 0, units: 0, returned: 0, spend: 0, last: '', items: new Set() };
          byKey.set(key, row);
        }
        row.batches += 1;
        row.units += Number(p.quantity || 0);
        row.spend += Number(p.total_cost || 0);
        if (p.item_name) row.items.add(p.item_name);
        if ((p.date || '') >= row.last) row.last = p.date || '';
      }
      // A return comes off the spend of the dealer it went back to.
      for (const m of this.dealerReturns) {
        const row = byKey.get(String(m.party || '').trim().toLowerCase());
        if (!row) continue;
        row.returned += Number(m.quantity || 0);
        row.spend -= this.dealerReturnValue(m);
      }
      return [...byKey.values()]
        .map((r) => ({ ...r, items: r.items.size }))
        .sort((a, b) => b.last.localeCompare(a.last) || b.spend - a.spend);
    },

    get filteredSuppliers() {
      const q = this.supplierSearch.trim().toLowerCase();
      if (!q) return this.suppliers;
      return this.suppliers.filter((s) => s.name.toLowerCase().includes(q));
    },

    openSupplierPurchases(s) {
      this.dealerSearch = s.name;
      this.go('purchases');
    },

    /* The selected range, day by day. Built from exactly the rows the range
       totals sum — filteredInvoices, filteredReturns, filteredExpenses and the
       range's stock moves — so the days always add up to the totals above
       them. Returns sit on the day the goods came back, as they do there. */
    get reportDays() {
      const days = new Map();
      const day = (date) => {
        const d = date || '';
        if (!days.has(d)) {
          days.set(d, { date: d, invoices: 0, sold: 0, returns: 0, profit: 0, discount: 0, due: 0, expenses: 0, writeOffs: 0 });
        }
        return days.get(d);
      };
      for (const inv of this.filteredInvoices) {
        const r = day(inv.date);
        r.invoices += 1;
        r.sold += this.invoiceTotal(inv) - this.invoiceAdjust(inv);
        r.profit += this.profitOf(inv.lines) - this.invoiceAdjust(inv);
        r.discount += this.invoiceDiscount(inv);
        r.due += this.invoiceDue(inv);
      }
      for (const ret of this.filteredReturns) {
        const r = day(ret.date);
        r.returns += ret.lines.reduce((s, rl) => s + Number(rl.amount || 0), 0);
        r.profit -= this.returnProfitOf(ret.lines);
      }
      for (const e of this.filteredExpenses) day(e.date).expenses += Number(e.amount || 0);
      for (const m of this.movements) {
        const loss = this.movementLoss(m);
        if (loss && this.inDateRange(m)) day(m.date).writeOffs += loss;
      }
      return [...days.values()]
        .map((r) => ({ ...r, net: r.profit - r.expenses - r.writeOffs }))
        .sort((a, b) => b.date.localeCompare(a.date));
    },

    // Whether a sales-page filter is narrowing the report, so it can say so.
    get reportFilterNote() {
      const parts = [];
      if (this.saleSearch.trim()) parts.push(`“${this.saleSearch.trim()}” মিলে যাওয়া বিক্রি`);
      if (this.saleStatus !== 'all') parts.push(this.saleStatus === 'due' ? 'শুধু বাকির মেমো' : 'শুধু পরিশোধিত মেমো');
      if (this.expenseSearch.trim()) parts.push(`“${this.expenseSearch.trim()}” মিলে যাওয়া খরচ`);
      return parts.join(', ');
    },

    clearReportFilters() {
      this.saleSearch = '';
      this.saleStatus = 'all';
      this.expenseSearch = '';
    },

    // Stock by product, most money on the shelf first.
    get stockRows() {
      return [...this.inventory]
        .map((i) => ({
          ...i,
          costValue: Number(i.cost_price || 0) * Number(i.quantity || 0),
          saleValue: Number(i.selling_price || 0) * Number(i.quantity || 0),
          potential: this.itemMargin(i) * Number(i.quantity || 0),
        }))
        .sort((a, b) => b.costValue - a.costValue);
    },

    /* Stock and sales grouped by product category. A line is matched to its
       category through the product's name, as everything else here is; a sale
       of something no longer in the product list lands under "ক্যাটাগরি ছাড়া". */
    categoryOfName(name) {
      const p = this.productByName(name);
      return p?.category_id ? Number(p.category_id) : 0;
    },

    groupByCategory(rows, keyOf, add) {
      const groups = new Map();
      for (const r of rows) {
        const id = keyOf(r);
        if (!groups.has(id)) groups.set(id, { id, name: this.categoryName(id) || 'ক্যাটাগরি ছাড়া', qty: 0, a: 0, b: 0, c: 0 });
        add(groups.get(id), r);
      }
      return [...groups.values()];
    },

    get stockByCategory() {
      return this.groupByCategory(this.stockRows, (r) => (r.category_id ? Number(r.category_id) : 0), (g, r) => {
        g.qty += Number(r.quantity || 0);
        g.a += r.costValue;
        g.b += r.saleValue;
        g.c += r.potential;
      }).sort((x, y) => y.a - x.a);
    },

    // Gross, before returns: what each category sold in the range.
    get salesByCategory() {
      return this.groupByCategory(this.filteredLines, (l) => this.categoryOfName(l.item_name), (g, l) => {
        g.qty += Number(l.quantity || 0);
        g.a += Number(l.total_price || 0);
        g.b += this.profitOf([l]);
      }).sort((x, y) => y.a - x.a);
    },

    get stockSaleValue() {
      return this.stockRows.reduce((sum, r) => sum + r.saleValue, 0);
    },

    /* The last seven days' takings, for the dashboard chart: each day's sales
       less the returns made that day — todaysRevenue's definition, for every
       day, so today's bar is exactly the Today's Sales card. */
    get last7Days() {
      const pad = (n) => String(n).padStart(2, '0');
      const iso = (x) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
      const returnDate = new Map(this.returns.map((r) => [Number(r.id), r.date]));
      const days = [];
      for (let i = 6; i >= 0; i -= 1) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        days.push({ date: iso(d), label: d.toLocaleDateString('bn-BD', { weekday: 'short' }), sold: 0, returns: 0, invoices: 0 });
      }
      const byDate = new Map(days.map((d) => [d.date, d]));
      for (const inv of this.invoices) {
        const d = byDate.get(inv.date);
        if (d) {
          d.sold += this.invoiceTotal(inv) - this.invoiceAdjust(inv);
          d.invoices += 1;
        }
      }
      for (const rl of this.returnLines) {
        const d = byDate.get(returnDate.get(Number(rl.return_id)));
        if (d) d.returns += Number(rl.amount || 0);
      }
      const rows = days.map((d) => ({ ...d, net: d.sold - d.returns }));
      const max = Math.max(1, ...rows.map((r) => r.net));
      return rows.map((r) => ({ ...r, pct: Math.max(0, (r.net / max) * 100) }));
    },

    get last7Total() {
      return this.last7Days.reduce((sum, d) => sum + d.net, 0);
    },

    // The very first load, before anything has arrived: the moment for
    // skeletons rather than "nothing here yet".
    get firstLoad() {
      return this.loading && !this.invoices.length && !this.inventory.length;
    },

    get recentInvoices() {
      return [...this.invoices]
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || Number(b.id) - Number(a.id))
        .slice(0, 6);
    },

    get recentPurchases() {
      return this.purchases.slice(0, 5);
    },

    /* ------------------------------------------------------- global search

       Ctrl+K from anywhere. Searches what is already in memory — products,
       invoices, customers, suppliers and the pages themselves — and offers a
       serial lookup, which goes to the Serial page's server-side search. */
    get searchResults() {
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return [];
      const out = [];
      const has = (v) => String(v ?? '').toLowerCase().includes(q);

      for (const [name, p] of Object.entries(PAGES)) {
        if (has(p.title)) out.push({ kind: 'পেজ', key: `pg-${name}`, label: p.title, sub: 'পেজে যান', run: () => this.go(name) });
      }
      const num = q.replace(/^#/, '');
      this.inventory
        .filter((i) => has(i.item_name) || has(i.barcode))
        .slice(0, 5)
        .forEach((i) => out.push({
          kind: 'পণ্য', key: `p-${i.id}`, label: i.item_name,
          sub: `স্টকে ${bnDigits(i.quantity)} · ${this.fmt(i.selling_price)}${i.barcode ? ' · ' + i.barcode : ''}`,
          run: () => { this.invSearch = i.item_name; this.go('products'); },
        }));
      this.invoices
        .filter((inv) => String(inv.id) === num || has(inv.customer_name) || has(inv.customer_contact))
        .slice(0, 5)
        .forEach((inv) => out.push({
          kind: 'মেমো', key: `i-${inv.id}`, label: `#${inv.id} · ${inv.customer_name || 'সাধারণ ক্রেতা'}`,
          sub: `${this.fmtDate(inv.date)} · ${this.fmt(this.invoiceNet(inv))}${this.isInvoiceDue(inv) ? ' · Due ' + this.fmt(this.invoiceDue(inv)) : ''}`,
          run: () => this.showReceipt(inv),
        }));
      this.customers
        .filter((c) => !c.walkIn && (has(c.name) || has(c.contact)))
        .slice(0, 3)
        .forEach((c) => out.push({
          kind: 'কাস্টমার', key: `c-${c.key}`, label: c.name || c.contact, sub: [c.contact, `${bnDigits(c.invoices)}টি মেমো`].filter(Boolean).join(' · '),
          run: () => this.openCustomerSales(c),
        }));
      this.suppliers
        .filter((s) => has(s.name))
        .slice(0, 3)
        .forEach((s) => out.push({
          kind: 'সাপ্লায়ার', key: `s-${s.key}`, label: s.name, sub: `${bnDigits(s.batches)}টি ক্রয়`,
          run: () => this.openSupplierPurchases(s),
        }));
      const code = this.searchQuery.trim();
      out.push({
        kind: 'সিরিয়াল / IMEI', key: 'serial', label: `সিরিয়াল খুঁজুন “${code}”`, sub: 'সিরিয়াল / IMEI পেজে খুঁজুন',
        run: () => {
          this.serialQuery = code;
          this.serialProductId = '';
          this.serialStatus = 'all';
          this.serialLoaded = false;
          this.go('serials');
        },
      });
      return out;
    },

    // Focused at once, not on the next tick: the box is always on screen,
    // and a shopkeeper typing straight after Ctrl+K must not lose letters.
    openSearch() {
      this.searchOpen = true;
      this.searchIndex = 0;
      this.$refs.globalSearch?.focus();
      this.$refs.globalSearch?.select();
    },

    closeSearch() {
      this.searchOpen = false;
      this.searchQuery = '';
      this.searchIndex = 0;
    },

    moveSearch(step) {
      const n = this.searchResults.length;
      if (!n) return;
      this.searchIndex = (this.searchIndex + step + n) % n;
      this.$nextTick(() => document.getElementById(`sr-${this.searchIndex}`)?.scrollIntoView({ block: 'nearest' }));
    },

    runSearch(i = this.searchIndex) {
      const hit = this.searchResults[i];
      if (!hit) return;
      this.closeSearch();
      this.$refs.globalSearch?.blur();
      hit.run();
    },

    // A product off the stock lists, loaded into the purchase form.
    restockProduct(item) {
      this.dealer.barcode = item.barcode || '';
      this.pendingFocus = this.fillDealerFrom(item);
      this.go('purchase');
    },

    // ---------------------------------------------------------------- auth
    async login() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.loginError = '';
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: this.loginEmail, password: this.loginPassword }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          this.isLoggedIn = true;
          this.userEmail = this.loginEmail.trim().toLowerCase();
          this.userRole = data.role || '';
          this.userName = data.name || '';
          writeSession(true);
          this.enterPage(this.page);
          this.loginPassword = '';
          this.loadData();
        } else {
          this.loginError = data.message || 'ইমেইল বা পাসওয়ার্ড ভুল';
        }
      } catch (err) {
        this.loginError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.loggingIn = false;
      }
    },

    async logout() {
      // Clears the httpOnly cookie server-side; the local flag alone would
      // leave a working session behind.
      await fetch('/api/logout', { method: 'POST' }).catch(() => {});
      writeSession(false);
      this.isLoggedIn = false;
      this.userEmail = '';
      this.userRole = '';
      this.userName = '';
      this.users = [];
      this.profileOpen = false;
      this.searchQuery = '';
      this.searchOpen = false;
      this.serialRows = [];
      this.serialLoaded = false;
      this.isReceiptOpen = false;
      this.isProductOpen = false;
      this.loginEmail = '';
      this.loginPassword = '';
      this.sales = [];
      this.invoices = [];
      this.returns = [];
      this.returnLines = [];
      this.returnDraft = null;
      this.claims = [];
      this.claimDraft = null;
      this.movements = [];
      this.faultyUnits = [];
      this.moveDraft = null;
      this.actionsMenu = null;
      this.productMenu = null;
      this.inventory = [];
      this.purchases = [];
      this.expenses = [];
      this.isExpenseOpen = false;
      this.cart = [];
      this.line = blankLine();
    },

    /* Changing the password requires being signed in and knowing the current
       one. The old public reset endpoint took an email and a new password from
       anyone who could reach the server and changed the account — it is gone. */
    async changePassword() {
      if (this.resetting) return;
      this.resetting = true;
      this.resetError = '';
      this.resetSuccess = '';
      try {
        const res = await fetch('/api/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            current_password: this.currentPassword,
            new_password: this.newPassword,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          this.resetSuccess = 'পাসওয়ার্ড বদলানো হয়েছে।';
          this.currentPassword = '';
          this.newPassword = '';
          setTimeout(() => {
            this.isPasswordOpen = false;
            this.resetSuccess = '';
          }, 1500);
        } else {
          this.resetError = data.message || 'পাসওয়ার্ড বদলানো যায়নি।';
        }
      } catch (err) {
        this.resetError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.resetting = false;
      }
    },

    // ---------------------------------------------------------------- users
    // Admin only. The server refuses all of this for staff; the page is also
    // left out of their sidebar.
    async loadUsers() {
      try {
        const res = await fetch('/api/users');
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ইউজার লোড করা যায়নি।'));
        this.users = await res.json();
      } catch (err) {
        this.notify(err.message, 'error');
      }
    },

    async saveUser() {
      if (this.savingUser) return;
      this.savingUser = true;
      this.userError = '';
      try {
        const res = await fetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.userDraft),
        });
        if (!res.ok) {
          this.userError = await this.describeFailure(res, 'ইউজার যোগ করা যায়নি।');
          return;
        }
        this.notify(`${this.userDraft.name} এখন লগইন করতে পারবেন।`);
        this.userDraft = { name: '', email: '', password: '', role: 'staff' };
        await this.loadUsers();
      } catch {
        this.userError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingUser = false;
      }
    },

    // Sends { password } or { role } to PUT /api/users/:id.
    async updateUser(u, changes, done) {
      try {
        const res = await fetch(`/api/users/${u.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(changes),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ইউজার আপডেট করা যায়নি।'));
        this.notify(done);
        await this.loadUsers();
      } catch (err) {
        this.notify(err.message, 'error');
        await this.loadUsers(); // puts a refused role change back in the select
      }
    },

    resetUserPassword(u) {
      const password = window.prompt(`${u.email}-এর নতুন পাসওয়ার্ড (অন্তত ৮ অক্ষর):`);
      if (password == null) return;
      this.updateUser(u, { password }, `${u.email}-এর পাসওয়ার্ড বদলানো হয়েছে।`);
    },

    renameUser(u) {
      const name = window.prompt(`${u.email}-এর নাম — তার দেওয়া মেমোতে ছাপা হবে:`, u.name || '');
      if (name == null || !name.trim()) return;
      this.updateUser(u, { name }, `নাম বদলে ${name.trim()} করা হয়েছে। আগের মেমোতে পুরোনো নামই থাকবে।`);
      if (u.email === this.userEmail) this.userName = name.trim();
    },

    // Anyone can set their own name — see PUT /api/me.
    async editMyName() {
      this.profileOpen = false;
      const name = window.prompt('আপনার নাম, যেভাবে মেমোতে ছাপা হবে:', this.userName);
      if (name == null || !name.trim()) return;
      try {
        const res = await fetch('/api/me', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'নাম সেভ করা যায়নি।'));
        this.userName = (await res.json()).name;
        this.notify('আপনার দেওয়া মেমোতে এখন আপনার নাম ছাপা হবে।');
        if (this.page === 'users') this.loadUsers();
      } catch (err) {
        this.notify(err.message, 'error');
      }
    },

    changeUserRole(u, role) {
      this.updateUser(u, { role }, `${u.email} এখন ${role === 'admin' ? 'অ্যাডমিন' : 'স্টাফ'}।`);
    },

    async deleteUser(u) {
      if (!window.confirm(`${u.email}-কে সরাবেন? তিনি আর লগইন করতে পারবেন না।`)) return;
      try {
        const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ইউজার সরানো যায়নি।'));
        this.notify(`${u.email}-কে সরানো হয়েছে।`);
        await this.loadUsers();
      } catch (err) {
        this.notify(err.message, 'error');
      }
    },

    // ---------------------------------------------------------------- data
    // `quiet` skips the loading state, for the refresh that follows a scan:
    // blanking every table on each unit scanned in would flicker the page.
    async loadData({ quiet = false } = {}) {
      if (!quiet) this.loading = true;
      this.loadError = '';
      try {
        const res = await fetch('/api/data');
        // The session ended under us — expired, or the admin removed this
        // account. Back to the login screen rather than an empty dashboard.
        if (res.status === 401) {
          await this.logout();
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'দোকানের তথ্য লোড করা যায়নি।');
        this.inventory = data.inventory || [];
        this.categories = data.categories || [];
        this.settings = { scanner_enabled: false, ...(data.settings || {}) };
        this.sales = data.sales || [];
        this.returns = data.returns || [];
        this.returnLines = data.return_lines || [];
        this.claims = data.warranty_claims || [];
        this.movements = data.stock_movements || [];
        this.faultyUnits = data.faulty_units || [];
        this.duePayments = data.due_payments || [];
        this.installmentPlans = data.installment_plans || [];
        this.installmentPayments = data.installment_payments || [];
        this.members = data.members || [];
        this.memberTx = data.member_transactions || [];
        this.invoices = buildInvoices(data.invoices || [], this.sales, this.returns, this.returnLines, this.claims);
        const planByInvoice = new Map(this.installmentPlans.map((p) => [Number(p.invoice_id), p]));
        for (const inv of this.invoices) inv.plan = planByInvoice.get(Number(inv.id)) || null;
        this.purchases = data.purchases || [];
        this.expenses = data.expenses || [];
        // A sale or a return changes serial statuses too. Refetched now when
        // the list is on screen; otherwise marked stale for the next visit.
        if (this.page === 'serials') this.loadSerials();
        else this.serialLoaded = false;
        // And a serial just sold must not be offered on the next sale.
        this.saleSerials = {};
      } catch (err) {
        this.loadError = err.message || 'দোকানের তথ্য লোড করা যায়নি।';
        this.notify(this.loadError, 'error');
      } finally {
        this.loading = false;
      }
    },

    /* ---------------------------------------------------------------- cart */

    productByName(name) {
      const n = String(name || '').trim();
      return n ? this.inventory.find((i) => i.item_name === n) || null : null;
    },

    // When the typed or picked name is a known product, take its set price —
    // the agent can still lower it on the line.
    fillLinePrice() {
      const product = this.productByName(this.line.item_name);
      if (product) this.line.unit_price = product.selling_price;
    },

    /* Adding the same product twice raises the quantity on its existing line
       rather than printing it on the invoice twice. The existing line keeps its
       price, so a discount already agreed on it is not overwritten.

       Serial-tracked products never merge: each unit is its own qty-1 line
       carrying its own serial, because a warranty claim is about one piece and
       "qty 3, serials SN-34 / SN-35 / SN-36" cannot say which cost what once a
       discount lands on the line. Everything else — cables, bulbs — merges as
       it always has. */
    addToCart({ item_name, quantity = 1, unit_price }) {
      const name = String(item_name).trim();
      const tracked = this.serialTracked(this.productByName(name));
      const existing = !tracked && this.cart.find((l) => l.item_name === name && !l.serial_no);
      if (existing) {
        existing.quantity = round2((Number(existing.quantity) || 0) + Number(quantity));
        return existing;
      }
      this.cartSeq += 1;
      const entry = {
        key: this.cartSeq,
        item_name: name,
        quantity: tracked ? 1 : Number(quantity),
        unit_price,
        unit: this.unitOfName(name),
        serial_no: '',
        tracked,
        serial_override: false,
      };
      this.cart.push(entry);
      return entry;
    },

    // The first tracked line still waiting for its serial, or null.
    nextUnnamed() {
      return this.cart.find((l) => l.tracked && !String(l.serial_no || '').trim()) || null;
    },

    get unnamedCount() {
      return this.cart.filter((l) => l.tracked && !String(l.serial_no || '').trim()).length;
    },

    // The product whose serial the serial box is waiting for, or null — the
    // same line the "Waiting:" hint names.
    get waitingSerialProduct() {
      const t = this.serialTargetLine;
      const line = t && t.tracked && !t.serial_no ? t : this.nextUnnamed();
      return line ? this.productByName(line.item_name) : null;
    },

    /* Its serials in stock that this invoice has not already taken, for when
       the scanner is broken or the label will not read: tap one, or type a
       few characters and pick. Null while they have not been fetched. */
    get waitingSerialOptions() {
      const product = this.waitingSerialProduct;
      const list = product && this.saleSerials[product.id];
      if (!list) return null;
      return list.filter((code) => !this.cart.some((l) => sameCode(l.serial_no, code)));
    },

    // Fetches the waiting product's serials the first time it waits. Run from
    // an x-effect beside the serial box, so every way a line lands in the cart
    // is covered.
    async ensureSaleSerials() {
      const product = this.waitingSerialProduct;
      if (!product || this.saleSerials[product.id] || this.saleSerialsLoading) return;
      this.saleSerialsLoading = true;
      try {
        const res = await fetch(`/api/serials?product_id=${product.id}&status=available&limit=1000`);
        if (!res.ok) throw new Error(await this.describeFailure(res, 'স্টকের সিরিয়াল লোড করা যায়নি।'));
        const data = await res.json();
        this.saleSerials = { ...this.saleSerials, [product.id]: (data.rows || []).map((r) => r.serial_no) };
      } catch (err) {
        // Typing the serial still works; the list is only a shortcut.
        this.saleSerials = { ...this.saleSerials, [product.id]: [] };
        this.notify(err.message || 'স্টকের সিরিয়াল লোড করা যায়নি।', 'error');
      } finally {
        this.saleSerialsLoading = false;
      }
    },

    // A serial picked from the list goes through the same checks as a scan.
    pickSerial(code) {
      this.serialCode = code;
      this.scanSerial();
    },

    /* Choosing a suggestion from the serial box's dropdown fills the box but
       presses no Enter, so it would sit there unused. A choice arrives as one
       replacement rather than typed keys — a scanner's or a person's typing
       never looks like that — and is taken at once. */
    serialPicked(event) {
      if (event.inputType && event.inputType !== 'insertReplacementText') return;
      const code = String(event.target.value || '').trim();
      if ((this.waitingSerialOptions || []).some((c) => sameCode(c, code))) this.pickSerial(code);
    },

    // Returns false when the row is not valid, so submitSale can stop.
    async addLine() {
      const name = String(this.line.item_name || '').trim();
      const qty = Number(this.line.quantity);
      const price = Number(this.line.unit_price);
      if (!name) {
        this.notify('আগে পণ্য বেছে নিন।', 'error');
        return false;
      }

      /* Focus rests in this box after a line is added by name, so the next
         scan — a barcode or a unit's serial label — often lands here. Taken as
         free text it would sell with no cost, so no profit, no stock taken and
         the unit left unsold: receipt #291. Hand it to the scan box instead,
         which knows both barcodes and registered serials. */
      if (!this.productByName(name)) {
        const looksLikeCode = /^[0-9A-Za-z/._-]{6,64}$/.test(name) && /\d/.test(name);
        const isBarcode = Boolean(this.findByBarcode(name));
        const serial = !isBarcode && looksLikeCode ? await this.lookupSerial(name) : null;
        if (serial === undefined) return false;
        if (isBarcode || serial) {
          this.line = blankLine();
          this.scanCode = name;
          await this.scanBarcode();
          return true;
        }
        if (looksLikeCode) {
          this.scanFailed(`${name} স্টকের কোনো পণ্য নয়। তালিকা থেকে পণ্যের নাম বেছে নিন।`);
          this.$nextTick(() => this.$refs.lineItem?.select());
          return false;
        }
        // A genuine free-hand item (a service, a one-off) still sells, but
        // the shopkeeper should know it counts for nothing in stock or profit.
        this.notify(`${name} পণ্যের তালিকায় নেই — স্টক কমবে না, লাভও গোনা হবে না।`, 'error');
      }
      const unit = this.unitOfName(name);
      if (validQty(qty, unit) === null) {
        this.notify(unit === 'meter'
          ? 'মিটার শূন্যের বেশি হতে হবে, দশমিকের পর সর্বোচ্চ দুই ঘর (যেমন 2.5)।'
          : 'পরিমাণ পূর্ণ সংখ্যা হতে হবে, ১ বা তার বেশি।', 'error');
        return false;
      }
      if (this.line.unit_price === '' || !Number.isFinite(price) || price < 0) {
        this.notify('এই পণ্যের প্রতি পিসের দাম দিন।', 'error');
        return false;
      }
      /* Said out loud, not only shown on the line: the shopkeeper's eyes are on
         the item row they are typing, not on the cart below it. Still added —
         the shop may well be holding stock the count has lost track of, and
         refusing the sale would leave it with no receipt to give. */
      if (this.outOfStock(name)) {
        this.notify(`${name}-এর স্টক শেষ। তবুও যোগ করা হলো — স্টকের সংখ্যা ভুল হলে ঠিক করে নিন।`, 'error');
      }

      /* A typed "3 fans" becomes three lines, each waiting for its serial; the
         serial box takes them in order. A typed cable is one line as before. */
      const tracked = this.serialTracked(this.productByName(name));
      let first = null;
      for (let k = 0; k < (tracked ? Math.min(qty, 50) : 1); k += 1) {
        const entry = this.addToCart({ item_name: name, quantity: qty, unit_price: price });
        first = first || entry;
      }
      this.line = blankLine();
      if (tracked) {
        this.serialTarget = first.key;
        this.$nextTick(() => this.$refs.serialInput?.focus());
      } else {
        this.$nextTick(() => this.$refs.lineItem?.focus());
      }
      return true;
    },

    removeLine(key) {
      this.cart = this.cart.filter((l) => l.key !== key);
      // Otherwise the next scanned serial would land on a line that is gone.
      if (this.serialTarget === key) this.serialTarget = this.nextUnnamed()?.key ?? null;
      if (this.serialOverride?.key === key) this.serialOverride = null;
    },

    // The cart's "clear" on a serial: the line goes back to waiting, and the
    // serial box is where the right label gets scanned.
    clearSerial(l) {
      l.serial_no = '';
      l.serial_override = false;
      this.serialTarget = l.key;
      this.$nextTick(() => this.$refs.serialInput?.focus());
    },

    // Stock left for a product, or null for an item that is not in inventory.
    stockFor(name) {
      const product = this.productByName(name);
      return product ? Number(product.quantity) : null;
    },

    // Selling more than is in stock is allowed — the count may simply be wrong —
    // but it is worth a warning before the invoice is issued.
    overStock(l) {
      const stock = this.stockFor(l.item_name);
      return stock !== null && Number(l.quantity) > stock;
    },

    /* A known product with nothing left on the shelf. Worth saying louder than
       "only 2 in stock": that one is a quantity to correct, this one means the
       shop is selling something it does not have at all.

       Only for products that are in inventory — an item typed free-hand has no
       stock count to be out of, and calling it stock out would be a guess. */
    outOfStock(name) {
      const stock = this.stockFor(name);
      return stock !== null && stock <= 0;
    },

    // The form calls this with its submit event; only the phone alert's
    // "Save without number" passes { withoutPhone: true }.
    async submitSale(opts) {
      if (this.savingSale) return;

      // An item typed into the row but not yet added is almost certainly meant
      // to be on the invoice. Add it rather than silently leaving it off.
      if (String(this.line.item_name || '').trim() && !(await this.addLine())) return;

      // Likewise a serial left in its box without Enter: it names the unit
      // that is waiting, so take it rather than refuse for want of one.
      if (String(this.serialCode || '').trim() && this.nextUnnamed()) {
        await this.scanSerial();
        if (this.nextUnnamed() && this.serialOverride) return;
      }

      if (this.cart.length === 0) {
        this.notify('মেমোতে অন্তত একটি পণ্য যোগ করুন।', 'error');
        return;
      }
      // Every serial-tracked unit has to be named before the receipt exists —
      // the server refuses otherwise, and this says which line, sooner.
      const unnamed = this.nextUnnamed();
      if (unnamed) {
        this.serialTarget = unnamed.key;
        this.notify(`${bnDigits(this.cart.indexOf(unnamed) + 1)} নম্বর পণ্যের (${unnamed.item_name}) সিরিয়াল দিন।`, 'error');
        beep(false);
        this.$nextTick(() => this.$refs.serialInput?.focus());
        return;
      }
      for (const [i, l] of this.cart.entries()) {
        const qty = Number(l.quantity);
        const price = Number(l.unit_price);
        if (validQty(qty, l.unit) === null || l.unit_price === '' || !Number.isFinite(price) || price < 0) {
          this.notify(`${bnDigits(i + 1)} নম্বর পণ্যের (${l.item_name}) পরিমাণ আর দাম দেখুন।`, 'error');
          return;
        }
      }
      if (this.sale.discount !== '' && !(Number(this.sale.discount) >= 0 && Number(this.sale.discount) <= this.cartTotal + PAID_EPSILON)) {
        this.notify('ছাড় শূন্য বা তার বেশি হতে হবে, আর মোটের চেয়ে বেশি নয়।', 'error');
        return;
      }
      if (this.isInstallmentSale) {
        if (!String(this.sale.customer_name || '').trim() || !String(this.sale.customer_contact || '').trim()) {
          this.notify('কিস্তিতে বিক্রির জন্য কাস্টমারের নাম আর মোবাইল নং দিতে হবে।', 'error');
          return;
        }
        if (this.instError) {
          this.notify(this.instError, 'error');
          return;
        }
      } else if (this.saleReceived > this.salePayable + this.salePreviousDue + PAID_EPSILON) {
        this.notify(this.salePreviousDue > 0
          ? `নেওয়া টাকা ${this.fmt(this.salePayable + this.salePreviousDue)}-এর বেশি হতে পারে না — এই বিক্রি আর আগের বাকি মিলিয়ে।`
          : `পরিশোধ মোট টাকা ${this.fmt(this.salePayable)}-এর বেশি হতে পারে না।`, 'error');
        return;
      }

      /* No phone, no history: the sale cannot find the customer's earlier
         dues, prints no Previous Balance, and its own due will not carry to
         their next receipt — how receipt #221 lost 6,585. Ask once per save;
         a walk-in who gives no number is still one click away. */
      if (!String(this.sale.customer_contact || '').trim() && opts?.withoutPhone !== true) {
        this.isPhoneAlertOpen = true;
        return;
      }

      this.savingSale = true;
      try {
        const res = await fetch('/api/sales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Each line's total is the stored figure; the price per piece is what
          // the shopkeeper types, so it is multiplied out here.
          // sale_time is absent deliberately — the server stamps it.
          body: JSON.stringify({
            customer_name: this.sale.customer_name,
            customer_contact: this.sale.customer_contact,
            customer_address: this.sale.customer_address,
            date: this.sale.date,
            comment: this.sale.comment,
            // Blank means paid in full, so send the total rather than null —
            // null would record the invoice as untracked and print no label,
            // and a cash sale deserves its PAID receipt.
            // On কিস্তি what is taken at the counter is the down payment.
            paid_amount: this.isInstallmentSale ? this.instDown : this.saleReceived,
            discount: this.saleRoundOff,
            payment_method: this.sale.payment_method,
            installment: this.isInstallmentSale
              ? {
                  total_price: this.instTotal,
                  down_payment: this.instDown,
                  months: this.instMonths,
                  monthly_amount: this.instMonthly,
                  start_date: this.instStart,
                  due_day: this.instDueDay,
                  guarantor_name: this.sale.guarantor_name,
                  guarantor_contact: this.sale.guarantor_contact,
                }
              : null,
            items: this.cart.map((l) => ({
              item_name: l.item_name,
              quantity: Number(l.quantity),
              total_price: round2(this.lineTotal(l)),
              unit: unitId(l.unit),
              // Blank for the goods that carry no serial, which is most of them.
              serial_no: String(l.serial_no || '').trim(),
              serial_override: Boolean(l.serial_override),
            })),
          }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'বিক্রি সেভ করা যায়নি।'));
        const data = await res.json().catch(() => ({}));

        await this.loadData();
        this.sale = blankSale();
        this.cart = [];
        this.line = blankLine();
        this.scanCode = '';
        this.unknownBarcode = '';
        this.serialCode = '';
        this.serialTarget = null;
        this.serialOverride = null;
        this.notify('বিক্রি সেভ হয়েছে — মেমো তৈরি।');

        // The button promises an invoice, so actually open one.
        const invoice = this.invoices.find((inv) => Number(inv.id) === Number(data.id));
        if (invoice) this.showReceipt(invoice);
      } catch (err) {
        this.notify(err.message || 'বিক্রি সেভ করা যায়নি।', 'error');
      } finally {
        this.savingSale = false;
      }
    },

    async submitDealer() {
      if (this.savingDealer) return;
      // Serial units are saved as they are scanned; there is nothing to post.
      if (this.dealerTracked) {
        this.finishDealerBatch();
        return;
      }
      this.savingDealer = true;
      try {
        const res = await fetch('/api/dealer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...this.dealer, unit: this.dealerUnit }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'ক্রয় সেভ করা যায়নি।');

        await this.loadData();
        this.dealer = blankDealer();
        this.dealerScanCode = '';
        this.dealerBatch = blankBatch();
        this.notify('ক্রয় সেভ হয়েছে — স্টক আর দাম আপডেট হয়েছে।');
      } catch (err) {
        this.notify(err.message || 'ক্রয় সেভ করা যায়নি।', 'error');
      } finally {
        this.savingDealer = false;
      }
    },

    // Live totals under the dealer form, so a wrong price is caught before it
    // is written onto the product.
    get dealerTotalCost() {
      const qty = Number(this.dealer.quantity);
      const cost = Number(this.dealer.cost_price);
      if (!Number.isFinite(qty) || !Number.isFinite(cost)) return 0;
      return qty * cost;
    },

    get dealerExpectedProfit() {
      const qty = Number(this.dealer.quantity);
      const cost = Number(this.dealer.cost_price);
      const sell = Number(this.dealer.selling_price);
      if (!Number.isFinite(qty) || !Number.isFinite(cost) || !Number.isFinite(sell)) return 0;
      return (sell - cost) * qty;
    },

    /* ------------------------------------------------------ barcode scanning

       A USB handheld scanner behaves as a keyboard: it types the code and
       presses Enter. Because the handler fires on Enter rather than watching
       for fast keystrokes, no debounce or timing heuristic is needed.

       The markup binds @keydown.enter.prevent.stop — .prevent is essential, not
       decorative: these inputs sit inside a <form>, and Enter's default action
       there is to submit it, which would save a half-empty record. */

    findByBarcode(code) {
      const wanted = String(code || '').trim();
      if (!wanted) return null;
      return this.inventory.find((i) => String(i.barcode || '').trim() === wanted) || null;
    },

    /* A scanner can fire twice on one label. The same code into the same box
       again within half a second is that, never a second unit — a person
       cannot pick up the next box that fast. */
    repeatScan(box, code) {
      const now = Date.now();
      const last = this.lastScan[box];
      this.lastScan[box] = { code, at: now };
      return Boolean(last && sameCode(last.code, code) && now - last.at < 500);
    },

    scanOk(message) {
      beep(true);
      this.notify(message);
    },

    scanFailed(message) {
      beep(false);
      this.notify(message, 'error');
    },

    // Sale form: fill the line from the scanned product.
    async scanBarcode() {
      const code = String(this.scanCode || '').trim();
      if (!code) return;
      if (this.repeatScan('barcode', code)) {
        this.scanCode = '';
        return;
      }

      const item = this.findByBarcode(code);
      if (!item) {
        /* Focus rests here between items, so a unit's serial label is often
           scanned into this box first. A registered serial says which product
           it is, so it is sold as though it had gone into the serial box. */
        const found = await this.lookupSerial(code);
        if (found === undefined) return;
        if (found) {
          this.unknownBarcode = '';
          this.scanCode = '';
          if (this.cart.find((l) => sameCode(l.serial_no, code))) {
            this.scanFailed(`${code} আগেই এই মেমোতে আছে।`);
            return;
          }
          this.applySerial(code, found);
          return;
        }
        // Keep the code on screen and selected so a re-scan overwrites it, and
        // offer the product form rather than leaving a dead end.
        this.unknownBarcode = code;
        this.$refs.scanInput?.select();
        this.scanFailed(`${code} বারকোডের কোনো পণ্য নেই।`);
        return;
      }

      this.unknownBarcode = '';
      this.scanCode = '';
      // Name taken from the inventory row verbatim, which is the point: the
      // stock decrement and the cost/warranty snapshot both match on item_name,
      // and a hand-typed name can drift from it where a scanned one cannot.
      const line = this.addToCart({ item_name: item.item_name, quantity: 1, unit_price: item.selling_price });

      /* Where focus lands is the whole ergonomics of the till. A serial-tracked
         unit's next scan is its serial, so focus moves to the serial box and
         this line becomes the one that serial names. A cable or a bulb needs
         nothing more, so focus stays put and scan-scan-scan is untouched. A
         product barcode scanned into the serial box is redirected back here
         (see scanSerial), so a wrong guess costs nothing. */
      if (line.tracked) {
        this.serialTarget = line.key;
        this.$nextTick(() => this.$refs.serialInput?.focus());
      } else {
        this.$nextTick(() => this.$refs.scanInput?.focus());
      }

      /* At a till the scanner is the whole flow — scan, scan, scan — and the
         shopkeeper is watching the scan box, not the cart. So the stock-out
         warning replaces the usual confirmation toast rather than queueing
         behind it, where it would be overwritten by the next scan. */
      if (this.outOfStock(item.item_name)) {
        this.scanFailed(
          line.tracked
            ? `${item.item_name}-এর কোনো সিরিয়াল স্টকে নেই। পিসের সিরিয়াল দিন, অথবা "তবুও বিক্রি করুন" চাপুন।`
            : `${item.item_name}-এর স্টক শেষ। তবুও যোগ করা হলো — স্টকের সংখ্যা ভুল হলে ঠিক করে নিন।`
        );
      } else if (line.tracked) {
        this.scanOk(`${item.item_name} — এবার এর সিরিয়াল দিন।`);
      } else {
        this.scanOk(`${item.item_name} ×${line.quantity} — ${this.fmt(item.selling_price)}`);
      }
    },

    /* Is this product sold by the unit, one serial each? Set by the server the
       moment its first serial is scanned in, and nowhere else — goods nobody
       ever scanned a serial into sell exactly as they always did. */
    serialTracked(item) {
      return Number(item?.track_serial) === 1;
    },

    // Units back from customers faulty — kept, but not in stock. Faulty serials
    // plus defective_quantity: goods without serials, and units of a tracked
    // product sold before it was tracked, which have no serial to mark.
    faultyCount(item) {
      return Number(item?.defective_serials || 0) + Number(item?.defective_quantity || 0);
    },

    /* Sale form: the scanned serial names one unit on the invoice.

       Asked of the server, not guessed from the page: whether a unit is in
       stock, and which product it is, is only known there. The server checks
       again when the invoice is saved, so this is for the cashier's benefit —
       they hear the answer on the scan, not at the end. */
    async scanSerial() {
      const code = String(this.serialCode || '').trim();
      this.serialCode = '';
      if (!code) return;
      if (this.repeatScan('serial', code)) return;

      /* Both scan boxes are fed by the same scanner, so the next *product* is
         easily scanned while focus is still sitting here. A code that is a
         known product barcode is treated as the product scan it obviously is,
         rather than recorded as some fan's serial number. */
      if (this.findByBarcode(code)) {
        this.scanCode = code;
        this.scanBarcode();
        return;
      }

      // One serial is one piece, so the same one twice on one invoice is a
      // mis-scan — nearly always the scanner firing twice on one label.
      const clash = this.cart.find((l) => sameCode(l.serial_no, code));
      if (clash) {
        this.scanFailed(`${code} আগেই এই মেমোতে আছে (${clash.item_name})।`);
        return;
      }

      const found = await this.lookupSerial(code);
      if (found === undefined) return;
      this.applySerial(code, found);
    },

    /* The registered serial `code`, null if there is none, or undefined when
       the server could not be asked — already reported to the cashier. */
    async lookupSerial(code) {
      try {
        const res = await fetch(`/api/serials/lookup?code=${encodeURIComponent(code)}`);
        if (res.ok) return await res.json();
        if (res.status === 404) return null;
        throw new Error(await this.describeFailure(res, 'সিরিয়াল যাচাই করা যায়নি।'));
      } catch (err) {
        this.scanFailed(`${err.message || 'সিরিয়াল যাচাই করা যায়নি।'} আবার দিন।`);
        return undefined;
      }
    },

    // Put a scanned serial on the invoice, given what the server knows of it.
    applySerial(code, found) {
      this.serialOverride = null;

      // The line this serial names: the one just scanned if it still waits,
      // otherwise the first that does.
      let target = this.serialTargetLine;
      if (!target || !target.tracked || target.serial_no) target = this.nextUnnamed();

      if (found) {
        if (found.status === 'sold') {
          const who = [found.customer_name, found.sold_date && this.fmtDate(found.sold_date)].filter(Boolean).join(', ');
          this.scanFailed(`${found.serial_no} আগেই বিক্রি হয়েছে — মেমো #${bnDigits(found.invoice_id)}${who ? `, ${who}` : ''}।`);
          return;
        }
        if (found.status !== 'available') {
          const where = {
            defective: 'নষ্ট, আলাদা রাখা আছে',
            at_supplier: 'সাপ্লায়ারের কাছে আছে',
            written_off: 'বাতিল করা হয়েছে',
            exchanged: 'সাপ্লায়ার বদলে দিয়েছে',
            returned_to_dealer: 'ডিলারকে ফেরত দেওয়া হয়েছে',
          }[found.status] || 'স্টকে নেই';
          this.scanFailed(`${found.serial_no} ${where} — বিক্রির জন্য নয়।`);
          return;
        }
        const product = this.inventory.find((i) => Number(i.id) === Number(found.product_id));
        if (!product) {
          this.scanFailed(`${found.serial_no} এমন একটি পণ্যের, যা আর তালিকায় নেই।`);
          return;
        }
        if (target && target.item_name !== product.item_name) {
          // A second waiting line of the right product is where it belongs.
          const other = this.cart.find((l) => l.tracked && !l.serial_no && l.item_name === product.item_name);
          if (!other) {
            this.scanFailed(`${found.serial_no} হলো ${product.item_name}-এর, ${target.item_name}-এর নয়। ${target.item_name}-এর সিরিয়াল দিন।`);
            return;
          }
          target = other;
        }
        // Nothing waiting: the serial alone says which product, so the
        // barcode scan can be skipped altogether.
        if (!target) target = this.addToCart({ item_name: product.item_name, quantity: 1, unit_price: product.selling_price });
        target.serial_no = found.serial_no;
        target.serial_override = false;
        this.serialNamed(target);
        return;
      }

      // Nothing says which product this is: the barcode has to come first.
      if (!target) {
        this.scanFailed(this.settings.scanner_enabled ? 'আগে বারকোড স্ক্যান করুন।' : 'আগে পণ্য বেছে যোগ করুন।');
        this.$nextTick(() => (this.settings.scanner_enabled ? this.$refs.scanInput : this.$refs.lineItem)?.focus());
        return;
      }
      // Probably a unit from before the shop began scanning serials in. Held
      // for the cashier to confirm rather than refused outright.
      this.serialOverride = { code, key: target.key };
      this.scanFailed(`${code} ${target.item_name}-এর স্টকে নেই। লেবেল দেখুন, অথবা "তবুও বিক্রি করুন" চাপুন।`);
    },

    // A serial has been attached to `line`: move on to the next unit waiting,
    // or back to the barcode box for the next product.
    serialNamed(line) {
      this.serialOverride = null;
      const next = this.nextUnnamed();
      this.serialTarget = next ? next.key : null;
      this.scanOk(`${line.item_name} — ${line.serial_no}${next ? `। এবার ${next.item_name}-এর সিরিয়াল দিন।` : ''}`);
      this.$nextTick(() => (next ? this.$refs.serialInput : this.settings.scanner_enabled ? this.$refs.scanInput : this.$refs.lineItem)?.focus());
    },

    // "Sell anyway": the server registers the unit and sells it in one step.
    sellAnyway() {
      const pending = this.serialOverride;
      const line = pending && this.cart.find((l) => l.key === pending.key);
      if (!line) {
        this.serialOverride = null;
        return;
      }
      line.serial_no = pending.code;
      line.serial_override = true;
      this.serialNamed(line);
    },

    cancelOverride() {
      this.serialOverride = null;
      this.$nextTick(() => this.$refs.serialInput?.focus());
    },

    /* ------------------------------------------------ dealer form: receiving

       Goods without serials use the Quantity field and "Save Dealer Batch" as
       before. Goods with serials are received one scan per unit: scan the
       product's barcode once, then its serials one after another, each saved
       the moment it is scanned. */

    get dealerProduct() {
      return this.productByName(this.dealer.item_name);
    },

    // A restock keeps the product's own unit; only a new product picks one.
    get dealerUnit() {
      return this.dealerProduct ? unitId(this.dealerProduct.unit) : unitId(this.dealer.unit);
    },

    // Serial mode: the product is already tracked, or this batch has begun
    // scanning serials into it — scanning into the serial box is the switch.
    get dealerTracked() {
      return this.serialTracked(this.dealerProduct) || this.dealerBatch.units.length > 0;
    },

    // Dealer form: a known code fills the product being restocked; an unknown
    // one is simply kept, since this form is also how new products are created.
    scanDealerBarcode() {
      const code = String(this.dealerScanCode || '').trim();
      this.dealerScanCode = '';
      if (!code) return;
      if (this.repeatScan('dealer-barcode', code)) return;
      this.dealer.barcode = code;

      const item = this.findByBarcode(code);
      if (item) {
        const next = this.fillDealerFrom(item);
        if (this.serialTracked(item)) this.scanOk(`${item.item_name} (স্টকে ${bnDigits(item.quantity)}) — প্রতিটি পিসের সিরিয়াল দিন।`);
        else this.scanOk(`${item.item_name} আবার কেনা হচ্ছে।`);
        this.$nextTick(() => this.$refs[next]?.focus());
      } else {
        this.dealerBatch = blankBatch();
        this.scanOk(`নতুন বারকোড ${code} — পণ্যের তথ্য দিন।`);
        this.$nextTick(() => this.$refs.dealerItem?.focus());
      }
    },

    // Loads a known product into the dealer form for restocking, and names
    // the field to type in next: its serials if it has them, else the count.
    fillDealerFrom(item) {
      this.dealer.item_name = item.item_name;
      this.dealer.cost_price = item.cost_price;
      this.dealer.selling_price = item.selling_price;
      this.dealer.warranty_months = item.warranty_months ?? 0;
      if (this.dealerBatch.item_name !== item.item_name) this.dealerBatch = blankBatch();
      return this.serialTracked(item) ? 'dealerSerial' : 'dealerQty';
    },

    scanDealerSerial() {
      const code = String(this.dealerSerialCode || '').trim();
      this.dealerSerialCode = '';
      if (!code) return;
      if (this.repeatScan('dealer-serial', code)) return;

      // The next product's barcode, scanned while focus sat here: switch to
      // that product, which is exactly what the shopkeeper meant.
      if (this.findByBarcode(code)) {
        this.dealerScanCode = code;
        this.scanDealerBarcode();
        return;
      }
      queueScan(() => this.receiveDealerSerial(code));
    },

    async receiveDealerSerial(code) {
      const d = this.dealer;
      const name = String(d.item_name || '').trim();
      const missing = !String(d.dealer_name || '').trim()
        ? ['আগে ডিলারের নাম দিন।', 'dealerName']
        : !name
          ? ['আগে পণ্যের নাম দিন।', 'dealerItem']
          : d.cost_price === '' || d.cost_price == null
            ? ['আগে কেনা দাম দিন।', 'dealerBuy']
            : null;
      if (missing) {
        this.scanFailed(missing[0]);
        this.$nextTick(() => this.$refs[missing[1]]?.focus());
        return;
      }

      if (this.dealerBatch.item_name !== name) this.dealerBatch = { ...blankBatch(), item_name: name };
      if (this.dealerBatch.units.some((u) => sameCode(u.serial_no, code))) {
        this.scanFailed(`${code} এই ক্রয়ে আগেই দেওয়া হয়েছে।`);
        return;
      }

      try {
        const res = await fetch('/api/serials/receive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dealer_name: d.dealer_name,
            item_name: name,
            barcode: d.barcode,
            cost_price: d.cost_price,
            selling_price: d.selling_price,
            warranty_months: d.warranty_months,
            date: d.date,
            serial_no: code,
            purchase_id: this.dealerBatch.purchase_id,
          }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল সেভ করা যায়নি।'));
        const out = await res.json();
        this.dealerBatch.purchase_id = out.purchase_id;
        this.dealerBatch.units.unshift({ id: out.serial.id, serial_no: out.serial.serial_no });
        this.putProduct(out.product);
        this.scanOk(`${name} | Qty: ${this.dealerBatch.units.length} | ${out.serial.serial_no}`);
        this.refreshSoon();
      } catch (err) {
        this.scanFailed(err.message || 'সিরিয়াল সেভ করা যায়নি।');
      }
    },

    // ✕ on a unit just scanned in: a mis-scan, taken back out of stock.
    async removeDealerUnit(unit) {
      const out = await this.deleteSerial(unit.id);
      if (!out) return;
      this.dealerBatch.units = this.dealerBatch.units.filter((u) => u.id !== unit.id);
      // The server drops a batch left empty, so the next scan starts afresh.
      if (!this.dealerBatch.units.length) this.dealerBatch.purchase_id = null;
      this.notify(`${unit.serial_no} সরানো হয়েছে।`);
    },

    // The batch is already saved scan by scan; this only clears the form for
    // the next product, keeping the dealer and date that usually carry over.
    finishDealerBatch() {
      const n = this.dealerBatch.units.length;
      const name = this.dealerBatch.item_name || this.dealer.item_name;
      this.dealer = { ...blankDealer(), dealer_name: this.dealer.dealer_name, date: this.dealer.date };
      this.dealerBatch = blankBatch();
      this.loadData({ quiet: true });
      this.notify(n ? `সেভ হয়েছে — ${name}-এর ${bnDigits(n)}টি পিস এসেছে।` : 'পরের পণ্যের জন্য তৈরি।');
      this.$nextTick(() => this.$refs.dealerScan?.focus());
    },

    // Shared by every ✕ on a serial. Returns the server's reply, or null
    // after saying why it failed.
    async deleteSerial(id) {
      try {
        const res = await fetch(`/api/serials/${id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল সরানো যায়নি।'));
        const out = await res.json();
        if (out.product) this.putProduct(out.product);
        this.refreshSoon();
        return out;
      } catch (err) {
        this.notify(err.message || 'সিরিয়াল সরানো যায়নি।', 'error');
        return null;
      }
    },

    // A product row the server just returned, put straight into the list so
    // the stock count moves with the scan instead of after the next reload.
    putProduct(product) {
      if (!product) return;
      const i = this.inventory.findIndex((p) => Number(p.id) === Number(product.id));
      if (i === -1) this.inventory.push(product);
      else this.inventory.splice(i, 1, product);
    },

    // One quiet reload after a run of scans settles, for the purchase history
    // and totals — not one per scan.
    refreshSoon() {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.loadData({ quiet: true }), 1500);
    },

    /* --------------------------------------------------------- খরচ entry */

    async submitExpense() {
      if (this.savingExpense) return;
      this.savingExpense = true;
      try {
        const res = await fetch('/api/expenses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.expense),
        });
        // describeFailure, not data.error: it is the one that explains an older
        // server answering with an HTML 404 instead of JSON.
        if (!res.ok) throw new Error(await this.describeFailure(res, 'খরচ সেভ করা যায়নি।'));

        await this.loadData();
        this.expense = blankExpense();
        this.notify('খরচ সেভ হয়েছে।');
      } catch (err) {
        this.notify(err.message || 'খরচ সেভ করা যায়নি।', 'error');
      } finally {
        this.savingExpense = false;
      }
    },

    // Spread, never the live row: binding x-model straight to the expenses entry
    // would edit the table behind the dialog as you type, and keep the change on
    // Cancel. Same reasoning as openEditProduct().
    openEditExpense(row) {
      this.expenseDraft = { ...blankExpense(), ...row };
      this.expenseError = '';
      this.confirmExpenseDelete = false;
      this.isExpenseOpen = true;
    },

    closeExpense() {
      this.isExpenseOpen = false;
      this.confirmExpenseDelete = false;
    },

    async submitExpenseEdit() {
      if (this.savingExpenseEdit) return;
      this.savingExpenseEdit = true;
      this.expenseError = '';
      try {
        const res = await fetch(`/api/expenses/${this.expenseDraft.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.expenseDraft),
        });
        // Left open on failure so the reason is readable where it was typed.
        if (!res.ok) {
          this.expenseError = await this.describeFailure(res, 'খরচ সেভ করা যায়নি।');
          return;
        }
        await this.loadData();
        this.closeExpense();
        this.notify('খরচ আপডেট হয়েছে।');
      } catch (err) {
        this.expenseError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingExpenseEdit = false;
      }
    },

    async deleteExpense() {
      if (this.savingExpenseEdit) return;
      this.savingExpenseEdit = true;
      try {
        const res = await fetch(`/api/expenses/${this.expenseDraft.id}`, { method: 'DELETE' });
        if (!res.ok) {
          this.expenseError = await this.describeFailure(res, 'খরচ মোছা যায়নি।');
          return;
        }
        await this.loadData();
        this.closeExpense();
        this.notify('খরচ মুছে ফেলা হয়েছে।');
      } catch (err) {
        this.expenseError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingExpenseEdit = false;
      }
    },

    /* ------------------------------------------ payment on an issued invoice */

    /* A copy, never the live invoice: binding the row itself would rewrite the
       history table as the shopkeeper types, and cancelling would leave the
       typed figure sitting in a list it was never saved to. The total is
       snapshotted alongside so the dialog can show the due without re-walking the
       lines on every keystroke.

       After a return the dialog speaks in what the customer now owes and has
       kept paid — the net total, refunds already taken off — because that is
       what the shopkeeper is looking at on the receipt. `refunded` is added back
       on save, since paid_amount stores everything handed over. */
    /* Staff get the payment dialog: what was paid, collected upward only.
       The admin gets the same dialog as the receipt editor — customer, method,
       comment, round-off and paid — saved through PUT /api/invoices/:id.

       `base` is the lines less returns, before the round-off, so the total
       follows the discount as it is typed. */
    openPayment(inv) {
      // A কিস্তি invoice is paid through its plan, not the memo.
      if (inv?.plan) {
        this.openPlan(inv.plan);
        return;
      }
      const cents = (n) => Math.round(n * 100) / 100;
      const discount = Number(inv.discount || 0);
      this.paymentDraft = {
        id: inv.id,
        edit: this.isAdmin,
        customer_name: inv.customer_name || '',
        customer_contact: inv.customer_contact || '',
        customer_address: inv.customer_address || '',
        comment: inv.comment || '',
        payment_method: inv.payment_method || 'cash',
        base: cents(this.invoiceTotal(inv) - this.invoiceReturned(inv)),
        discount: discount > 0 ? cents(discount) : '',
        refunded: this.invoiceRefunded(inv),
        paid_amount: cents(this.invoicePaid(inv)),
        // Staff: what is handed over now, on top of paidBefore.
        amount: '',
        paidBefore: cents(this.invoicePaid(inv)),
        dueNow: cents(this.invoiceDue(inv)),
      };
      this.paymentError = '';
      this.isPaymentOpen = true;
    },

    closePayment() {
      this.isPaymentOpen = false;
      this.paymentError = '';
    },

    get paymentDiscount() {
      const d = Number(this.paymentDraft.discount);
      return this.paymentDraft.discount === '' || !Number.isFinite(d) || d < 0 ? 0 : d;
    },

    get paymentTotal() {
      return Math.max(0, round2(Number(this.paymentDraft.base || 0) - this.paymentDiscount));
    },

    // The one-click settle: the customer came back and cleared the balance.
    markFullyPaid() {
      if (this.paymentDraft.edit) this.paymentDraft.paid_amount = this.paymentTotal;
      else this.paymentDraft.amount = this.paymentDraft.dueNow;
    },

    /* The customer paid what they paid, and the shop lets the rest go: the
       remaining due becomes round-off, and the receipt reads settled. */
    forgiveRest() {
      const due = this.paymentDue;
      if (due <= PAID_EPSILON) return;
      this.paymentDraft.discount = round2(this.paymentDiscount + due);
    },

    get paymentDue() {
      if (!this.paymentDraft.edit) {
        const amount = Number(this.paymentDraft.amount);
        return Math.max(0, round2(this.paymentDraft.dueNow - (Number.isFinite(amount) && amount > 0 ? amount : 0)));
      }
      const paid = Number(this.paymentDraft.paid_amount);
      if (!Number.isFinite(paid)) return this.paymentTotal;
      return Math.max(0, round2(this.paymentTotal - paid));
    },

    async submitPayment() {
      if (this.savingPayment) return;
      const d = this.paymentDraft;
      // Said here rather than after the trip: staff collect money in, and
      // no more than is owed.
      if (!d.edit) {
        const amount = Number(d.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          this.paymentError = 'এখন কত টাকা নিলেন লিখুন।';
          return;
        }
        if (amount > d.dueNow + PAID_EPSILON) {
          this.paymentError = `নেওয়া টাকা বাকির (${this.fmt(d.dueNow)}) চেয়ে বেশি হতে পারে না।`;
          return;
        }
      }
      this.savingPayment = true;
      this.paymentError = '';
      // paid_amount stores everything handed over, refunds included.
      const paidIn = String(d.paid_amount).trim() === '' ? '' : Number(d.paid_amount) + Number(d.refunded || 0);
      try {
        const res = d.edit
          ? await fetch(`/api/invoices/${d.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              customer_name: d.customer_name,
              customer_contact: d.customer_contact,
              customer_address: d.customer_address,
              comment: d.comment,
              payment_method: d.payment_method,
              discount: this.paymentDiscount,
              paid_amount: paidIn,
            }),
          })
          : await fetch(`/api/invoices/${d.id}/payment`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount: Number(d.amount) }),
          });
        // Left open on failure so the reason is readable where it was typed.
        if (!res.ok) {
          this.paymentError = await this.describeFailure(res, 'পেমেন্ট সেভ করা যায়নি।');
          return;
        }
        const id = this.paymentDraft.id;
        await this.loadData();

        /* The receipt modal may be open behind this dialog, showing the very
           invoice just settled. currentReceipt holds the old object from before
           loadData() replaced the array, so without this the corner label would
           still read DUE until the receipt was closed and reopened. */
        if (Number(this.currentReceipt?.id) === Number(id)) {
          const fresh = this.invoices.find((inv) => Number(inv.id) === Number(id));
          if (fresh) this.currentReceipt = fresh;
        }

        this.closePayment();
        this.notify(d.edit ? 'মেমো আপডেট হয়েছে।' : 'পেমেন্ট আপডেট হয়েছে।');
      } catch (err) {
        this.paymentError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingPayment = false;
      }
    },

    /* -------------------------------------------- return against an invoice

       Goods coming back, full or part. The dialog lists each line with
       something left to return; a line of one unit (every serial line is one)
       is a tick box, any other a quantity. The refund is not typed: it is
       whatever the customer has paid beyond the invoice's new total, worked
       out here to show and again on the server, which is the one that counts. */

    openReturn(inv, { saleId = null } = {}) {
      if (inv?.plan) {
        this.notify('কিস্তির মেমোর পণ্য ফেরত নেওয়া যায় না।', 'error');
        return;
      }
      const rows = (inv?.lines || [])
        .map((line) => ({
          line,
          // Not what is in the shop on an open warranty claim — the server
          // refuses that until the claim is settled.
          left: round2(this.lineWithCustomer(line)),
          // A single piece is a tick box; anything else, meters included, a figure.
          tick: round2(this.lineWithCustomer(line)) === 1 && unitId(line.unit) === 'pcs',
          qty: saleId != null && Number(line.id) === Number(saleId) ? 1 : 0,
          condition: 'good',
        }))
        .filter((r) => r.left > 0);
      if (!rows.length) {
        this.notify('এই মেমোতে ফেরত দেওয়ার মতো আর কিছু নেই — সব ফেরত এসেছে বা ওয়ারেন্টি ক্লেইমে আছে।', 'error');
        return;
      }
      this.returnDraft = { invoice: inv, rows, reason: '', scan: '', error: '', saving: false };
    },

    // The serial list's Return button: the unit's invoice, that line ticked.
    openReturnForSerial(row) {
      const inv = this.invoices.find((i) => Number(i.id) === Number(row.invoice_id));
      if (!inv) {
        this.notify(`মেমো #${bnDigits(row.invoice_id)} লোড হয়নি।`, 'error');
        return;
      }
      this.openReturn(inv, { saleId: row.sale_id });
    },

    closeReturn() {
      this.returnDraft = null;
    },

    // What this row gives back. The last units take whatever of the line's
    // price is left, exactly as recordReturn() does on the server.
    returnRowAmount(row) {
      const qty = Number(row.qty) || 0;
      if (qty <= 0) return 0;
      const price = Number(row.line.total_price || 0);
      const amount = qty >= this.lineLeft(row.line) - 1e-9
        ? price - Number(row.line.returned_amount || 0)
        : (price * qty) / Number(row.line.quantity || 1);
      return Math.round(amount * 100) / 100;
    },

    get returnAmount() {
      return (this.returnDraft?.rows || []).reduce((sum, r) => sum + this.returnRowAmount(r), 0);
    },

    // Clamped like invoiceNet(): with everything back, the round-off is void.
    get returnNewNet() {
      if (!this.returnDraft) return 0;
      const inv = this.returnDraft.invoice;
      return Math.max(0, this.invoiceTotal(inv) - this.invoiceReturned(inv) - Number(inv.discount || 0) - this.returnAmount);
    },

    get returnRefund() {
      if (!this.returnDraft) return 0;
      const over = Math.round((this.invoicePaid(this.returnDraft.invoice) - this.returnNewNet) * 100) / 100;
      return over > PAID_EPSILON ? over : 0;
    },

    get returnNewDue() {
      if (!this.returnDraft) return 0;
      const kept = this.invoicePaid(this.returnDraft.invoice) - this.returnRefund;
      return Math.max(0, this.returnNewNet - kept);
    },

    get returnChosen() {
      return (this.returnDraft?.rows || []).filter((r) => Number(r.qty) > 0);
    },

    // A serial scanned into the dialog ticks its line.
    scanReturnSerial() {
      const dlg = this.returnDraft;
      const code = String(dlg?.scan || '').trim();
      if (!dlg || !code) return;
      dlg.scan = '';
      const row = dlg.rows.find((r) => sameCode(r.line.serial_no, code));
      if (!row) {
        dlg.error = `${code} মেমো #${bnDigits(dlg.invoice.id)}-এ নেই, অথবা আগেই ফেরত এসেছে।`;
        return;
      }
      dlg.error = '';
      row.qty = 1;
    },

    async submitReturn() {
      const dlg = this.returnDraft;
      if (!dlg || dlg.saving) return;
      const chosen = this.returnChosen;
      if (!chosen.length) {
        dlg.error = 'কী ফেরত এসেছে তা বেছে নিন বা লিখুন।';
        return;
      }
      const bad = chosen.find((r) => validQty(r.qty, r.line.unit) === null || Number(r.qty) > r.left + 1e-9);
      if (bad) {
        dlg.error = unitId(bad.line.unit) === 'meter'
          ? `${bad.line.item_name}: সর্বোচ্চ ${bnDigits(bad.left)} মিটার ফেরত, দশমিকের পর দুই ঘর।`
          : `${bad.line.item_name}: পূর্ণ সংখ্যায় সর্বোচ্চ ${bnDigits(bad.left)}টি ফেরত।`;
        return;
      }
      dlg.saving = true;
      dlg.error = '';
      try {
        const res = await fetch(`/api/invoices/${dlg.invoice.id}/returns`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reason: dlg.reason,
            lines: chosen.map((r) => ({ sale_id: r.line.id, quantity: Number(r.qty), condition: r.condition })),
          }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ফেরত সেভ করা যায়নি।'));
        const out = await res.json();
        const id = dlg.invoice.id;
        this.returnDraft = null;
        this.notify(
          Number(out.refund_amount) > 0
            ? `ফেরত সেভ হয়েছে। কাস্টমারকে ${this.fmt(out.refund_amount)} ফেরত দিন।`
            : 'ফেরত সেভ হয়েছে।'
        );
        await this.loadData({ quiet: true });
        // The receipt behind this dialog holds the invoice from before the
        // reload; swap in the fresh one so it shows the return straight away.
        if (Number(this.currentReceipt?.id) === Number(id)) {
          const fresh = this.invoices.find((inv) => Number(inv.id) === Number(id));
          if (fresh) this.currentReceipt = fresh;
        }
      } catch (err) {
        dlg.error = err.message || 'ফেরত সেভ করা যায়নি।';
      } finally {
        dlg.saving = false;
      }
    },

    /* ------------------------------------------------------ warranty claims

       A claim never touches money: the replacement goes out against the
       original sale line, so the invoice, its total and its profit all stay
       as they were. What the customer holds, and when its warranty ends, is
       read from the line and the claims on it. */

    // Units of a line in the shop on claims not yet settled.
    lineOpenClaimQty(l) {
      return (l?.claims || []).filter((c) => c.status === 'open').reduce((sum, c) => sum + Number(c.quantity || 0), 0);
    },

    // Units of a line the customer still holds: not returned, not in on a claim.
    lineWithCustomer(l) {
      return this.lineLeft(l) - this.lineOpenClaimQty(l);
    },

    // The serial the customer holds on this line now: the one sold, or the
    // last replacement given for it.
    lineSerialNow(l) {
      let code = l?.serial_no || '';
      for (const c of l?.claims || []) {
        if (c.status === 'replaced' && c.replacement_serial_no) code = c.replacement_serial_no;
      }
      return code;
    },

    // YYYY-MM-DD the warranty on this line ends, or '' when it has none. A
    // replacement carries the original's — see warranty_claims in server.js.
    lineWarrantyUntil(l) {
      return addMonths(l?.date, l?.warranty_months);
    },

    lineInWarranty(l) {
      const until = this.lineWarrantyUntil(l);
      return Boolean(until) && until >= todayLocal();
    },

    invoiceClaimable(inv) {
      return (inv?.lines || []).some((l) => this.lineWithCustomer(l) > 0);
    },

    claimStatusLabel(c) {
      return { open: 'খোলা', replaced: 'বদলে দেওয়া', repaired: 'মেরামত', rejected: 'ওয়ারেন্টিতে পড়ে না' }[c?.status] || c?.status;
    },

    claimTone(c) {
      return { open: 'is-warning', replaced: 'is-success', repaired: 'is-violet', rejected: 'is-neutral' }[c?.status] || 'is-neutral';
    },

    // One line under the item on the receipt and in the history:
    // "Warranty 26-09-2026: A001 replaced with A002 (no charge)".
    claimText(c) {
      const when = `ওয়ারেন্টি ${this.fmtDateDMY(c.date)}`;
      const what = c.faulty_serial_no || (Number(c.quantity) > 1 ? `${bnDigits(c.quantity)} পিস` : '১ পিস');
      if (c.status === 'replaced') {
        return c.replacement_serial_no
          ? `${when}: ${what} বদলে ${c.replacement_serial_no} দেওয়া হয়েছে (বিনামূল্যে)`
          : `${when}: ${what} বদলে দেওয়া হয়েছে (বিনামূল্যে)`;
      }
      if (c.status === 'repaired') return `${when}: ${what} মেরামত করে ফেরত দেওয়া হয়েছে`;
      if (c.status === 'rejected') return `${when}: ${what} ওয়ারেন্টিতে পড়ে না, ফেরত দেওয়া হয়েছে`;
      return `${when}: ${what} জমা নেওয়া হয়েছে`;
    },

    // For the Warranty section: the claims to list, open ones first.
    get visibleClaims() {
      const list = this.claimFilter === 'open' ? this.claims.filter((c) => c.status === 'open') : this.claims;
      return [...list].sort((a, b) => (b.status === 'open') - (a.status === 'open') || Number(b.id) - Number(a.id));
    },

    get openClaimCount() {
      return this.claims.filter((c) => c.status === 'open').length;
    },

    claimInvoice(c) {
      return this.invoices.find((i) => Number(i.id) === Number(c.invoice_id)) || null;
    },

    openClaim(inv, { saleId = null } = {}) {
      const lines = (inv?.lines || []).filter((l) => this.lineWithCustomer(l) > 0);
      if (!lines.length) {
        this.notify('এই মেমোর কোনো মাল আর কাস্টমারের কাছে নেই।', 'error');
        return;
      }
      const chosen = lines.find((l) => Number(l.id) === Number(saleId)) || lines[0];
      this.claimDraft = {
        kind: 'new', invoice: inv, saleId: chosen.id, qty: 1, problem: '',
        replaceNow: true, code: '', note: '', error: '', saving: false,
      };
    },

    // The serial list's Warranty button: the unit's invoice, its line chosen.
    openClaimForSerial(row) {
      const inv = this.invoices.find((i) => Number(i.id) === Number(row.invoice_id));
      if (!inv) {
        this.notify(`মেমো #${bnDigits(row.invoice_id)} লোড হয়নি।`, 'error');
        return;
      }
      this.openClaim(inv, { saleId: row.sale_id });
    },

    openResolveClaim(claim) {
      this.claimDraft = {
        kind: 'resolve', claim, invoice: this.claimInvoice(claim), action: 'replace',
        code: '', note: '', error: '', saving: false,
      };
    },

    closeClaim() {
      this.claimDraft = null;
    },

    // The lines a new claim can be made on.
    get claimLines() {
      return (this.claimDraft?.invoice?.lines || []).filter((l) => this.lineWithCustomer(l) > 0);
    },

    // The invoice line the dialog is about.
    get claimLine() {
      const d = this.claimDraft;
      if (!d) return null;
      const id = d.kind === 'resolve' ? d.claim.sale_id : d.saleId;
      return (d.invoice?.lines || []).find((l) => Number(l.id) === Number(id)) || null;
    },

    get claimProduct() {
      const name = this.claimLine?.item_name;
      return name ? this.inventory.find((i) => i.item_name === name) || null : null;
    },

    // True when giving a replacement needs a serial scanned.
    get claimNeedsSerial() {
      return this.serialTracked(this.claimProduct);
    },

    // Whether the dialog, as filled in, hands something out from stock.
    get claimGivesReplacement() {
      const d = this.claimDraft;
      return Boolean(d) && (d.kind === 'new' ? d.replaceNow : d.action === 'replace');
    },

    async submitClaim() {
      const d = this.claimDraft;
      if (!d || d.saving) return;
      if (this.claimGivesReplacement && this.claimNeedsSerial && !String(d.code).trim()) {
        d.error = `যে ${this.claimLine?.item_name || 'পিস'} দিচ্ছেন তার সিরিয়াল দিন।`;
        return;
      }
      d.saving = true;
      d.error = '';
      try {
        const res = d.kind === 'new'
          ? await fetch('/api/warranty-claims', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sale_id: d.saleId,
              quantity: Number(d.qty) || 1,
              problem: d.problem,
              replace_now: d.replaceNow,
              replacement_serial_no: d.replaceNow ? String(d.code).trim() : '',
            }),
          })
          : await fetch(`/api/warranty-claims/${d.claim.id}/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: d.action,
              note: d.note,
              replacement_serial_no: d.action === 'replace' ? String(d.code).trim() : '',
            }),
          });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ক্লেইম সেভ করা যায়নি।'));
        const claim = await res.json();
        this.claimDraft = null;
        await this.loadData({ quiet: true });

        // A replacement leaves with the reprinted invoice, which now names it
        // under the original line — that is the customer's warranty slip.
        const fresh = this.invoices.find((inv) => Number(inv.id) === Number(claim.invoice_id));
        if (claim.status === 'replaced' && fresh) {
          this.notify(`ক্লেইম #${bnDigits(claim.id)}: বদলে দেওয়া হয়েছে। কাস্টমারের জন্য মেমো প্রিন্ট করুন।`);
          this.showReceipt(fresh);
        } else {
          this.notify(claim.status === 'open' ? `ক্লেইম #${bnDigits(claim.id)} সেভ হয়েছে — মাল দোকানে আছে।` : `ক্লেইম #${bnDigits(claim.id)} নিষ্পত্তি হয়েছে।`);
          if (fresh && Number(this.currentReceipt?.id) === Number(fresh.id)) this.currentReceipt = fresh;
        }
      } catch (err) {
        d.error = err.message || 'ক্লেইম সেভ করা যায়নি।';
      } finally {
        d.saving = false;
      }
    },

    /* -------------------------------------------------------- faulty stock

       Everything kept aside or away at the supplier, one row per serial and
       one per product-and-state for goods without serials. The moves out of
       it are POST /api/stock-movements; only a write-off costs money. */

    serialStatusLabel(status) {
      return {
        available: 'স্টকে আছে', sold: 'বিক্রি হয়েছে', defective: 'নষ্ট', at_supplier: 'সাপ্লায়ারের কাছে',
        written_off: 'বাতিল', exchanged: 'বদলানো হয়েছে', returned_to_dealer: 'ডিলারকে ফেরত',
      }[status] || status;
    },

    // The badge tone for a serial's status (see .nb-badge in input.css).
    serialBadgeClass(status) {
      return {
        available: 'is-success',
        sold: 'is-neutral',
        defective: 'is-danger',
        at_supplier: 'is-violet',
      }[status] || 'is-neutral';
    },

    // Units at the supplier: serials plus the count of goods without them.
    supplierCount(item) {
      return Number(item?.supplier_serials || 0) + Number(item?.supplier_quantity || 0);
    },

    get faultyQueue() {
      const state = { defective: 'defective', at_supplier: 'supplier' };
      const rows = this.faultyUnits.map((u) => ({
        key: `s${u.id}`, serialId: u.id, serial_no: u.serial_no, item_name: u.item_name || '(মুছে ফেলা পণ্য)',
        productId: u.product_id, state: state[u.status], qty: 1, since: u.since,
      }));
      for (const item of this.inventory) {
        if (Number(item.defective_quantity) > 0) {
          rows.push({ key: `d${item.id}`, productId: item.id, item_name: item.item_name, state: 'defective', qty: Number(item.defective_quantity) });
        }
        if (Number(item.supplier_quantity) > 0) {
          rows.push({ key: `p${item.id}`, productId: item.id, item_name: item.item_name, state: 'supplier', qty: Number(item.supplier_quantity) });
        }
      }
      // Faulty in the shop first — that is where a decision is waiting.
      return rows.sort((a, b) => (a.state === 'supplier') - (b.state === 'supplier') || a.item_name.localeCompare(b.item_name));
    },

    get faultyInShop() {
      return this.faultyQueue.filter((r) => r.state === 'defective');
    },

    get faultyAtSupplier() {
      return this.faultyQueue.filter((r) => r.state === 'supplier');
    },

    /* What is waiting on the shop, for the dashboard and the bell: each a
       real count from loaded data, and each a way to the page that deals
       with it. Nothing is listed when nothing is waiting. */
    get alerts() {
      const out = [];
      const low = this.lowStockItems.length;
      if (low) {
        out.push({ key: 'low', tone: 'bg-[#fee2e2]', emoji: '⚠️',
          label: `${bnDigits(low)}টি পণ্যের স্টক কম`, sub: `${bnDigits(LOW_STOCK_THRESHOLD)}টির কম আছে`,
          run: () => this.go('lowstock') });
      }
      const due = this.invoices.filter((inv) => this.isInvoiceDue(inv));
      if (due.length) {
        const amount = due.reduce((sum, inv) => sum + this.invoiceDue(inv), 0);
        out.push({ key: 'due', tone: 'bg-[#fef3c7]', emoji: '💵',
          label: `${this.fmt(amount)} এখনো বাকি`, sub: `${bnDigits(due.length)}টি মেমোতে`,
          run: () => { this.saleSearch = ''; this.saleStatus = 'due'; this.setDateRange('all'); this.go('sales'); } });
      }
      if (this.overduePlans.length) {
        out.push({ key: 'installments', tone: 'bg-[#fee2e2]', emoji: '📅',
          label: `${this.fmt(this.instOverdueTotal)} কিস্তি বকেয়া`, sub: `${bnDigits(this.overduePlans.length)} জনের কিস্তির তারিখ পেরিয়ে গেছে`,
          run: () => { this.instFilter = 'overdue'; this.go('installments'); } });
      }
      if (this.openClaimCount) {
        out.push({ key: 'claims', tone: 'bg-[#dbeafe]', emoji: '🛡️',
          label: `${bnDigits(this.openClaimCount)}টি খোলা ওয়ারেন্টি ক্লেইম`, sub: 'জমা নেওয়া, নিষ্পত্তির অপেক্ষায়',
          run: () => { this.claimFilter = 'open'; this.go('warranty'); } });
      }
      if (this.faultyQueue.length) {
        out.push({ key: 'faulty', tone: 'bg-[#ede9fe]', emoji: '🛠️',
          label: `${bnDigits(this.faultyQueue.length)}টি নষ্ট মাল অপেক্ষায়`,
          sub: `দোকানে ${bnDigits(this.faultyInShop.length)} · সাপ্লায়ারের কাছে ${bnDigits(this.faultyAtSupplier.length)}`,
          run: () => this.go('faulty') });
      }
      return out;
    },

    // The queue row's buying price, for the write-off confirmation.
    queueCost(row) {
      return Number(this.inventory.find((i) => Number(i.id) === Number(row?.productId))?.cost_price || 0);
    },

    // Newest first, for the list of moves.
    get recentMoves() {
      return [...this.movements].reverse();
    },

    moveStateLabel(state) {
      return {
        stock: 'স্টক', defective: 'নষ্ট', supplier: 'সাপ্লায়ারের কাছে', written_off: 'বাতিল', dealer_return: 'ডিলারকে ফেরত',
      }[state] || state;
    },

    // What a move is called on its button and in the dialog title.
    moveActionLabel(from, to) {
      return {
        'stock>defective': 'নষ্ট চিহ্নিত',
        'defective>supplier': 'সাপ্লায়ারকে পাঠান',
        'defective>stock': 'ঠিক হয়েছে — স্টকে ফেরত',
        'supplier>stock': 'সাপ্লায়ার থেকে ফেরত',
        'supplier>defective': 'ফেরত এসেছে, এখনো নষ্ট',
        'defective>written_off': 'বাতিল করুন',
        'supplier>written_off': 'বাতিল করুন',
        'stock>dealer_return': 'ডিলারকে ফেরত',
      }[`${from}>${to}`] || 'সরান';
    },

    // Suppliers the shop has bought from, for the Send to supplier box.
    get supplierNames() {
      return [...new Set(this.purchases.map((p) => String(p.dealer_name || '').trim()).filter(Boolean))].sort();
    },

    openMove(row, to) {
      this.moveDraft = {
        row, to, qty: row ? row.qty : 1, party: '', note: '', newSerial: '', exchange: false,
        productId: '', date: todayLocal(), error: '', saving: false,
      };
    },

    // Marking shelf stock faulty: a serial from the serial list, or a count of
    // goods without serials picked in the dialog.
    openMarkFaulty(serialRow = null) {
      const row = serialRow
        ? { key: `s${serialRow.id}`, serialId: serialRow.id, serial_no: serialRow.serial_no, item_name: serialRow.item_name,
          productId: serialRow.product_id, state: 'stock', qty: 1 }
        : null;
      this.openMove(row, 'defective');
      if (!row) this.moveDraft.qty = 1;
    },

    // Unwanted shelf stock going back to the dealer for a refund or credit:
    // a serial from the serial list, or a count picked in the dialog.
    openReturnToDealer(serialRow = null) {
      this.openMarkFaulty(serialRow);
      this.moveDraft.to = 'dealer_return';
    },

    // The product the dialog acts on, for its unit and buying price.
    get moveProduct() {
      const d = this.moveDraft;
      if (!d) return null;
      const id = d.row ? d.row.productId : d.productId;
      return this.inventory.find((i) => String(i.id) === String(id)) || null;
    },

    // Cable is returned by the meter, to the centimetre.
    get moveIsMeter() {
      return unitId(this.moveProduct?.unit) === 'meter';
    },

    // What a return to the dealer takes off the purchase total.
    get moveRefund() {
      const d = this.moveDraft;
      if (!d || d.to !== 'dealer_return') return 0;
      return Number(this.moveProduct?.cost_price || 0) * (Number(d.qty) || 0);
    },

    closeMove() {
      this.moveDraft = null;
    },

    // Products that can have shelf stock marked faulty by count.
    get markableProducts() {
      return this.inventory.filter((i) => !this.serialTracked(i) && Number(i.quantity) > 0);
    },

    // The state the dialog moves from.
    get moveFrom() {
      return this.moveDraft?.row ? this.moveDraft.row.state : 'stock';
    },

    // Most units this move can take: the row's count, or the product's stock.
    get moveMax() {
      const d = this.moveDraft;
      if (!d) return 0;
      if (d.row) return d.row.qty;
      return Number(this.inventory.find((i) => String(i.id) === String(d.productId))?.quantity || 0);
    },

    get moveLoss() {
      const d = this.moveDraft;
      if (!d || d.to !== 'written_off') return 0;
      return this.queueCost(d.row) * (Number(d.qty) || 0);
    },

    async submitMove() {
      const d = this.moveDraft;
      if (!d || d.saving) return;
      const serialId = d.row?.serialId;
      const productId = d.row ? d.row.productId : d.productId;
      const qty = Number(d.qty);
      if (!serialId) {
        if (!productId) {
          d.error = 'পণ্য বেছে নিন।';
          return;
        }
        if (validQty(qty, this.moveProduct?.unit) === null || qty > this.moveMax) {
          d.error = this.moveIsMeter
            ? `০-এর বেশি এবং সর্বোচ্চ ${bnDigits(this.moveMax)} মিটার দিন, দশমিকের পর দুই ঘর।`
            : `১ থেকে ${bnDigits(this.moveMax)} পর্যন্ত পূর্ণ সংখ্যা দিন।`;
          return;
        }
      }
      if (d.to === 'dealer_return') {
        if (!String(d.party).trim()) {
          d.error = 'কোন ডিলারকে ফেরত যাচ্ছে লিখুন।';
          return;
        }
        if (!d.date || d.date > todayLocal()) {
          d.error = 'কোন দিন ফেরত গেছে বেছে নিন — ভবিষ্যতের তারিখ নয়।';
          return;
        }
      }
      if (d.exchange && !String(d.newSerial).trim()) {
        d.error = 'সাপ্লায়ার যে পিস দিয়েছে তার সিরিয়াল দিন।';
        return;
      }
      d.saving = true;
      d.error = '';
      try {
        const res = await fetch('/api/stock-movements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(serialId
            ? { serial_id: serialId, to_state: d.to, party: d.party, note: d.note, date: d.date, new_serial_no: d.exchange ? String(d.newSerial).trim() : '' }
            : { product_id: productId, from_state: this.moveFrom, to_state: d.to, quantity: qty, party: d.party, note: d.note, date: d.date }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সেভ করা যায়নি।'));
        const label = this.moveActionLabel(this.moveFrom, d.to);
        this.moveDraft = null;
        this.notify(`${label}: সম্পন্ন।`);
        await this.loadData({ quiet: true });
      } catch (err) {
        d.error = err.message || 'সেভ করা যায়নি।';
      } finally {
        d.saving = false;
      }
    },

    /* ------------------------------------------------------- product manager */

    openAddProduct(prefill = {}) {
      this.product = { ...blankProduct(), ...prefill };
      this.productMode = 'add';
      this.productError = '';
      this.confirmDelete = false;
      this.isProductOpen = true;
      this.productSerials = [];
      this.productSerialCode = '';
    },

    // Stock on this form is the serial count: an existing tracked product, or
    // a new one with serials scanned in before it is added.
    get productSerialMode() {
      return this.serialTracked(this.product) || (this.productMode === 'add' && this.productSerials.length > 0);
    },

    // Spread, never the live row: binding x-model straight to an inventory
    // object would edit the table behind the modal as you type, and leave the
    // changes there even if you cancel.
    openEditProduct(item) {
      this.product = { ...blankProduct(), ...item, category_id: item.category_id ? String(item.category_id) : '' };
      this.productMode = 'edit';
      this.productError = '';
      this.confirmDelete = false;
      this.isProductOpen = true;
      this.productSerials = [];
      this.productSerialCode = '';
      this.loadProductSerials();
    },

    /* ----------------------------------------- product screen: serials in stock

       How stock the shop already had becomes serial-tracked: open the product,
       scan every unit on the shelf. Each scan is saved at once, with no dealer
       purchase — these units were bought long ago. From the first scan on, the
       product's stock is the number of serials scanned here. */

    async loadProductSerials() {
      const id = this.product.id;
      if (!id) return;
      this.productSerialsLoading = true;
      try {
        const res = await fetch(`/api/serials?product_id=${id}&status=available&limit=1000`);
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল লোড করা যায়নি।'));
        const data = await res.json();
        // The modal may have moved on to another product while this loaded.
        if (this.product.id === id) this.productSerials = data.rows || [];
      } catch (err) {
        this.productError = err.message || 'সিরিয়াল লোড করা যায়নি।';
      } finally {
        this.productSerialsLoading = false;
      }
    },

    scanProductSerial() {
      const code = String(this.productSerialCode || '').trim();
      this.productSerialCode = '';
      if (!code) return;
      if (this.repeatScan('product-serial', code)) return;
      if (this.findByBarcode(code)) {
        this.scanFailed(`${code} পণ্যের বারকোড, সিরিয়াল নম্বর নয়।`);
        return;
      }
      if (this.productSerials.some((u) => sameCode(u.serial_no, code))) {
        this.scanFailed(`${code} এই পণ্যে আগেই দেওয়া হয়েছে।`);
        return;
      }
      if (sameCode(code, this.product.barcode)) {
        this.scanFailed(`${code} এই পণ্যের বারকোড, সিরিয়াল নম্বর নয়।`);
        return;
      }
      if (this.productMode === 'add') {
        queueScan(() => this.holdNewProductSerial(code));
        return;
      }
      const id = this.product.id;
      queueScan(async () => {
        try {
          const res = await fetch('/api/serials/receive', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ product_id: id, serial_no: code }),
          });
          if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল সেভ করা যায়নি।'));
          const out = await res.json();
          this.putProduct(out.product);
          if (this.product.id === id) {
            this.productSerials.unshift(out.serial);
            this.product.quantity = out.product.quantity;
            this.product.track_serial = out.product.track_serial;
          }
          this.scanOk(`${out.product.item_name} | Stock: ${out.product.quantity} | ${out.serial.serial_no}`);
        } catch (err) {
          this.scanFailed(err.message || 'সিরিয়াল সেভ করা যায়নি।');
        }
      });
    },

    /* Add Product: the product does not exist yet, so a scanned serial is held
       here and sent with it — POST /api/inventory registers them together.
       Asked of the server now all the same, so a serial already taken is
       refused on the scan rather than when Add Product is pressed. */
    async holdNewProductSerial(code) {
      try {
        const res = await fetch(`/api/serials/lookup?code=${encodeURIComponent(code)}`);
        if (res.ok) {
          const found = await res.json();
          this.scanFailed(
            found.status === 'sold'
              ? `${found.serial_no} আগেই বিক্রি হয়েছে — মেমো #${bnDigits(found.invoice_id)}।`
              : found.status === 'available'
                ? `${found.serial_no} আগেই ${found.item_name || 'অন্য পণ্যের'} স্টকে আছে।`
                : `${found.serial_no} আগেই ${found.item_name || 'অন্য পণ্যের'} নামে আছে।`
          );
          return;
        }
        if (res.status !== 404) throw new Error(await this.describeFailure(res, 'সিরিয়াল যাচাই করা যায়নি।'));
      } catch (err) {
        this.scanFailed(`${err.message || 'সিরিয়াল যাচাই করা যায়নি।'} আবার দিন।`);
        return;
      }
      if (this.productMode !== 'add' || this.productSerials.some((u) => sameCode(u.serial_no, code))) return;
      this.productSerials.unshift({ id: `new-${Date.now()}-${code}`, serial_no: code, received_date: todayLocal(), pending: true });
      this.product.quantity = this.productSerials.length;
      this.scanOk(`${this.product.item_name || 'নতুন পণ্য'} | পরিমাণ: ${this.productSerials.length} | ${code}`);
    },

    async removeProductSerial(unit) {
      if (unit.pending) {
        this.productSerials = this.productSerials.filter((u) => u.id !== unit.id);
        this.product.quantity = this.productSerials.length;
        return;
      }
      const out = await this.deleteSerial(unit.id);
      if (!out) return;
      this.productSerials = this.productSerials.filter((u) => u.id !== unit.id);
      if (out.product && this.product.id === out.product.id) {
        this.product.quantity = out.product.quantity;
        this.product.track_serial = out.product.track_serial;
      }
      this.notify(`${unit.serial_no} স্টক থেকে সরানো হয়েছে।`);
    },

    closeProduct() {
      this.isProductOpen = false;
      this.confirmDelete = false;
    },

    // How many records would be left referring to this product by name.
    // Counted locally from data already loaded — no endpoint needed.
    productUsage(name) {
      const n = String(name || '');
      return {
        sales: this.sales.filter((s) => s.item_name === n).length,
        purchases: this.purchases.filter((p) => p.item_name === n).length,
      };
    },

    /* The prices on this form are per piece; these three show what that comes
       to across the quantity entered, so "300" can never be mistaken for the
       total paid for the whole batch. */
    get productMargin() {
      const cost = Number(this.product.cost_price);
      const sell = Number(this.product.selling_price);
      if (!Number.isFinite(cost) || !Number.isFinite(sell)) return 0;
      return sell - cost;
    },

    get productQty() {
      const q = Number(this.product.quantity);
      return Number.isFinite(q) ? q : 0;
    },

    get productTotalCost() {
      const cost = Number(this.product.cost_price);
      return Number.isFinite(cost) ? cost * this.productQty : 0;
    },

    get productTotalSale() {
      const sell = Number(this.product.selling_price);
      return Number.isFinite(sell) ? sell * this.productQty : 0;
    },

    get productTotalProfit() {
      return this.productMargin * this.productQty;
    },

    async submitProduct() {
      if (this.savingProduct) return;
      this.savingProduct = true;
      this.productError = '';
      try {
        const editing = this.productMode === 'edit';
        const res = await fetch(
          editing ? `/api/inventory/${this.product.id}` : '/api/inventory',
          {
            method: editing ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              item_name: this.product.item_name,
              barcode: this.product.barcode,
              quantity: this.product.quantity,
              cost_price: this.product.cost_price,
              selling_price: this.product.selling_price,
              warranty_months: this.product.warranty_months,
              unit: unitId(this.product.unit),
              category_id: this.product.category_id || null,
              // Serials scanned before the product existed, registered with it.
              ...(editing ? {} : { serials: this.productSerials.map((u) => u.serial_no) }),
            }),
          }
        );
        // Left open on failure on purpose: a duplicate barcode has to be
        // readable and fixable where it was typed.
        if (!res.ok) {
          this.productError = await this.describeFailure(res, 'পণ্য সেভ করা যায়নি।');
          return;
        }
        const data = await res.json().catch(() => ({}));

        await this.loadData();
        this.closeProduct();
        this.notify(
          data.renamed
            ? `পণ্য আপডেট হয়েছে — আগের ${bnDigits(data.renamed)}টি রেকর্ডেও নাম বদলেছে।`
            : editing
              ? 'পণ্য আপডেট হয়েছে।'
              : 'পণ্য যোগ হয়েছে।'
        );
      } catch (err) {
        this.productError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingProduct = false;
      }
    },

    async deleteProduct() {
      if (this.savingProduct) return;
      this.savingProduct = true;
      try {
        const res = await fetch(`/api/inventory/${this.product.id}`, { method: 'DELETE' });
        if (!res.ok) {
          this.productError = await this.describeFailure(res, 'পণ্য মোছা যায়নি।');
          return;
        }
        await this.loadData();
        this.closeProduct();
        this.notify('পণ্য মুছে ফেলা হয়েছে। আগের বিক্রি আর মেমো আগের মতোই আছে।');
      } catch (err) {
        this.productError = 'সংযোগে সমস্যা। আবার চেষ্টা করুন।';
      } finally {
        this.savingProduct = false;
      }
    },

    /* ------------------------------------------------- Serial / IMEI section */

    async loadSerials(more = false) {
      this.serialLoading = true;
      try {
        const params = new URLSearchParams({ limit: '50', offset: String(more ? this.serialRows.length : 0) });
        if (this.serialQuery.trim()) params.set('q', this.serialQuery.trim());
        if (this.serialStatus !== 'all') params.set('status', this.serialStatus);
        if (this.serialProductId) params.set('product_id', this.serialProductId);
        const res = await fetch(`/api/serials?${params}`);
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল লোড করা যায়নি।'));
        const data = await res.json();
        this.serialRows = more ? [...this.serialRows, ...(data.rows || [])] : data.rows || [];
        this.serialTotal = data.total || 0;
        this.serialLoaded = true;
      } catch (err) {
        this.notify(err.message || 'সিরিয়াল লোড করা যায়নি।', 'error');
      } finally {
        this.serialLoading = false;
      }
    },

    // "Serials" on a product row: this section, filtered to that product.
    openSerialsFor(item) {
      this.serialProductId = String(item.id);
      this.serialQuery = '';
      this.serialStatus = 'all';
      // Stale, so arriving on the page fetches the filtered list.
      this.serialLoaded = false;
      this.go('serials');
    },

    // The invoice a sold serial went out on, opened as its receipt.
    openSerialInvoice(row) {
      const inv = this.invoices.find((i) => Number(i.id) === Number(row.invoice_id));
      if (inv) this.showReceipt(inv);
      else this.notify(`মেমো #${bnDigits(row.invoice_id)} লোড হয়নি।`, 'error');
    },

    async openSerialHistory(row) {
      this.serialDialog = { mode: 'history', row, events: [], note: '', error: '', saving: false, loading: true };
      try {
        const res = await fetch(`/api/serials/${row.id}/history`);
        if (!res.ok) throw new Error(await this.describeFailure(res, 'ইতিহাস লোড করা যায়নি।'));
        const data = await res.json();
        if (this.serialDialog?.row === row) this.serialDialog.events = data.events || [];
      } catch (err) {
        if (this.serialDialog) this.serialDialog.error = err.message || 'ইতিহাস লোড করা যায়নি।';
      } finally {
        if (this.serialDialog) this.serialDialog.loading = false;
      }
    },

    openSerialAction(row, mode) {
      this.serialDialog = { mode, row, events: [], note: '', error: '', saving: false, loading: false };
    },

    closeSerialDialog() {
      this.serialDialog = null;
    },

    serialEventText(e) {
      if (e.event === 'received') {
        return e.dealer_name ? `${e.dealer_name}-এর কাছ থেকে এসেছে` : e.note || 'স্টকে যোগ হয়েছে';
      }
      if (e.event === 'sold') return `বিক্রি — মেমো #${bnDigits(e.invoice_id)}${e.customer_name ? `, ${e.customer_name}` : ''}`;
      if (e.event === 'returned') {
        return `ফেরত এসেছে মেমো #${bnDigits(e.invoice_id)}${e.customer_name ? `, ${e.customer_name}` : ''}${e.note ? ` — ${e.note}` : ''}`;
      }
      const who = `মেমো #${bnDigits(e.invoice_id)}${e.customer_name ? `, ${e.customer_name}` : ''}`;
      const note = e.note ? ` — ${e.note}` : '';
      if (e.event === 'claimed') return `${who}-এর কাছ থেকে ওয়ারেন্টিতে জমা${note}`;
      if (e.event === 'replacement_out') return `${who}-কে ওয়ারেন্টিতে বদলে দেওয়া হয়েছে (বিনামূল্যে)${note}`;
      if (e.event === 'repaired') return `মেরামত করে ${who}-কে ফেরত দেওয়া হয়েছে${note}`;
      if (e.event === 'claim_rejected') return `ওয়ারেন্টিতে পড়ে না, ${who}-কে ফেরত দেওয়া হয়েছে${note}`;
      const plain = {
        marked_faulty: 'দোকানে নষ্ট চিহ্নিত',
        sent_to_supplier: 'সাপ্লায়ারকে পাঠানো হয়েছে',
        fixed_in_shop: 'দোকানে ঠিক করা হয়েছে — স্টকে ফেরত',
        back_from_supplier: 'সাপ্লায়ার থেকে ফেরত — স্টকে',
        back_from_supplier_faulty: 'সাপ্লায়ার থেকে ফেরত, এখনো নষ্ট',
        written_off: 'বাতিল',
        exchanged: 'সাপ্লায়ার বদলে দিয়েছে',
        returned_to_dealer: 'ডিলারকে ফেরত দেওয়া হয়েছে',
      }[e.event];
      if (plain) return plain + note;
      return e.event;
    },

    // Remove: a mis-scan taken out. (Return has its own dialog — openReturn().)
    async confirmSerialAction() {
      const dlg = this.serialDialog;
      if (!dlg || dlg.saving) return;
      dlg.saving = true;
      dlg.error = '';
      try {
        const res = await fetch(`/api/serials/${dlg.row.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সিরিয়াল সরানো যায়নি।'));
        this.notify(`${dlg.row.serial_no} স্টক থেকে সরানো হয়েছে।`);
        this.serialDialog = null;
        await this.loadData({ quiet: true });
      } catch (err) {
        dlg.error = err.message || 'কিছু একটা সমস্যা হয়েছে।';
      } finally {
        dlg.saving = false;
      }
    },

    /* ================================================================ কিস্তি

       Nothing about the schedule is stored: each instalment's date comes from
       the plan (installmentDate), and the money paid so far covers the
       instalments in order. So a part payment leaves one instalment partly
       paid, and an early payment simply covers the next ones. */

    planPayments(p) {
      const id = Number(p?.id);
      return this.installmentPayments.filter((x) => Number(x.plan_id) === id);
    },

    planPaid(p) {
      return round2(this.planPayments(p).reduce((sum, x) => sum + Number(x.amount), 0));
    },

    // Down payment and instalments together.
    planReceived(p) {
      return round2(Number(p?.down_payment || 0) + this.planPaid(p));
    },

    planBalance(p) {
      return Math.max(0, round2(Number(p?.total_price || 0) - this.planReceived(p)));
    },

    planRest(p) {
      return round2(Number(p.total_price) - Number(p.down_payment));
    },

    /* Every instalment: { n, date, amount, paid, left, state }, where state is
       'paid', 'partial', 'overdue' (its date has passed and something is
       left) or 'upcoming'. */
    planSchedule(p) {
      if (!p) return [];
      const months = Number(p.months);
      const monthly = Number(p.monthly_amount);
      const rest = this.planRest(p);
      const today = todayLocal();
      let pool = this.planPaid(p);
      const rows = [];
      for (let n = 1; n <= months; n += 1) {
        const amount = n < months ? monthly : round2(rest - monthly * (months - 1));
        const paid = Math.min(amount, Math.max(0, round2(pool)));
        pool = round2(pool - paid);
        const left = round2(amount - paid);
        const date = installmentDate(p.start_date, n, p.due_day);
        const state = left <= PAID_EPSILON ? 'paid' : date < today ? 'overdue' : paid > PAID_EPSILON ? 'partial' : 'upcoming';
        rows.push({ n, date, amount, paid, left, state });
      }
      return rows;
    },

    // What should have been paid by today and was not.
    planOverdue(p) {
      if (!p || p.status === 'closed') return 0;
      return round2(this.planSchedule(p).filter((r) => r.state === 'overdue').reduce((sum, r) => sum + r.left, 0));
    },

    planOverdueCount(p) {
      if (!p || p.status === 'closed') return 0;
      return this.planSchedule(p).filter((r) => r.state === 'overdue').length;
    },

    // The first instalment not yet fully paid, or null once it is all paid.
    planNext(p) {
      return this.planSchedule(p).find((r) => r.left > PAID_EPSILON) || null;
    },

    planEndDate(p) {
      return p ? installmentDate(p.start_date, Number(p.months), p.due_day) : '';
    },

    // Something still to pay in the current month, or earlier.
    planDueThisMonth(p) {
      if (!p || p.status === 'closed') return false;
      const month = thisMonth();
      return this.planSchedule(p).some((r) => r.left > PAID_EPSILON && r.date.slice(0, 7) <= month);
    },

    planStateLabel(state) {
      return { paid: 'পরিশোধ', partial: 'আংশিক', overdue: 'বকেয়া', upcoming: 'আসছে' }[state] || state;
    },

    planStateTone(state) {
      return { paid: 'is-success', partial: 'is-warning', overdue: 'is-danger', upcoming: 'is-neutral' }[state] || '';
    },

    get runningPlans() {
      return this.installmentPlans.filter((p) => p.status !== 'closed');
    },

    get overduePlans() {
      return this.runningPlans.filter((p) => this.planOverdue(p) > PAID_EPSILON);
    },

    get plansDueThisMonth() {
      return this.runningPlans.filter((p) => this.planDueThisMonth(p));
    },

    get filteredPlans() {
      const q = this.instSearch.trim().toLowerCase().replace(/^#/, '');
      const list = {
        running: this.runningPlans,
        month: this.plansDueThisMonth,
        overdue: this.overduePlans,
        closed: this.installmentPlans.filter((p) => p.status === 'closed'),
      }[this.instFilter] || this.installmentPlans;
      const rows = list.filter((p) => {
        if (!q) return true;
        return [p.customer_name, p.customer_contact, p.guarantor_name, String(p.invoice_id)]
          .some((v) => String(v || '').toLowerCase().includes(q));
      });
      // The most urgent first: the earliest unpaid instalment.
      if (this.instFilter === 'closed' || this.instFilter === 'all') return rows;
      return [...rows].sort((a, b) => (this.planNext(a)?.date || '9').localeCompare(this.planNext(b)?.date || '9'));
    },

    get instOutstanding() {
      return round2(this.runningPlans.reduce((sum, p) => sum + this.planBalance(p), 0));
    },

    get instOverdueTotal() {
      return round2(this.overduePlans.reduce((sum, p) => sum + this.planOverdue(p), 0));
    },

    get instCollectedThisMonth() {
      const month = thisMonth();
      return round2(this.installmentPayments.filter((x) => String(x.date).startsWith(month)).reduce((sum, x) => sum + Number(x.amount), 0));
    },

    get installmentCollectedToday() {
      const today = todayLocal();
      return round2(this.installmentPayments.filter((x) => x.date === today).reduce((sum, x) => sum + Number(x.amount), 0));
    },

    planById(id) {
      return this.installmentPlans.find((p) => Number(p.id) === Number(id)) || null;
    },

    get planOpen() {
      return this.planDialog ? this.planById(this.planDialog.id) : null;
    },

    openPlan(p) {
      this.isReceiptOpen = false;
      this.planDialog = {
        id: p.id, amount: '', note: '', error: '', saving: false,
        edit: false, guarantor_name: p.guarantor_name || '', guarantor_contact: p.guarantor_contact || '',
        customer_address: p.customer_address || '', due_day: p.due_day,
      };
    },

    openPlanByInvoice(invoiceId) {
      const p = this.installmentPlans.find((x) => Number(x.invoice_id) === Number(invoiceId));
      if (p) this.openPlan(p);
    },

    closePlan() {
      this.planDialog = null;
    },

    // The amount box's shortcuts: the next instalment, or everything left.
    fillPlanAmount(kind) {
      const p = this.planOpen;
      if (!p || !this.planDialog) return;
      this.planDialog.amount = kind === 'all' ? this.planBalance(p) : this.planNext(p)?.left || '';
    },

    async submitPlanPayment() {
      const d = this.planDialog;
      const p = this.planOpen;
      if (!d || !p || d.saving) return;
      const amount = Number(asciiDigits(d.amount));
      if (!(amount > 0)) {
        d.error = 'টাকার অঙ্ক দিন।';
        return;
      }
      if (amount > this.planBalance(p) + PAID_EPSILON) {
        d.error = `বাকি ${this.fmt(this.planBalance(p))}, এর বেশি নেওয়া যাবে না।`;
        return;
      }
      d.saving = true;
      d.error = '';
      try {
        const res = await fetch(`/api/installments/${p.id}/payments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount, note: d.note }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'কিস্তি আদায় সেভ করা যায়নি।'));
        const out = await res.json();
        await this.loadData({ quiet: true });
        d.amount = '';
        d.note = '';
        this.notify(out.status === 'closed' ? 'কিস্তি আদায় হয়েছে — পুরো শোধ, কিস্তি বন্ধ।' : 'কিস্তি আদায় হয়েছে।');
        const pay = this.installmentPayments.find((x) => Number(x.id) === Number(out.id));
        if (pay) this.printInstallmentReceipt(this.planById(p.id), pay);
      } catch (err) {
        d.error = err.message;
      } finally {
        d.saving = false;
      }
    },

    async deleteInstallmentPayment(x) {
      if (!window.confirm(`${this.fmt(x.amount)} আদায়টি (${this.fmtDate(x.date)}) মুছবেন?`)) return;
      const res = await fetch(`/api/installment-payments/${x.id}`, { method: 'DELETE' });
      if (!res.ok) {
        this.notify(await this.describeFailure(res, 'মোছা যায়নি।'), 'error');
        return;
      }
      this.notify('আদায়টি মুছে ফেলা হয়েছে।');
      await this.loadData({ quiet: true });
    },

    async savePlanDetails() {
      const d = this.planDialog;
      if (!d) return;
      d.saving = true;
      d.error = '';
      try {
        const res = await fetch(`/api/installments/${d.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guarantor_name: d.guarantor_name, guarantor_contact: d.guarantor_contact,
            customer_address: d.customer_address, due_day: Number(asciiDigits(d.due_day)),
          }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সেভ করা যায়নি।'));
        await this.loadData({ quiet: true });
        d.edit = false;
        this.notify('কিস্তির তথ্য সেভ হয়েছে।');
      } catch (err) {
        d.error = err.message;
      } finally {
        d.saving = false;
      }
    },

    /* --------------------------------------------- the day's collections

       What came into the till over the date range, by where it came from:
       money taken at the sale itself (down payments included), dues collected
       later, and কিস্তি collected — less refunds handed back. সমিতির চাঁদা is
       capital, not takings, and is left out on purpose. */

    // Money handed over at the sale: what is on the receipt now, less what
    // was added or taken off it later through due_payments.
    cashAtSale(inv) {
      const later = this.duePayments.filter((x) => Number(x.invoice_id) === Number(inv.id)).reduce((sum, x) => sum + Number(x.amount), 0);
      return round2(this.invoicePaidIn(inv) - later);
    },

    get rangeSaleCash() {
      return round2(this.invoices.filter((inv) => this.inDateRange(inv)).reduce((sum, inv) => sum + this.cashAtSale(inv), 0));
    },

    get rangeDueCollected() {
      return round2(this.duePayments.filter((x) => this.inDateRange(x)).reduce((sum, x) => sum + Number(x.amount), 0));
    },

    get rangeInstallmentPayments() {
      const q = this.collectionSearch.trim().toLowerCase().replace(/^#/, '');
      return this.installmentPayments
        .filter((x) => this.inDateRange(x))
        .map((x) => ({ ...x, plan: this.planById(x.plan_id) }))
        .filter((x) => !q || [x.plan?.customer_name, x.plan?.customer_contact, String(x.plan?.invoice_id), x.collected_by]
          .some((v) => String(v || '').toLowerCase().includes(q)))
        .reverse();
    },

    get rangeInstCollected() {
      return round2(this.installmentPayments.filter((x) => this.inDateRange(x)).reduce((sum, x) => sum + Number(x.amount), 0));
    },

    get rangeCashRefunds() {
      return round2(this.returns.filter((r) => this.inDateRange(r)).reduce((sum, r) => sum + Number(r.refund_amount || 0), 0));
    },

    get rangeCashTotal() {
      return round2(this.rangeSaleCash + this.rangeDueCollected + this.rangeInstCollected - this.rangeCashRefunds);
    },

    /* ================================================================ সমিতি

       Capital = deposits + adjustments − withdrawals. চাঁদা owed runs from
       the month a member joined to this month (or the month they left), less
       deposits and adjustments — the same rule as the server's. */

    monthLabel(month) {
      if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return month || '—';
      return `${BN_MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${bnDigits(month.slice(0, 4))}`;
    },

    memberById(id) {
      return this.members.find((m) => Number(m.id) === Number(id)) || null;
    },

    memberTxOf(m) {
      const id = Number(m?.id);
      return this.memberTx.filter((t) => Number(t.member_id) === id);
    },

    memberSum(m, type) {
      return round2(this.memberTxOf(m).filter((t) => t.type === type).reduce((sum, t) => sum + Number(t.amount), 0));
    },

    memberBalance(m) {
      return round2(this.memberSum(m, 'deposit') + this.memberSum(m, 'adjustment') - this.memberSum(m, 'withdrawal'));
    },

    // The last month a member owes চাঁদা for: this month, or the month they left.
    memberLastMonth(m) {
      const now = thisMonth();
      const left = m?.left_date ? String(m.left_date).slice(0, 7) : '';
      return left && left < now ? left : now;
    },

    memberExpected(m) {
      const months = monthsBetween(String(m.join_date).slice(0, 7), this.memberLastMonth(m)).length;
      return round2(months * Number(m.monthly_amount));
    },

    memberDue(m) {
      return Math.max(0, round2(this.memberExpected(m) - this.memberSum(m, 'deposit') - this.memberSum(m, 'adjustment')));
    },

    /* How much of each month is paid, from joining onward: চাঁদা tagged with
       that month, then any adjustments (an opening balance, say) filling the
       oldest months still short. So the months shown unpaid always add up to
       memberDue(). Months paid ahead keep their tagged amount. */
    memberCoverage(m) {
      const tagged = new Map();
      for (const t of this.memberTxOf(m)) {
        if (t.type === 'deposit' && t.month) tagged.set(t.month, round2((tagged.get(t.month) || 0) + Number(t.amount)));
      }
      const monthly = Number(m.monthly_amount);
      let pool = Math.max(0, this.memberSum(m, 'adjustment'));
      const out = new Map(tagged);
      for (const month of monthsBetween(String(m.join_date).slice(0, 7), this.memberLastMonth(m))) {
        if (pool <= PAID_EPSILON) break;
        const give = Math.min(pool, Math.max(0, round2(monthly - (tagged.get(month) || 0))));
        if (give > 0) out.set(month, round2((out.get(month) || 0) + give));
        pool = round2(pool - give);
      }
      return out;
    },

    memberMonthPaid(m, month) {
      return this.memberCoverage(m).get(month) || 0;
    },

    // Only চাঁদা tagged with the month — what the server checks a deposit against.
    memberMonthTagged(m, month) {
      return round2(this.memberTxOf(m).filter((t) => t.type === 'deposit' && t.month === month).reduce((sum, t) => sum + Number(t.amount), 0));
    },

    memberMonthLeft(m, month) {
      return Math.max(0, round2(Number(m.monthly_amount) - this.memberMonthPaid(m, month)));
    },

    // Whether they were a member that month.
    memberInMonth(m, month) {
      if (String(m.join_date).slice(0, 7) > month) return false;
      return !m.left_date || String(m.left_date).slice(0, 7) >= month;
    },

    // Months not yet paid in full, from joining to `upto` (this month by default).
    memberUnpaidMonths(m, upto = this.memberLastMonth(m)) {
      return monthsBetween(String(m.join_date).slice(0, 7), upto).filter((month) => this.memberMonthLeft(m, month) > PAID_EPSILON);
    },

    get somiteeCapital() {
      return round2(this.members.reduce((sum, m) => sum + this.memberBalance(m), 0));
    },

    get memberRows() {
      const capital = this.somiteeCapital;
      return this.members.map((m) => {
        const balance = this.memberBalance(m);
        return {
          m,
          deposits: this.memberSum(m, 'deposit') + this.memberSum(m, 'adjustment'),
          withdrawn: this.memberSum(m, 'withdrawal'),
          balance,
          due: this.memberDue(m),
          share: capital > PAID_EPSILON ? (balance / capital) * 100 : 0,
        };
      });
    },

    get filteredMemberRows() {
      const q = this.memberSearch.trim().toLowerCase();
      return this.memberRows.filter((r) => {
        if (!this.memberShowInactive && r.m.status === 'inactive') return false;
        if (!q) return true;
        return [r.m.name, r.m.phone, r.m.address].some((v) => String(v || '').toLowerCase().includes(q));
      });
    },

    get activeMembers() {
      return this.members.filter((m) => m.status !== 'inactive');
    },

    get somiteeDepositsTotal() {
      return round2(this.memberTx.filter((t) => t.type !== 'withdrawal').reduce((sum, t) => sum + Number(t.amount), 0));
    },

    get somiteeWithdrawalsTotal() {
      return round2(this.memberTx.filter((t) => t.type === 'withdrawal').reduce((sum, t) => sum + Number(t.amount), 0));
    },

    get somiteeDueTotal() {
      return round2(this.members.reduce((sum, m) => sum + this.memberDue(m), 0));
    },

    // The মাসিক চাঁদা page: everyone who was a member in duesMonth.
    get duesRows() {
      const month = this.duesMonth;
      return this.members
        .filter((m) => this.memberInMonth(m, month))
        .map((m) => ({ m, paid: this.memberMonthPaid(m, month), left: this.memberMonthLeft(m, month) }));
    },

    get duesExpected() {
      return round2(this.duesRows.reduce((sum, r) => sum + Number(r.m.monthly_amount), 0));
    },

    get duesCollected() {
      return round2(this.duesRows.reduce((sum, r) => sum + r.paid, 0));
    },

    shiftDuesMonth(n) {
      this.duesMonth = addMonthKey(this.duesMonth || thisMonth(), n);
    },

    get memberView() {
      return this.memberViewId ? this.memberById(this.memberViewId) : null;
    },

    // The ledger with a running balance, oldest first.
    memberLedger(m) {
      let balance = 0;
      return [...this.memberTxOf(m)]
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id))
        .map((t) => {
          balance = round2(balance + (t.type === 'withdrawal' ? -1 : 1) * Number(t.amount));
          return { ...t, balance };
        });
    },

    memberTxLabel(t) {
      if (t.type === 'deposit') return `চাঁদা — ${this.monthLabel(t.month)}`;
      if (t.type === 'withdrawal') return 'উত্তোলন / ফেরত';
      if (t.type === 'adjustment') return Number(t.amount) < 0 ? 'সমন্বয় (কমানো)' : 'সমন্বয় / প্রারম্ভিক জমা';
      return t.type;
    },

    openMemberLedger(m) {
      this.memberViewId = m.id;
    },

    openMemberForm(m = null) {
      this.memberDraft = m
        ? { id: m.id, name: m.name, phone: m.phone || '', address: m.address || '', join_date: m.join_date,
            monthly_amount: m.monthly_amount, status: m.status, note: m.note || '', error: '', saving: false }
        : { id: null, name: '', phone: '', address: '', join_date: todayLocal(), monthly_amount: 2000, status: 'active', note: '', error: '', saving: false };
    },

    async saveMember() {
      const d = this.memberDraft;
      if (!d || d.saving) return;
      d.saving = true;
      d.error = '';
      try {
        const res = await fetch(d.id ? `/api/members/${d.id}` : '/api/members', {
          method: d.id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...d, monthly_amount: Number(asciiDigits(d.monthly_amount)) }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সদস্য সেভ করা যায়নি।'));
        await this.loadData({ quiet: true });
        this.notify(d.id ? 'সদস্যের তথ্য সেভ হয়েছে।' : `${d.name} সদস্য হিসেবে যোগ হয়েছেন।`);
        this.memberDraft = null;
      } catch (err) {
        d.error = err.message;
      } finally {
        d.saving = false;
      }
    },

    // One click: the member's চাঁদা for that month, in full, then the receipt.
    async collectMonth(m, month) {
      if (this.collectingMember) return;
      this.collectingMember = m.id;
      try {
        const left = this.memberMonthLeft(m, month);
        await this.postDeposit({ member: m, months: [month], amount: left < Number(m.monthly_amount) - PAID_EPSILON ? left : '', note: '' });
      } catch (err) {
        this.notify(err.message, 'error');
      } finally {
        this.collectingMember = null;
      }
    },

    async postDeposit(d) {
      const res = await fetch('/api/members/deposits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: d.member.id,
          months: d.months,
          amount: d.amount === '' ? null : Number(asciiDigits(d.amount)),
          note: d.note,
        }),
      });
      if (!res.ok) throw new Error(await this.describeFailure(res, 'চাঁদা সেভ করা যায়নি।'));
      const out = await res.json();
      await this.loadData({ quiet: true });
      this.notify(`${d.member.name}-এর ${bnDigits(d.months.length)} মাসের চাঁদা জমা হয়েছে।`);
      const ids = new Set((out.ids || []).map(Number));
      this.printMemberReceipt(this.memberById(d.member.id), this.memberTx.filter((t) => ids.has(Number(t.id))));
    },

    // Several months at once: the unpaid ones up to this month, plus the
    // next three, so a member can also pay ahead.
    openDeposit(m) {
      const options = this.memberUnpaidMonths(m, addMonthKey(thisMonth(), 3));
      this.depositDraft = {
        member: m,
        options,
        months: this.memberUnpaidMonths(m).slice(0, 1),
        amount: '',
        note: '',
        error: '',
        saving: false,
      };
    },

    toggleDepositMonth(month) {
      const d = this.depositDraft;
      d.months = d.months.includes(month) ? d.months.filter((x) => x !== month) : [...d.months, month].sort();
    },

    get depositTotal() {
      const d = this.depositDraft;
      if (!d) return 0;
      if (d.amount !== '') return round2(Number(asciiDigits(d.amount)) * d.months.length || 0);
      return round2(d.months.reduce((sum, month) => sum + this.memberMonthLeft(d.member, month), 0));
    },

    async submitDeposit() {
      const d = this.depositDraft;
      if (!d || d.saving) return;
      if (!d.months.length) {
        d.error = 'অন্তত একটি মাস বেছে নিন।';
        return;
      }
      // A month partly paid takes only what is left of it.
      const partly = d.months.some((month) => this.memberMonthPaid(d.member, month) > PAID_EPSILON);
      if (partly && d.amount === '' && d.months.length > 1) {
        d.error = 'আংশিক দেওয়া মাস আলাদা করে নিন।';
        return;
      }
      if (partly && d.amount === '') d.amount = this.memberMonthLeft(d.member, d.months[0]);
      d.saving = true;
      d.error = '';
      try {
        await this.postDeposit(d);
        this.depositDraft = null;
      } catch (err) {
        d.error = err.message;
      } finally {
        if (this.depositDraft) d.saving = false;
      }
    },

    openMemberTx(m, type) {
      this.memberTxDraft = { member: m, type, amount: '', date: todayLocal(), note: type === 'adjustment' ? 'প্রারম্ভিক জমা' : '', error: '', saving: false };
    },

    async submitMemberTx() {
      const d = this.memberTxDraft;
      if (!d || d.saving) return;
      d.saving = true;
      d.error = '';
      try {
        const res = await fetch(`/api/members/${d.member.id}/transactions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: d.type, amount: Number(asciiDigits(d.amount)), date: d.date, note: d.note }),
        });
        if (!res.ok) throw new Error(await this.describeFailure(res, 'সেভ করা যায়নি।'));
        await this.loadData({ quiet: true });
        this.notify(d.type === 'withdrawal' ? 'উত্তোলন লেখা হয়েছে।' : 'সমন্বয় লেখা হয়েছে।');
        this.memberTxDraft = null;
      } catch (err) {
        d.error = err.message;
      } finally {
        if (this.memberTxDraft) d.saving = false;
      }
    },

    async deleteMemberTx(t) {
      if (!window.confirm(`${this.memberTxLabel(t)} — ${this.fmt(t.amount)} মুছবেন?`)) return;
      const res = await fetch(`/api/member-transactions/${t.id}`, { method: 'DELETE' });
      if (!res.ok) {
        this.notify(await this.describeFailure(res, 'মোছা যায়নি।'), 'error');
        return;
      }
      this.notify('লেনদেনটি মুছে ফেলা হয়েছে।');
      await this.loadData({ quiet: true });
    },

    /* ================================================================ slips

       One printable sheet for everything that is not a memo: a কিস্তি
       receipt or statement, a চাঁদা receipt, a member's ledger. Built as plain
       rows of already-formatted text, so the markup is one template:
       { title, no, date, party: [[label, value]], meta: [[label, value]],
         columns: [label], align: ['', 'num'…], rows: [[cell…]],
         totals: [[label, value, grand?]], note, filename } */

    openSlip(slip) {
      this.isReceiptOpen = false;
      this.slip = slip;
      this.isSlipOpen = true;
    },

    closeSlip() {
      this.isSlipOpen = false;
      document.title = this.baseTitle;
    },

    async printSlip() {
      await this.$nextTick();
      const images = [...document.querySelectorAll('#slip-paper img')];
      await Promise.race([
        Promise.all(images.map((img) => img.decode().catch(() => {}))),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.title = this.slip?.filename || this.baseTitle;
      window.print();
    },

    planParty(p) {
      return [
        ['নাম', p.customer_name],
        ['মোবাইল নং', p.customer_contact || '—'],
        ['ঠিকানা', p.customer_address || '—'],
        ...(p.guarantor_name ? [['জামিনদার', [p.guarantor_name, p.guarantor_contact].filter(Boolean).join(', ')]] : []),
      ];
    },

    printInstallmentReceipt(p, x) {
      if (!p || !x) return;
      // Everything up to and including this payment, so a reprint later
      // still shows the balance as it was that day.
      const upto = this.planPayments(p).filter((y) => Number(y.id) <= Number(x.id));
      const paidUpto = round2(Number(p.down_payment) + upto.reduce((sum, y) => sum + Number(y.amount), 0));
      const balance = Math.max(0, round2(Number(p.total_price) - paidUpto));
      const next = this.planNext(p);
      this.openSlip({
        title: 'কিস্তি আদায়ের রশিদ',
        no: `কি-${x.id}`,
        date: x.date,
        party: this.planParty(p),
        meta: [['রশিদ নং', bnDigits(`কি-${x.id}`)], ['মেমো নং', bnDigits(p.invoice_id)], ['তারিখ', this.fmtDateDMY(x.date)], ['সময়', this.fmtTime(x.time)]],
        columns: ['বিবরণ', 'টাকা'],
        align: ['', 'num'],
        rows: [[`কিস্তি আদায়${x.note ? ` (${x.note})` : ''}`, this.fmtNum(x.amount)]],
        totals: [
          ['কিস্তির মোট দাম', this.fmt(p.total_price)],
          ['মোট পরিশোধ (ডাউন পেমেন্টসহ)', this.fmt(paidUpto)],
          ['বাকি', this.fmt(balance), true],
          ...(balance > PAID_EPSILON && next && Number(x.id) === Math.max(...this.planPayments(p).map((y) => Number(y.id)))
            ? [['পরের কিস্তি', `${this.fmtDateDMY(next.date)} · ${this.fmt(next.left)}`]]
            : []),
        ],
        words: this.amountInWords(x.amount),
        signer: x.collected_by,
        note: balance <= PAID_EPSILON ? 'সব কিস্তি পরিশোধ হয়েছে। ধন্যবাদ।' : '',
        filename: `Kisti-${p.invoice_id}-${x.id}-${x.date}`,
      });
    },

    printPlanStatement(p) {
      if (!p) return;
      const sched = this.planSchedule(p);
      this.openSlip({
        title: 'কিস্তির হিসাব বিবরণী',
        no: '',
        date: todayLocal(),
        party: this.planParty(p),
        meta: [['মেমো নং', bnDigits(p.invoice_id)], ['বিক্রির তারিখ', this.fmtDateDMY(this.invoices.find((i) => Number(i.id) === Number(p.invoice_id))?.date)],
          ['কিস্তি', `${bnDigits(p.months)} মাস × ${this.fmtNum(p.monthly_amount)}`], ['শেষ হবে', this.fmtDateDMY(this.planEndDate(p))]],
        columns: ['#', 'তারিখ', 'কিস্তি', 'পরিশোধ', 'বাকি', 'অবস্থা'],
        align: ['', '', 'num', 'num', 'num', ''],
        rows: sched.map((r) => [bnDigits(r.n), this.fmtDateDMY(r.date), this.fmtNum(r.amount), this.fmtNum(r.paid), this.fmtNum(r.left), this.planStateLabel(r.state)]),
        totals: [
          ['কিস্তির মোট দাম', this.fmt(p.total_price)],
          ['ডাউন পেমেন্ট', this.fmt(p.down_payment)],
          ['কিস্তিতে পরিশোধ', this.fmt(this.planPaid(p))],
          ['বাকি', this.fmt(this.planBalance(p)), true],
          ...(this.planOverdue(p) > PAID_EPSILON ? [['মেয়াদোত্তীর্ণ বকেয়া', this.fmt(this.planOverdue(p))]] : []),
        ],
        note: p.status === 'closed' ? `সব কিস্তি পরিশোধ — ${this.fmtDateDMY(p.closed_date)}` : '',
        filename: `Kisti-statement-${p.invoice_id}-${todayLocal()}`,
      });
    },

    memberParty(m) {
      return [['সদস্য', m.name], ['মোবাইল নং', m.phone || '—'], ['ঠিকানা', m.address || '—']];
    },

    printMemberReceipt(m, txs) {
      if (!m || !txs?.length) return;
      const total = round2(txs.reduce((sum, t) => sum + Number(t.amount), 0));
      const first = txs[0];
      this.openSlip({
        title: 'সমিতির চাঁদা আদায়ের রশিদ',
        no: `স-${first.id}`,
        date: first.date,
        party: this.memberParty(m),
        meta: [['রশিদ নং', bnDigits(`স-${first.id}`)], ['তারিখ', this.fmtDateDMY(first.date)], ['সময়', this.fmtTime(first.time)], ['মাসিক চাঁদা', this.fmt(m.monthly_amount)]],
        columns: ['মাস', 'টাকা'],
        align: ['', 'num'],
        rows: txs.map((t) => [this.monthLabel(t.month), this.fmtNum(t.amount)]),
        totals: [
          ['মোট', this.fmt(total), true],
          ['সদস্যের মোট জমা', this.fmt(this.memberBalance(m))],
          ['বকেয়া চাঁদা', this.fmt(this.memberDue(m))],
        ],
        words: this.amountInWords(total),
        signer: first.received_by,
        filename: `Somitee-${m.name}-${first.date}`,
      });
    },

    printMemberLedger(m) {
      if (!m) return;
      this.openSlip({
        title: 'সদস্যের খাতা',
        no: '',
        date: todayLocal(),
        party: this.memberParty(m),
        meta: [['যোগদান', this.fmtDateDMY(m.join_date)], ['মাসিক চাঁদা', this.fmt(m.monthly_amount)],
          ['অবস্থা', m.status === 'inactive' ? `নিষ্ক্রিয় (${this.fmtDateDMY(m.left_date)})` : 'সক্রিয়'], ['প্রিন্টের তারিখ', this.fmtDateDMY(todayLocal())]],
        columns: ['তারিখ', 'বিবরণ', 'জমা', 'উত্তোলন', 'স্থিতি'],
        align: ['', '', 'num', 'num', 'num'],
        rows: this.memberLedger(m).map((t) => [
          this.fmtDateDMY(t.date),
          this.memberTxLabel(t) + (t.note ? ` — ${t.note}` : ''),
          t.type === 'withdrawal' ? '' : this.fmtNum(t.amount),
          t.type === 'withdrawal' ? this.fmtNum(t.amount) : '',
          this.fmtNum(t.balance),
        ]),
        totals: [
          ['মোট জমা', this.fmt(this.memberSum(m, 'deposit') + this.memberSum(m, 'adjustment'))],
          ['মোট উত্তোলন', this.fmt(this.memberSum(m, 'withdrawal'))],
          ['বর্তমান জমা', this.fmt(this.memberBalance(m)), true],
          ['বকেয়া চাঁদা', this.fmt(this.memberDue(m))],
        ],
        filename: `Somitee-ledger-${m.name}-${todayLocal()}`,
      });
    },

    // ------------------------------------------------------- receipt/print
    showReceipt(item) {
      this.currentReceipt = item;
      this.isReceiptOpen = true;
    },

    closeReceipt() {
      this.isReceiptOpen = false;
      document.title = this.baseTitle;
    },

    // Filename the browser suggests in the print dialog's Save-as-PDF flow.
    receiptFilename() {
      const name = (this.currentReceipt.customer_name || 'invoice')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
      const invoiceNo = this.currentReceipt.id ?? '';
      const date = this.currentReceipt.date || todayLocal();
      return `Memo-${invoiceNo}-${name || 'customer'}-${date}`;
    },

    // Wait for Alpine to render and for the modal transition to settle before
    // opening the dialog. The old code guessed with setTimeout(300) and could
    // capture the receipt mid-fade.
    async printReceipt(item) {
      if (item) this.showReceipt(item);
      await this.$nextTick();

      // The masthead logo is an image. If the print dialog opens before it has
      // decoded — first visit, slow connection to the hosted site — the invoice
      // prints with a blank box where the logo should be, and the shop only
      // finds out from the customer's copy. Wait for it, but never hang the
      // print button on a logo that fails to load.
      const images = [...document.querySelectorAll('#receipt-paper img')];
      await Promise.race([
        // decode() resolves once the image is loaded and ready to paint, and
        // rejects if it fails — which is swallowed so a broken logo still prints.
        Promise.all(images.map((img) => img.decode().catch(() => {}))),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);

      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
      document.title = this.receiptFilename();
      window.print();
    },
  };
}

window.shopApp = shopApp;
