export async function onRequestPost({ request }) {
  return fetch("https://tugas-kuliah-api.mr-aryatama08.workers.dev/telegram-webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "",
    },
    body: await request.text(),
  });
}