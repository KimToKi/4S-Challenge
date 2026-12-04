// To Do List: กดส่งคำสั่ง 4S จากหน้าเว็บ (เปิดผ่าน LIFF ใน LINE) แทนการพิมพ์ในกลุ่ม
// - ตัวตนผู้ใช้ยืนยันด้วย LINE ID token (LIFF) เท่านั้น
// - คำสั่งถูกประมวลผลด้วย handleEvent ตัวเดียวกับในกลุ่ม จึงได้กติกาคะแนน/จำกัดรายวัน/คิวรูปเหมือนเดิม
// - ทุกครั้งที่กดส่ง (หลายรายการ) จะรวมผลเป็นข้อความเดียว push เข้ากลุ่มทันที
// - คำสั่งที่ต้องมีรูปหลักฐาน ผู้ใช้ยังต้องส่งรูปในกลุ่มตามลำดับเหมือนเดิม
const axios = require('axios');
const {
  CUMULATIVE_RANKING_START_MONTH,
  getFiscalYearRange,
  getEventsSinceMonth,
  supabase,
  dbReady,
  resolveDatabaseUrl,
  shouldUseSsl,
  localDateKey,
  monthKey,
  sumUserMonth,
  safeGetDisplayName,
  takeWebReplies,
  handleEvent,
  push,
  buildDmHistory
} = require('./logic');

const COMMAND_CATALOG = [
  { command: '/ppv', label: 'รายงาน PV สินค้า', category: 'S1', points: '600 PV +1 · ถึง 15,000 PV', photo: true,
    input: { required: true, placeholder: 'จำนวน PV เช่น 600 ยอดเดือนนี้', pattern: '^\\d+(\\.\\d{1,2})?(\\s|$)' } },
  { command: '/s1', label: 'นำเสนอสินค้าให้รายชื่อใหม่', category: 'S1', points: '+1', photo: true, mission: true },
  { command: '/for', label: 'โทรเช็ค FORM', category: 'S2', points: '+1 ต่อสาย', photo: true,
    input: { required: true, placeholder: 'จำนวนสาย เช่น 5', pattern: '^\\d+(\\s|$)' } },
  { command: '/opp online', label: 'คนใหม่เข้าระบบออนไลน์', category: 'S2', points: '+1', photo: true },
  { command: '/opp onsite', label: 'คนใหม่เข้าระบบ onsite', category: 'S2', points: '+2', photo: true, mission: true },
  { command: '/abo', label: 'คนใหม่สมัครนักธุรกิจ', category: 'S2', points: '+5', photo: true },
  { command: '/m', label: 'คนใหม่สมัครสมาชิก', category: 'S2', points: '+1', photo: true },
  { command: '/s2', label: 'สปอนเซอร์เล่า Business Model', category: 'S2', points: '+1', photo: true, mission: true },
  { command: '/pin', label: 'มูฟพินเพิ่ม', category: 'S3', points: 'ตามพิน',
    input: { required: true, placeholder: 'เช่น 3% 6% Elite TP+' } },
  { command: '/link', label: 'ส่ง Link พัฒนาตัวเอง', category: 'S4', points: '+0.5' },
  { command: '/book', label: 'อ่านหนังสือ ≥ 10 หน้า', category: 'S4', points: '+0.5 / วัน', daily: true,
    input: { required: false, placeholder: 'จำนวนหน้า เช่น 10', pattern: '^(\\d+)?' } },
  { command: '/product', label: 'ใช้สินค้า', category: 'S4', points: '+0.1 / วัน', daily: true },
  { command: '/ct', label: 'เข้าประชุม Center / Beyond', category: 'S4', points: '+1 / วัน', daily: true },
  { command: '/follow', label: 'โทรติดตาม DL / ลูกค้า', category: 'S4', points: '+1' },
  { command: '/hm', label: 'นัดคนเข้า HM / เล่า HM', category: 'S4', points: '+1' },
  { command: '/s4', label: 'อัปเดตงาน / ปรึกษาอัปไลน์', category: 'S4', points: '+1', photo: true },
  { command: '/dm', label: 'ทบทวนเป้าหมายรายวัน', category: 'S4', points: '+1 / วัน', photo: true, daily: true }
];
const CATALOG_BY_COMMAND = new Map(COMMAND_CATALOG.map((item) => [item.command, item]));

const MAX_SLOTS = 8;
const MAX_ITEMS_PER_SLOT = 20;
const MAX_SUBMIT_ITEMS = 10;
const MAX_TEXT_LENGTH = 200;

const DEFAULT_PLAN = {
  slots: [
    { id: 'morning', label: 'เช้า', icon: '🌅', time: '07:00', items: [
      { id: 'm1', command: '/product', text: '' },
      { id: 'm2', command: '/book', text: '10' },
      { id: 'm3', command: '/link', text: '' }
    ] },
    { id: 'noon', label: 'กลางวัน', icon: '☀️', time: '12:00', items: [
      { id: 'n1', command: '/s1', text: '' },
      { id: 'n2', command: '/for', text: '' },
      { id: 'n3', command: '/follow', text: '' }
    ] },
    { id: 'evening', label: 'ค่ำ', icon: '🌙', time: '20:00', items: [
      { id: 'e1', command: '/s4', text: '' },
      { id: 'e2', command: '/dm', text: '' }
    ] }
  ]
};

// ---------- Auth (LIFF ID token) ----------
const tokenCache = new Map();

async function verifyLineIdToken(idToken) {
  const channelId = process.env.LINE_LOGIN_CHANNEL_ID;
  if (!channelId) throw Object.assign(new Error('ยังไม่ได้ตั้งค่า LINE_LOGIN_CHANNEL_ID'), { status: 503 });
  const cached = tokenCache.get(idToken);
  if (cached && cached.exp * 1000 > Date.now()) return cached;
  try {
    const { data } = await axios.post(
      'https://api.line.me/oauth2/v2.1/verify',
      new URLSearchParams({ id_token: idToken, client_id: channelId }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 8000 }
    );
    if (!data?.sub) throw new Error('missing sub');
    const user = { userId: data.sub, name: data.name || '', picture: data.picture || '', exp: Number(data.exp) || 0 };
    if (tokenCache.size > 500) tokenCache.clear();
    tokenCache.set(idToken, user);
    return user;
  } catch (err) {
    throw Object.assign(new Error('เซสชัน LINE หมดอายุหรือไม่ถูกต้อง กรุณาเปิดหน้านี้จาก LINE ใหม่'), { status: 401 });
  }
}

async function requireLineUser(req) {
  const header = String(req.get('authorization') || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) throw Object.assign(new Error('กรุณาเข้าสู่ระบบด้วย LINE'), { status: 401 });
  return verifyLineIdToken(match[1].trim());
}

// ---------- Plan storage ----------
let todoTableReady = null;

async function ensureTodoPlansTable() {
  await dbReady;
  const check = await supabase.from('todo_plans').select('user_id', { head: true, count: 'exact' }).limit(1);
  if (!check.error) return;
  const connectionString = resolveDatabaseUrl();
  if (!connectionString) {
    throw new Error('Supabase table "todo_plans" is missing. Run npm run init-db or apply schema.sql');
  }
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString,
    ...(shouldUseSsl(connectionString) ? { ssl: { rejectUnauthorized: false } } : {})
  });
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.todo_plans (
        user_id TEXT PRIMARY KEY,
        plan TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
  } finally {
    await pool.end().catch(() => {});
  }
}

function todoReady() {
  if (!todoTableReady) {
    todoTableReady = ensureTodoPlansTable().catch((err) => {
      todoTableReady = null;
      throw err;
    });
  }
  return todoTableReady;
}

function cleanText(value, max = MAX_TEXT_LENGTH) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_CUSTOM_TITLE = 80;
const CHECK_KEEP_DAYS = 62;

// แผน 1 วัน: ช่วงเวลา + รายการ (คำสั่ง 4S หรือ "งานส่วนตัว" ที่ไม่นับคะแนน) + Priority 1 รายการ
function sanitizeDayPlan(input) {
  const slots = Array.isArray(input?.slots) ? input.slots.slice(0, MAX_SLOTS) : [];
  const day = {
    slots: slots.map((slot, slotIndex) => ({
      id: cleanText(slot?.id, 40) || `slot-${slotIndex}`,
      label: cleanText(slot?.label, 40) || `ช่วงที่ ${slotIndex + 1}`,
      icon: cleanText(slot?.icon, 8) || '🕒',
      time: TIME_RE.test(String(slot?.time)) ? String(slot.time) : '09:00',
      items: (Array.isArray(slot?.items) ? slot.items : [])
        .filter((item) => item?.custom ? cleanText(item?.title, MAX_CUSTOM_TITLE) : CATALOG_BY_COMMAND.has(item?.command))
        .slice(0, MAX_ITEMS_PER_SLOT)
        .map((item, itemIndex) => {
          const base = { id: cleanText(item?.id, 40) || `${slotIndex}-${itemIndex}` };
          if (TIME_RE.test(String(item?.time))) base.time = String(item.time);
          if (item.custom) return { ...base, custom: true, title: cleanText(item.title, MAX_CUSTOM_TITLE) };
          return { ...base, command: item.command, text: cleanText(item?.text) };
        })
    }))
  };
  const ids = new Set(day.slots.flatMap((slot) => slot.items.map((item) => item.id)));
  if (ids.has(cleanText(input?.priority, 40))) day.priority = cleanText(input.priority, 40);
  return day;
}

// แผนหลัก (ใช้ทุกวัน) + แผนเฉพาะวันในสัปดาห์ week["0".."6"] (0 = อาทิตย์)
function sanitizePlan(input) {
  const plan = sanitizeDayPlan(input);
  const week = {};
  for (let dow = 0; dow < 7; dow++) {
    const day = input?.week?.[String(dow)];
    if (day && Array.isArray(day.slots)) week[String(dow)] = sanitizeDayPlan(day);
  }
  if (Object.keys(week).length) plan.week = week;
  return plan;
}

function sanitizeChecks(input) {
  const checks = {};
  const keys = Object.keys(input || {}).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)).sort().slice(-CHECK_KEEP_DAYS);
  for (const key of keys) {
    const ids = Array.isArray(input[key]) ? [...new Set(input[key].map((id) => cleanText(id, 40)).filter(Boolean))].slice(0, 100) : [];
    if (ids.length) checks[key] = ids;
  }
  return checks;
}

async function loadPlanRow(userId) {
  await todoReady();
  const { data, error } = await supabase.from('todo_plans').select('plan').eq('user_id', userId).maybeSingle();
  if (error) throw new Error(error.message || 'Failed to load to-do plan');
  if (!data?.plan) return null;
  try { return JSON.parse(data.plan); } catch (_) { return null; }
}

async function writePlanRow(userId, plan, checks) {
  const { error } = await supabase.from('todo_plans').upsert({
    user_id: userId,
    plan: JSON.stringify({ ...plan, checks }),
    updated_at: new Date().toISOString()
  });
  if (error) throw new Error(error.message || 'Failed to save to-do plan');
}

async function loadPlan(userId) {
  const raw = await loadPlanRow(userId);
  if (!raw) return { plan: DEFAULT_PLAN, isDefault: true, checks: {} };
  return { plan: sanitizePlan(raw), isDefault: false, checks: sanitizeChecks(raw.checks) };
}

async function savePlan(userId, plan) {
  const raw = await loadPlanRow(userId);
  const clean = sanitizePlan(plan);
  await writePlanRow(userId, clean, sanitizeChecks(raw?.checks));
  return clean;
}

// ติ๊กงานส่วนตัว (ไม่นับคะแนน ไม่ส่งเข้ากลุ่ม) เก็บไว้รายวัน
async function setCustomCheck(userId, itemId, done) {
  const id = cleanText(itemId, 40);
  if (!id) throw Object.assign(new Error('ไม่พบรายการ'), { status: 400 });
  const raw = await loadPlanRow(userId);
  const plan = raw ? sanitizePlan(raw) : DEFAULT_PLAN;
  const checks = sanitizeChecks(raw?.checks);
  const today = localDateKey();
  const set = new Set(checks[today] || []);
  if (done) set.add(id); else set.delete(id);
  checks[today] = [...set];
  await writePlanRow(userId, plan, sanitizeChecks(checks));
  return checks[today];
}

// ---------- Today status ----------
async function getTodayStatus(userId) {
  await dbReady;
  const today = localDateKey();
  const since = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
  const [eventsResult, pendingResult] = await Promise.all([
    supabase.from('events').select('command, detail, points, timestamp')
      .eq('user_id', userId).gte('timestamp', since).order('timestamp', { ascending: true }),
    supabase.from('pending').select('metadata, created_at')
      .eq('user_id', userId).eq('date_key', today).order('created_at', { ascending: true })
  ]);
  if (eventsResult.error) throw new Error(eventsResult.error.message || 'Failed to load today events');
  if (pendingResult.error) throw new Error(pendingResult.error.message || 'Failed to load pending photos');

  const done = {};
  let todayPoints = 0;
  const byCategory = { S1: 0, S2: 0, S3: 0, S4: 0 };
  for (const row of eventsResult.data || []) {
    if (localDateKey(new Date(row.timestamp)) !== today) continue;
    todayPoints += Number(row.points || 0);
    const command = String(row.command || '').trim().toLowerCase();
    const category = CATALOG_BY_COMMAND.get(command)?.category;
    if (category in byCategory) byCategory[category] += Number(row.points || 0);
    if (command === '/ppv' && !String(row.detail || '').startsWith('pv:')) continue;
    done[command] = (done[command] || 0) + 1;
  }
  const pendingPhotos = (pendingResult.data || []).map((entry) => {
    try {
      const metadata = typeof entry.metadata === 'string' ? JSON.parse(entry.metadata) : (entry.metadata || {});
      return metadata.scoreCommand || metadata.command || null;
    } catch (_) {
      return null;
    }
  }).filter(Boolean);
  for (const key of Object.keys(byCategory)) byCategory[key] = Math.round(byCategory[key] * 100) / 100;
  return { date: today, done, pendingPhotos, todayPoints: Math.round(todayPoints * 100) / 100, byCategory };
}

// คะแนนสะสมปีบัญชี (ใช้กำหนดธีมตาม Level ในหน้า To Do เหมือนหน้า Profile)
async function getFiscalPoints(userId) {
  const fiscalYear = getFiscalYearRange(monthKey());
  const events = await getEventsSinceMonth(fiscalYear.startMonth, userId, fiscalYear.endMonth);
  const points = events.reduce((total, event) => total + Number(event.points || 0), 0);
  return { points: Math.round(points * 100) / 100, fiscalYearLabel: fiscalYear.label };
}

// สตรีค /dm: ใช้ buildDmHistory จาก logic.js ร่วมกับหน้า Profile
async function getDmHistory(userId) {
  return buildDmHistory(await getEventsSinceMonth(CUMULATIVE_RANKING_START_MONTH, userId));
}

// ---------- Submit ----------
function webGroupId() {
  return process.env.LINE_GROUP_ID
    || (/^C/.test(process.env.LINE_TARGET_ID || '') ? process.env.LINE_TARGET_ID : '');
}

function webGroupSource(userId) {
  const groupId = webGroupId();
  return groupId ? { type: 'group', groupId, userId } : { type: 'user', userId };
}

function formatPointsText(value) {
  const num = Math.round(Number(value || 0) * 100) / 100;
  return String(num);
}

// ข้อความสรุปที่ส่งเข้ากลุ่มทุกครั้งที่กดส่งจากหน้า To Do: ชื่อ + คะแนนแต่ละคำสั่ง + คะแนนวันนี้/เดือนนี้
function buildSubmitSummary({ name, accepted, todayPoints, monthTotal }) {
  const lines = [`📝 To Do List · ${name}`];
  for (const result of accepted) {
    const label = `${result.command}${result.text ? ` ${result.text}` : ''}`;
    lines.push(result.status === 'recorded'
      ? `✅ ${label} · +${formatPointsText(result.points)}`
      : `📸 ${label} · รอรูปหลักฐาน`);
  }
  const added = accepted
    .filter((result) => result.status === 'recorded')
    .reduce((sum, result) => sum + Number(result.points || 0), 0);
  if (added > 0) lines.push(`➕ ครั้งนี้ +${formatPointsText(added)} คะแนน`);
  if (todayPoints != null) lines.push(`⭐ ${name} วันนี้ได้ ${formatPointsText(todayPoints)} คะแนน`);
  if (monthTotal != null) lines.push(`💎 คะแนนสะสมเดือนนี้: ${formatPointsText(monthTotal)} คะแนน`);
  const notices = [...new Set(accepted.flatMap((result) => result.notices || []))];
  lines.push(...notices);
  const queued = accepted.filter((result) => result.status === 'queued');
  if (queued.length) {
    lines.push(`📷 ${name} ส่งรูปหลักฐานในกลุ่มอีก ${queued.length} รูป ตามลำดับ: ${queued.map((result) => result.command).join(' → ')}`);
  }
  return lines.join('\n');
}

async function submitCommands(user, rawItems) {
  const items = (Array.isArray(rawItems) ? rawItems : []).slice(0, MAX_SUBMIT_ITEMS).map((item) => ({
    command: String(item?.command || ''),
    text: cleanText(item?.text)
  }));
  if (!items.length) throw Object.assign(new Error('ยังไม่ได้เลือกคำสั่ง'), { status: 400 });

  const results = [];
  for (const [index, item] of items.entries()) {
    const catalogItem = CATALOG_BY_COMMAND.get(item.command);
    if (!catalogItem) {
      results.push({ ...item, status: 'rejected', message: 'ไม่รู้จักคำสั่งนี้' });
      continue;
    }
    if (catalogItem.input?.required && !item.text) {
      results.push({ ...item, status: 'rejected', message: `กรุณากรอก ${catalogItem.input.placeholder}` });
      continue;
    }
    const replyToken = `web:${Date.now()}:${index}:${Math.random().toString(36).slice(2)}`;
    const evt = {
      fromWeb: true,
      type: 'message',
      replyToken,
      message: { type: 'text', id: `web-${Date.now()}-${index}`, text: `${item.command} ${item.text}`.trim() },
      source: webGroupSource(user.userId)
    };
    try {
      await handleEvent(evt);
    } catch (err) {
      console.error('To-do submit error:', err?.message || err);
      takeWebReplies(replyToken);
      results.push({ ...item, status: 'rejected', message: 'บันทึกไม่สำเร็จ กรุณาลองใหม่' });
      continue;
    }
    const replies = takeWebReplies(replyToken);
    const status = evt.webQueued ? 'queued' : evt.webRecorded ? 'recorded' : 'rejected';
    results.push({
      ...item,
      status,
      points: evt.webRecorded?.points ?? null,
      message: (replies[0] || '').split('\n')[0],
      notices: replies.flatMap((text) => text.split('\n').slice(1))
        .filter((line) => line.trim() && !line.startsWith('💎'))
    });
  }

  const accepted = results.filter((result) => result.status !== 'rejected');
  let pushed = false;
  if (accepted.length) {
    const displayName = await safeGetDisplayName(user.userId, webGroupSource(user.userId)).catch(() => null);
    const name = (displayName && displayName !== 'คุณ') ? displayName : (user.name || 'สมาชิก');
    const [todayStatus, monthTotal] = await Promise.all([
      getTodayStatus(user.userId).catch(() => null),
      sumUserMonth(user.userId, monthKey()).catch(() => null)
    ]);
    const text = buildSubmitSummary({ name, accepted, todayPoints: todayStatus?.todayPoints ?? null, monthTotal });
    // ส่งเข้ากลุ่มเสมอ แม้ LINE_TARGET_ID จะตั้งเป็น userId ของคนใดคนหนึ่ง
    await push(text, webGroupId() || undefined);
    pushed = true;
  }

  return { results: results.map(({ notices, ...rest }) => rest), pushed };
}

// ---------- HTTP handlers ----------
function sendError(res, err) {
  const status = err?.status || 500;
  if (status >= 500) console.error('To-do error:', err?.message || err);
  res.status(status).json({ error: err?.message || 'เกิดข้อผิดพลาด' });
}

function todoConfigHandler(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json({
    liffId: process.env.LIFF_ID || null,
    catalog: COMMAND_CATALOG,
    limits: { maxSlots: MAX_SLOTS, maxItemsPerSlot: MAX_ITEMS_PER_SLOT, maxSubmitItems: MAX_SUBMIT_ITEMS }
  });
}

async function todoDataHandler(req, res) {
  try {
    res.set('Cache-Control', 'no-store');
    const user = await requireLineUser(req);
    const [{ plan, isDefault, checks }, today, level, dm] = await Promise.all([
      loadPlan(user.userId),
      getTodayStatus(user.userId),
      getFiscalPoints(user.userId).catch(() => ({ points: 0, fiscalYearLabel: '' })),
      getDmHistory(user.userId).catch((err) => { console.error('DM history error:', err?.message); return null; })
    ]);
    res.json({ user: { userId: user.userId, name: user.name, picture: user.picture }, plan, isDefault, today, level, dm, customDone: checks[today?.date || localDateKey()] || [] });
  } catch (err) {
    sendError(res, err);
  }
}

async function todoPlanHandler(req, res) {
  try {
    const user = await requireLineUser(req);
    const plan = await savePlan(user.userId, req.body?.plan);
    res.json({ plan });
  } catch (err) {
    sendError(res, err);
  }
}

async function todoCheckHandler(req, res) {
  try {
    const user = await requireLineUser(req);
    const customDone = await setCustomCheck(user.userId, req.body?.itemId, req.body?.done === true);
    res.json({ customDone });
  } catch (err) {
    sendError(res, err);
  }
}

async function todoSubmitHandler(req, res) {
  try {
    const user = await requireLineUser(req);
    const result = await submitCommands(user, req.body?.items);
    const [today, level, dm] = await Promise.all([
      getTodayStatus(user.userId).catch(() => null),
      getFiscalPoints(user.userId).catch(() => null),
      getDmHistory(user.userId).catch(() => null)
    ]);
    res.json({ ...result, today, level, dm });
  } catch (err) {
    sendError(res, err);
  }
}

module.exports = {
  COMMAND_CATALOG,
  buildSubmitSummary,
  getDmHistory,
  sanitizePlan,
  todoCheckHandler,
  todoConfigHandler,
  todoDataHandler,
  todoPlanHandler,
  todoSubmitHandler
};
