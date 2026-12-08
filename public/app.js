const API = (window.APP_CONFIG?.API_BASE || "").replace(/\/$/, "");
const $ = (s) => document.querySelector(s);
const cleanUid = (v) => String(v || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);

const state = {
  userId: "", tasks: [], tab: "active", course: "", editId: null, delId: null,
  loading: false, settings: { telegram_chat_id: "", reminders_enabled: false },
};

/* ---------- Ikon ---------- */
const ICONS = {
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};
const ic = (n, c = "h-4 w-4") => `<svg class="${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- API & Notifikasi ---------- */
async function api(path, method = "GET", body) {
  if (!API) throw new Error("API_BASE belum diatur di config.js");
  if (!state.userId) throw new Error("Pilih kode ruang terlebih dahulu");
  const r = await fetch(API + path, {
    method,
    headers: { "X-User-Id": state.userId, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({ ok: false, error: "Respons server tidak valid" }));
  if (!j.ok) throw new Error(j.error || "Terjadi kesalahan");
  return j.data;
}
let toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ---------- Ruang Pengguna ---------- */
function setUser(uid, reload = true) {
  state.userId = uid;
  localStorage.setItem("tugas_uid", uid);
  history.replaceState(null, "", `?u=${encodeURIComponent(uid)}`);
  $("#user-label").textContent = `@${uid}`;
  $("#u-input").value = uid;
  $("#u-copy").classList.remove("hidden");
  $("#u-close").classList.remove("hidden");
  if (reload) loadTasks();
}
function loadTasks() {
  state.loading = true;
  state.tasks = [];
  render(false);
  api("/api/tasks")
    .then((d) => (state.tasks = d))
    .catch((e) => toast(e.message))
    .finally(() => { state.loading = false; render(); });
}

$("#btn-user").onclick = () => { $("#u-input").value = state.userId; $("#dlg-user").showModal(); };
$("#dlg-user").addEventListener("cancel", (e) => { if (!state.userId) e.preventDefault(); });
$("#u-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const uid = cleanUid($("#u-input").value);
  if (!uid) return toast("Gunakan huruf atau angka untuk kode ruang");
  $("#dlg-user").close();
  setUser(uid);
  toast(`Masuk ke ruang @${uid}`);
});
$("#u-copy").onclick = () => {
  const link = `${location.origin}${location.pathname}?u=${encodeURIComponent(state.userId)}`;
  navigator.clipboard.writeText(link).then(() => toast("Link ruang pribadi disalin"));
};

/* ---------- Tanggal & Waktu ---------- */
const pad = (n) => String(n).padStart(2, "0");
const toInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
function toISOLocal(v) {
  const o = -new Date(v).getTimezoneOffset(), s = o >= 0 ? "+" : "-";
  return `${v}:00${s}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
}
const fmt = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
function remaining(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return { text: "Terlewat", cls: "bg-rose-50 text-rose-600 ring-rose-200/80" };
  const m = Math.floor(ms / 6e4), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  const text = d
    ? h ? `Tersisa ${d} hari ${h} jam` : min ? `Tersisa ${d} hari ${min} menit` : `Tersisa ${d} hari`
    : h ? `Tersisa ${h} jam ${min} menit` : `Tersisa ${m} menit`;
  const cls = ms < 864e5 ? "bg-amber-50 text-amber-700 ring-amber-200/80" : ms < 3 * 864e5 ? "bg-sky-50 text-sky-600 ring-sky-200/80" : "bg-emerald-50 text-emerald-600 ring-emerald-200/80";
  return { text, cls };
}
function endOf(kind) {
  const n = new Date();
  const add = kind === "week" ? 6 - ((n.getDay() + 6) % 7) : 0;
  return new Date(n.getFullYear(), n.getMonth(), n.getDate() + add, 23, 59, 59, 999);
}

/* ---------- Render ---------- */
const byDeadline = (a, b) => new Date(a.deadline) - new Date(b.deadline);
function visible() {
  const t = state.tasks.filter((x) => !state.course || x.course === state.course);
  if (state.tab === "done") return t.filter((x) => x.done).sort((a, b) => byDeadline(b, a));
  const a = t.filter((x) => !x.done).sort(byDeadline);
  if (state.tab === "today") return a.filter((x) => new Date(x.deadline) <= endOf("day"));
  if (state.tab === "week") return a.filter((x) => new Date(x.deadline) <= endOf("week"));
  return a;
}
function render(animate = true) {
  const all = state.tasks, active = all.filter((x) => !x.done);
  const stats = [
    ["Tugas aktif", active.length, "text-indigo-600"],
    ["Jatuh tempo hari ini", active.filter((x) => new Date(x.deadline) <= endOf("day")).length, "text-amber-600"],
    ["Selesai", all.length - active.length, "text-emerald-600"],
  ];
  $("#stats").innerHTML = stats.map(([l, v, c]) => `<div class="card card-hover rounded-2xl p-4"><p class="text-xs text-slate-500">${l}</p><p class="mt-1 text-2xl font-bold tabular-nums ${c}">${v}</p></div>`).join("");

  const courses = [...new Set(all.map((x) => x.course))].sort((a, b) => a.localeCompare(b));
  if (state.course && !courses.includes(state.course)) state.course = "";
  $("#courses").innerHTML = courses.map((c) => `<option value="${esc(c)}">`).join("");
  $("#f-filter").innerHTML = `<option value="">Semua mata kuliah</option>` + courses.map((c) => `<option ${c === state.course ? "selected" : ""} value="${esc(c)}">${esc(c)}</option>`).join("");
  document.querySelectorAll(".tab").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === state.tab));

  const items = visible();
  const empty = { active: "Belum ada tugas aktif. Tambahkan tugas pertama Anda di formulir di atas.", today: "Tidak ada tugas yang jatuh tempo hari ini.", week: "Tidak ada tugas untuk minggu ini.", done: "Belum ada tugas yang selesai." }[state.tab];
  $("#list").innerHTML = state.loading
    ? `<li class="px-4 py-10 text-center text-sm text-indigo-400 animate-pulse">Memuat tugas...</li>`
    : items.length ? items.map((t, i) => row(t, i, animate)).join("") : `<li class="px-4 py-10 text-center text-sm text-slate-400">${empty}</li>`;
}
function row(t, i, animate) {
  const r = remaining(t.deadline);
  const anim = animate ? `anim-in" style="animation-delay:${Math.min(i * 40, 320)}ms` : "";
  return `<li class="group flex items-start gap-3.5 px-4 py-4 transition-colors duration-200 hover:bg-white/70 ${anim}">
    <button data-act="toggle" data-id="${t.id}" aria-label="${t.done ? "Tandai belum selesai" : "Tandai selesai"}" class="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-all duration-200 active:scale-90 ${t.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-indigo-200 bg-white text-transparent hover:border-indigo-500 hover:text-indigo-200"}">${ic("check", "h-3 w-3")}</button>
    <div class="min-w-0 flex-1">
      <p class="text-sm font-semibold transition-colors ${t.done ? "text-slate-400 line-through" : "text-slate-800"}">${esc(t.title)}</p>
      <div class="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-slate-500">
        <span class="rounded-lg bg-indigo-50/90 px-2.5 py-0.5 font-medium text-indigo-700">${esc(t.course)}</span>
        <span>${fmt.format(new Date(t.deadline))}</span>
        ${t.done ? "" : `<span class="rounded-full px-2.5 py-0.5 font-medium ring-1 ring-inset ${r.cls}">${r.text}</span>`}
      </div>
      ${t.notes ? `<p class="mt-2 text-xs leading-relaxed text-slate-500">${esc(t.notes)}</p>` : ""}
    </div>
    <div class="flex shrink-0 gap-0.5 sm:opacity-75 sm:transition-opacity sm:group-hover:opacity-100">
      <button class="icon-btn" data-act="edit" data-id="${t.id}" aria-label="Ubah tugas">${ic("pencil")}</button>
      <button class="icon-btn hover:!bg-rose-50 hover:!text-rose-600" data-act="del" data-id="${t.id}" aria-label="Hapus tugas">${ic("trash")}</button>
    </div></li>`;
}

/* ---------- Form Tambah / Ubah ---------- */
const F = { title: $("#f-title"), course: $("#f-course"), deadline: $("#f-deadline"), notes: $("#f-notes") };
function setMode(task) {
  state.editId = task?.id ?? null;
  $("#form-title").textContent = task ? "Ubah tugas" : "Tugas baru";
  $("#f-submit span").textContent = task ? "Simpan perubahan" : "Tambah tugas";
  $("#f-cancel").classList.toggle("hidden", !task);
  F.title.value = task?.title ?? ""; F.course.value = task?.course ?? "";
  F.deadline.value = task ? toInput(new Date(task.deadline)) : ""; F.notes.value = task?.notes ?? "";
}
$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = { title: F.title.value.trim(), course: F.course.value.trim(), deadline: toISOLocal(F.deadline.value), notes: F.notes.value.trim() };
  const btn = $("#f-submit"); btn.disabled = true;
  try {
    if (state.editId) {
      const t = await api(`/api/tasks/${state.editId}`, "PUT", body);
      state.tasks = state.tasks.map((x) => (x.id === state.editId ? { ...x, ...t } : x));
      toast("Perubahan disimpan");
    } else {
      state.tasks.push(await api("/api/tasks", "POST", body));
      toast("Tugas ditambahkan");
    }
    setMode(null); render();
  } catch (err) { toast(err.message); }
  btn.disabled = false;
});
$("#f-cancel").onclick = () => setMode(null);

/* ---------- Aksi Daftar ---------- */
$("#list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]"); if (!b) return;
  const t = state.tasks.find((x) => x.id === b.dataset.id); if (!t) return;
  if (b.dataset.act === "edit") { setMode(t); window.scrollTo({ top: 0, behavior: "smooth" }); F.title.focus(); }
  if (b.dataset.act === "del") { state.delId = t.id; $("#del-name").textContent = t.title; $("#dlg-del").showModal(); }
  if (b.dataset.act === "toggle") {
    t.done = !t.done; render(false);
    try { await api(`/api/tasks/${t.id}`, "PUT", { done: t.done }); }
    catch (err) { t.done = !t.done; render(false); toast(err.message); }
  }
});
$("#del-ok").onclick = async () => {
  try {
    await api(`/api/tasks/${state.delId}`, "DELETE");
    state.tasks = state.tasks.filter((x) => x.id !== state.delId);
    if (state.editId === state.delId) setMode(null);
    toast("Tugas dihapus"); render();
  } catch (err) { toast(err.message); }
  $("#dlg-del").close();
};
$("#tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) { state.tab = b.dataset.tab; render(); } };
$("#f-filter").onchange = (e) => { state.course = e.target.value; render(); };
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));

/* ---------- Pengaturan Telegram ---------- */
const sw = $("#s-toggle");
const paintSwitch = () => {
  sw.setAttribute("aria-checked", state.settings.reminders_enabled);
  sw.firstElementChild.style.transform = state.settings.reminders_enabled ? "translateX(20px)" : "";
};
sw.onclick = () => { state.settings.reminders_enabled = !state.settings.reminders_enabled; paintSwitch(); };
$("#btn-settings").onclick = async () => {
  $("#dlg-set").showModal();
  try { Object.assign(state.settings, await api("/api/settings")); } catch (err) { toast(err.message); }
  $("#s-chat").value = state.settings.telegram_chat_id || ""; paintSwitch();
};
$("#s-save").onclick = async () => {
  const chat = $("#s-chat").value.trim();
  if (state.settings.reminders_enabled && !chat) return toast("Isi Telegram chat ID terlebih dahulu");
  try {
    await api("/api/settings", "POST", { telegram_chat_id: chat, reminders_enabled: state.settings.reminders_enabled });
    state.settings.telegram_chat_id = chat; $("#dlg-set").close(); toast("Pengaturan disimpan");
  } catch (err) { toast(err.message); }
};

/* ---------- Init ---------- */
document.querySelectorAll("[data-i]").forEach((el) => (el.innerHTML = ic(el.dataset.i)));
render(false);
const initialUid = cleanUid(new URLSearchParams(location.search).get("u")) || cleanUid(localStorage.getItem("tugas_uid"));
if (initialUid) setUser(initialUid);
else $("#dlg-user").showModal();

setInterval(() => { if (state.userId) render(false); }, 30000);