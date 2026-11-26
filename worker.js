// Podcast video bot for Cloudflare Workers.
// Videos posted in the storage group are auto-registered as episodes.
// Tapping an episode copies the video from the group to the user (copyMessage).
// Bindings: KV (namespace), BOT_TOKEN (secret), GROUP_ID, OWNER_ID (plain vars).

const PER_PAGE = 8;
const DEFAULT_WELCOME = "أهلاً بيك 👋\nاختار الحلقة اللي عايز تشوفها:";

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json().catch(() => ({}));
}
const getJ = async (env, k, d) => (await env.KV.get(k, "json")) ?? d;
const putJ = (env, k, v) => env.KV.put(k, JSON.stringify(v));
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const clip = (s, n = 48) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

async function cfg(env) {
  const c = await getJ(env, "cfg", {});
  return { welcome: c.welcome || DEFAULT_WELCOME, admins: c.admins || [] };
}
const isOwner = (env, id) => String(id) === String(env.OWNER_ID);
async function isAdmin(env, id) {
  if (isOwner(env, id)) return true;
  return (await cfg(env)).admins.map(String).includes(String(id));
}

async function trackUser(env, u) {
  if (!u || u.is_bot) return;
  const users = await getJ(env, "users", {});
  users[u.id] = { n: [u.first_name, u.last_name].filter(Boolean).join(" "), u: u.username || "", t: Date.now() };
  await putJ(env, "users", users);
}

// ---------- episodes ----------
async function getEps(env) { return getJ(env, "eps", []); }
async function addEpisode(env, mid, title) {
  const eps = await getEps(env);
  if (eps.some((e) => e.mid === mid)) return null;
  const n = eps.length + 1;
  const ep = { mid, title: title ? title.split("\n")[0].trim() : `حلقة ${n}`, auto: !title };
  eps.push(ep);
  await putJ(env, "eps", eps);
  return { ep, n };
}

function pagerRow(prefix, page, total) {
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const row = [];
  if (page > 0) row.push({ text: "◀️ السابق", callback_data: `${prefix}:${page - 1}` });
  if (page < pages - 1) row.push({ text: "التالي ▶️", callback_data: `${prefix}:${page + 1}` });
  return row;
}

async function showUserList(env, chat, page, editMsg) {
  const eps = await getEps(env);
  const c = await cfg(env);
  const kb = [];
  eps.slice(page * PER_PAGE, (page + 1) * PER_PAGE).forEach((e, i) => {
    kb.push([{ text: clip(e.title), callback_data: `p:${page * PER_PAGE + i}` }]);
  });
  const pr = pagerRow("l", page, eps.length);
  if (pr.length) kb.push(pr);
  if (await isAdmin(env, chat)) kb.push([{ text: "⚙️ لوحة التحكم", callback_data: "panel" }]);
  const text = eps.length ? c.welcome : c.welcome + "\n\n(مفيش حلقات لسه)";
  return send(env, chat, text, kb, editMsg);
}

async function send(env, chat, text, kb, editMsg) {
  const body = { chat_id: chat, text, parse_mode: "HTML", reply_markup: { inline_keyboard: kb || [] } };
  if (editMsg) {
    const r = await tg(env, "editMessageText", { ...body, message_id: editMsg });
    if (r.ok || (r.description || "").includes("not modified")) return r;
  }
  return tg(env, "sendMessage", body);
}

// ---------- admin panel ----------
async function showPanel(env, chat, uid, editMsg) {
  const kb = [
    [{ text: "📺 إدارة الحلقات", callback_data: "m:0" }],
    [{ text: "👥 المستخدمين", callback_data: "u:0" }, { text: "✏️ نص الترحيب", callback_data: "welcome" }],
  ];
  if (isOwner(env, uid)) kb.push([{ text: "🛡 المشرفين", callback_data: "adm" }]);
  kb.push([{ text: "🏠 القايمة الرئيسية", callback_data: "l:0" }]);
  return send(env, chat, "⚙️ <b>لوحة التحكم</b>\n\nأي فيديو تنزله في الجروب بيتسجل لوحده كحلقة جديدة (الكابشن = الاسم).", kb, editMsg);
}

async function showManage(env, chat, page, editMsg) {
  const eps = await getEps(env);
  const kb = [];
  eps.slice(page * PER_PAGE, (page + 1) * PER_PAGE).forEach((e, i) => {
    kb.push([{ text: `${page * PER_PAGE + i + 1}. ${clip(e.title, 40)}`, callback_data: `e:${page * PER_PAGE + i}` }]);
  });
  const pr = pagerRow("m", page, eps.length);
  if (pr.length) kb.push(pr);
  kb.push([{ text: "🔙 رجوع", callback_data: "panel" }]);
  return send(env, chat, `📺 <b>الحلقات (${eps.length})</b>\nاختار حلقة عشان تعدلها.`, kb, editMsg);
}

async function showEpisode(env, chat, i, editMsg) {
  const eps = await getEps(env);
  const e = eps[i];
  if (!e) return showManage(env, chat, 0, editMsg);
  const page = Math.floor(i / PER_PAGE);
  const kb = [
    [{ text: "✏️ تغيير الاسم", callback_data: `r:${i}` }, { text: "🗑 حذف", callback_data: `d:${i}` }],
    [{ text: "⬆️ فوق", callback_data: `u1:${i}` }, { text: "⬇️ تحت", callback_data: `d1:${i}` }],
    [{ text: "▶️ معاينة", callback_data: `p:${i}` }],
    [{ text: "🔙 رجوع", callback_data: `m:${page}` }],
  ];
  const note = e.auto ? "\n(الاسم تلقائي لأن الفيديو نزل من غير كابشن)" : "";
  return send(env, chat, `<b>${i + 1}. ${esc(e.title)}</b>${note}`, kb, editMsg);
}

async function showUsers(env, chat, page, editMsg) {
  const users = await getJ(env, "users", {});
  const arr = Object.entries(users).sort((a, b) => b[1].t - a[1].t);
  const lines = arr.slice(page * 10, page * 10 + 10).map(([id, u], i) => {
    const d = new Date(u.t + 2 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    return `${page * 10 + i + 1}. ${esc(u.n || "-")}${u.u ? " @" + esc(u.u) : ""} <code>${id}</code> · ${d}`;
  });
  const kb = [];
  const pages = Math.ceil(arr.length / 10);
  const row = [];
  if (page > 0) row.push({ text: "◀️", callback_data: `u:${page - 1}` });
  if (page < pages - 1) row.push({ text: "▶️", callback_data: `u:${page + 1}` });
  if (row.length) kb.push(row);
  kb.push([{ text: "🔙 رجوع", callback_data: "panel" }]);
  return send(env, chat, `👥 <b>المستخدمين: ${arr.length}</b> (من وقت تشغيل التتبع)\n\n${lines.join("\n") || "لسه مفيش"}`, kb, editMsg);
}

async function showAdmins(env, chat, editMsg) {
  const c = await cfg(env);
  const kb = c.admins.map((a) => [{ text: `🗑 حذف ${a}`, callback_data: `ra:${a}` }]);
  kb.push([{ text: "➕ إضافة مشرف", callback_data: "aa" }]);
  kb.push([{ text: "🔙 رجوع", callback_data: "panel" }]);
  return send(env, chat, `🛡 <b>المشرفين</b>\nالمالك: <code>${env.OWNER_ID}</code>\n${c.admins.length ? c.admins.map((a) => `• <code>${a}</code>`).join("\n") : "مفيش مشرفين تانيين"}\nالمشرف بيدير الحلقات ونص الترحيب ويشوف المستخدمين، لكن مش المشرفين.`, kb, editMsg);
}

// ---------- updates ----------
async function setState(env, uid, s) {
  if (s) await env.KV.put(`st:${uid}`, JSON.stringify(s), { expirationTtl: 3600 });
  else await env.KV.delete(`st:${uid}`);
}

async function onMessage(env, m) {
  const chat = m.chat.id;
  // Auto-register from storage group
  if (String(chat) === String(env.GROUP_ID)) {
    const isVid = m.video || m.animation || (m.document && (m.document.mime_type || "").startsWith("video/"));
    if (isVid) {
      const r = await addEpisode(env, m.message_id, m.caption);
      if (r) {
        const txt = `✅ اتسجلت حلقة رقم ${r.n}: <b>${esc(r.ep.title)}</b>${r.ep.auto ? "\nمن غير كابشن، غيّر الاسم من لوحة التحكم." : ""}`;
        await tg(env, "sendMessage", {
          chat_id: env.OWNER_ID, text: txt, parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "⚙️ تعديل", callback_data: `e:${r.n - 1}` }]] },
        });
      }
    }
    return;
  }
  if (m.chat.type !== "private") return;
  const uid = m.from.id;
  await trackUser(env, m.from);
  const text = (m.text || "").trim();

  if (text === "/start" || text === "/menu") { await setState(env, uid, null); return showUserList(env, chat, 0); }
  if (text === "/panel" && (await isAdmin(env, uid))) { await setState(env, uid, null); return showPanel(env, chat, uid); }
  if (text === "/cancel") { await setState(env, uid, null); return send(env, chat, "اتلغى.", []); }

  const st = await getJ(env, `st:${uid}`, null);
  if (st && (await isAdmin(env, uid)) && text) {
    if (st.a === "rename") {
      const eps = await getEps(env);
      if (eps[st.i]) { eps[st.i].title = text.slice(0, 100); eps[st.i].auto = false; await putJ(env, "eps", eps); }
      await setState(env, uid, null);
      return showEpisode(env, chat, st.i);
    }
    if (st.a === "welcome") {
      const c = await getJ(env, "cfg", {});
      c.welcome = text.slice(0, 1000); await putJ(env, "cfg", c);
      await setState(env, uid, null);
      return send(env, chat, "اتحفظ نص الترحيب ✅", [[{ text: "🔙 اللوحة", callback_data: "panel" }]]);
    }
    if (st.a === "addadmin" && isOwner(env, uid)) {
      if (!/^\d{5,15}$/.test(text)) return send(env, chat, "ابعت الـ Telegram ID أرقام بس، أو /cancel.", []);
      const c = await getJ(env, "cfg", {});
      c.admins = [...new Set([...(c.admins || []), text])]; await putJ(env, "cfg", c);
      await setState(env, uid, null);
      return showAdmins(env, chat);
    }
  }
  return showUserList(env, chat, 0);
}

async function onEdited(env, m) {
  if (String(m.chat.id) !== String(env.GROUP_ID) || !m.caption) return;
  const eps = await getEps(env);
  const e = eps.find((x) => x.mid === m.message_id);
  if (e) { e.title = m.caption.split("\n")[0].trim(); e.auto = false; await putJ(env, "eps", eps); }
}

async function onCallback(env, q) {
  const uid = q.from.id;
  const chat = q.message.chat.id;
  const mid = q.message.message_id;
  const d = q.data || "";
  const [k, arg] = d.split(":");
  const n = Number(arg);
  await trackUser(env, q.from);
  let answer = "";

  // public actions
  if (k === "l") { await tg(env, "answerCallbackQuery", { callback_query_id: q.id }); return showUserList(env, chat, n, mid); }
  if (k === "p") {
    const eps = await getEps(env);
    const e = eps[n];
    if (!e) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "الحلقة مش موجودة", show_alert: true });
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "جاري الإرسال..." });
    const r = await tg(env, "copyMessage", { chat_id: chat, from_chat_id: env.GROUP_ID, message_id: e.mid, caption: e.title });
    if (!r.ok) await tg(env, "sendMessage", { chat_id: chat, text: "حصلت مشكلة في إرسال الفيديو، جرب تاني بعد شوية." });
    return;
  }

  if (!(await isAdmin(env, uid))) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "للمشرفين بس", show_alert: true });
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  const eps = await getEps(env);

  switch (k) {
    case "panel": await setState(env, uid, null); return showPanel(env, chat, uid, mid);
    case "m": return showManage(env, chat, n, mid);
    case "e": return showEpisode(env, chat, n, mid);
    case "u": return showUsers(env, chat, n, mid);
    case "r":
      await setState(env, uid, { a: "rename", i: n });
      return send(env, chat, `ابعت الاسم الجديد للحلقة:\n<b>${esc(eps[n]?.title || "")}</b>\n(/cancel للإلغاء)`, [], null);
    case "d":
      return send(env, chat, `متأكد إنك عايز تحذف:\n<b>${esc(eps[n]?.title || "")}</b>؟\n(بيتحذف من البوت بس، الفيديو يفضل في الجروب)`, [[{ text: "✅ أيوه احذف", callback_data: `dd:${n}` }, { text: "❌ لا", callback_data: `e:${n}` }]], mid);
    case "dd":
      if (eps[n]) { eps.splice(n, 1); await putJ(env, "eps", eps); }
      return showManage(env, chat, 0, mid);
    case "u1": case "d1": {
      const j = k === "u1" ? n - 1 : n + 1;
      if (eps[n] && eps[j]) { [eps[n], eps[j]] = [eps[j], eps[n]]; await putJ(env, "eps", eps); return showEpisode(env, chat, j, mid); }
      return showEpisode(env, chat, n, mid);
    }
    case "welcome":
      await setState(env, uid, { a: "welcome" });
      return send(env, chat, "ابعت نص الترحيب الجديد (/cancel للإلغاء).\nالحالي:\n" + esc((await cfg(env)).welcome), [], null);
    case "adm": if (!isOwner(env, uid)) return; return showAdmins(env, chat, mid);
    case "aa": if (!isOwner(env, uid)) return; await setState(env, uid, { a: "addadmin" }); return send(env, chat, "ابعت الـ Telegram ID بتاع المشرف الجديد (أرقام). /cancel للإلغاء.", [], null);
    case "ra": {
      if (!isOwner(env, uid)) return;
      const c = await getJ(env, "cfg", {});
      c.admins = (c.admins || []).filter((a) => String(a) !== String(arg));
      await putJ(env, "cfg", c);
      return showAdmins(env, chat, mid);
    }
  }
}

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return new Response("ok");
    if (env.WEBHOOK_SECRET && req.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET)
      return new Response("forbidden", { status: 403 });
    const u = await req.json().catch(() => null);
    if (!u) return new Response("ok");
    try {
      if (u.message) await onMessage(env, u.message);
      else if (u.channel_post) await onMessage(env, u.channel_post);
      else if (u.edited_message) await onEdited(env, u.edited_message);
      else if (u.edited_channel_post) await onEdited(env, u.edited_channel_post);
      else if (u.callback_query) await onCallback(env, u.callback_query);
    } catch (e) { console.log("err", e && e.message); }
    return new Response("ok");
  },
};
