const SEPARATOR = "────────────────────";
const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const GAS_TIMEOUT_MS = 10000;
const MAX_ITEMS_PER_MESSAGE = 8;
const MAX_CHARS_PER_MESSAGE = 3500;

const cors = (env) => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-User-Id",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
});
const send = (data, status, env) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(env) } });
const fail = (error, status, env) => send({ ok: false, error }, status, env);

const mapTask = (t) => ({
  id: t.id,
  title: t.title,
  course: t.course_material || "",
  deadline: t.deadline,
  notes: t.notes || "",
  done: t.status === "completed",
  createdAt: t.created_at || "",
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (path === "/telegram-webhook") return handleTelegramWebhook(request, env, ctx);
    
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });

    const m = path.match(/^\/api\/(tasks|settings)(?:\/([\w-]+))?$/);
    if (!m) return fail("Endpoint tidak ditemukan", 404, env);
    if (!env.GAS_WEBAPP_URL || !env.API_SECRET) return fail("Worker belum dikonfigurasi", 500, env);

    const userId = (request.headers.get("X-User-Id") || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
    if (!userId) return fail("Kode ruang wajib diisi", 400, env);

    let body = {};
    if (request.method === "POST" || request.method === "PUT") {
      body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") return fail("Body JSON tidak valid", 400, env);
    }

    const [, resource, id] = m;
    let action = "";
    let params = { userId };

    if (resource === "tasks" && !id && request.method === "GET") {
      action = "getTasks";
    } else if (resource === "tasks" && !id && request.method === "POST") {
      action = "addTask";
      params.task = { title: body.title, course_material: body.course, deadline: body.deadline, notes: body.notes };
    } else if (resource === "tasks" && id && request.method === "PUT") {
      action = "updateTask";
      const updates = {};
      if (body.title !== undefined) updates.title = body.title;
      if (body.course !== undefined) updates.course_material = body.course;
      if (body.deadline !== undefined) updates.deadline = body.deadline;
      if (body.notes !== undefined) updates.notes = body.notes;
      if (body.done !== undefined) updates.status = body.done ? "completed" : "pending";
      params.id = id;
      params.updates = updates;
    } else if (resource === "tasks" && id && request.method === "DELETE") {
      action = "deleteTask";
      params.id = id;
    } else if (resource === "settings" && !id && request.method === "GET") {
      action = "getSettings";
    } else if (resource === "settings" && !id && request.method === "POST") {
      action = "saveSettings";
      params.settings = { telegram_chat_id: body.telegram_chat_id, reminder_enabled: !!body.reminders_enabled };
    } else {
      return fail("Endpoint tidak ditemukan", 404, env);
    }

    const res = await callGas(env, action, params);
    if (!res.ok) return fail(res.message || res.error || "Permintaan gagal", res.error === "UNAUTHORIZED" ? 401 : 400, env);

    if (action === "getTasks") return send({ ok: true, data: (res.tasks || []).map(mapTask) }, 200, env);
    if (action === "addTask" || action === "updateTask") return send({ ok: true, data: mapTask(res.task) }, 200, env);
    if (action === "deleteTask") return send({ ok: true, data: { id: res.id } }, 200, env);
    if (action === "getSettings" || action === "saveSettings") {
      return send({
        ok: true,
        data: {
          telegram_chat_id: res.settings?.telegram_chat_id || "",
          reminders_enabled: !!res.settings?.reminder_enabled,
        },
      }, 200, env);
    }
  },
};

// ====================================================================
//  TELEGRAM WEBHOOK (/telegram-webhook)
// ====================================================================

async function handleTelegramWebhook(request, env, ctx) {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  if (env.TELEGRAM_WEBHOOK_SECRET && request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }
  const update = await request.json().catch(() => null);
  if (!update) return new Response("Bad Request", { status: 400 });

  ctx.waitUntil(processUpdate(update, env).catch((err) => console.error("processUpdate gagal:", err?.stack || err)));
  return new Response("OK", { status: 200 });
}

async function processUpdate(update, env) {
  if (update.callback_query) return handleCallbackQuery(update.callback_query, env);
  const msg = update.message;
  if (msg && typeof msg.text === "string" && msg.text.startsWith("/")) return handleCommand(msg, env);
}

async function handleCommand(msg, env) {
  const chatId = msg.chat.id;
  const command = msg.text.trim().split(/\s+/)[0].split("@")[0].toLowerCase();
  if (command === "/start" || command === "/help") return sendStart(env, chatId);
  if (command === "/tugas") return sendTaskList(env, chatId);
  return sendMessage(env, chatId, "Perintah tidak dikenali.\nGunakan /tugas atau /start.");
}

async function sendStart(env, chatId) {
  const text = [
    "<b>PENGINGAT TUGAS KULIAH</b>",
    SEPARATOR,
    "Chat ID Anda:",
    `<code>${esc(String(chatId))}</code>`,
    "",
    "Salin Chat ID di atas ke menu Pengingat pada ruang web pribadi Anda untuk mengaktifkan notifikasi.",
    "",
    "<b>Perintah</b>",
    "/tugas : daftar tugas aktif di ruang Anda",
    "/start : tampilkan Chat ID dan panduan ini",
    "",
    "<b>Jadwal otomatis</b>",
    "Pengingat H-24 jam, H-6 jam, dan H-1 jam sebelum deadline",
    "Ringkasan harian pukul 07:00 WIB",
  ].join("\n");
  return sendMessage(env, chatId, text);
}

async function sendTaskList(env, chatId) {
  const res = await callGas(env, "getTasks", { status: "pending", chat_id: String(chatId) });
  if (!res.ok) return replyGasError(env, chatId, res.error);

  const now = Date.now();
  const tasks = (res.tasks ?? [])
    .filter((t) => t.status === "pending")
    .map((t) => ({ ...t, ts: Date.parse(t.deadline) }))
    .sort((a, b) => (Number.isNaN(a.ts) ? Number.MAX_SAFE_INTEGER : a.ts) - (Number.isNaN(b.ts) ? Number.MAX_SAFE_INTEGER : b.ts));

  if (!tasks.length) return sendMessage(env, chatId, `<b>DAFTAR TUGAS AKTIF</b>\n${SEPARATOR}\nTidak ada tugas aktif.`);

  const chunks = buildTaskChunks(tasks, now);
  for (let i = 0; i < chunks.length; i++) {
    const head = i === 0
      ? `<b>DAFTAR TUGAS AKTIF</b>\n${SEPARATOR}\nTotal: <b>${tasks.length}</b> tugas, urut dari deadline terdekat.\n\n`
      : `<b>DAFTAR TUGAS AKTIF</b> (lanjutan ${i + 1}/${chunks.length})\n${SEPARATOR}\n\n`;
    const buttons = chunks[i].items.map((it) => ({
      text: tasks.length === 1 ? "Tandai Selesai" : `Tandai Selesai #${it.no}`,
      callback_data: `done:${it.id}`,
    }));
    const rows = [];
    for (let j = 0; j < buttons.length; j += 2) rows.push(buttons.slice(j, j + 2));
    await sendMessage(env, chatId, head + chunks[i].body, { inline_keyboard: rows });
  }
}

function buildTaskChunks(tasks, now) {
  const chunks = [];
  let items = [], body = "";
  const flush = () => { if (items.length) chunks.push({ body, items }); items = []; body = ""; };
  tasks.forEach((t, i) => {
    const hasDeadline = !Number.isNaN(t.ts);
    const block = [
      `<b>${i + 1}. ${esc(t.title)}</b>`,
      `Mata Kuliah/Materi: <b>${esc(t.course_material || "-")}</b>`,
      `Deadline: ${hasDeadline ? formatDeadline(t.ts) : "-"}`,
      `Sisa Waktu: <code>${hasDeadline ? describeRemaining(t.ts - now) : "-"}</code>`,
    ].join("\n");
    if (items.length >= MAX_ITEMS_PER_MESSAGE || body.length + block.length > MAX_CHARS_PER_MESSAGE) flush();
    body += (body ? "\n\n" : "") + block;
    items.push({ id: t.id, no: i + 1 });
  });
  flush();
  return chunks;
}

async function replyGasError(env, chatId, code) {
  if (code === "UNAUTHORIZED_CHAT") {
    return sendMessage(env, chatId, [
      "<b>AKSES DITOLAK</b>",
      SEPARATOR,
      "Chat ID Anda belum terhubung ke ruang mana pun.",
      `Chat ID: <code>${esc(String(chatId))}</code>`,
      "Masukkan Chat ID tersebut di menu Pengingat pada ruang web Anda, lalu ulangi perintah.",
    ].join("\n"));
  }
  return sendMessage(env, chatId, "Sistem sedang tidak dapat diakses. Silakan coba lagi beberapa saat.");
}

async function handleCallbackQuery(cb, env) {
  const data = cb.data || "";
  if (!data.startsWith("done:")) { await answerCallback(env, cb.id); return; }

  const taskId = data.slice(5);
  const msg = cb.message;
  const chatId = msg?.chat?.id ?? cb.from?.id;

  const res = await callGas(env, "markTaskDone", { id: taskId, chat_id: String(chatId) });
  if (!res.ok) {
    const errText = res.error === "TASK_NOT_FOUND" ? "Tugas tidak ditemukan atau sudah dihapus."
      : res.error === "UNAUTHORIZED_CHAT" ? "Chat ini tidak terdaftar pada sistem."
      : "Gagal memperbarui tugas. Silakan coba lagi.";
    await answerCallback(env, cb.id, errText, true);
    return;
  }

  const task = res.task;
  await answerCallback(env, cb.id, res.already_completed ? "Tugas ini sudah berstatus selesai." : "Tugas ditandai selesai.");
  if (!msg || typeof msg.text !== "string") return;

  const keyboard = msg.reply_markup?.inline_keyboard ?? [];
  const doneButtons = keyboard.flat().filter((b) => b.callback_data?.startsWith("done:"));
  const lastLine = msg.text.split("\n").pop();

  if (doneButtons.length > 1 || lastLine.startsWith("Selesai: ")) {
    const remaining = keyboard.map((row) => row.filter((b) => b.callback_data !== data)).filter((row) => row.length > 0);
    const sep = lastLine.startsWith("Selesai: ") ? "\n" : "\n\n";
    const label = "Selesai:";
    await tg(env, "editMessageText", {
      chat_id: msg.chat.id,
      message_id: msg.message_id,
      text: `${msg.text}${sep}${label} ${truncate(task.title, 60)}`,
      entities: [...(msg.entities ?? []), { type: "bold", offset: msg.text.length + sep.length, length: label.length }],
      reply_markup: { inline_keyboard: remaining },
    });
    return;
  }

  const deadlineTs = Date.parse(task.deadline);
  const lines = [
    "<b>TUGAS SELESAI</b>",
    SEPARATOR,
    `Tugas: <b>${esc(task.title)}</b>`,
    `Mata Kuliah/Materi: <b>${esc(task.course_material || "-")}</b>`,
    `Deadline: ${Number.isNaN(deadlineTs) ? "-" : formatDeadline(deadlineTs)}`,
    "Status: <b>Selesai</b>",
  ];
  if (!res.already_completed) lines.push(`Ditandai: ${formatDeadline(Date.now())}`);

  await tg(env, "editMessageText", {
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [] },
  });
}

// ====================================================================
//  KLIEN GAS & TELEGRAM
// ====================================================================

async function callGas(env, action, params = {}) {
  const body = JSON.stringify({ secret: env.API_SECRET, action, ...params });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GAS_TIMEOUT_MS);
    try {
      const res = await fetch(env.GAS_WEBAPP_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body,
        redirect: "follow",
        signal: controller.signal,
      });
      return JSON.parse(await res.text());
    } catch (err) {
      console.error(`callGas(${action}) percobaan ${attempt} gagal:`, err?.message || err);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: "GAS_UNREACHABLE" };
}

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.error(`Telegram ${method} gagal:`, JSON.stringify(data));
  return data;
}

const sendMessage = (env, chatId, text, replyMarkup) =>
  tg(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });

const answerCallback = (env, callbackQueryId, text, showAlert = false) =>
  tg(env, "answerCallbackQuery", { callback_query_id: callbackQueryId, ...(text ? { text } : {}), ...(showAlert ? { show_alert: true } : {}) });

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const truncate = (s, max) => (String(s ?? "").length > max ? `${String(s).slice(0, max - 3)}...` : String(s ?? ""));
const pad2 = (n) => String(n).padStart(2, "0");

function formatDeadline(ts) {
  const w = new Date(ts + WIB_OFFSET_MS);
  return `${HARI[w.getUTCDay()]}, ${w.getUTCDate()} ${BULAN[w.getUTCMonth()]} ${w.getUTCFullYear()}, ${pad2(w.getUTCHours())}:${pad2(w.getUTCMinutes())} WIB`;
}

function formatRemaining(ms) {
  const totalMin = Math.floor(Math.abs(ms) / 60000);
  if (totalMin === 0) return "kurang dari 1 menit";
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  const parts = [];
  if (d) parts.push(`${d} hari`);
  if (h) parts.push(`${h} jam`);
  if (m || !parts.length) parts.push(`${m} menit`);
  return parts.join(" ");
}

const describeRemaining = (ms) => (ms >= 0 ? formatRemaining(ms) : `Terlewat ${formatRemaining(ms)}`);