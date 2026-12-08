/**
 * PENGINGAT TUGAS KULIAH | Code.gs (Multi-User)
 * Script Properties wajib: API_SECRET, TELEGRAM_BOT_TOKEN
 */

const CONFIG = {
  TZ: 'Asia/Jakarta',
  UTC_OFFSET_MS: 7 * 60 * 60 * 1000,
  SHEET_TASKS: 'Tasks',
  SHEET_SETTINGS: 'Settings',
  TASK_HEADERS: [
    'id', 'userId', 'title', 'course_material', 'deadline', 'notes', 'status',
    'reminded_24h', 'reminded_6h', 'reminded_1h', 'created_at',
  ],
  SETTINGS_HEADERS: ['userId', 'telegram_chat_id', 'reminder_enabled', 'last_daily_briefing'],
  TASK_TEXT_COLUMNS: ['id', 'userId', 'title', 'course_material', 'deadline', 'notes', 'status', 'created_at'],
  SETTINGS_TEXT_COLUMNS: ['userId', 'telegram_chat_id', 'last_daily_briefing'],
  BRIEFING_START_MIN: 7 * 60,        // 07:00 WIB
  BRIEFING_END_MIN: 7 * 60 + 15,     // 07:15 WIB
  BRIEFING_WHEN_EMPTY: true,
  BRIEFING_MAX_TASKS: 12,
  TITLE_MAX_CHARS: 200,
  NOTES_PREVIEW_CHARS: 200,
  LOCK_WAIT_MS: 8000,
  SEPARATOR: '────────────────────',
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const FLAG_FIELDS = ['reminded_24h', 'reminded_6h', 'reminded_1h'];

const REMINDER_TIERS = [
  { flag: 'reminded_1h',  label: 'PERINGATAN MENDESAK | H-1 JAM', minMs: 0,           maxMs: 1 * HOUR_MS,  urgent: true },
  { flag: 'reminded_6h',  label: 'PENGINGAT DEADLINE | H-6 JAM',  minMs: 1 * HOUR_MS, maxMs: 6 * HOUR_MS,  urgent: false },
  { flag: 'reminded_24h', label: 'PENGINGAT DEADLINE | H-24 JAM', minMs: 6 * HOUR_MS, maxMs: 24 * HOUR_MS, urgent: false },
];

const READ_ONLY_ACTIONS = ['getTasks', 'getSettings'];
const WRITE_ACTIONS = ['addTask', 'updateTask', 'deleteTask', 'saveSettings', 'markTaskDone'];

// ====================================================================
//  SETUP (dijalankan manual satu kali dari editor)
// ====================================================================

function setupSheets() {
  const ss = getSpreadsheet_();
  ss.setSpreadsheetTimeZone(CONFIG.TZ);
  ensureSheet_(ss, CONFIG.SHEET_TASKS, CONFIG.TASK_HEADERS, CONFIG.TASK_TEXT_COLUMNS);
  ensureSheet_(ss, CONFIG.SHEET_SETTINGS, CONFIG.SETTINGS_HEADERS, CONFIG.SETTINGS_TEXT_COLUMNS);
  console.log('setupSheets: tab Tasks dan Settings (Multi-User) siap digunakan.');
}

function ensureSheet_(ss, name, headers, textColumns) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  const col = headerMap_(sheet, headers);
  textColumns.forEach(function (h) {
    sheet.getRange(1, col[h], sheet.getMaxRows(), 1).setNumberFormat('@');
  });
  return sheet;
}

function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'checkDeadlinesAndRemind'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });

  ScriptApp.newTrigger('checkDeadlinesAndRemind').timeBased().everyMinutes(5).create();
  console.log('Trigger setiap 5 menit untuk checkDeadlinesAndRemind berhasil dipasang.');
}

function sendTestMessage(targetUserId) {
  const table = readAllSettings_();
  const row = targetUserId
    ? table.rows.filter(function (r) { return r.data.userId === cleanUserId_(targetUserId); })[0]
    : table.rows.filter(function (r) { return !!r.data.telegram_chat_id; })[0];

  const token = getProp_('TELEGRAM_BOT_TOKEN');
  if (!token || !row || !row.data.telegram_chat_id) {
    throw new Error('Isi TELEGRAM_BOT_TOKEN dan simpan minimal satu Chat ID lewat web terlebih dahulu.');
  }
  const text = [
    '<b>UJI KONEKSI</b>',
    CONFIG.SEPARATOR,
    'Ruang: <code>@' + escapeHtml_(row.data.userId) + '</code>',
    'Sistem pengingat tugas terhubung dengan benar.',
    'Waktu server: <code>' + formatDeadline_(new Date()) + '</code>',
  ].join('\n');
  const ok = sendTelegram_(token, row.data.telegram_chat_id, text, null);
  console.log(ok ? 'Pesan uji terkirim ke @' + row.data.userId : 'Pesan uji GAGAL dikirim.');
}

// ====================================================================
//  WEB APP (doGet / doPost)
// ====================================================================

function doGet(e) {
  return handleRequest_((e && e.parameter) || {}, true);
}

function doPost(e) {
  let body = {};
  try {
    const raw = e && e.postData && e.postData.contents;
    body = raw ? JSON.parse(raw) : {};
  } catch (err) {
    return jsonOut_({ ok: false, error: 'INVALID_JSON', message: 'Body request bukan JSON yang valid.' });
  }
  return handleRequest_(body, false);
}

function handleRequest_(params, isGet) {
  try {
    if (!isValidSecret_(params.secret)) {
      return jsonOut_({ ok: false, error: 'UNAUTHORIZED', message: 'Secret tidak valid.' });
    }

    const action = String(params.action || '');
    const handler = ACTIONS[action];
    if (!handler) {
      return jsonOut_({ ok: false, error: 'UNKNOWN_ACTION', message: 'Aksi tidak dikenal: "' + action + '".' });
    }
    if (isGet && READ_ONLY_ACTIONS.indexOf(action) === -1) {
      return jsonOut_({ ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Aksi "' + action + '" hanya tersedia melalui POST.' });
    }

    // Identifikasi pemilik data: dari Telegram (chat_id) atau dari Web (userId)
    let userId = '';
    if (hasValue_(params.chat_id)) {
      const chatOwner = findUserByChatId_(String(params.chat_id).trim());
      if (!chatOwner) {
        return jsonOut_({ ok: false, error: 'UNAUTHORIZED_CHAT', message: 'Chat ID belum terdaftar di tab Settings.' });
      }
      userId = chatOwner.userId;
    } else {
      userId = cleanUserId_(params.userId);
      if (!userId) {
        return jsonOut_({ ok: false, error: 'MISSING_USER_ID', message: 'Kode ruang (userId) wajib diisi.' });
      }
    }

    const run = function () { return handler(params, userId); };
    const result = WRITE_ACTIONS.indexOf(action) !== -1 ? withLock_(run) : run();
    return jsonOut_(Object.assign({ ok: true }, result));
  } catch (err) {
    console.error('handleRequest_ error: ' + (err && err.stack ? err.stack : err));
    return jsonOut_({ ok: false, error: (err && err.code) || 'INTERNAL_ERROR', message: String((err && err.message) || err) });
  }
}

const ACTIONS = {
  getTasks: actionGetTasks_,
  addTask: actionAddTask_,
  updateTask: actionUpdateTask_,
  deleteTask: actionDeleteTask_,
  getSettings: actionGetSettings_,
  saveSettings: actionSaveSettings_,
  markTaskDone: actionMarkTaskDone_,
};

// ---------- Aksi: Tasks ----------

function actionGetTasks_(p, userId) {
  const status = str_(p.status).trim().toLowerCase();
  if (status && status !== 'pending' && status !== 'completed') {
    throw apiError_('VALIDATION', 'status harus "pending" atau "completed".');
  }
  const tasks = readTasks_().rows
    .map(function (r) { return r.data; })
    .filter(function (t) { return t.userId === userId && (!status || t.status === status); })
    .sort(byDeadline_);
  return { tasks: tasks };
}

function actionAddTask_(p, userId) {
  const input = p.task || {};
  const title = str_(input.title).trim();
  if (!title) throw apiError_('VALIDATION', 'Judul tugas wajib diisi.');
  if (title.length > CONFIG.TITLE_MAX_CHARS) {
    throw apiError_('VALIDATION', 'Judul tugas maksimal ' + CONFIG.TITLE_MAX_CHARS + ' karakter.');
  }
  const deadline = toDate_(input.deadline);
  if (!deadline) {
    throw apiError_('VALIDATION', 'Deadline tidak valid. Gunakan ISO-8601.');
  }

  const sheet = getSheet_(CONFIG.SHEET_TASKS);
  const col = headerMap_(sheet, CONFIG.TASK_HEADERS);
  const task = {
    id: generateId_(),
    userId: userId,
    title: title,
    course_material: str_(input.course_material).trim(),
    deadline: toIsoWib_(deadline),
    notes: str_(input.notes).trim(),
    status: 'pending',
    reminded_24h: false,
    reminded_6h: false,
    reminded_1h: false,
    created_at: toIsoWib_(new Date()),
  };

  const row = sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);

  const width = Math.max.apply(null, CONFIG.TASK_HEADERS.map(function (h) { return col[h]; }));
  const values = new Array(width).fill('');
  CONFIG.TASK_HEADERS.forEach(function (h) { values[col[h] - 1] = task[h]; });

  const textCells = CONFIG.TASK_TEXT_COLUMNS.map(function (h) { return sheet.getRange(row, col[h]).getA1Notation(); });
  sheet.getRangeList(textCells).setNumberFormat('@');
  sheet.getRange(row, 1, 1, width).setValues([values]);

  return { task: task };
}

function actionUpdateTask_(p, userId) {
  const found = findTask_(p.id, userId);
  const u = p.updates || {};
  const next = {};

  if (has_(u, 'title')) {
    const v = str_(u.title).trim();
    if (!v) throw apiError_('VALIDATION', 'Judul tugas tidak boleh kosong.');
    if (v.length > CONFIG.TITLE_MAX_CHARS) throw apiError_('VALIDATION', 'Judul tugas terlalu panjang.');
    next.title = v;
  }
  if (has_(u, 'course_material')) next.course_material = str_(u.course_material).trim();
  if (has_(u, 'notes')) next.notes = str_(u.notes).trim();
  if (has_(u, 'deadline')) {
    const d = toDate_(u.deadline);
    if (!d) throw apiError_('VALIDATION', 'Deadline tidak valid.');
    next.deadline = toIsoWib_(d);
  }
  if (has_(u, 'status')) {
    const s = str_(u.status).trim().toLowerCase();
    if (s !== 'pending' && s !== 'completed') throw apiError_('VALIDATION', 'status harus "pending" atau "completed".');
    next.status = s;
  }
  FLAG_FIELDS.forEach(function (f) { if (has_(u, f)) next[f] = toBool_(u[f]); });

  const deadlineChanged = next.deadline !== undefined && next.deadline !== found.data.deadline;
  const reopened = next.status === 'pending' && found.data.status === 'completed';
  if (deadlineChanged || reopened) {
    FLAG_FIELDS.forEach(function (f) { if (next[f] === undefined) next[f] = false; });
  }

  writeTaskFields_(found, next);
  return { task: Object.assign({}, found.data, next) };
}

function actionDeleteTask_(p, userId) {
  const found = findTask_(p.id, userId);
  found.sheet.deleteRow(found.row);
  return { deleted: true, id: found.data.id };
}

function actionMarkTaskDone_(p, userId) {
  const found = findTask_(p.id || p.taskId, userId);
  if (found.data.status === 'completed') {
    return { task: found.data, already_completed: true };
  }
  writeTaskFields_(found, { status: 'completed' });
  return { task: Object.assign({}, found.data, { status: 'completed' }), already_completed: false };
}

// ---------- Aksi: Settings (Per User) ----------

function actionGetSettings_(_, userId) {
  return { settings: getUserSettings_(userId) };
}

function actionSaveSettings_(p, userId) {
  const input = p.settings || {};
  const table = readAllSettings_();
  const sheet = table.sheet;
  const col = table.col;

  let hit = table.rows.filter(function (r) { return r.data.userId === userId; })[0];
  let chatId = hit ? hit.data.telegram_chat_id : '';
  let enabled = hit ? hit.data.reminder_enabled : false;

  if (has_(input, 'telegram_chat_id')) {
    const id = str_(input.telegram_chat_id).trim();
    if (id && !/^-?\d+$/.test(id)) {
      throw apiError_('VALIDATION', 'telegram_chat_id harus berupa angka (contoh 123456789).');
    }
    if (id) {
      const conflict = table.rows.filter(function (r) {
        return r.data.userId !== userId && r.data.telegram_chat_id === id;
      })[0];
      if (conflict) {
        throw apiError_('CHAT_ID_IN_USE', 'Chat ID ini sudah terhubung ke ruang @' + conflict.data.userId + '.');
      }
    }
    chatId = id;
  }
  if (has_(input, 'reminder_enabled')) {
    enabled = toBool_(input.reminder_enabled);
  }

  const rowIndex = hit ? hit.row : sheet.getLastRow() + 1;
  if (rowIndex > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 50);

  sheet.getRange(rowIndex, col.userId).setNumberFormat('@').setValue(userId);
  sheet.getRange(rowIndex, col.telegram_chat_id).setNumberFormat('@').setValue(chatId);
  sheet.getRange(rowIndex, col.reminder_enabled).setValue(enabled);
  if (!hit) {
    sheet.getRange(rowIndex, col.last_daily_briefing).setNumberFormat('@').setValue('');
  }

  return { settings: getUserSettings_(userId) };
}

// ====================================================================
//  MESIN PENGINGAT OTOMATIS (Time-driven Trigger, setiap 5 menit)
// ====================================================================

function checkDeadlinesAndRemind() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.warn('checkDeadlinesAndRemind: lock tidak tersedia, eksekusi dilewati.');
    return;
  }
  try {
    const token = getProp_('TELEGRAM_BOT_TOKEN');
    if (!token) {
      console.error('TELEGRAM_BOT_TOKEN belum diisi di Script Properties.');
      return;
    }

    const settingsTable = readAllSettings_();
    const activeUsers = {};
    settingsTable.rows.forEach(function (r) {
      if (r.data.reminder_enabled && r.data.telegram_chat_id) {
        activeUsers[r.data.userId] = r;
      }
    });

    if (Object.keys(activeUsers).length === 0) return;

    const now = new Date();
    const tasksTable = readTasks_();
    const pending = tasksTable.rows.filter(function (r) { return r.data.status === 'pending'; });

    // 1) Pengingat bertingkat H-24 / H-6 / H-1 jam per user
    pending.forEach(function (r) {
      const userRow = activeUsers[r.data.userId];
      if (!userRow) return;

      const deadline = toDate_(r.data.deadline);
      if (!deadline) return;

      const remaining = deadline.getTime() - now.getTime();
      const tier = pickTier_(remaining);
      if (!tier || r.data[tier.flag]) return;

      const text = buildReminderMessage_(r.data, tier, remaining, deadline);
      const sent = sendTelegram_(token, userRow.data.telegram_chat_id, text, singleDoneKeyboard_(r.data.id));
      if (sent) {
        tasksTable.sheet.getRange(r.row, tasksTable.col[tier.flag]).setValue(true);
      }
      Utilities.sleep(250);
    });

    // 2) Ringkasan harian 07:00-07:15 WIB per user
    Object.keys(activeUsers).forEach(function (uid) {
      const userPending = pending.filter(function (r) { return r.data.userId === uid; });
      maybeSendDailyBriefing_(now, settingsTable, activeUsers[uid], token, userPending);
    });
  } finally {
    lock.releaseLock();
  }
}

function pickTier_(remainingMs) {
  for (let i = 0; i < REMINDER_TIERS.length; i++) {
    const t = REMINDER_TIERS[i];
    if (remainingMs > t.minMs && remainingMs <= t.maxMs) return t;
  }
  return null;
}

function maybeSendDailyBriefing_(now, settingsTable, userRow, token, pendingRows) {
  const wib = shiftWib_(now);
  const minuteOfDay = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  if (minuteOfDay < CONFIG.BRIEFING_START_MIN || minuteOfDay > CONFIG.BRIEFING_END_MIN) return;

  const today = dateKeyWib_(now);
  const settings = userRow.data;
  if (settings.last_daily_briefing === today) return;

  const dueToday = pendingRows
    .map(function (r) { return r.data; })
    .filter(function (t) {
      const d = toDate_(t.deadline);
      return d && dateKeyWib_(d) === today;
    })
    .sort(byDeadline_);

  if (!dueToday.length && !CONFIG.BRIEFING_WHEN_EMPTY) return;

  const msg = buildBriefingMessage_(dueToday, now, settings.userId);
  const sent = sendTelegram_(token, settings.telegram_chat_id, msg.text, msg.keyboard);
  if (sent) {
    settingsTable.sheet.getRange(userRow.row, settingsTable.col.last_daily_briefing).setNumberFormat('@').setValue(today);
  }
  Utilities.sleep(250);
}

// ====================================================================
//  PEMBENTUK PESAN TELEGRAM (HTML)
// ====================================================================

function buildReminderMessage_(task, tier, remainingMs, deadline) {
  const lines = [
    '<b>' + tier.label + '</b>',
    CONFIG.SEPARATOR,
    'Tugas: <b>' + escapeHtml_(task.title) + '</b>',
    'Mata Kuliah/Materi: <b>' + escapeHtml_(task.course_material || '-') + '</b>',
    'Deadline: ' + formatDeadline_(deadline),
    'Sisa Waktu: <code>' + formatRemaining_(remainingMs) + '</code>',
  ];
  if (task.notes) {
    lines.push('Catatan: ' + escapeHtml_(truncate_(task.notes, CONFIG.NOTES_PREVIEW_CHARS)));
  }
  if (tier.urgent) {
    lines.push('', 'Segera selesaikan dan kumpulkan tugas ini.');
  }
  return lines.join('\n');
}

function buildBriefingMessage_(tasks, now, userId) {
  const head = [
    '<b>RINGKASAN HARIAN (@' + escapeHtml_(userId) + ')</b>',
    CONFIG.SEPARATOR,
    formatDateLong_(now),
  ];

  if (!tasks.length) {
    head.push('', 'Tidak ada tugas yang jatuh tempo hari ini.', 'Gunakan /tugas untuk melihat seluruh tugas aktif.');
    return { text: head.join('\n'), keyboard: null };
  }

  head.push('Tugas jatuh tempo hari ini: <b>' + tasks.length + '</b>', '');
  let text = head.join('\n') + '\n';
  const shown = [];

  for (let i = 0; i < tasks.length; i++) {
    if (shown.length >= CONFIG.BRIEFING_MAX_TASKS) break;
    const t = tasks[i];
    const d = toDate_(t.deadline);
    const remaining = d.getTime() - now.getTime();
    const block = [
      '<b>' + (i + 1) + '. ' + escapeHtml_(t.title) + '</b>',
      'Mata Kuliah/Materi: <b>' + escapeHtml_(t.course_material || '-') + '</b>',
      'Deadline: ' + formatTimeWib_(d) + ' WIB',
      'Sisa Waktu: <code>' + describeRemaining_(remaining) + '</code>',
    ].join('\n');
    if (text.length + block.length > 3600) break;
    text += (shown.length ? '\n\n' : '') + block;
    shown.push({ no: i + 1, id: t.id });
  }

  if (shown.length < tasks.length) {
    text += '\n\n' + (tasks.length - shown.length) + ' tugas lainnya tidak ditampilkan. Gunakan /tugas untuk daftar lengkap.';
  }

  const buttons = shown.map(function (s) {
    return {
      text: shown.length === 1 ? 'Tandai Selesai' : 'Tandai Selesai #' + s.no,
      callback_data: 'done:' + s.id,
    };
  });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));

  return { text: text, keyboard: { inline_keyboard: rows } };
}

function singleDoneKeyboard_(taskId) {
  return { inline_keyboard: [[{ text: 'Tandai Selesai', callback_data: 'done:' + taskId }]] };
}

function sendTelegram_(token, chatId, text, replyMarkup) {
  const url = 'https://api.telegram.org/bot' + token + '/sendMessage';
  const chat = /^-?\d+$/.test(String(chatId)) ? Number(chatId) : String(chatId);
  const payload = { chat_id: chat, text: text, parse_mode: 'HTML' };
  if (replyMarkup) payload.reply_markup = replyMarkup;

  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(payload),
        muteHttpExceptions: true,
      });
    } catch (err) {
      console.error('sendTelegram_ gagal terhubung: ' + err);
      return false;
    }
    const code = res.getResponseCode();
    if (code === 200) return true;

    if (code === 429 && attempt === 0) {
      let wait = 1;
      try { wait = JSON.parse(res.getContentText()).parameters.retry_after || 1; } catch (e) {}
      Utilities.sleep(Math.min(wait, 10) * 1000);
      continue;
    }
    console.error('sendTelegram_ HTTP ' + code + ': ' + res.getContentText());
    return false;
  }
  return false;
}

// ====================================================================
//  AKSES DATA SHEETS
// ====================================================================

function getSpreadsheet_() {
  const id = getProp_('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw apiError_('NO_SPREADSHEET', 'Spreadsheet tidak ditemukan.');
  }
  return active;
}

function getSheet_(name) {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    setupSheets();
    sheet = ss.getSheetByName(name);
  }
  return sheet;
}

function headerMap_(sheet, requiredHeaders) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = {};
  headerRow.forEach(function (h, i) {
    const key = str_(h).trim();
    if (key) map[key] = i + 1;
  });
  requiredHeaders.forEach(function (h) {
    if (!map[h]) {
      throw apiError_('SHEET_HEADER_MISSING', 'Kolom "' + h + '" tidak ditemukan di tab "' + sheet.getName() + '".');
    }
  });
  return map;
}

function readTasks_() {
  const sheet = getSheet_(CONFIG.SHEET_TASKS);
  const col = headerMap_(sheet, CONFIG.TASK_HEADERS);
  const rows = [];
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const values = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
    values.forEach(function (v, i) {
      const id = str_(v[col.id - 1]).trim();
      if (!id) return;
      rows.push({ row: i + 2, data: rowToTask_(v, col) });
    });
  }
  return { sheet: sheet, col: col, rows: rows };
}

function rowToTask_(v, col) {
  const rawDeadline = v[col.deadline - 1];
  const deadline = toDate_(rawDeadline);
  const created = toDate_(v[col.created_at - 1]);
  return {
    id: str_(v[col.id - 1]).trim(),
    userId: cleanUserId_(v[col.userId - 1]),
    title: str_(v[col.title - 1]),
    course_material: str_(v[col.course_material - 1]),
    deadline: deadline ? toIsoWib_(deadline) : str_(rawDeadline),
    notes: str_(v[col.notes - 1]),
    status: str_(v[col.status - 1]).trim().toLowerCase() === 'completed' ? 'completed' : 'pending',
    reminded_24h: toBool_(v[col.reminded_24h - 1]),
    reminded_6h: toBool_(v[col.reminded_6h - 1]),
    reminded_1h: toBool_(v[col.reminded_1h - 1]),
    created_at: created ? toIsoWib_(created) : str_(v[col.created_at - 1]),
  };
}

function findTask_(id, userId) {
  const key = str_(id).trim();
  if (!key) throw apiError_('VALIDATION', 'Parameter id wajib diisi.');
  const table = readTasks_();
  const hit = table.rows.filter(function (r) { return r.data.id === key && r.data.userId === userId; })[0];
  if (!hit) throw apiError_('TASK_NOT_FOUND', 'Tugas tidak ditemukan.');
  return { sheet: table.sheet, col: table.col, row: hit.row, data: hit.data };
}

function writeTaskFields_(found, fields) {
  Object.keys(fields).forEach(function (key) {
    const cell = found.sheet.getRange(found.row, found.col[key]);
    if (CONFIG.TASK_TEXT_COLUMNS.indexOf(key) !== -1) cell.setNumberFormat('@');
    cell.setValue(fields[key]);
  });
}

function readAllSettings_() {
  const sheet = getSheet_(CONFIG.SHEET_SETTINGS);
  const col = headerMap_(sheet, CONFIG.SETTINGS_HEADERS);
  const rows = [];
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const values = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
    values.forEach(function (v, i) {
      const uid = cleanUserId_(v[col.userId - 1]);
      if (!uid) return;
      rows.push({
        row: i + 2,
        data: {
          userId: uid,
          telegram_chat_id: str_(v[col.telegram_chat_id - 1]).trim(),
          reminder_enabled: toBool_(v[col.reminder_enabled - 1]),
          last_daily_briefing: toDateKey_(v[col.last_daily_briefing - 1]),
        },
      });
    });
  }
  return { sheet: sheet, col: col, rows: rows };
}

function getUserSettings_(userId) {
  const hit = readAllSettings_().rows.filter(function (r) { return r.data.userId === userId; })[0];
  return hit
    ? { telegram_chat_id: hit.data.telegram_chat_id, reminder_enabled: hit.data.reminder_enabled }
    : { telegram_chat_id: '', reminder_enabled: false };
}

function findUserByChatId_(chatId) {
  const hit = readAllSettings_().rows.filter(function (r) { return r.data.telegram_chat_id === chatId; })[0];
  return hit ? hit.data : null;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
  } catch (e) {
    throw apiError_('BUSY', 'Server sedang sibuk, silakan coba lagi.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ====================================================================
//  UTILITAS
// ====================================================================

function getProp_(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

function isValidSecret_(given) {
  const expected = getProp_('API_SECRET');
  if (!expected) {
    console.error('API_SECRET belum diisi di Script Properties.');
    return false;
  }
  return safeEqual_(given, expected);
}

function safeEqual_(a, b) {
  const x = str_(a), y = str_(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

function cleanUserId_(v) {
  return str_(v).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function apiError_(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function generateId_() {
  return 't' + Utilities.getUuid().replace(/-/g, '').substring(0, 9);
}

function str_(v) { return v === null || v === undefined ? '' : String(v); }
function has_(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
function hasValue_(v) { return v !== null && v !== undefined && String(v).trim() !== ''; }
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]'; }
function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function toBool_(v) { return v === true || String(v).trim().toUpperCase() === 'TRUE'; }

function toDate_(value) {
  if (isDate_(value)) return isNaN(value.getTime()) ? null : value;
  const s = str_(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return validDate_(new Date(s + 'T23:59:00+07:00'));
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (m) {
    let tz = (m[5] || '+07:00').toUpperCase();
    if (/^[+-]\d{4}$/.test(tz)) tz = tz.slice(0, 3) + ':' + tz.slice(3);
    return validDate_(new Date(m[1] + 'T' + m[2] + ':' + m[3] + ':' + (m[4] || '00') + tz));
  }
  return validDate_(new Date(s));
}

function validDate_(d) { return isNaN(d.getTime()) ? null : d; }
function shiftWib_(date) { return new Date(date.getTime() + CONFIG.UTC_OFFSET_MS); }

function toIsoWib_(date) {
  const w = shiftWib_(date);
  return w.getUTCFullYear() + '-' + pad2_(w.getUTCMonth() + 1) + '-' + pad2_(w.getUTCDate()) +
    'T' + pad2_(w.getUTCHours()) + ':' + pad2_(w.getUTCMinutes()) + ':' + pad2_(w.getUTCSeconds()) + '+07:00';
}

function dateKeyWib_(date) {
  const w = shiftWib_(date);
  return w.getUTCFullYear() + '-' + pad2_(w.getUTCMonth() + 1) + '-' + pad2_(w.getUTCDate());
}

function toDateKey_(v) {
  if (isDate_(v)) return isNaN(v.getTime()) ? '' : dateKeyWib_(v);
  const s = str_(v).trim();
  const m = s.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : s;
}

function formatTimeWib_(date) {
  const w = shiftWib_(date);
  return pad2_(w.getUTCHours()) + ':' + pad2_(w.getUTCMinutes());
}

function formatDateLong_(date) {
  const w = shiftWib_(date);
  return DAY_NAMES[w.getUTCDay()] + ', ' + w.getUTCDate() + ' ' + MONTH_NAMES[w.getUTCMonth()] + ' ' + w.getUTCFullYear();
}

function formatDeadline_(date) {
  return formatDateLong_(date) + ', ' + formatTimeWib_(date) + ' WIB';
}

function formatRemaining_(ms) {
  const totalMin = Math.floor(Math.abs(ms) / 60000);
  if (totalMin === 0) return 'kurang dari 1 menit';
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  const parts = [];
  if (d) parts.push(d + ' hari');
  if (h) parts.push(h + ' jam');
  if (m || !parts.length) parts.push(m + ' menit');
  return parts.join(' ');
}

function describeRemaining_(ms) {
  return ms >= 0 ? formatRemaining_(ms) : 'Terlewat ' + formatRemaining_(ms);
}

function byDeadline_(a, b) {
  const da = toDate_(a.deadline), db = toDate_(b.deadline);
  return (da ? da.getTime() : Number.MAX_SAFE_INTEGER) - (db ? db.getTime() : Number.MAX_SAFE_INTEGER);
}

function escapeHtml_(s) {
  return str_(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate_(s, max) {
  const t = str_(s);
  return t.length > max ? t.slice(0, max - 3) + '...' : t;
}