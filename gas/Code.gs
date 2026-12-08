/**
 * Google Apps Script (bound ke Google Sheet). Deploy sebagai Web app:
 * Execute as: Me, Who has access: Anyone.
 * Script Properties: API_SECRET, BOT_TOKEN (token bot Telegram).
 */
const HEAD = ["id", "title", "course", "deadline", "notes", "done", "createdAt", "reminded"];
const P = () => PropertiesService.getScriptProperties();

function sheet_() {
  const ss = SpreadsheetApp.getActive();
  let s = ss.getSheetByName("Tasks");
  if (!s) { s = ss.insertSheet("Tasks"); s.getRange("A:H").setNumberFormat("@"); s.appendRow(HEAD); }
  return s;
}
function rows_() {
  const v = sheet_().getDataRange().getValues(); v.shift();
  return v.map((r, i) => Object.assign({ row: i + 2 }, ...HEAD.map((k, j) => ({ [k]: String(r[j]) }))));
}
const clean_ = (r) => ({ id: r.id, title: r.title, course: r.course, deadline: r.deadline, notes: r.notes, done: r.done === "true", createdAt: r.createdAt });
function find_(id) { const r = rows_().find((x) => x.id === id); if (!r) throw new Error("Tugas tidak ditemukan"); return r; }

function doPost(e) {
  let out;
  try {
    const { action, secret, payload } = JSON.parse(e.postData.contents);
    if (secret !== P().getProperty("API_SECRET")) throw new Error("Unauthorized");
    out = { ok: true, data: handle_(action, payload || {}) };
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(action, p) {
  const s = sheet_();
  switch (action) {
    case "list_tasks": return rows_().map(clean_);
    case "create_task": {
      const t = { id: Utilities.getUuid(), title: p.title, course: p.course, deadline: p.deadline, notes: p.notes || "", done: "false", createdAt: new Date().toISOString(), reminded: "0" };
      s.appendRow(HEAD.map((k) => t[k])); return clean_(t);
    }
    case "update_task": {
      const r = find_(p.id);
      ["title", "course", "deadline", "notes"].forEach((k) => { if (p[k] !== undefined) r[k] = String(p[k]); });
      if (p.done !== undefined) r.done = String(!!p.done);
      if (p.deadline !== undefined || p.done === false) r.reminded = "0";
      s.getRange(r.row, 1, 1, HEAD.length).setValues([HEAD.map((k) => r[k])]); return clean_(r);
    }
    case "delete_task": s.deleteRow(find_(p.id).row); return { id: p.id };
    case "get_settings": return { telegram_chat_id: P().getProperty("TG_CHAT_ID") || "", reminders_enabled: P().getProperty("TG_ENABLED") === "true" };
    case "save_settings": P().setProperties({ TG_CHAT_ID: String(p.telegram_chat_id || ""), TG_ENABLED: String(!!p.reminders_enabled) }); return handle_("get_settings", {});
    default: throw new Error("Aksi tidak dikenal");
  }
}

/** Pasang trigger time-driven (setiap 1 jam) untuk fungsi ini. */
function sendReminders() {
  const token = P().getProperty("BOT_TOKEN"), chat = P().getProperty("TG_CHAT_ID");
  if (!token || !chat || P().getProperty("TG_ENABLED") !== "true") return;
  const s = sheet_(), now = Date.now(), H = 36e5;
  rows_().forEach((t) => {
    if (t.done === "true") return;
    const left = new Date(t.deadline).getTime() - now;
    const stage = left <= 0 ? 0 : left <= 3 * H ? 2 : left <= 24 * H ? 1 : 0;
    if (stage <= Number(t.reminded || 0)) return;
    const when = Utilities.formatDate(new Date(t.deadline), Session.getScriptTimeZone(), "dd MMM yyyy HH:mm");
    UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "post", contentType: "application/json",
      payload: JSON.stringify({ chat_id: chat, text: "Pengingat tugas\n" + t.title + " (" + t.course + ")\nDeadline: " + when }),
    });
    s.getRange(t.row, 8).setValue(String(stage));
  });
}
