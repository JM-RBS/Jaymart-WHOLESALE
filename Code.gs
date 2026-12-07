/**
 * Jaymart Wholesale & Stock — Backend API (Google Apps Script, V8 runtime)
 *
 * Deploy: Deploy > New deployment > Web app
 *   - Execute as: Me
 *   - Who has access: Anyone
 *
 * หลักการความปลอดภัย:
 *   - ทุกการตรวจสิทธิ์ (Session, ดีลเลอร์ Approved, พนักงาน/แอดมินในแท็บ Staff) ทำที่ฝั่ง Server ทุก request
 *   - ไม่เชื่อค่าจากหน้าบ้าน: ชื่อ/รูป LINE มาจาก Session ที่ Server ยืนยันกับ LINE เอง, สิทธิ์แอดมินอ่านจากแท็บ Staff ทุกครั้ง
 *   - ค่าลับทั้งหมดเก็บใน Script Properties (Project Settings > Script properties) ไม่ hardcode ในหน้าเว็บ
 *
 * Script Properties:
 *   LINE_LOGIN_CHANNEL_ID      (จำเป็น) Channel ID ของ LINE Login
 *   LINE_LOGIN_CHANNEL_SECRET  (จำเป็น) Channel secret ของ LINE Login
 *   LINE_MESSAGING_TOKEN       (ไม่บังคับ) Channel access token ของ Messaging API สำหรับแจ้งเตือน
 *   SPREADSHEET_ID             (ไม่บังคับ) ถ้าไม่ใส่จะใช้ Spreadsheet ที่ผูกกับสคริปต์นี้
 *   IMAGE_FOLDER_ID            (จำเป็นสำหรับอัปโหลดรูป) Google Drive folder ID
 *   ALLOWED_REDIRECT_URIS      (แนะนำ) URL หน้าเว็บที่อนุญาตให้ใช้เป็น redirect_uri คั่นด้วย comma
 *   PUBLIC_APP_URL             (ไม่บังคับ) URL หน้าเว็บสำหรับแนบในข้อความแจ้งเตือน LINE
 *   BLOCKED_SG_CODES           (ไม่บังคับ) รหัส SG Finance+ ที่ห้ามใช้ลงทะเบียน คั่นด้วย comma
 *   BLOCKED_EMAILS             (ไม่บังคับ) อีเมลที่ห้ามใช้ลงทะเบียน คั่นด้วย comma
 *   WARNING_TEXT               (ไม่บังคับ) ข้อความแบนเนอร์สีแดงด้านบน
 */

var APP = {
  TZ: 'Asia/Bangkok',
  SESSION_TTL_SEC: 6 * 60 * 60,      // Session หมดอายุใน 6 ชม. (เท่ากับเพดาน CacheService พอดี)
  LOGIN_MAX_FAILS: 5,                // กรอกรหัสพนักงานผิดเกิน 5 ครั้ง
  LOGIN_LOCK_SEC: 15 * 60,           // ล็อก 15 นาที
  OAUTH_STATE_TTL_SEC: 10 * 60,
  HANDOFF_TTL_SEC: 120,              // โทเคนส่งต่อไปเปิดใน External Browser ใช้ได้ครั้งเดียวภายใน 2 นาที
  MAX_BODY_CHARS: 9 * 1024 * 1024,
  MAX_IMAGE_BYTES: 5 * 1024 * 1024,
  MAX_UPLOAD_ROWS: 5000,
  DATA_CACHE_TTL_SEC: 300,
  STALE_DAYS: 7,
  DOC_TITLE: 'Jaymart Wholesale & Stock — ใบราคาขายส่ง & สต็อกสินค้า',
  DEFAULT_WARNING: '**สำคัญ!! ต้อง Activate ทุกเครื่องที่มี Sell Out**'
};

// ค่าเริ่มต้นฝั่ง Server เท่านั้น (ไม่ถูกส่งไปหน้าเว็บ) — override ได้ด้วย Script Properties
var DEFAULT_BLOCKED_SG_CODES = ['C070009588'];
var DEFAULT_BLOCKED_EMAILS = ['jaymart1480.jmart@gmail.com'];

var SHEET = {
  OVERVIEW: 'ภาพรวม',
  STOCK: 'Stock',
  STAFF: 'Staff',
  DEALERS: 'Dealers',
  OVERRIDES: 'ModelOverrides',
  IMAGES: 'ModelImages',
  AUDIT: 'AuditLog'
};

var COLS = {
  DEALERS: ['LineUserId', 'LineName', 'LinePicture', 'RoleType', 'ShopName', 'SgFinanceUser', 'Phone', 'Email', 'EmployeeId', 'Status', 'RejectFields', 'RejectNote', 'CreatedAt', 'UpdatedAt'],
  STAFF: ['EmployeeId', 'Name', 'LineUserId', 'Active', 'BoundAt'],
  OVERVIEW: ['Brand', 'ModelDesc', 'Wholesale', 'RRP', 'Period'],
  STOCK: ['ItemCode', 'Brand', 'ModelName', 'Capacity', 'Color', 'Qty', 'UOM', 'RawDescription'],
  OVERRIDES: ['Brand', 'ModelKey', 'Wholesale', 'RRP', 'Note', 'UpdatedBy', 'UpdatedAt'],
  IMAGES: ['Brand', 'ModelKey', 'ImageUrl', 'UpdatedBy', 'UpdatedAt'],
  AUDIT: ['Time', 'LineUserId', 'Action', 'Result', 'Detail']
};

// ชื่อหัวคอลัมน์ที่ยอมรับ (รองรับชีตเดิมที่ใช้หัวคอลัมน์ภาษาไทย)
var COL_ALIASES = {
  LineUserId: ['lineuserid', 'lineuid', 'lineid', 'userid'],
  LineName: ['linename', 'ชื่อline', 'displayname'],
  LinePicture: ['linepicture', 'pictureurl', 'รูปline'],
  RoleType: ['roletype', 'role', 'สถานะผู้ลงทะเบียน', 'ประเภท'],
  ShopName: ['shopname', 'typedshopname', 'ชื่อร้าน', 'ชื่อร้านค้า'],
  SgFinanceUser: ['sgfinanceuser', 'sguser', 'usernamesgfinance+', 'sgfinance'],
  Phone: ['phone', 'เบอร์โทร', 'เบอร์โทรศัพท์', 'tel'],
  Email: ['email', 'อีเมล', 'e-mail'],
  EmployeeId: ['employeeid', 'empid', 'รหัสพนักงาน'],
  Status: ['status', 'สถานะ'],
  RejectFields: ['rejectfields'],
  RejectNote: ['rejectnote', 'หมายเหตุ'],
  CreatedAt: ['createdat', 'วันที่ลงทะเบียน', 'timestamp'],
  UpdatedAt: ['updatedat', 'อัปเดตล่าสุด'],
  Name: ['name', 'ชื่อ', 'ชื่อ-สกุล', 'ชื่อ-นามสกุล', 'ชื่อพนักงาน', 'fullname'],
  Active: ['active', 'ใช้งาน', 'enabled'],
  BoundAt: ['boundat'],
  Brand: ['brand', 'แบรนด์'],
  ModelDesc: ['modeldesc', 'model', 'รุ่น', 'รุ่นสินค้า'],
  Wholesale: ['wholesale', 'ราคาส่ง'],
  RRP: ['rrp', 'ราคาปกติ'],
  Period: ['period', 'ระยะเวลา'],
  ItemCode: ['itemcode'],
  ModelName: ['modelname'],
  Capacity: ['capacity', 'ความจุ'],
  Color: ['color', 'สี'],
  Qty: ['qty', 'จำนวน'],
  UOM: ['uom'],
  RawDescription: ['rawdescription', 'description'],
  ModelKey: ['modelkey'],
  Note: ['note', 'รายละเอียด'],
  ImageUrl: ['imageurl', 'url'],
  UpdatedBy: ['updatedby'],
  Time: ['time'],
  Action: ['action'],
  Result: ['result'],
  Detail: ['detail']
};

var STATUS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', REPLACED: 'Replaced' };
var ROLE = { OWNER: 'เจ้าของร้าน', SHOP_STAFF: 'พนักงานร้าน', AM: 'AM (สำหรับสาขา)' };
var REJECT_FIELD_KEYS = ['shopName', 'sgUser', 'phone', 'email'];

// ================= ROUTER =================
var ROUTES = {
  getLoginConfig:         { auth: 'none',     fn: apiGetLoginConfig_ },
  exchangeLineAuthCode:   { auth: 'none',     fn: apiExchangeLineAuthCode_ },
  redeemHandoffToken:     { auth: 'none',     fn: apiRedeemHandoffToken_ },
  checkDealerAccess:      { auth: 'session',  fn: apiCheckDealerAccess_ },
  lookupAmEmployee:       { auth: 'session',  fn: apiLookupAmEmployee_ },
  registerDealerRequest:  { auth: 'session',  fn: apiRegisterDealerRequest_ },
  createHandoffToken:     { auth: 'session',  fn: apiCreateHandoffToken_ },
  logout:                 { auth: 'session',  fn: apiLogout_ },
  getWholesaleData:       { auth: 'approved', fn: apiGetWholesaleData_ },
  saveModelOverride:      { auth: 'admin',    fn: apiSaveModelOverride_ },
  getDealerRegistrations: { auth: 'admin',    fn: apiGetDealerRegistrations_ },
  updateDealerStatus:     { auth: 'admin',    fn: apiUpdateDealerStatus_ },
  updateOverviewSheet:    { auth: 'admin',    fn: apiUpdateOverviewSheet_ },
  updateStockSheet:       { auth: 'admin',    fn: apiUpdateStockSheet_ },
  saveModelImage:         { auth: 'admin',    fn: apiSaveModelImage_ },
  uploadModelImageFile:   { auth: 'admin',    fn: apiUploadModelImageFile_ }
};

function doGet() {
  return json_({ ok: true, service: 'jaymart-wholesale-api' });
}

function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) || '';
  if (!raw || raw.length > APP.MAX_BODY_CHARS) {
    return json_({ ok: false, error: 'คำขอไม่ถูกต้อง หรือข้อมูลมีขนาดใหญ่เกินกำหนด' });
  }

  var req;
  try {
    req = JSON.parse(raw);
  } catch (err) {
    return json_({ ok: false, error: 'รูปแบบคำขอไม่ถูกต้อง' });
  }

  var action = typeof req.action === 'string' ? req.action : '';
  var route = Object.prototype.hasOwnProperty.call(ROUTES, action) ? ROUTES[action] : null;
  if (!route) return json_({ ok: false, error: 'ไม่รู้จักคำสั่งนี้' });

  var payload = (req.payload && typeof req.payload === 'object' && !Array.isArray(req.payload)) ? req.payload : {};
  var ctx = { action: action };

  try {
    if (route.auth !== 'none') {
      var sess = getSession_(req.sessionToken);
      if (!sess) {
        return json_({ ok: false, authError: true, error: 'เซสชันหมดอายุ (เกิน 6 ชั่วโมง) กรุณาเข้าสู่ระบบด้วย LINE ใหม่อีกครั้ง' });
      }
      ctx.session = sess;
      ctx.uid = sess.uid;
      ctx.sessionTokenHash = sess.tokenHash;
    }

    if (route.auth === 'admin') {
      var staff = findStaffByLineUid_(ctx.uid);
      if (!staff) {
        audit_(ctx.uid, action, 'DENIED', 'not staff');
        return json_({ ok: false, error: 'บัญชีนี้ไม่มีสิทธิ์ผู้ดูแล (ต้องผูกบัญชี LINE ในแท็บ Staff)' });
      }
      ctx.staff = staff;
    }

    if (route.auth === 'approved') {
      var staffA = findStaffByLineUid_(ctx.uid);
      if (!staffA) {
        var dealerA = findDealerByUid_(ctx.uid);
        if (!dealerA || dealerA.status !== STATUS.APPROVED) {
          return json_({ ok: false, error: 'บัญชีนี้ยังไม่ได้รับอนุมัติให้ดูใบราคา' });
        }
      }
    }

    return json_(route.fn(payload, ctx) || { ok: false, error: 'ไม่มีผลลัพธ์' });
  } catch (err) {
    console.error('[' + action + '] ' + (err && err.stack ? err.stack : err));
    return json_({ ok: false, error: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ================= CONFIG / UTIL =================
function prop_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

function setProps_(obj) {
  PropertiesService.getScriptProperties().setProperties(obj, false);
}

function listProp_(key, defaults) {
  var v = prop_(key);
  var list = v ? v.split(',') : (defaults || []);
  return list.map(function(s) { return String(s).trim(); }).filter(Boolean);
}

function sha256Hex_(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  return bytes.map(function(b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length === 1 ? '0' + v : v; }).join('');
}

function randomToken_() {
  // UUID v4 ของ Apps Script มาจาก SecureRandom — ต่อกัน 2 ชุด แล้ว hash ให้ได้ 64 hex
  return sha256Hex_(Utilities.getUuid() + Utilities.getUuid() + Date.now());
}

function cleanStr_(v, maxLen) {
  if (v === null || v === undefined) return '';
  var s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return s.length > maxLen ? s.substring(0, maxLen) : s;
}

function toNum_(v) {
  if (v === null || v === undefined || v === '') return NaN;
  if (typeof v === 'number') return v;
  var n = Number(String(v).replace(/[,\s฿]/g, ''));
  return isNaN(n) ? NaN : n;
}

// ป้องกัน Formula Injection ในชีต (ค่าขึ้นต้นด้วย = + - @) และบังคับเป็นข้อความ
function textCell_(v) {
  var s = String(v === null || v === undefined ? '' : v);
  if (!s) return '';
  if (/^[=+\-@\t\r]/.test(s) || /^[0-9][0-9\/\-.:\s]*$/.test(s)) return "'" + s;
  return s;
}

function safeHttpsUrl_(v) {
  var s = cleanStr_(v, 1000);
  return /^https:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
}

function fmtDate_(d, pattern) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return d ? String(d) : '';
  return Utilities.formatDate(d, APP.TZ, pattern || 'dd/MM/yyyy HH:mm');
}

function todayShort_() {
  return Utilities.formatDate(new Date(), APP.TZ, 'dd/MM/yy');
}

function periodToText_(v) {
  if (v instanceof Date) return fmtDate_(v, 'dd/MM/yy');
  return cleanStr_(v, 60);
}

function normBrand_(brand) {
  var b = String(brand || '').trim().toUpperCase();
  if (b === 'SAM' || b.indexOf('SAMSUNG') !== -1) return 'SAMSUNG';
  if (b === 'IPHONE' || b === 'IPAD' || b.indexOf('APPLE') !== -1) return 'APPLE';
  if (b.indexOf('OPPO') !== -1) return 'OPPO';
  if (b.indexOf('VIVO') !== -1) return 'VIVO';
  if (b.indexOf('XIAOMI') !== -1 || b.indexOf('REDMI') !== -1 || b.indexOf('POCO') !== -1) return 'XIAOMI';
  if (b.indexOf('REALME') !== -1) return 'REALME';
  if (b.indexOf('HONOR') !== -1) return 'HONOR';
  if (b.indexOf('INFINIX') !== -1) return 'INFINIX';
  if (b.indexOf('TECNO') !== -1) return 'TECNO';
  return b;
}

function normKey_(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9฀-๿]/g, '');
}

// คีย์สำหรับจับคู่รุ่นระหว่างใบราคากับสต็อก (ตัดชื่อแบรนด์นำหน้าและหน่วย GB)
function matchKey_(s) {
  var t = String(s || '').toUpperCase();
  t = t.replace(/^\s*(SAMSUNG|SAM|APPLE|OPPO|VIVO|REALME|XIAOMI|HONOR|INFINIX|TECNO)\s+/, '');
  t = t.replace(/(\d)\s*GB\b/g, '$1');
  return normKey_(t);
}

function isInactiveFlag_(v) {
  var s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  if (v === false) return true;
  return /^(n|no|false|0|inactive|disabled|ลาออก|ปิด|ระงับ|ยกเลิก)$/.test(s);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return { ok: false, error: 'ระบบกำลังบันทึกข้อมูลอื่นอยู่ กรุณาลองใหม่อีกครั้งในอีกสักครู่' };
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ================= SHEET TABLE HELPERS =================
function openSs_() {
  var id = prop_('SPREADSHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function normHeader_(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-()]/g, '');
}

function findCol_(headerRow, canonical) {
  var names = [normHeader_(canonical)].concat((COL_ALIASES[canonical] || []).map(normHeader_));
  for (var i = 0; i < headerRow.length; i++) {
    if (names.indexOf(normHeader_(headerRow[i])) !== -1) return i;
  }
  return -1;
}

function getTable_(name, cols) {
  var ss = openSs_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    sh.setFrozenRows(1);
  }

  var values = sh.getDataRange().getValues();
  var best = -1;
  var bestScore = 0;
  for (var r = 0; r < Math.min(values.length, 10); r++) {
    var score = 0;
    for (var c = 0; c < cols.length; c++) {
      if (findCol_(values[r], cols[c]) !== -1) score++;
    }
    if (score > bestScore) { best = r; bestScore = score; }
    if (score === cols.length) break;
  }

  if (bestScore === 0) {
    var isEmpty = values.length <= 1 && values[0].every(function(v) { return v === '' || v === null; });
    if (!isEmpty) throw new Error('Sheet "' + name + '" ไม่พบหัวคอลัมน์ที่รู้จัก');
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    values = sh.getDataRange().getValues();
    best = 0;
  }

  var header = values[best].slice();
  var idx = {};
  var added = false;
  cols.forEach(function(col) {
    var i = findCol_(header, col);
    if (i === -1) {
      i = header.length;
      sh.getRange(best + 1, i + 1).setValue(col);
      header.push(col);
      added = true;
    }
    idx[col] = i;
  });
  if (added) values = sh.getDataRange().getValues();

  var width = Math.max(header.length, values[0] ? values[0].length : 0);
  return {
    sheet: sh,
    idx: idx,
    width: width,
    firstDataRow: best + 2,
    rows: values.slice(best + 1)
  };
}

function cell_(t, row, col) {
  var i = t.idx[col];
  return (i === undefined || i < 0) ? '' : row[i];
}

function strCell_(t, row, col) {
  var v = cell_(t, row, col);
  return v === null || v === undefined ? '' : String(v).trim();
}

function setCell_(t, row, col, val) {
  row[t.idx[col]] = val;
}

function blankRow_(t) {
  var a = [];
  for (var i = 0; i < t.width; i++) a.push('');
  return a;
}

function padRow_(t, row) {
  var r = row.slice(0, t.width);
  while (r.length < t.width) r.push('');
  return r;
}

function writeRow_(t, rowIndex, row) {
  t.sheet.getRange(t.firstDataRow + rowIndex, 1, 1, t.width).setValues([padRow_(t, row)]);
  t.rows[rowIndex] = row;
}

function appendRow_(t, row) {
  t.sheet.getRange(t.firstDataRow + t.rows.length, 1, 1, t.width).setValues([padRow_(t, row)]);
  t.rows.push(row);
}

function replaceAllRows_(t, rows) {
  var sh = t.sheet;
  var lastRow = sh.getLastRow();
  if (lastRow >= t.firstDataRow) {
    sh.getRange(t.firstDataRow, 1, lastRow - t.firstDataRow + 1, Math.max(t.width, sh.getLastColumn())).clearContent();
  }
  if (rows.length) {
    sh.getRange(t.firstDataRow, 1, rows.length, t.width).setValues(rows.map(function(r) { return padRow_(t, r); }));
  }
  t.rows = rows;
}

function audit_(uid, action, result, detail) {
  try {
    var ss = openSs_();
    var sh = ss.getSheetByName(SHEET.AUDIT);
    if (!sh) {
      sh = ss.insertSheet(SHEET.AUDIT);
      sh.appendRow(COLS.AUDIT);
      sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), textCell_(uid || '-'), action, result, textCell_(cleanStr_(detail, 500))]);
  } catch (e) {
    console.error('audit failed: ' + e);
  }
}

// ================= LARGE CACHE (แบ่ง chunk) =================
function cachePutBig_(key, str, ttl) {
  var cache = CacheService.getScriptCache();
  var size = 25000; // ข้อความไทย UTF-8 3 bytes/ตัว → ต่ำกว่า 100KB ต่อ key
  var n = Math.ceil(str.length / size);
  if (n > 80) return;
  var m = {};
  for (var i = 0; i < n; i++) m[key + ':' + i] = str.substr(i * size, size);
  m[key + ':n'] = String(n);
  try { cache.putAll(m, ttl); } catch (e) { console.warn('cachePutBig_ failed: ' + e); }
}

function cacheGetBig_(key) {
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get(key + ':n'));
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(key + ':' + i);
  var got = cache.getAll(keys);
  var parts = [];
  for (var j = 0; j < n; j++) {
    if (got[keys[j]] === undefined || got[keys[j]] === null) return null;
    parts.push(got[keys[j]]);
  }
  return parts.join('');
}

function bumpDataVersion_() {
  setProps_({ DATA_VERSION: String(Date.now()) });
}

// ================= SESSION (หมดอายุ 6 ชม.) =================
function createSession_(profile, expMs) {
  var token = randomToken_();
  var now = Date.now();
  var exp = Math.min(expMs || (now + APP.SESSION_TTL_SEC * 1000), now + APP.SESSION_TTL_SEC * 1000);
  var data = {
    uid: profile.userId,
    name: cleanStr_(profile.displayName, 100),
    picture: safeHttpsUrl_(profile.pictureUrl),
    iat: now,
    exp: exp
  };
  var ttl = Math.max(60, Math.floor((exp - now) / 1000));
  CacheService.getScriptCache().put('sess:' + sha256Hex_(token), JSON.stringify(data), ttl);
  return { token: token, data: data };
}

function getSession_(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  var hash = sha256Hex_(token);
  var raw = CacheService.getScriptCache().get('sess:' + hash);
  if (!raw) return null;
  var data;
  try { data = JSON.parse(raw); } catch (e) { return null; }
  if (!data || !data.uid || !data.exp || Date.now() > data.exp) {
    CacheService.getScriptCache().remove('sess:' + hash);
    return null;
  }
  data.tokenHash = hash;
  return data;
}

function lineUserFromSession_(sess) {
  return { userId: sess.uid, displayName: sess.name, pictureUrl: sess.picture };
}

// ================= RATE LIMIT (ผิดเกิน 5 ครั้ง ล็อก 15 นาที) =================
function rlKey_(scope, id) {
  return 'rl:' + scope + ':' + sha256Hex_(String(id).toUpperCase()).substring(0, 40);
}

function getLockRemainingSec_(scope, id) {
  var until = Number(CacheService.getScriptCache().get(rlKey_(scope, id) + ':lock') || 0);
  var remain = Math.ceil((until - Date.now()) / 1000);
  return remain > 0 ? remain : 0;
}

function checkRateLimit_(pairs) {
  var maxRemain = 0;
  pairs.forEach(function(p) {
    if (p[1]) maxRemain = Math.max(maxRemain, getLockRemainingSec_(p[0], p[1]));
  });
  return maxRemain;
}

function registerFailure_(pairs) {
  var cache = CacheService.getScriptCache();
  var lock = LockService.getScriptLock();
  var locked = false;
  var attemptsLeft = APP.LOGIN_MAX_FAILS;
  lock.tryLock(5000);
  try {
    pairs.forEach(function(p) {
      if (!p[1]) return;
      var k = rlKey_(p[0], p[1]);
      var count = Number(cache.get(k + ':n') || 0) + 1;
      if (count >= APP.LOGIN_MAX_FAILS) {
        cache.put(k + ':lock', String(Date.now() + APP.LOGIN_LOCK_SEC * 1000), APP.LOGIN_LOCK_SEC);
        cache.remove(k + ':n');
        locked = true;
      } else {
        cache.put(k + ':n', String(count), APP.LOGIN_LOCK_SEC);
        attemptsLeft = Math.min(attemptsLeft, APP.LOGIN_MAX_FAILS - count);
      }
    });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
  return { locked: locked, attemptsLeft: locked ? 0 : attemptsLeft };
}

function clearFailures_(pairs) {
  var cache = CacheService.getScriptCache();
  pairs.forEach(function(p) {
    if (p[1]) cache.remove(rlKey_(p[0], p[1]) + ':n');
  });
}

function rateLimitedResponse_(remainSec) {
  var mins = Math.ceil(remainSec / 60);
  return {
    ok: false,
    rateLimited: true,
    retryAfterSec: remainSec,
    error: 'กรอกรหัสผิดเกิน ' + APP.LOGIN_MAX_FAILS + ' ครั้ง ระบบล็อกชั่วคราว กรุณาลองใหม่ในอีก ' + mins + ' นาที'
  };
}

// ================= LINE LOGIN =================
function apiGetLoginConfig_() {
  var channelId = prop_('LINE_LOGIN_CHANNEL_ID');
  if (!channelId) return { ok: false, error: 'ระบบยังไม่ได้ตั้งค่า LINE Login (LINE_LOGIN_CHANNEL_ID)' };
  var state = randomToken_().substring(0, 32);
  CacheService.getScriptCache().put('oauthstate:' + state, '1', APP.OAUTH_STATE_TTL_SEC);
  return { ok: true, channelId: channelId, state: state };
}

function isAllowedRedirectUri_(uri) {
  if (!/^https:\/\/[^\s?#]+$/i.test(uri)) return false;
  var allow = listProp_('ALLOWED_REDIRECT_URIS');
  if (!allow.length) return true; // LINE ตรวจ redirect_uri ซ้ำกับค่าที่ลงทะเบียนไว้อีกชั้น
  return allow.indexOf(uri) !== -1;
}

function apiExchangeLineAuthCode_(p) {
  var code = cleanStr_(p.code, 512);
  var redirectUri = cleanStr_(p.redirectUri, 500);
  var state = cleanStr_(p.state, 64);

  if (!code || !/^[A-Za-z0-9._~\-]+$/.test(code)) return { ok: false, error: 'รหัสยืนยันจาก LINE ไม่ถูกต้อง' };
  if (!isAllowedRedirectUri_(redirectUri)) return { ok: false, error: 'redirect_uri ไม่ได้รับอนุญาต' };

  var cache = CacheService.getScriptCache();
  if (!state || !/^[a-f0-9]{32}$/.test(state) || !cache.get('oauthstate:' + state)) {
    return { ok: false, error: 'คำขอเข้าสู่ระบบหมดอายุหรือไม่ถูกต้อง กรุณากดเข้าสู่ระบบใหม่' };
  }
  cache.remove('oauthstate:' + state); // ใช้ได้ครั้งเดียว (กัน CSRF / replay)

  var channelId = prop_('LINE_LOGIN_CHANNEL_ID');
  var secret = prop_('LINE_LOGIN_CHANNEL_SECRET');
  if (!channelId || !secret) return { ok: false, error: 'ระบบยังไม่ได้ตั้งค่า LINE Login' };

  var tokenResp = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/token', {
    method: 'post',
    payload: {
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: redirectUri,
      client_id: channelId,
      client_secret: secret
    },
    muteHttpExceptions: true
  });
  if (tokenResp.getResponseCode() !== 200) {
    audit_('', 'exchangeLineAuthCode', 'FAIL', 'token ' + tokenResp.getResponseCode());
    return { ok: false, error: 'LINE ปฏิเสธรหัสยืนยัน กรุณาเข้าสู่ระบบใหม่อีกครั้ง' };
  }
  var tokenJson = JSON.parse(tokenResp.getContentText());

  // ยืนยัน id_token กับ LINE ที่ฝั่ง Server (ตรวจ aud = channelId และ signature)
  var verifyResp = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: { id_token: tokenJson.id_token || '', client_id: channelId },
    muteHttpExceptions: true
  });
  if (verifyResp.getResponseCode() !== 200) {
    audit_('', 'exchangeLineAuthCode', 'FAIL', 'verify ' + verifyResp.getResponseCode());
    return { ok: false, error: 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ' };
  }
  var idInfo = JSON.parse(verifyResp.getContentText());
  if (!idInfo.sub || String(idInfo.aud) !== String(channelId)) {
    return { ok: false, error: 'ข้อมูลยืนยันตัวตนไม่ถูกต้อง' };
  }

  var profile = {
    userId: String(idInfo.sub),
    displayName: idInfo.name || 'ผู้ใช้งาน LINE',
    pictureUrl: idInfo.picture || ''
  };
  var sess = createSession_(profile);
  audit_(profile.userId, 'login', 'OK', profile.displayName);

  return {
    ok: true,
    sessionToken: sess.token,
    expiresAt: sess.data.exp,
    lineUser: lineUserFromSession_(sess.data),
    access: buildAccessResponse_(profile.userId)
  };
}

function apiCreateHandoffToken_(p, ctx) {
  var token = randomToken_();
  CacheService.getScriptCache().put('handoff:' + sha256Hex_(token), JSON.stringify({
    uid: ctx.session.uid,
    name: ctx.session.name,
    picture: ctx.session.picture,
    exp: ctx.session.exp
  }), APP.HANDOFF_TTL_SEC);
  return { ok: true, handoffToken: token, expiresInSec: APP.HANDOFF_TTL_SEC };
}

function apiRedeemHandoffToken_(p) {
  var token = cleanStr_(p.handoffToken, 64);
  if (!/^[a-f0-9]{64}$/.test(token)) return { ok: false, error: 'ลิงก์เปิดเบราว์เซอร์ไม่ถูกต้อง' };
  var cache = CacheService.getScriptCache();
  var key = 'handoff:' + sha256Hex_(token);
  var raw = cache.get(key);
  cache.remove(key); // ใช้ได้ครั้งเดียว
  if (!raw) return { ok: false, error: 'ลิงก์หมดอายุแล้ว กรุณาเข้าสู่ระบบด้วย LINE' };
  var h = JSON.parse(raw);
  if (!h.exp || Date.now() > h.exp) return { ok: false, error: 'เซสชันเดิมหมดอายุแล้ว กรุณาเข้าสู่ระบบด้วย LINE' };

  // Session ใหม่ไม่ต่ออายุเกินของเดิม (ยังคงหมดอายุภายใน 6 ชม. นับจากล็อกอินจริง)
  var sess = createSession_({ userId: h.uid, displayName: h.name, pictureUrl: h.picture }, h.exp);
  audit_(h.uid, 'handoff', 'OK', '');
  return {
    ok: true,
    sessionToken: sess.token,
    expiresAt: sess.data.exp,
    lineUser: lineUserFromSession_(sess.data),
    access: buildAccessResponse_(h.uid)
  };
}

function apiLogout_(p, ctx) {
  CacheService.getScriptCache().remove('sess:' + ctx.sessionTokenHash);
  return { ok: true };
}

// ================= STAFF / DEALER LOOKUP =================
function staffFromRow_(t, row, i) {
  return {
    rowIndex: i,
    employeeId: strCell_(t, row, 'EmployeeId'),
    name: strCell_(t, row, 'Name'),
    lineUserId: strCell_(t, row, 'LineUserId'),
    active: !isInactiveFlag_(cell_(t, row, 'Active'))
  };
}

function findStaffByLineUid_(uid) {
  if (!uid) return null;
  var t = getTable_(SHEET.STAFF, COLS.STAFF);
  for (var i = 0; i < t.rows.length; i++) {
    var s = staffFromRow_(t, t.rows[i], i);
    if (s.active && s.employeeId && s.lineUserId === uid) return s;
  }
  return null;
}

function findStaffByEmployeeId_(t, empId) {
  var target = String(empId || '').trim().toUpperCase();
  if (!target) return null;
  for (var i = 0; i < t.rows.length; i++) {
    var s = staffFromRow_(t, t.rows[i], i);
    if (s.active && s.employeeId.toUpperCase() === target) return s;
  }
  return null;
}

function parseList_(v) {
  return String(v || '').split(',').map(function(s) { return s.trim(); }).filter(function(s) {
    return REJECT_FIELD_KEYS.indexOf(s) !== -1;
  });
}

function dealerFromRow_(t, row, i) {
  var created = cell_(t, row, 'CreatedAt');
  var updated = cell_(t, row, 'UpdatedAt');
  var roleType = strCell_(t, row, 'RoleType');
  var empId = strCell_(t, row, 'EmployeeId');
  var ts = (updated instanceof Date ? updated.getTime() : 0) || (created instanceof Date ? created.getTime() : 0);
  return {
    rowIndex: i,
    lineUserId: strCell_(t, row, 'LineUserId'),
    lineName: strCell_(t, row, 'LineName'),
    linePicture: safeHttpsUrl_(cell_(t, row, 'LinePicture')),
    roleType: roleType,
    typedShopName: strCell_(t, row, 'ShopName'),
    sgFinanceUser: roleType === ROLE.AM ? (empId || strCell_(t, row, 'SgFinanceUser')) : strCell_(t, row, 'SgFinanceUser'),
    phone: strCell_(t, row, 'Phone'),
    email: strCell_(t, row, 'Email'),
    employeeId: empId,
    status: strCell_(t, row, 'Status') || STATUS.PENDING,
    rejectFields: parseList_(cell_(t, row, 'RejectFields')),
    rejectNote: strCell_(t, row, 'RejectNote'),
    createdAt: fmtDate_(created),
    updatedAt: fmtDate_(updated),
    sortTs: ts,
    rowOrder: i
  };
}

function publicDealer_(d) {
  if (!d) return null;
  var out = {};
  ['lineUserId', 'lineName', 'linePicture', 'roleType', 'typedShopName', 'sgFinanceUser', 'phone', 'email',
   'status', 'rejectFields', 'rejectNote', 'createdAt', 'updatedAt', 'sortTs', 'rowOrder'].forEach(function(k) { out[k] = d[k]; });
  return out;
}

function findDealerInTable_(t, uid) {
  var found = null;
  for (var i = 0; i < t.rows.length; i++) {
    if (strCell_(t, t.rows[i], 'LineUserId') === uid) found = dealerFromRow_(t, t.rows[i], i);
  }
  return found;
}

function findDealerByUid_(uid) {
  if (!uid) return null;
  return findDealerInTable_(getTable_(SHEET.DEALERS, COLS.DEALERS), uid);
}

function buildAccessResponse_(uid) {
  var staff = findStaffByLineUid_(uid);
  var dealer = findDealerByUid_(uid);
  if (staff) {
    return {
      ok: true,
      isAdmin: true,
      adminName: staff.name || staff.employeeId,
      status: STATUS.APPROVED,
      dealer: dealer ? publicDealer_(dealer) : { typedShopName: 'AM: ' + (staff.name || staff.employeeId), roleType: ROLE.AM },
      wholesaleData: buildWholesaleData_()
    };
  }
  if (!dealer) return { ok: true, isAdmin: false, status: 'unregistered', dealer: null };
  var res = { ok: true, isAdmin: false, status: dealer.status, dealer: publicDealer_(dealer) };
  if (dealer.status === STATUS.APPROVED) res.wholesaleData = buildWholesaleData_();
  return res;
}

function apiCheckDealerAccess_(p, ctx) {
  return buildAccessResponse_(ctx.uid);
}

// ================= AM EMPLOYEE LOOKUP (Login ด้วยรหัสพนักงาน) =================
function isValidEmpIdFormat_(empId) {
  return /^[A-Za-z0-9._\-]{2,30}$/.test(empId);
}

function apiLookupAmEmployee_(p, ctx) {
  var empId = cleanStr_(p.employeeId, 40);
  var rlPairs = [['uid', ctx.uid], ['emp', empId]];
  var remain = checkRateLimit_(rlPairs);
  if (remain > 0) return rateLimitedResponse_(remain);

  var staff = isValidEmpIdFormat_(empId) ? findStaffByEmployeeId_(getTable_(SHEET.STAFF, COLS.STAFF), empId) : null;
  if (!staff) {
    var f = registerFailure_(rlPairs);
    audit_(ctx.uid, 'lookupAmEmployee', 'FAIL', empId);
    if (f.locked) return rateLimitedResponse_(APP.LOGIN_LOCK_SEC);
    return { ok: false, error: 'ไม่พบรหัสพนักงานนี้ในระบบ (เหลือโอกาสอีก ' + f.attemptsLeft + ' ครั้ง)' };
  }

  clearFailures_(rlPairs);
  return {
    ok: true,
    employeeId: empId,
    name: staff.name || staff.employeeId,
    hasExistingLine: Boolean(staff.lineUserId && staff.lineUserId !== ctx.uid)
  };
}

// ================= DEALER REGISTRATION =================
function apiRegisterDealerRequest_(p, ctx) {
  var roleType = cleanStr_(p.roleType, 40);
  if ([ROLE.OWNER, ROLE.SHOP_STAFF, ROLE.AM].indexOf(roleType) === -1) {
    return { ok: false, error: 'สถานะผู้ลงทะเบียนไม่ถูกต้อง' };
  }
  if (roleType === ROLE.AM) return registerAm_(p, ctx);
  return registerDealer_(p, ctx, roleType);
}

function registerAm_(p, ctx) {
  var empId = cleanStr_(p.employeeId, 40);
  var rlPairs = [['uid', ctx.uid], ['emp', empId]];
  var remain = checkRateLimit_(rlPairs);
  if (remain > 0) return rateLimitedResponse_(remain);

  var result = withLock_(function() {
    var staffT = getTable_(SHEET.STAFF, COLS.STAFF);
    var staff = isValidEmpIdFormat_(empId) ? findStaffByEmployeeId_(staffT, empId) : null;
    if (!staff) return { notFound: true };

    var dealersT = getTable_(SHEET.DEALERS, COLS.DEALERS);
    var existing = findDealerInTable_(dealersT, ctx.uid);
    if (existing && existing.roleType === ROLE.AM && existing.employeeId &&
        existing.employeeId.toUpperCase() !== staff.employeeId.toUpperCase() && existing.status !== STATUS.REPLACED) {
      return { ok: false, error: 'บัญชี LINE นี้ผูกกับรหัสพนักงานอื่นแล้ว ไม่สามารถลงซ้ำได้' };
    }

    var now = new Date();
    var row = existing ? dealersT.rows[existing.rowIndex].slice() : blankRow_(dealersT);
    setCell_(dealersT, row, 'LineUserId', textCell_(ctx.uid));
    setCell_(dealersT, row, 'LineName', textCell_(ctx.session.name));
    setCell_(dealersT, row, 'LinePicture', ctx.session.picture);
    setCell_(dealersT, row, 'RoleType', ROLE.AM);
    setCell_(dealersT, row, 'ShopName', textCell_('AM: ' + (staff.name || staff.employeeId)));
    setCell_(dealersT, row, 'SgFinanceUser', textCell_(staff.employeeId));
    setCell_(dealersT, row, 'EmployeeId', textCell_(staff.employeeId));
    setCell_(dealersT, row, 'RejectFields', '');
    setCell_(dealersT, row, 'RejectNote', '');
    setCell_(dealersT, row, 'UpdatedAt', now);
    if (!existing) setCell_(dealersT, row, 'CreatedAt', now);

    if (staff.lineUserId && staff.lineUserId !== ctx.uid) {
      // ขอเปลี่ยนเครื่อง / บัญชี LINE → ต้องรอแอดมินอนุมัติ
      setCell_(dealersT, row, 'Status', STATUS.PENDING);
      if (existing) writeRow_(dealersT, existing.rowIndex, row); else appendRow_(dealersT, row);
      return { ok: true, status: STATUS.PENDING, isDeviceSwitch: true, staff: staff };
    }

    if (!staff.lineUserId) {
      var sRow = staffT.rows[staff.rowIndex].slice();
      setCell_(staffT, sRow, 'LineUserId', textCell_(ctx.uid));
      setCell_(staffT, sRow, 'BoundAt', now);
      writeRow_(staffT, staff.rowIndex, sRow);
    }
    setCell_(dealersT, row, 'Status', STATUS.APPROVED);
    if (existing) writeRow_(dealersT, existing.rowIndex, row); else appendRow_(dealersT, row);
    return { ok: true, status: STATUS.APPROVED, staff: staff };
  });

  if (result.notFound) {
    var f = registerFailure_(rlPairs);
    audit_(ctx.uid, 'registerAm', 'FAIL', empId);
    if (f.locked) return rateLimitedResponse_(APP.LOGIN_LOCK_SEC);
    return { ok: false, error: 'ไม่พบรหัสพนักงานนี้ในระบบ (เหลือโอกาสอีก ' + f.attemptsLeft + ' ครั้ง)' };
  }
  if (!result.ok) return result;

  clearFailures_(rlPairs);
  audit_(ctx.uid, 'registerAm', result.status, empId);

  if (result.isDeviceSwitch) {
    notifyAdmins_('📱 คำขอเปลี่ยนเครื่อง/บัญชี LINE ของ AM: ' + (result.staff.name || result.staff.employeeId) +
      ' (' + result.staff.employeeId + ') รออนุมัติ' + appLink_('?tab=dealers'));
    return { ok: true, status: STATUS.PENDING, isDeviceSwitch: true, dealer: publicDealer_(findDealerByUid_(ctx.uid)) };
  }

  var access = buildAccessResponse_(ctx.uid);
  access.status = STATUS.APPROVED;
  return access;
}

function registerDealer_(p, ctx, roleType) {
  if (roleType === ROLE.SHOP_STAFF && p.staffConsent !== true) {
    return { ok: false, error: 'กรุณาติ๊กยืนยันว่าเป็นพนักงานของร้านค้าดังกล่าวจริง' };
  }

  var input = {
    shopName: cleanStr_(p.typedShopName, 120),
    sgUser: cleanStr_(p.sgFinanceUser, 40).toUpperCase(),
    phone: cleanStr_(p.phone, 30),
    email: cleanStr_(p.email, 120).toLowerCase()
  };

  return withLock_(function() {
    var t = getTable_(SHEET.DEALERS, COLS.DEALERS);
    var existing = findDealerInTable_(t, ctx.uid);

    if (existing && existing.status === STATUS.APPROVED) {
      return { ok: false, error: 'บัญชีนี้ได้รับอนุมัติแล้ว ไม่ต้องลงทะเบียนซ้ำ' };
    }
    if (existing && existing.roleType === ROLE.AM) {
      return { ok: false, error: 'บัญชี AM ที่ลงทะเบียนแล้วไม่สามารถแก้ไขหรือลงซ้ำได้' };
    }

    // ถูกตีกลับบางช่อง → Server บังคับให้แก้ได้เฉพาะช่องที่แอดมินระบุ (ไม่เชื่อการล็อกฝั่งหน้าเว็บ)
    if (existing && existing.status === STATUS.REJECTED && existing.rejectFields.length) {
      var current = { shopName: existing.typedShopName, sgUser: existing.sgFinanceUser, phone: existing.phone, email: existing.email };
      REJECT_FIELD_KEYS.forEach(function(k) {
        if (existing.rejectFields.indexOf(k) === -1) input[k] = current[k];
      });
      roleType = existing.roleType || roleType;
    }

    var err = validateDealerInput_(input);
    if (err) return { ok: false, error: err };

    var now = new Date();
    var row = existing ? t.rows[existing.rowIndex].slice() : blankRow_(t);
    setCell_(t, row, 'LineUserId', textCell_(ctx.uid));
    setCell_(t, row, 'LineName', textCell_(ctx.session.name));
    setCell_(t, row, 'LinePicture', ctx.session.picture);
    setCell_(t, row, 'RoleType', roleType);
    setCell_(t, row, 'ShopName', textCell_(input.shopName));
    setCell_(t, row, 'SgFinanceUser', textCell_(input.sgUser));
    setCell_(t, row, 'Phone', textCell_(input.phone));
    setCell_(t, row, 'Email', textCell_(input.email));
    setCell_(t, row, 'Status', STATUS.PENDING);
    setCell_(t, row, 'RejectFields', '');
    setCell_(t, row, 'RejectNote', '');
    setCell_(t, row, 'UpdatedAt', now);
    if (!existing) setCell_(t, row, 'CreatedAt', now);

    if (existing) writeRow_(t, existing.rowIndex, row); else appendRow_(t, row);
    var saved = findDealerInTable_(t, ctx.uid);

    audit_(ctx.uid, 'registerDealer', STATUS.PENDING, input.shopName);
    notifyAdmins_('🆕 ดีลเลอร์ลงทะเบียน/แก้ไขข้อมูลรออนุมัติ: ' + input.shopName + ' (' + roleType + ')' + appLink_('?tab=dealers'));
    return { ok: true, status: STATUS.PENDING, dealer: publicDealer_(saved) };
  });
}

function validateDealerInput_(d) {
  if (!d.shopName) return 'กรุณากรอกชื่อร้านค้า';
  if (!/^(JAY|JNW)[A-Z0-9]{3,30}$/.test(d.sgUser)) return 'Username SG Finance+ ต้องขึ้นต้นด้วย JAY หรือ JNW เท่านั้น';
  var blockedSg = listProp_('BLOCKED_SG_CODES', DEFAULT_BLOCKED_SG_CODES).map(function(s) { return s.toUpperCase(); });
  if (blockedSg.indexOf(d.sgUser.replace(/\s+/g, '')) !== -1) return 'รบกวนใส่รหัส SG Finance+ (รหัสที่ท่านระบุเป็นรหัส Samsung Finance+ สาขา)';
  var digits = d.phone.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 12) return 'เบอร์โทรศัพท์ไม่ถูกต้อง';
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(d.email)) return 'รูปแบบอีเมลไม่ถูกต้อง';
  var blockedEmails = listProp_('BLOCKED_EMAILS', DEFAULT_BLOCKED_EMAILS).map(function(s) { return s.toLowerCase(); });
  if (blockedEmails.indexOf(d.email.replace(/\s+/g, '')) !== -1) return 'กรุณาใช้อีเมลร้านค้าหรืออีเมลส่วนตัวของท่าน (อีเมลนี้เป็นอีเมลของสาขา)';
  return '';
}

// ================= ADMIN: DEALER APPROVALS =================
function apiGetDealerRegistrations_() {
  var t = getTable_(SHEET.DEALERS, COLS.DEALERS);
  var list = [];
  for (var i = 0; i < t.rows.length; i++) {
    if (!strCell_(t, t.rows[i], 'LineUserId')) continue;
    list.push(publicDealer_(dealerFromRow_(t, t.rows[i], i)));
  }
  return { ok: true, dealers: list };
}

function apiUpdateDealerStatus_(p, ctx) {
  var uid = cleanStr_(p.lineUserId, 64);
  var newStatus = cleanStr_(p.newStatus, 20);
  if (!/^U[0-9a-f]{32}$/.test(uid)) return { ok: false, error: 'LINE User ID ไม่ถูกต้อง' };
  if ([STATUS.APPROVED, STATUS.REJECTED].indexOf(newStatus) === -1) return { ok: false, error: 'สถานะไม่ถูกต้อง' };
  if (uid === ctx.uid) return { ok: false, error: 'ไม่สามารถเปลี่ยนสถานะบัญชีของตัวเองได้' };

  var rejectFields = Array.isArray(p.rejectFields)
    ? p.rejectFields.map(String).filter(function(k) { return REJECT_FIELD_KEYS.indexOf(k) !== -1; })
    : [];
  var rejectNote = cleanStr_(p.rejectNote, 300);

  var result = withLock_(function() {
    var t = getTable_(SHEET.DEALERS, COLS.DEALERS);
    var d = findDealerInTable_(t, uid);
    if (!d) return { ok: false, error: 'ไม่พบรายการลงทะเบียนนี้' };

    var now = new Date();
    var row = t.rows[d.rowIndex].slice();

    if (d.roleType === ROLE.AM && newStatus === STATUS.APPROVED) {
      var staffT = getTable_(SHEET.STAFF, COLS.STAFF);
      var staff = findStaffByEmployeeId_(staffT, d.employeeId || d.sgFinanceUser);
      if (!staff) return { ok: false, error: 'ไม่พบรหัสพนักงานนี้ในแท็บ Staff แล้ว' };
      var oldUid = staff.lineUserId;
      var sRow = staffT.rows[staff.rowIndex].slice();
      setCell_(staffT, sRow, 'LineUserId', textCell_(uid));
      setCell_(staffT, sRow, 'BoundAt', now);
      writeRow_(staffT, staff.rowIndex, sRow);
      // บัญชีเดิมเสียสิทธิ์ทันที เพราะทุก request ตรวจแท็บ Staff ใหม่เสมอ
      if (oldUid && oldUid !== uid) {
        var old = findDealerInTable_(t, oldUid);
        if (old) {
          var oRow = t.rows[old.rowIndex].slice();
          setCell_(t, oRow, 'Status', STATUS.REPLACED);
          setCell_(t, oRow, 'UpdatedAt', now);
          writeRow_(t, old.rowIndex, oRow);
        }
      }
    }

    setCell_(t, row, 'Status', newStatus);
    setCell_(t, row, 'RejectFields', newStatus === STATUS.REJECTED ? rejectFields.join(',') : '');
    setCell_(t, row, 'RejectNote', newStatus === STATUS.REJECTED ? textCell_(rejectNote) : '');
    setCell_(t, row, 'UpdatedAt', now);
    writeRow_(t, d.rowIndex, row);
    return { ok: true, dealer: d };
  });
  if (!result.ok) return result;

  audit_(ctx.uid, 'updateDealerStatus', newStatus, uid + ' ' + rejectFields.join(','));
  bumpDataVersion_();

  if (newStatus === STATUS.APPROVED) {
    pushLineMessage_(uid, '✅ บัญชีของท่านได้รับอนุมัติให้ดูใบราคาขายส่ง Jaymart แล้ว' + appLink_(''));
  } else {
    var labels = { shopName: 'ชื่อร้านค้า', sgUser: 'Username SG Finance+', phone: 'เบอร์โทรศัพท์', email: 'อีเมล' };
    var fieldText = rejectFields.map(function(k) { return labels[k]; }).join(', ');
    pushLineMessage_(uid, '⚠️ คำขอลงทะเบียนยังไม่ผ่านการอนุมัติ' +
      (fieldText ? '\nกรุณาแก้ไข: ' + fieldText : '') +
      (rejectNote ? '\nหมายเหตุ: ' + rejectNote : '') + appLink_('?action=edit'));
  }
  return { ok: true };
}

// ================= WHOLESALE DATA (ราคาส่ง / ราคาปลีก / สต็อก / โปรฯ) =================
function apiGetWholesaleData_() {
  return buildWholesaleData_();
}

function buildWholesaleData_() {
  var cacheKey = 'wd:' + (prop_('DATA_VERSION') || '0');
  var cached = cacheGetBig_(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (e) {}
  }

  var props = PropertiesService.getScriptProperties().getProperties();
  var ovT = getTable_(SHEET.OVERVIEW, COLS.OVERVIEW);
  var stT = getTable_(SHEET.STOCK, COLS.STOCK);
  var orT = getTable_(SHEET.OVERRIDES, COLS.OVERRIDES);
  var imT = getTable_(SHEET.IMAGES, COLS.IMAGES);

  var overrides = {};
  orT.rows.forEach(function(r) {
    var k = normKey_(strCell_(orT, r, 'ModelKey'));
    if (!k) return;
    var w = toNum_(cell_(orT, r, 'Wholesale'));
    var rrp = toNum_(cell_(orT, r, 'RRP'));
    overrides[normBrand_(strCell_(orT, r, 'Brand')) + '|' + k] = {
      wholesale: w > 0 ? w : 0,
      rrp: rrp > 0 ? rrp : 0,
      note: strCell_(orT, r, 'Note')
    };
  });

  var modelImages = [];
  var imgByBrand = {};
  imT.rows.forEach(function(r) {
    var url = safeHttpsUrl_(cell_(imT, r, 'ImageUrl'));
    var key = strCell_(imT, r, 'ModelKey');
    if (!url || !key) return;
    var brand = strCell_(imT, r, 'Brand');
    var nb = normBrand_(brand);
    modelImages.push({ brand: brand, modelKey: key, imageUrl: url });
    (imgByBrand[nb] = imgByBrand[nb] || []).push({ k: normKey_(key), url: url });
  });

  function findImage(brand, text) {
    var list = imgByBrand[normBrand_(brand)] || imgByBrand[''] || [];
    var k = normKey_(text);
    var best = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].k === k) return list[i].url;
      if (list[i].k.length >= 3 && k.indexOf(list[i].k) !== -1 && (!best || list[i].k.length > best.k.length)) best = list[i];
    }
    return best ? best.url : '';
  }

  var products = [];
  var brands = [];
  var seenBrand = {};
  var productIndex = {};
  ovT.rows.forEach(function(r) {
    var brand = strCell_(ovT, r, 'Brand');
    var model = strCell_(ovT, r, 'ModelDesc');
    var w = toNum_(cell_(ovT, r, 'Wholesale'));
    if (!brand || !model || !(w > 0)) return;
    var rrp = toNum_(cell_(ovT, r, 'RRP'));
    var nb = normBrand_(brand);
    var o = overrides[nb + '|' + normKey_(model)];
    if (!seenBrand[brand]) { seenBrand[brand] = true; brands.push(brand); }
    var p = {
      brand: brand,
      modelDesc: model,
      wholesale: (o && o.wholesale > 0) ? o.wholesale : w,
      rrp: (o && o.rrp > 0) ? o.rrp : (rrp > 0 ? rrp : 0),
      period: periodToText_(cell_(ovT, r, 'Period')),
      note: o ? o.note : '',
      hasOverride: Boolean(o),
      imageUrl: findImage(brand, model),
      stockTotal: 0,
      stockColors: []
    };
    products.push(p);
    var mk = nb + '|' + matchKey_(model);
    if (!productIndex[mk]) productIndex[mk] = p;
  });

  var groups = {};
  var groupOrder = [];
  stT.rows.forEach(function(r) {
    var qty = toNum_(cell_(stT, r, 'Qty'));
    if (!(qty > 0)) return;
    var modelName = strCell_(stT, r, 'ModelName');
    var capacity = strCell_(stT, r, 'Capacity');
    if (!modelName) return;
    var brand = normBrand_(strCell_(stT, r, 'Brand'));
    var color = strCell_(stT, r, 'Color') || 'ไม่ระบุสี';
    var displayName = (modelName + ' ' + capacity).trim();
    var gk = brand + '|' + normKey_(displayName);
    var g = groups[gk];
    if (!g) {
      g = groups[gk] = { brand: brand, displayName: displayName, totalQty: 0, colorMap: {}, colors: [] };
      groupOrder.push(gk);
    }
    g.totalQty += qty;
    if (!g.colorMap[color]) {
      g.colorMap[color] = { color: color, qty: 0 };
      g.colors.push(g.colorMap[color]);
    }
    g.colorMap[color].qty += qty;
  });

  var stockGroups = groupOrder.map(function(gk) {
    var g = groups[gk];
    var mk = g.brand + '|' + matchKey_(g.displayName);
    var product = productIndex[mk];
    if (!product) {
      var gKey = matchKey_(g.displayName);
      if (gKey.length >= 4) {
        for (var i = 0; i < products.length; i++) {
          if (normBrand_(products[i].brand) !== g.brand) continue;
          var pKey = matchKey_(products[i].modelDesc);
          if (pKey.length >= 4 && (pKey.indexOf(gKey) !== -1 || gKey.indexOf(pKey) !== -1)) { product = products[i]; break; }
        }
      }
    }
    var out = {
      brand: g.brand,
      displayName: g.displayName,
      totalQty: g.totalQty,
      colors: g.colors,
      inWholesale: Boolean(product),
      wholesale: 0,
      rrp: 0,
      note: '',
      hasOverride: false,
      imageUrl: ''
    };
    if (product) {
      product.stockTotal += g.totalQty;
      g.colors.forEach(function(c) {
        var ex = product.stockColors.filter(function(x) { return x.color === c.color; })[0];
        if (ex) ex.qty += c.qty; else product.stockColors.push({ color: c.color, qty: c.qty });
      });
      out.wholesale = product.wholesale;
      out.rrp = product.rrp;
      out.note = product.note;
      out.hasOverride = product.hasOverride;
      out.imageUrl = product.imageUrl;
    } else {
      var o = overrides[g.brand + '|' + normKey_(g.displayName)];
      if (o) {
        out.wholesale = o.wholesale;
        out.rrp = o.rrp;
        out.note = o.note;
        out.hasOverride = true;
      }
      out.imageUrl = findImage(g.brand, g.displayName);
    }
    return out;
  });

  var lastUploadIso = props.LAST_UPLOAD_ISO || '';
  var isStale = false;
  if (lastUploadIso) {
    var diffDays = (Date.now() - new Date(lastUploadIso).getTime()) / 86400000;
    isStale = diffDays >= APP.STALE_DAYS;
  }

  var data = {
    ok: true,
    docTitle: APP.DOC_TITLE,
    docDate: props.DOC_DATE || '',
    uploadedDate: props.UPLOADED_DATE || '',
    lastUploadIso: lastUploadIso,
    isStale7Days: isStale,
    warningText: props.WARNING_TEXT || APP.DEFAULT_WARNING,
    brands: brands,
    products: products,
    modelImages: modelImages,
    hasStockData: stockGroups.length > 0,
    stockUploadedDate: props.STOCK_UPLOADED_DATE || '',
    stockPrintedDate: props.STOCK_PRINTED_DATE || '',
    stockGroups: stockGroups
  };
  data.missingImagesSummary = computeMissingImages_(products, stockGroups);

  cachePutBig_(cacheKey, JSON.stringify(data), APP.DATA_CACHE_TTL_SEC);
  return data;
}

function computeMissingImages_(products, stockGroups) {
  var seen = {};
  var byBrand = {};
  function add(brand, model, hasImg) {
    var b = normBrand_(brand);
    var key = b + '||' + String(model).toLowerCase();
    if (!b || !model || seen[key]) return;
    seen[key] = true;
    if (hasImg) return;
    if (!byBrand[b]) byBrand[b] = { brand: b, count: 0, models: [] };
    byBrand[b].count++;
    byBrand[b].models.push(model);
  }
  products.forEach(function(p) { add(p.brand, p.modelDesc, p.imageUrl); });
  stockGroups.forEach(function(g) { if (!g.inWholesale && g.totalQty > 0) add(g.brand, g.displayName, g.imageUrl); });
  var list = Object.keys(byBrand).map(function(k) { return byBrand[k]; }).sort(function(a, b) { return b.count - a.count; });
  return { totalMissing: list.reduce(function(a, x) { return a + x.count; }, 0), brands: list };
}

// ================= ADMIN: UPLOAD (MERGE ตามแบรนด์ ไม่ทับแบรนด์อื่น) =================
/**
 * แทนที่เฉพาะแถวของแบรนด์ที่อยู่ในไฟล์ที่อัปโหลด แบรนด์อื่นคงไว้ตามเดิม
 * แถวใหม่ถูกวางตรงตำแหน่งแบรนด์เดิม (ลำดับแบรนด์ไม่เปลี่ยน) แบรนด์ใหม่ต่อท้าย
 */
function mergeRowsByBrand_(t, newRowsByBrand, brandOf) {
  var placed = {};
  var existingBrands = {};
  var out = [];
  t.rows.forEach(function(r) {
    var b = brandOf(r);
    if (!b) {
      if (r.some(function(v) { return v !== '' && v !== null; })) out.push(r);
      return;
    }
    existingBrands[b] = true;
    if (!newRowsByBrand[b]) { out.push(r); return; }
    if (!placed[b]) {
      placed[b] = true;
      Array.prototype.push.apply(out, newRowsByBrand[b]);
    }
  });
  var newBrands = [];
  Object.keys(newRowsByBrand).forEach(function(b) {
    if (!placed[b]) Array.prototype.push.apply(out, newRowsByBrand[b]);
    if (!existingBrands[b]) newBrands.push(b);
  });
  replaceAllRows_(t, out);
  return { newBrands: newBrands, totalRows: out.length };
}

function apiUpdateOverviewSheet_(p, ctx) {
  var ep = (p.excelPayload && typeof p.excelPayload === 'object') ? p.excelPayload : {};
  var items = Array.isArray(ep.items) ? ep.items : [];
  if (!items.length) return { ok: false, error: 'ไม่พบรายการสินค้าในไฟล์' };
  if (items.length > APP.MAX_UPLOAD_ROWS) return { ok: false, error: 'จำนวนรายการเกิน ' + APP.MAX_UPLOAD_ROWS + ' แถว' };

  var dedupe = {};
  var order = [];
  items.forEach(function(it) {
    if (!it || typeof it !== 'object') return;
    var brand = cleanStr_(it.brand, 60);
    var model = cleanStr_(it.modelDesc, 200);
    var w = toNum_(it.wholesale);
    var rrp = toNum_(it.rrp);
    if (!brand || !model || !(w > 0) || w > 1e7) return;
    if (!(rrp >= 0) || rrp > 1e7) rrp = 0;
    var key = normBrand_(brand) + '|' + normKey_(model);
    if (!dedupe[key]) order.push(key);
    dedupe[key] = { brand: brand, modelDesc: model, wholesale: w, rrp: rrp, period: cleanStr_(it.period, 60) };
  });
  if (!order.length) return { ok: false, error: 'ไม่พบรายการที่ถูกต้อง (ต้องมี Brand, MODEL_DESC และราคาส่ง > 0)' };

  var docDate = /^\d{2}\/\d{2}\/\d{2}$/.test(String(ep.docDate || '')) ? ep.docDate : todayShort_();

  var result = withLock_(function() {
    var t = getTable_(SHEET.OVERVIEW, COLS.OVERVIEW);
    var byBrand = {};
    order.forEach(function(key) {
      var it = dedupe[key];
      var row = blankRow_(t);
      setCell_(t, row, 'Brand', textCell_(it.brand));
      setCell_(t, row, 'ModelDesc', textCell_(it.modelDesc));
      setCell_(t, row, 'Wholesale', it.wholesale);
      setCell_(t, row, 'RRP', it.rrp || '');
      setCell_(t, row, 'Period', textCell_(it.period));
      var nb = normBrand_(it.brand);
      (byBrand[nb] = byBrand[nb] || []).push(row);
    });
    var merged = mergeRowsByBrand_(t, byBrand, function(r) {
      var b = strCell_(t, r, 'Brand');
      return b ? normBrand_(b) : '';
    });
    setProps_({
      DOC_DATE: docDate,
      UPLOADED_DATE: todayShort_(),
      LAST_UPLOAD_ISO: new Date().toISOString()
    });
    bumpDataVersion_();
    return { ok: true, mergedBrands: Object.keys(byBrand), newBrands: merged.newBrands, totalRows: merged.totalRows };
  });
  if (!result.ok) return result;

  audit_(ctx.uid, 'updateOverviewSheet', 'OK', order.length + ' rows; brands=' + result.mergedBrands.join(','));

  var notifiedCount = 0;
  if (ep.notifyDealers !== false) {
    notifiedCount = notifyApprovedDealers_('📢 อัปเดตใบราคาขายส่ง Jaymart ชุดวันที่ ' + docDate +
      '\nแบรนด์: ' + result.mergedBrands.join(', ') + appLink_(''));
  }

  var data = buildWholesaleData_();
  return {
    ok: true,
    count: order.length,
    totalRows: result.totalRows,
    mergedBrands: result.mergedBrands,
    newBrands: result.newBrands,
    notifiedCount: notifiedCount,
    missingImagesSummary: data.missingImagesSummary
  };
}

function apiUpdateStockSheet_(p, ctx) {
  var sp = (p.stockPayload && typeof p.stockPayload === 'object') ? p.stockPayload : {};
  var items = Array.isArray(sp.items) ? sp.items : [];
  if (!items.length) return { ok: false, error: 'ไม่พบรายการสต็อก' };
  if (items.length > APP.MAX_UPLOAD_ROWS) return { ok: false, error: 'จำนวนรายการเกิน ' + APP.MAX_UPLOAD_ROWS + ' แถว' };

  var clean = [];
  var totalUnits = 0;
  items.forEach(function(it) {
    if (!it || typeof it !== 'object') return;
    var qty = Math.floor(toNum_(it.qty));
    var modelName = cleanStr_(it.modelName, 200);
    var brand = normBrand_(cleanStr_(it.brand, 60));
    if (!(qty > 0) || qty > 100000 || !modelName || !brand) return;
    totalUnits += qty;
    clean.push({
      itemCode: cleanStr_(it.itemCode, 30).replace(/\D/g, ''),
      brand: brand,
      modelName: modelName,
      capacity: cleanStr_(it.capacity, 30),
      color: cleanStr_(it.color, 80),
      qty: qty,
      uom: cleanStr_(it.uom, 20),
      rawDescription: cleanStr_(it.rawDescription, 300)
    });
  });
  if (!clean.length) return { ok: false, error: 'ไม่พบรายการสต็อกที่ถูกต้อง' };

  var printedDate = cleanStr_(sp.printedDate, 30);
  if (printedDate && !/^[0-9\/:\s]+$/.test(printedDate)) printedDate = '';

  var result = withLock_(function() {
    var t = getTable_(SHEET.STOCK, COLS.STOCK);
    var byBrand = {};
    clean.forEach(function(it) {
      var row = blankRow_(t);
      setCell_(t, row, 'ItemCode', textCell_(it.itemCode));
      setCell_(t, row, 'Brand', textCell_(it.brand));
      setCell_(t, row, 'ModelName', textCell_(it.modelName));
      setCell_(t, row, 'Capacity', textCell_(it.capacity));
      setCell_(t, row, 'Color', textCell_(it.color));
      setCell_(t, row, 'Qty', it.qty);
      setCell_(t, row, 'UOM', textCell_(it.uom));
      setCell_(t, row, 'RawDescription', textCell_(it.rawDescription));
      (byBrand[it.brand] = byBrand[it.brand] || []).push(row);
    });
    var merged = mergeRowsByBrand_(t, byBrand, function(r) {
      var b = strCell_(t, r, 'Brand');
      return b ? normBrand_(b) : '';
    });
    setProps_({
      STOCK_PRINTED_DATE: printedDate,
      STOCK_UPLOADED_DATE: fmtDate_(new Date(), 'dd/MM/yyyy HH:mm')
    });
    bumpDataVersion_();
    return { ok: true, mergedBrands: Object.keys(byBrand), newBrands: merged.newBrands, totalRows: merged.totalRows };
  });
  if (!result.ok) return result;

  audit_(ctx.uid, 'updateStockSheet', 'OK', clean.length + ' rows; brands=' + result.mergedBrands.join(','));
  var data = buildWholesaleData_();
  return {
    ok: true,
    count: clean.length,
    totalUnits: totalUnits,
    totalRows: result.totalRows,
    mergedBrands: result.mergedBrands,
    newBrands: result.newBrands,
    missingImagesSummary: data.missingImagesSummary
  };
}

// ================= ADMIN: OVERRIDES / IMAGES =================
function upsertByBrandKey_(t, brand, modelKey, buildRow, removeIfTrue) {
  var nb = normBrand_(brand);
  var nk = normKey_(modelKey);
  var found = -1;
  for (var i = 0; i < t.rows.length; i++) {
    if (normBrand_(strCell_(t, t.rows[i], 'Brand')) === nb && normKey_(strCell_(t, t.rows[i], 'ModelKey')) === nk) found = i;
  }
  if (removeIfTrue) {
    if (found !== -1) t.sheet.deleteRow(t.firstDataRow + found);
    return;
  }
  var row = found !== -1 ? t.rows[found].slice() : blankRow_(t);
  buildRow(row);
  if (found !== -1) writeRow_(t, found, row); else appendRow_(t, row);
}

function apiSaveModelOverride_(p, ctx) {
  var brand = cleanStr_(p.brand, 60);
  var modelKey = cleanStr_(p.modelKey, 200);
  if (!modelKey) return { ok: false, error: 'ไม่พบชื่อรุ่น' };
  var w = p.wholesale === '' || p.wholesale === null || p.wholesale === undefined ? 0 : toNum_(p.wholesale);
  var rrp = p.rrp === '' || p.rrp === null || p.rrp === undefined ? 0 : toNum_(p.rrp);
  if (isNaN(w) || w < 0 || w > 1e7 || isNaN(rrp) || rrp < 0 || rrp > 1e7) return { ok: false, error: 'ราคาไม่ถูกต้อง' };
  var note = cleanStr_(String(p.note || '').replace(/\r\n/g, '\n'), 500);
  var isClear = !(w > 0) && !(rrp > 0) && !note;

  var res = withLock_(function() {
    var t = getTable_(SHEET.OVERRIDES, COLS.OVERRIDES);
    upsertByBrandKey_(t, brand, modelKey, function(row) {
      setCell_(t, row, 'Brand', textCell_(brand));
      setCell_(t, row, 'ModelKey', textCell_(modelKey));
      setCell_(t, row, 'Wholesale', w > 0 ? w : '');
      setCell_(t, row, 'RRP', rrp > 0 ? rrp : '');
      setCell_(t, row, 'Note', textCell_(note));
      setCell_(t, row, 'UpdatedBy', textCell_(ctx.staff.employeeId));
      setCell_(t, row, 'UpdatedAt', new Date());
    }, isClear);
    bumpDataVersion_();
    return { ok: true, cleared: isClear };
  });
  if (res.ok) audit_(ctx.uid, 'saveModelOverride', isClear ? 'CLEAR' : 'OK', brand + ' ' + modelKey);
  return res;
}

function saveImageRow_(brand, modelKey, url, ctx) {
  return withLock_(function() {
    var t = getTable_(SHEET.IMAGES, COLS.IMAGES);
    upsertByBrandKey_(t, brand, modelKey, function(row) {
      setCell_(t, row, 'Brand', textCell_(brand));
      setCell_(t, row, 'ModelKey', textCell_(modelKey));
      setCell_(t, row, 'ImageUrl', url);
      setCell_(t, row, 'UpdatedBy', textCell_(ctx.staff.employeeId));
      setCell_(t, row, 'UpdatedAt', new Date());
    }, false);
    bumpDataVersion_();
    return { ok: true, imageUrl: url };
  });
}

function apiSaveModelImage_(p, ctx) {
  var brand = cleanStr_(p.brand, 60);
  var modelKey = cleanStr_(p.modelKey, 200);
  var url = safeHttpsUrl_(p.imageUrl);
  if (!modelKey) return { ok: false, error: 'กรุณากรอกชื่อรุ่น' };
  if (!url) return { ok: false, error: 'ลิงก์รูปภาพต้องขึ้นต้นด้วย https://' };
  var res = saveImageRow_(brand, modelKey, url, ctx);
  if (res.ok) audit_(ctx.uid, 'saveModelImage', 'OK', brand + ' ' + modelKey);
  return res;
}

function apiUploadModelImageFile_(p, ctx) {
  var brand = cleanStr_(p.brand, 60);
  var modelKey = cleanStr_(p.modelKey, 200);
  if (!modelKey) return { ok: false, error: 'กรุณากรอกชื่อรุ่น' };
  var folderId = prop_('IMAGE_FOLDER_ID');
  if (!folderId) return { ok: false, error: 'ยังไม่ได้ตั้งค่าโฟลเดอร์เก็บรูป (IMAGE_FOLDER_ID)' };

  var m = String(p.base64DataUrl || '').match(/^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+\/=]+)$/);
  if (!m) return { ok: false, error: 'รองรับเฉพาะไฟล์รูป PNG, JPG, WEBP, GIF' };
  if (m[2].length * 0.75 > APP.MAX_IMAGE_BYTES) return { ok: false, error: 'ไฟล์รูปใหญ่เกิน 5MB' };

  var bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > APP.MAX_IMAGE_BYTES) return { ok: false, error: 'ไฟล์รูปใหญ่เกิน 5MB' };
  var ext = m[1].split('/')[1].replace('jpeg', 'jpg');
  var safeName = (normBrand_(brand) + '_' + modelKey).replace(/[^A-Za-z0-9฀-๿._\-]+/g, '_').substring(0, 80) + '_' + Date.now() + '.' + ext;

  var file = DriveApp.getFolderById(folderId).createFile(Utilities.newBlob(bytes, m[1], safeName));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var url = 'https://lh3.googleusercontent.com/d/' + file.getId();

  var res = saveImageRow_(brand, modelKey, url, ctx);
  if (res.ok) audit_(ctx.uid, 'uploadModelImageFile', 'OK', brand + ' ' + modelKey + ' ' + file.getId());
  return res;
}

// ================= LINE MESSAGING (Token อยู่ฝั่ง Server เท่านั้น) =================
function appLink_(query) {
  var base = prop_('PUBLIC_APP_URL');
  return base ? '\n' + base + (query || '') : '';
}

function lineApiPost_(path, body) {
  var token = prop_('LINE_MESSAGING_TOKEN');
  if (!token) return false;
  try {
    var resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/' + path, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      console.warn('LINE ' + path + ' ' + resp.getResponseCode() + ': ' + resp.getContentText().substring(0, 300));
      return false;
    }
    return true;
  } catch (e) {
    console.warn('LINE ' + path + ' failed: ' + e);
    return false;
  }
}

function pushLineMessage_(uid, text) {
  if (!/^U[0-9a-f]{32}$/.test(uid)) return false;
  return lineApiPost_('push', { to: uid, messages: [{ type: 'text', text: String(text).substring(0, 4900) }] });
}

function multicastLine_(uids, text) {
  var valid = uids.filter(function(u) { return /^U[0-9a-f]{32}$/.test(u); });
  var sent = 0;
  for (var i = 0; i < valid.length; i += 500) {
    var chunk = valid.slice(i, i + 500);
    if (lineApiPost_('multicast', { to: chunk, messages: [{ type: 'text', text: String(text).substring(0, 4900) }] })) sent += chunk.length;
  }
  return sent;
}

function notifyAdmins_(text) {
  var t = getTable_(SHEET.STAFF, COLS.STAFF);
  var uids = {};
  t.rows.forEach(function(r, i) {
    var s = staffFromRow_(t, r, i);
    if (s.active && s.lineUserId) uids[s.lineUserId] = true;
  });
  return multicastLine_(Object.keys(uids), text);
}

function notifyApprovedDealers_(text) {
  var t = getTable_(SHEET.DEALERS, COLS.DEALERS);
  var uids = {};
  t.rows.forEach(function(r) {
    if (strCell_(t, r, 'Status') === STATUS.APPROVED) {
      var u = strCell_(t, r, 'LineUserId');
      if (u) uids[u] = true;
    }
  });
  return multicastLine_(Object.keys(uids), text);
}
