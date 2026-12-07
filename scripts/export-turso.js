// Copies the whole Turso database into a local SQLite file, for moving the shop
// onto cPanel. Read-only on Turso: it never writes to the source.
//
//   DATABASE_URL=libsql://… DATABASE_AUTH_TOKEN=… node scripts/export-turso.js [out.db]
//
// Default output is shop-from-turso.db. It refuses to overwrite an existing
// file, so it can never clobber shop.db by accident.
import fs from 'fs';
import path from 'path';
import { createClient } from '@libsql/client';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL (and DATABASE_AUTH_TOKEN) to the Turso database first.');
  process.exit(1);
}
const out = path.resolve(process.argv[2] || 'shop-from-turso.db');
if (fs.existsSync(out)) {
  console.error(`${out} already exists — move it away or pass another file name.`);
  process.exit(1);
}

const src = createClient({ url, authToken: process.env.DATABASE_AUTH_TOKEN, intMode: 'bigint' });
const dest = createClient({ url: `file:${out}`, intMode: 'bigint' });
const q = (name) => `"${name.replace(/"/g, '""')}"`;

// One read transaction = one consistent snapshot, even if a sale lands mid-export.
const tx = await src.transaction('read');
const BATCH = 500;
const report = [];

try {
  const schema = (
    await tx.execute(
      `SELECT type, name, sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`
    )
  ).rows;
  const tables = schema.filter((r) => r.type === 'table').map((r) => r.name);

  await dest.execute('PRAGMA foreign_keys = OFF');
  for (const r of schema.filter((r) => r.type === 'table')) await dest.execute(r.sql);

  for (const table of tables) {
    let copied = 0;
    for (let offset = 0; ; offset += BATCH) {
      const res = await tx.execute(
        `SELECT * FROM ${q(table)} ORDER BY rowid LIMIT ${BATCH} OFFSET ${offset}`
      );
      if (!res.rows.length) break;
      const cols = res.columns.map(q).join(', ');
      const marks = res.columns.map(() => '?').join(', ');
      await dest.batch(
        res.rows.map((row) => ({
          sql: `INSERT INTO ${q(table)} (${cols}) VALUES (${marks})`,
          args: res.columns.map((_, i) => row[i]),
        })),
        'write'
      );
      copied += res.rows.length;
    }
    report.push([table, copied]);
  }

  // AUTOINCREMENT counters, so new ids continue exactly where Turso left off.
  const hasSeq = (await tx.execute(`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'`)).rows.length;
  if (hasSeq) {
    const seq = (await tx.execute('SELECT name, seq FROM sqlite_sequence')).rows;
    await dest.batch(
      [
        'DELETE FROM sqlite_sequence',
        ...seq.map((s) => ({ sql: 'INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', args: [s.name, s.seq] })),
      ],
      'write'
    );
  }

  for (const r of schema.filter((r) => r.type !== 'table')) await dest.execute(r.sql);

  // Verify: every table must have the same row count on both sides.
  let ok = true;
  for (const [table, copied] of report) {
    const n = (await tx.execute(`SELECT COUNT(*) AS n FROM ${q(table)}`)).rows[0].n;
    const m = (await dest.execute(`SELECT COUNT(*) AS n FROM ${q(table)}`)).rows[0].n;
    const match = n === m;
    ok &&= match;
    console.log(`${match ? 'OK ' : 'MISMATCH'}  ${table.padEnd(20)} ${m} / ${n}`);
  }
  const check = (await dest.execute('PRAGMA integrity_check')).rows[0][0];
  console.log(`integrity_check: ${check}`);
  if (!ok || check !== 'ok') throw new Error('Verification failed — do not use this file.');
  console.log(`\nDone: ${out}`);
} catch (err) {
  console.error(`\nExport failed: ${err.message}`);
  dest.close();
  fs.rmSync(out, { force: true });
  process.exitCode = 1;
} finally {
  tx.close();
  src.close();
}
