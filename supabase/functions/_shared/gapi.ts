// Direct Google (Calendar + Drive + Docs) and Resend email for Samhithe's Edge Functions. No Apps Script.
// Google access: OAuth client from env GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, refresh token in the locked
// app_settings row "google:oauth" ({ refresh_token, email, connected_at }), written by the google-auth function.
// Email: Resend REST API with env RESEND_API_KEY, sender from env MAIL_FROM (default "Samhithe <hello@samhithe.in>").
import { getSetting } from "./db.ts";

export const TZ = "Asia/Kolkata";
let TOKEN: { v: string; exp: number } | null = null;

export class GoogleNotConnected extends Error { constructor() { super("Google is not connected yet. An admin can connect it under Settings."); } }

export async function googleToken(): Promise<string> {
  if (TOKEN && TOKEN.exp > Date.now() + 60000) return TOKEN.v;
  const o = await getSetting<any>("google:oauth", null);
  const id = Deno.env.get("GOOGLE_CLIENT_ID"), secret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!o || !o.refresh_token || !id || !secret) throw new GoogleNotConnected();
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: o.refresh_token, grant_type: "refresh_token" }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    if (j.error === "invalid_grant") throw new GoogleNotConnected();
    throw new Error("Google sign-in failed: " + (j.error_description || j.error || r.status));
  }
  TOKEN = { v: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return TOKEN.v;
}
export async function googleConnected(): Promise<{ connected: boolean, email?: string }> {
  const o = await getSetting<any>("google:oauth", null);
  return o && o.refresh_token ? { connected: true, email: o.email || "" } : { connected: false };
}

/** Authorised call to a Google REST API. Returns parsed JSON (or raw Response when raw=true). */
export async function gfetch(url: string, init: RequestInit & { raw?: boolean } = {}): Promise<any> {
  const tok = await googleToken();
  const headers = new Headers(init.headers || {}); headers.set("Authorization", "Bearer " + tok);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { ...init, headers });
    if ((r.status === 429 || r.status >= 500) && attempt < 2) { await new Promise((x) => setTimeout(x, 400 * (attempt + 1))); continue; }
    if (init.raw) { if (!r.ok) throw new Error("Google error " + r.status + ": " + (await r.text()).slice(0, 200)); return r; }
    if (r.status === 204) return null;
    const t = await r.text(); let j: any = {}; try { j = t ? JSON.parse(t) : {}; } catch (_) { j = { text: t }; }
    if (!r.ok) { const e: any = new Error("Google error " + r.status + ": " + String((j.error && (j.error.message || j.error)) || t).slice(0, 200)); e.status = r.status; throw e; }
    return j;
  }
}
const qs = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();

/* ───────── Calendar (primary calendar of the connected account) ───────── */
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary";
export const calendar = {
  async listEvents(timeMin: string, timeMax: string, q?: string): Promise<any[]> {
    const out: any[] = []; let page = "";
    do {
      const j = await gfetch(CAL + "/events?" + qs({ timeMin, timeMax, q, singleEvents: true, orderBy: "startTime", maxResults: 250, pageToken: page, timeZone: TZ }));
      out.push(...(j.items || [])); page = j.nextPageToken || "";
    } while (page && out.length < 2000);
    return out;
  },
  async freeBusy(timeMin: string, timeMax: string): Promise<{ start: string, end: string }[]> {
    const j = await gfetch("https://www.googleapis.com/calendar/v3/freeBusy", { method: "POST", body: JSON.stringify({ timeMin, timeMax, timeZone: TZ, items: [{ id: "primary" }] }) });
    return ((j.calendars && j.calendars.primary && j.calendars.primary.busy) || []).map((b: any) => ({ start: b.start, end: b.end }));
  },
  async insertEvent(ev: any, opts: { meet?: boolean, sendUpdates?: "all" | "none" } = {}): Promise<any> {
    const body = { ...ev };
    if (opts.meet) body.conferenceData = { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } };
    return await gfetch(CAL + "/events?" + qs({ conferenceDataVersion: opts.meet ? 1 : undefined, sendUpdates: opts.sendUpdates || "none" }), { method: "POST", body: JSON.stringify(body) });
  },
  async patchEvent(id: string, patch: any, opts: { sendUpdates?: "all" | "none" } = {}): Promise<any> {
    return await gfetch(CAL + "/events/" + encodeURIComponent(id) + "?" + qs({ sendUpdates: opts.sendUpdates || "none" }), { method: "PATCH", body: JSON.stringify(patch) });
  },
  async deleteEvent(id: string, opts: { sendUpdates?: "all" | "none" } = {}): Promise<void> {
    try { await gfetch(CAL + "/events/" + encodeURIComponent(id) + "?" + qs({ sendUpdates: opts.sendUpdates || "none" }), { method: "DELETE" }); }
    catch (e: any) { if (e.status !== 404 && e.status !== 410) throw e; }
  },
};

/* ───────── Drive v3 ───────── */
const DRV = "https://www.googleapis.com/drive/v3/files";
const UPL = "https://www.googleapis.com/upload/drive/v3/files";
export const FILE_FIELDS = "id,name,mimeType,parents,webViewLink,md5Checksum,size,createdTime,modifiedTime,trashed,thumbnailLink";
export const GDOC = "application/vnd.google-apps.document", GFOLDER = "application/vnd.google-apps.folder";
/** Escapes a value for a Drive query string literal. */
export const dq = (s: string) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

async function multipart(meta: any, mime: string, bytes: Uint8Array, method = "POST", id = ""): Promise<any> {
  const boundary = "samhithe" + crypto.randomUUID().replace(/-/g, "");
  const enc = new TextEncoder();
  const head = enc.encode("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(meta) + "\r\n--" + boundary + "\r\nContent-Type: " + mime + "\r\n\r\n");
  const tail = enc.encode("\r\n--" + boundary + "--");
  const body = new Uint8Array(head.length + bytes.length + tail.length); body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
  return await gfetch((id ? UPL + "/" + id : UPL) + "?" + qs({ uploadType: "multipart", fields: FILE_FIELDS, supportsAllDrives: true }),
    { method, headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body });
}

export const drive = {
  async list(q: string, fields = FILE_FIELDS, pageSize = 1000): Promise<any[]> {
    const out: any[] = []; let page = "";
    do {
      const j = await gfetch(DRV + "?" + qs({ q, fields: "nextPageToken,files(" + fields + ")", pageSize: Math.min(pageSize, 1000), pageToken: page, supportsAllDrives: true, includeItemsFromAllDrives: true, spaces: "drive" }));
      out.push(...(j.files || [])); page = j.nextPageToken || "";
    } while (page && out.length < pageSize);
    return out.slice(0, pageSize);
  },
  async get(id: string, fields = FILE_FIELDS): Promise<any> {
    try { return await gfetch(DRV + "/" + encodeURIComponent(id) + "?" + qs({ fields, supportsAllDrives: true })); }
    catch (e: any) { if (e.status === 404) return null; throw e; }
  },
  /** Plain text of a Google Doc (first tab) or a text file. */
  async exportText(id: string): Promise<string> {
    const meta = await drive.get(id, "id,mimeType");
    if (!meta) return "";
    const url = meta.mimeType === GDOC ? DRV + "/" + id + "/export?mimeType=text/plain" : DRV + "/" + id + "?alt=media";
    const r = await gfetch(url, { raw: true });
    return (await r.text()).replace(/^\uFEFF/, "");
  },
  async download(id: string): Promise<{ bytes: Uint8Array, mime: string }> {
    const r = await gfetch(DRV + "/" + encodeURIComponent(id) + "?alt=media&supportsAllDrives=true", { raw: true });
    return { bytes: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get("content-type") || "application/octet-stream" };
  },
  async createFolder(name: string, parentId?: string): Promise<any> {
    return await gfetch(DRV + "?" + qs({ fields: FILE_FIELDS, supportsAllDrives: true }), { method: "POST", body: JSON.stringify({ name, mimeType: GFOLDER, parents: parentId ? [parentId] : undefined }) });
  },
  /** First live folder with this name in the parent (or My Drive root), created if missing. */
  async childFolder(parentId: string, name: string): Promise<any> {
    const hit = await drive.list("'" + dq(parentId) + "' in parents and name = '" + dq(name) + "' and mimeType = '" + GFOLDER + "' and trashed = false", "id,name,webViewLink", 1);
    return hit[0] || await drive.createFolder(name, parentId);
  },
  async rename(id: string, name: string): Promise<any> {
    return await gfetch(DRV + "/" + encodeURIComponent(id) + "?" + qs({ fields: FILE_FIELDS, supportsAllDrives: true }), { method: "PATCH", body: JSON.stringify({ name }) });
  },
  async move(id: string, toParent: string): Promise<any> {
    const cur = await drive.get(id, "id,parents");
    return await gfetch(DRV + "/" + encodeURIComponent(id) + "?" + qs({ addParents: toParent, removeParents: ((cur && cur.parents) || []).join(","), fields: FILE_FIELDS, supportsAllDrives: true }), { method: "PATCH", body: "{}" });
  },
  async upload(name: string, mime: string, bytes: Uint8Array, parentId?: string): Promise<{ id: string, webViewLink: string }> {
    const f = await multipart({ name, parents: parentId ? [parentId] : undefined }, mime || "application/octet-stream", bytes);
    return { ...f, id: f.id, webViewLink: f.webViewLink };
  },
  /** New Google Doc from text. Text that starts with "<" is treated as HTML (headings, lists, bold kept). */
  async createDocFromText(name: string, text: string, parentId?: string): Promise<any> {
    const html = /^\s*</.test(text) ? text : "<html><body>" + text.split("\n").map((l) => "<p>" + l.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" } as any)[c]) + "</p>").join("") + "</body></html>";
    return await multipart({ name, mimeType: GDOC, parents: parentId ? [parentId] : undefined }, "text/html; charset=UTF-8", new TextEncoder().encode(html));
  },
  /** Replaces the content of an existing Google Doc with HTML or text (same file id and link). */
  async replaceDoc(id: string, text: string): Promise<any> {
    const html = /^\s*</.test(text) ? text : "<html><body>" + text.split("\n").map((l) => "<p>" + l.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" } as any)[c]) + "</p>").join("") + "</body></html>";
    return await multipart({ mimeType: GDOC }, "text/html; charset=UTF-8", new TextEncoder().encode(html), "PATCH", id);
  },
  async copy(id: string, name: string, parentId?: string): Promise<any> {
    return await gfetch(DRV + "/" + encodeURIComponent(id) + "/copy?" + qs({ fields: FILE_FIELDS, supportsAllDrives: true }), { method: "POST", body: JSON.stringify({ name, parents: parentId ? [parentId] : undefined }) });
  },
  async trash(id: string): Promise<void> {
    await gfetch(DRV + "/" + encodeURIComponent(id) + "?" + qs({ supportsAllDrives: true }), { method: "PATCH", body: JSON.stringify({ trashed: true }) });
  },
  /** Ids of files whose text contains the query (Drive full-text search). */
  async fullText(query: string): Promise<string[]> {
    const s = String(query || "").replace(/['\\]/g, " ").trim().slice(0, 80); if (s.length < 2) return [];
    return (await drive.list("fullText contains '" + s + "' and trashed = false", "id", 300)).map((f) => f.id);
  },
};

/* ───────── Google Docs (read tabs, e.g. Gemini "Notes" and "Transcript") ───────── */
function docText(content: any[]): string {
  let out = "";
  (content || []).forEach((el: any) => {
    if (el.paragraph) out += (el.paragraph.elements || []).map((x: any) => (x.textRun && x.textRun.content) || (x.person && x.person.personProperties && x.person.personProperties.name) || (x.richLink && x.richLink.richLinkProperties && x.richLink.richLinkProperties.title) || "").join("");
    else if (el.table) (el.table.tableRows || []).forEach((r: any) => { (r.tableCells || []).forEach((c: any) => { out += docText(c.content).replace(/\n$/, "") + "\t"; }); out += "\n"; });
    else if (el.tableOfContents) out += docText(el.tableOfContents.content);
  });
  return out;
}
export const docs = {
  /** Every tab of a Google Doc as { title, text } (nested tabs flattened). */
  async tabs(id: string): Promise<{ title: string, text: string }[]> {
    const d = await gfetch("https://docs.googleapis.com/v1/documents/" + encodeURIComponent(id) + "?includeTabsContent=true");
    const out: { title: string, text: string }[] = [];
    const walk = (tabs: any[]) => (tabs || []).forEach((t: any) => {
      out.push({ title: (t.tabProperties && t.tabProperties.title) || "Notes", text: docText(t.documentTab && t.documentTab.body && t.documentTab.body.content) });
      walk(t.childTabs);
    });
    walk(d.tabs);
    if (!out.length && d.body) out.push({ title: "Notes", text: docText(d.body.content) });
    return out;
  },
  /** Text of the first tab (falls back to Drive export). */
  async firstText(id: string): Promise<string> {
    try { const t = await docs.tabs(id); return t.length ? t[0].text : ""; } catch (_) { return await drive.exportText(id).catch(() => ""); }
  },
};

/* ───────── Email (Resend) ───────── */
const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";
/** True when the connected Google account allowed sending mail (Google Workspace Gmail). */
async function gmailCanSend(): Promise<{ ok: boolean, email: string }> {
  const o = await getSetting<any>("google:oauth", null);
  return { ok: !!(o && o.refresh_token && String(o.scope || "").split(/\s+/).includes(GMAIL_SEND)), email: (o && o.email) || "" };
}
function b64(bytes: Uint8Array) {
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encHeader = (v: string) => /^[\x20-\x7e]*$/.test(v) ? v : "=?UTF-8?B?" + b64(new TextEncoder().encode(v)) + "?=";
/** Sends an email: through the connected Google Workspace Gmail (from nidhi@samhithe.in, appears in Sent) when allowed,
 *  otherwise through Resend if RESEND_API_KEY is set. */
export async function sendMail(m: { to: string | string[], subject: string, html: string, replyTo?: string, fromName?: string }): Promise<string> {
  const to = (Array.isArray(m.to) ? m.to : [m.to]).map((x) => String(x).replace(/[\r\n<>]/g, "").trim()).filter(Boolean);
  if (!to.length) throw new Error("No recipient.");
  const g = await gmailCanSend();
  if (g.ok) {
    const name = (m.fromName || "Nidhi Rao · Samhithe").replace(/[\r\n<>"]/g, "");
    const lines = [
      "From: " + encHeader(name) + " <" + g.email + ">",
      "To: " + to.join(", "),
      ...(m.replyTo ? ["Reply-To: " + m.replyTo.replace(/[\r\n]/g, "")] : []),
      "Subject: " + encHeader(String(m.subject || "").replace(/[\r\n]+/g, " ")),
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64(new TextEncoder().encode(m.html)).replace(/(.{76})/g, "$1\r\n"),
    ];
    const sent = await gfetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw: b64url(new TextEncoder().encode(lines.join("\r\n"))) }),
    });
    return String((sent && sent.id) || "");
  }
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw new Error("Email is not set up yet: reconnect Google and allow sending email.");
  const from0 = Deno.env.get("MAIL_FROM") || "Samhithe <hello@samhithe.in>";
  const addr = (from0.match(/<([^>]+)>/) || [null, from0])[1]!.trim();
  const from = m.fromName ? m.fromName.replace(/[<>"]/g, "") + " <" + addr + ">" : from0;
  let replyTo = m.replyTo;
  if (!replyTo) { const o = await getSetting<any>("google:oauth", null); if (o && o.email) replyTo = o.email; }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject: m.subject, html: m.html, reply_to: replyTo || undefined }),
  });
  if (!r.ok) { const t = await r.text(); throw new Error("Email could not be sent: " + t.slice(0, 200)); }
  return "";
}
export async function mailReady(): Promise<boolean> { return !!Deno.env.get("RESEND_API_KEY") || (await gmailCanSend()).ok; }

/* ───────── Gmail (read-only: sent mail, for the activity log) ───────── */
const GM = "https://gmail.googleapis.com/gmail/v1/users/me";
export const gmail = {
  async listSent(afterEpochSec: number, pageToken?: string): Promise<{ messages: { id: string }[], nextPageToken?: string }> {
    const j = await gfetch(GM + "/messages?" + qs({ q: "in:sent after:" + Math.floor(afterEpochSec), maxResults: 100, pageToken }));
    return { messages: j.messages || [], nextPageToken: j.nextPageToken };
  },
  async getMeta(id: string): Promise<{ id: string, to: string, cc: string, subject: string, date: string, snippet: string, internalDate: number }> {
    const j = await gfetch(GM + "/messages/" + encodeURIComponent(id) + "?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date");
    const h: Record<string, string> = {}; ((j.payload && j.payload.headers) || []).forEach((x: any) => h[String(x.name).toLowerCase()] = String(x.value || ""));
    return { id: j.id, to: h.to || "", cc: h.cc || "", subject: h.subject || "", date: h.date || "", snippet: j.snippet || "", internalDate: Number(j.internalDate) || 0 };
  },
};
