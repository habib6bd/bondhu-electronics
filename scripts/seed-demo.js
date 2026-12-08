/* Demo data for showing the shop software — PLAN.md step 5.

   Goes through the app's own API, so stock, serials, dues, instalments and
   profit follow exactly the rules a real sale does. Run it against a server
   that is already up:

     npm run seed:demo                         # http://localhost:$PORT (3001)
     BASE_URL=https://demo.example.com npm run seed:demo

   It signs in as ADMIN_EMAIL / ADMIN_PASSWORD from .env, and refuses to touch
   a database that already has products, so it can never be run twice into
   the same shop or into real data. To start over locally, stop the server,
   delete shop.db, start it again and run this.

   Dates are relative to today, so the demo always has something overdue and
   something due this month. Money taken after the sale (dues, instalments,
   চাঁদা) is stamped today by the server — that is the server's rule, not the
   script's. */

const BASE = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3001}`).replace(/\/+$/, '');
let cookie = '';

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${data.error || data.message || 'failed'}`);
  return data;
}

const pad = (n) => String(n).padStart(2, '0');
function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function monthsAgo(n) {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

async function main() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD must be set (see .env).');
  await api('POST', '/api/login', { email, password });

  const before = await api('GET', '/api/data');
  if (before.inventory.length || before.invoices.length) {
    throw new Error('This database already has products or sales — demo data is only added to an empty shop.');
  }

  // ------------------------------------------------------------ categories
  const categoryNames = ['ফ্রিজ', 'টিভি', 'ফ্যান', 'ফার্নিচার', 'নেটওয়ার্ক', 'ইলেকট্রিক্যাল'];
  const cat = Object.fromEntries(before.categories.map((c) => [c.name, c.id]));
  for (const name of categoryNames) {
    if (!cat[name]) cat[name] = (await api('POST', '/api/categories', { name })).id;
  }
  console.log('categories:', categoryNames.join(', '));

  // -------------------------------------------------------------- products
  // Counted goods. Serial-tracked goods are received below, one serial each.
  const counted = [
    { item_name: 'Walton ফ্রিজ WFC-3F5 (২৫২ লিটার)', category: 'ফ্রিজ', quantity: 6, cost_price: 31500, selling_price: 36500, warranty_months: 24, barcode: '8941100500010' },
    { item_name: 'Minister ফ্রিজ M-200 (২০০ লিটার)', category: 'ফ্রিজ', quantity: 3, cost_price: 24000, selling_price: 28000, warranty_months: 12 },
    { item_name: 'সিলিং ফ্যান ৫৬" (Walton)', category: 'ফ্যান', quantity: 20, cost_price: 2600, selling_price: 3200, warranty_months: 12 },
    { item_name: 'স্ট্যান্ড ফ্যান ১৬"', category: 'ফ্যান', quantity: 4, cost_price: 2200, selling_price: 2800, warranty_months: 6 },
    { item_name: 'সেগুন কাঠের ডাইনিং টেবিল (৬ চেয়ার)', category: 'ফার্নিচার', quantity: 2, cost_price: 38000, selling_price: 48000, warranty_months: 0 },
    { item_name: 'স্টিলের আলমারি (৬ ফুট)', category: 'ফার্নিচার', quantity: 5, cost_price: 14500, selling_price: 18500, warranty_months: 0 },
    { item_name: 'পড়ার টেবিল', category: 'ফার্নিচার', quantity: 8, cost_price: 3200, selling_price: 4500, warranty_months: 0 },
    { item_name: 'ইলেকট্রিক তার ১.৫ মিমি (BRB)', category: 'ইলেকট্রিক্যাল', quantity: 300, cost_price: 28, selling_price: 40, warranty_months: 0, unit: 'meter' },
    { item_name: 'LED বাল্ব ১২ ওয়াট', category: 'ইলেকট্রিক্যাল', quantity: 3, cost_price: 120, selling_price: 180, warranty_months: 6 },
    { item_name: 'মাল্টিপ্লাগ ৪ পোর্ট', category: 'ইলেকট্রিক্যাল', quantity: 0, cost_price: 250, selling_price: 380, warranty_months: 3 },
  ];
  for (const p of counted) {
    await api('POST', '/api/inventory', { ...p, category_id: cat[p.category], unit: p.unit || 'pcs' });
  }

  const tracked = [
    { item_name: 'Walton স্মার্ট টিভি ৪৩"', category: 'টিভি', cost_price: 34000, selling_price: 39500, warranty_months: 36, dealer: 'Walton প্লাজা, গাজীপুর', serials: ['WTV43A0001', 'WTV43A0002', 'WTV43A0003', 'WTV43A0004'] },
    { item_name: 'TP-Link রাউটার Archer C6', category: 'নেটওয়ার্ক', cost_price: 3100, selling_price: 3900, warranty_months: 12, dealer: 'স্মার্ট টেকনোলজিস', serials: ['TPC6-22A101', 'TPC6-22A102', 'TPC6-22A103', 'TPC6-22A104', 'TPC6-22A105'] },
  ];
  for (const p of tracked) {
    // The product first, so it carries its category; then each unit in.
    const { id } = await api('POST', '/api/inventory', {
      item_name: p.item_name, quantity: 0, cost_price: p.cost_price, selling_price: p.selling_price,
      warranty_months: p.warranty_months, category_id: cat[p.category], unit: 'pcs',
    });
    let purchase_id = null;
    for (const serial_no of p.serials) {
      const out = await api('POST', '/api/serials/receive', {
        dealer_name: p.dealer, item_name: p.item_name, cost_price: p.cost_price, selling_price: p.selling_price,
        warranty_months: p.warranty_months, serial_no, purchase_id, date: daysAgo(40),
      });
      purchase_id = out.purchase_id;
    }
    p.id = id;
  }

  // A restock through the purchase form, so the purchase list has more than serials.
  await api('POST', '/api/dealer', {
    dealer_name: 'Walton প্লাজা, গাজীপুর', item_name: 'সিলিং ফ্যান ৫৬" (Walton)', quantity: 10,
    cost_price: 2600, selling_price: 3200, warranty_months: 12, date: daysAgo(35),
  });
  await api('POST', '/api/dealer', {
    dealer_name: 'হাতিল ফার্নিচার ডিপো', item_name: 'স্টিলের আলমারি (৬ ফুট)', quantity: 3,
    cost_price: 14500, selling_price: 18500, warranty_months: 0, date: daysAgo(30),
  });
  console.log('products:', counted.length + tracked.length, '(2 with serials, 1 sold by the meter, 1 out of stock)');

  // ----------------------------------------------------------------- sales
  const line = (item_name, quantity, unit_price, extra = {}) => ({ item_name, quantity, total_price: quantity * unit_price, ...extra });
  const sale = (body) => api('POST', '/api/sales', { payment_method: 'cash', ...body });

  // 1. Cash, paid in full, several lines, a serial and a meter line.
  const s1 = await sale({
    customer_name: 'মোঃ আব্দুর রহিম', customer_contact: '01711223344', customer_address: 'বোর্ডমিল, সফিপুর',
    date: daysAgo(28),
    items: [
      line('Walton স্মার্ট টিভি ৪৩"', 1, 39500, { serial_no: 'WTV43A0001' }),
      line('সিলিং ফ্যান ৫৬" (Walton)', 2, 3200),
      line('ইলেকট্রিক তার ১.৫ মিমি (BRB)', 12.5, 40, { unit: 'meter' }),
    ],
    paid_amount: 46400,
    comment: 'ফ্যান লাগিয়ে দেওয়া হয়েছে।',
  });

  // 2. Below the set price and a round-off, by bKash.
  await sale({
    customer_name: 'সুমাইয়া আক্তার', customer_contact: '01822334455', customer_address: 'কাঁঠালতলা, সফিপুর',
    date: daysAgo(21), payment_method: 'bkash',
    items: [line('TP-Link রাউটার Archer C6', 1, 3750, { serial_no: 'TPC6-22A101' }), line('LED বাল্ব ১২ ওয়াট', 2, 175)],
    discount: 100, paid_amount: 4000,
  });

  // 3. On credit: half now, the rest owed.
  const s3 = await sale({
    customer_name: 'কামাল হোসেন', customer_contact: '01933445566', customer_address: 'মৌচাক, কালিয়াকৈর',
    date: daysAgo(18),
    items: [line('স্টিলের আলমারি (৬ ফুট)', 1, 18500), line('পড়ার টেবিল', 1, 4500)],
    paid_amount: 12000,
  });

  // 4. The same customer again: the receipt prints his previous balance.
  await sale({
    customer_name: 'কামাল হোসেন', customer_contact: '01933445566', customer_address: 'মৌচাক, কালিয়াকৈর',
    date: daysAgo(9),
    items: [line('স্ট্যান্ড ফ্যান ১৬"', 1, 2800)],
    paid_amount: 2800,
  });

  // 5. A sale that gets a return (and a refund) afterwards.
  const s5 = await sale({
    customer_name: 'নাসরিন বেগম', customer_contact: '01644556677', customer_address: 'সফিপুর বাজার',
    date: daysAgo(12), payment_method: 'nagad',
    items: [line('সিলিং ফ্যান ৫৬" (Walton)', 3, 3200)],
    paid_amount: 9600,
  });

  // 6. A router that comes back under warranty.
  const s6 = await sale({
    customer_name: 'রাসেল মিয়া', customer_contact: '01555667788', customer_address: 'চন্দ্রা, কালিয়াকৈর',
    date: daysAgo(15),
    items: [line('TP-Link রাউটার Archer C6', 1, 3900, { serial_no: 'TPC6-22A102' })],
    paid_amount: 3900,
  });

  // 7. Today: a walk-in with no name or phone, and a card sale.
  await sale({ customer_name: '', customer_contact: '', date: daysAgo(0), items: [line('LED বাল্ব ১২ ওয়াট', 1, 180)], paid_amount: 180 });
  await sale({
    customer_name: 'ডাঃ ফারহানা ইসলাম', customer_contact: '01799887766', customer_address: 'কোনাবাড়ী, গাজীপুর',
    date: daysAgo(0), payment_method: 'card',
    items: [line('Minister ফ্রিজ M-200 (২০০ লিটার)', 1, 28000), line('ইলেকট্রিক তার ১.৫ মিমি (BRB)', 5, 40, { unit: 'meter' })],
    discount: 200, paid_amount: 28000,
  });

  // After-sale events, each needing a sale line id.
  let data = await api('GET', '/api/data');
  const lineOf = (invoiceId, name) => data.sales.find((l) => Number(l.invoice_id) === Number(invoiceId) && l.item_name === name);

  // Part of kamal's due collected today.
  await api('PUT', `/api/invoices/${s3.id}/payment`, { amount: 5000 });
  // One of nasrin's three fans back, in good condition.
  await api('POST', `/api/invoices/${s5.id}/returns`, {
    reason: 'একটি বেশি নেওয়া হয়েছিল', lines: [{ sale_id: lineOf(s5.id, 'সিলিং ফ্যান ৫৬" (Walton)').id, quantity: 1, condition: 'good' }],
  });
  // Rasel's router under warranty, still open.
  await api('POST', '/api/warranty-claims', { sale_id: lineOf(s6.id, 'TP-Link রাউটার Archer C6').id, problem: 'WiFi বারবার কেটে যায়' });
  console.log('sales: 8 (cash, bKash, Nagad, card, credit, previous balance, a return, a warranty claim, a walk-in)');

  // ----------------------------------------------------------- instalments
  // Running, started four months ago, one instalment behind — overdue.
  const k1 = await sale({
    customer_name: 'জাহাঙ্গীর আলম', customer_contact: '01712345001', customer_address: 'গোয়ালবাথান, সফিপুর',
    date: daysAgo(120),
    items: [line('Walton ফ্রিজ WFC-3F5 (২৫২ লিটার)', 1, 36500)],
    installment: { total_price: 42500, down_payment: 6500, months: 6, due_day: 10, guarantor_name: 'আলমগীর হোসেন', guarantor_contact: '01712345002' },
  });
  // Recent and on time.
  const k2 = await sale({
    customer_name: 'রোকসানা পারভীন', customer_contact: '01812345003', customer_address: 'বাড়ইপাড়া, কালিয়াকৈর',
    date: daysAgo(40),
    items: [line('সেগুন কাঠের ডাইনিং টেবিল (৬ চেয়ার)', 1, 48000)],
    installment: { total_price: 54000, down_payment: 10000, months: 10, guarantor_name: 'মোঃ সেলিম' },
  });
  // A TV, paid off early — closes by itself.
  const k3 = await sale({
    customer_name: 'শফিকুল ইসলাম', customer_contact: '01912345004', customer_address: 'সফিপুর আনসার একাডেমি রোড',
    date: daysAgo(70),
    items: [line('Walton স্মার্ট টিভি ৪৩"', 1, 39500, { serial_no: 'WTV43A0002' })],
    installment: { total_price: 43000, down_payment: 13000, months: 3 },
  });
  data = await api('GET', '/api/data');
  const planOf = (invoice) => data.installment_plans.find((p) => Number(p.invoice_id) === Number(invoice.id));
  await api('POST', `/api/installments/${planOf(k1).id}/payments`, { amount: 6000 });
  await api('POST', `/api/installments/${planOf(k1).id}/payments`, { amount: 6000 });
  await api('POST', `/api/installments/${planOf(k2).id}/payments`, { amount: 4400 });
  await api('POST', `/api/installments/${planOf(k3).id}/payments`, { amount: 30000, note: 'একবারে সব পরিশোধ' });
  console.log('instalments: 3 (one overdue, one on time, one paid off)');

  // -------------------------------------------------------------- expenses
  const expenses = [
    ['দোকান ভাড়া', 15000, 'এই মাসের ভাড়া', 5],
    ['বিদ্যুৎ বিল', 2350, 'পল্লী বিদ্যুৎ', 8],
    ['কর্মচারীর বেতন', 12000, 'রাকিব', 3],
    ['মাল আনার ভাড়া', 1500, 'পিকআপ, গাজীপুর থেকে', 30],
    ['চা-নাস্তা', 320, '', 0],
  ];
  for (const [category, amount, note, ago] of expenses) await api('POST', '/api/expenses', { category, amount, note, date: daysAgo(ago) });
  console.log('expenses:', expenses.length);

  // ----------------------------------------------------------------- সমিতি
  const start = `${monthsAgo(5)}-01`;
  const memberList = [
    { name: 'হাজী আব্দুল মালেক', phone: '01700000001', address: 'বোর্ডমিল, সফিপুর', paid: 6 },
    { name: 'মোঃ নুরুল ইসলাম', phone: '01700000002', address: 'কাঁঠালতলা', paid: 5 },
    { name: 'আনোয়ার হোসেন', phone: '01700000003', address: 'সফিপুর বাজার', paid: 3, opening: 4000 },
    { name: 'বিল্লাল হোসেন', phone: '01700000004', address: 'মৌচাক', paid: 6, withdraw: 3000 },
    { name: 'জসিম উদ্দিন', phone: '01700000005', address: 'চন্দ্রা', paid: 2, leave: true },
  ];
  for (const m of memberList) {
    const { id } = await api('POST', '/api/members', { name: m.name, phone: m.phone, address: m.address, join_date: start, monthly_amount: 2000 });
    if (m.opening) await api('POST', `/api/members/${id}/transactions`, { type: 'adjustment', amount: m.opening, note: 'সফটওয়্যারের আগের জমা', date: start });
    // Months paid in order from joining, opening balance months skipped.
    const skip = m.opening ? m.opening / 2000 : 0;
    const months = Array.from({ length: m.paid }, (_, i) => monthsAgo(5 - skip - i)).filter((x) => x <= monthsAgo(0));
    if (months.length) await api('POST', '/api/members/deposits', { member_id: id, months });
    if (m.withdraw) await api('POST', `/api/members/${id}/transactions`, { type: 'withdrawal', amount: m.withdraw, note: 'পারিবারিক প্রয়োজনে', date: daysAgo(6) });
    if (m.leave) {
      await api('PUT', `/api/members/${id}`, {
        name: m.name, phone: m.phone, address: m.address, join_date: start, monthly_amount: 2000,
        status: 'inactive', left_date: daysAgo(20), note: 'সমিতি ছেড়েছেন',
      });
    }
  }
  console.log('somitee members:', memberList.length, '(one with an opening balance, one withdrawal, one inactive)');
  console.log(`\nDone. Open ${BASE} to see it.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
