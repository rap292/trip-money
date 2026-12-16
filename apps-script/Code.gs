/**
 * Trip money: Google Sheets connector.
 *
 * Paste this into the Google Sheet with Extensions > Apps Script, then
 * Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 * The phone app sends entries here and gets back only the rows each person
 * is allowed to see.
 *
 * Tabs it uses: Transactions, People, Rates, Places.
 * Missing columns are added to the header row automatically.
 */

const TX_COLS = ['ID', 'Date', 'Amount', 'Currency', 'Rate', 'CAD', 'Category', 'Paid by', 'For', 'Note', 'Added by'];

function doGet() {
  return out_({ ok: true, msg: 'Trip money connector is running.' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const req = JSON.parse(e.postData.contents);
    return out_(handle_(req));
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  } finally {
    lock.releaseLock();
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function table_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  const values = sh.getDataRange().getValues();
  const head = (values.shift() || []).map(String);
  return { sh: sh, head: head, rows: values };
}

function col_(t, name) {
  let i = t.head.indexOf(name);
  if (i < 0) {
    i = t.head.length;
    t.sh.getRange(1, i + 1).setValue(name).setFontWeight('bold');
    t.head.push(name);
    t.rows.forEach(function (r) { r.push(''); });
  }
  return i;
}

function ymd_(v) {
  if (v && typeof v.getFullYear === 'function') return Utilities.formatDate(v, ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}

function num_(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function handle_(req) {
  const name = String(req.name || '').trim();
  const pin = String(req.pin || '');
  if (!/^[0-9a-f]{64}$/.test(pin)) return { ok: false, error: 'Bad PIN.' };

  // Who is this, and is the PIN right?
  const ppl = table_('People');
  const pN = col_(ppl, 'Name'), pB = col_(ppl, 'Trip budget'), pS = col_(ppl, 'Trip start'),
        pE = col_(ppl, 'Trip end'), pH = col_(ppl, 'PIN hash');
  const r = ppl.rows.findIndex(function (x) { return String(x[pN]).trim().toLowerCase() === name.toLowerCase(); });
  if (r < 0) return { ok: false, error: 'That name is not on the People tab.' };
  const stored = String(ppl.rows[r][pH] || '');
  if (!stored) {
    ppl.sh.getRange(r + 2, pH + 1).setValue(pin); // first sign-in sets the PIN
  } else if (stored !== pin) {
    return { ok: false, error: 'Wrong PIN.' };
  }
  const me = String(ppl.rows[r][pN]).trim();
  // Each person can change only their own budget and dates.
  (req.ops || []).forEach(function (op) {
    if (op.op !== 'me' || !op.me) return;
    const b = num_(op.me.budget), s = String(op.me.start || ''), en = String(op.me.end || '');
    const okDate = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); };
    if (b > 0) { ppl.sh.getRange(r + 2, pB + 1).setValue(b); ppl.rows[r][pB] = b; }
    if (okDate(s) && okDate(en) && s <= en) {
      ppl.sh.getRange(r + 2, pS + 1).setValue(s); ppl.rows[r][pS] = s;
      ppl.sh.getRange(r + 2, pE + 1).setValue(en); ppl.rows[r][pE] = en;
    }
  });
  const names = ppl.rows.map(function (x) { return String(x[pN]).trim(); }).filter(String);

  // Transactions
  const tx = table_('Transactions');
  const c = {};
  TX_COLS.forEach(function (k) { c[k] = col_(tx, k); });
  const width = tx.head.length;
  const canSee = function (row) {
    return row[c['For']] === 'Both' || row[c['Paid by']] === me || row[c['For']] === me;
  };

  (req.ops || []).forEach(function (op) {
    const ids = tx.rows.map(function (x) { return String(x[c.ID]); });
    if (op.op === 'put' && op.row && op.row.id) {
      const o = op.row;
      const arr = new Array(width).fill('');
      arr[c.ID] = String(o.id);
      arr[c.Date] = String(o.date || '').slice(0, 10);
      arr[c.Amount] = num_(o.amt);
      arr[c.Currency] = String(o.cur || 'CAD');
      arr[c.Rate] = num_(o.rate);
      arr[c.CAD] = num_(o.cad);
      arr[c.Category] = String(o.cat || 'Other');
      arr[c['Paid by']] = String(o.paid || '');
      arr[c['For']] = String(o['for'] || 'Both');
      arr[c.Note] = String(o.note || '').slice(0, 200);
      arr[c['Added by']] = me;
      if (!canSee(arr)) return; // you can only save entries you are part of
      const k = ids.indexOf(arr[c.ID]);
      if (k >= 0) {
        if (!canSee(tx.rows[k])) return;
        arr[c['Added by']] = tx.rows[k][c['Added by']] || me;
        tx.sh.getRange(k + 2, 1, 1, width).setValues([arr]);
        tx.rows[k] = arr;
      } else {
        tx.sh.appendRow(arr);
        tx.rows.push(arr);
      }
    } else if (op.op === 'del' && op.id) {
      const k = ids.indexOf(String(op.id));
      if (k >= 0 && canSee(tx.rows[k])) {
        tx.sh.deleteRow(k + 2);
        tx.rows.splice(k, 1);
      }
    }
  });

  const rows = tx.rows.filter(function (x) { return x[c.ID] !== '' && canSee(x); }).map(function (x) {
    return {
      id: String(x[c.ID]), date: ymd_(x[c.Date]), amt: num_(x[c.Amount]), cur: String(x[c.Currency]),
      rate: num_(x[c.Rate]), cad: num_(x[c.CAD]), cat: String(x[c.Category]), paid: String(x[c['Paid by']]),
      'for': String(x[c['For']]), note: String(x[c.Note]), by: String(x[c['Added by']])
    };
  });

  // Rates and route
  const rates = { CAD: 1 };
  const rt = table_('Rates');
  rt.rows.forEach(function (x) { if (x[0]) rates[String(x[0]).trim()] = num_(x[1]); });
  // Add any currency the app offers that the Rates tab is missing (mid-market, Dec 15 2026).
  const DEFAULT_RATES = { EUR: 1.549, MAD: 0.142, USD: 1.442 };
  Object.keys(DEFAULT_RATES).forEach(function (k) {
    if (!rates[k]) { rt.sh.appendRow([k, DEFAULT_RATES[k]]); rates[k] = DEFAULT_RATES[k]; }
  });
  const pl = table_('Places');
  const places = pl.rows.filter(function (x) { return x[0] && x[1]; })
    .map(function (x) { return [ymd_(x[0]), String(x[1]), String(x[2] || 'EUR')]; })
    .sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });

  const p = ppl.rows[r];
  return {
    ok: true,
    me: { name: me, budget: num_(p[pB]), start: ymd_(p[pS]), end: ymd_(p[pE]) },
    names: names,
    rows: rows,
    rates: rates,
    places: places,
    at: new Date().toISOString()
  };
}
