// Google-derived lists the admin shows often (calendar, Gemini transcripts, marketing library, thumbnails, Drive folders).
// Each is read straight from Google and kept for a few minutes in app_settings, so pages stay fast. If Google is not
// connected or fails, the last saved copy (or an empty list) is used: the admin never breaks because of Google.
import { getSetting, setSetting } from "../_shared/db.ts";
import { calendar, drive, dq, GDOC, GFOLDER } from "../_shared/gapi.ts";

const REFRESHING: Record<string, Promise<unknown>> = {};
function bg(p: Promise<unknown>) { try { (globalThis as any).EdgeRuntime?.waitUntil?.(p); } catch (_) { /* fire and forget */ } }
/** Google data cache, stale-while-revalidate: fresh copy → return it; stale copy → return it now and refresh in the background;
 *  no copy (or force) → read Google and wait. Screens never wait on Google once a copy exists. */
export async function cached<T>(key: string, maxAgeMs: number, fn: () => Promise<T>, d: T, force = false): Promise<T> {
  const c = await getSetting<any>(key, null);
  const refresh = () => REFRESHING[key] || (REFRESHING[key] = (async () => {
    try { const v = await fn(); await setSetting(key, { at: Date.now(), v }); return v; }
    finally { delete REFRESHING[key]; }
  })());
  if (!force && c && c.at) {
    if (Date.now() - c.at >= maxAgeMs) bg(refresh().catch((e) => console.warn("google refresh failed for " + key + ": " + (e as Error).message)));
    return c.v as T;
  }
  try { return await refresh() as T; }
  catch (e) { console.warn("google read failed for " + key + ": " + (e as Error).message); return c ? c.v as T : d; }
}

/* ── Drive folders (ids remembered in app_settings "drive:folders") ── */
export const CRM_NAMES = { root: "Samhithe CRM", clients: "Clients", schools: "Schools", inbox: "Inbox – drop files here" };
export const MKT_FOLDER_NAME = "Samhithe Marketing Content Master";
export async function folderIds(): Promise<Record<string, string>> { return await getSetting<Record<string, string>>("drive:folders", {}); }
async function live(id: string) { if (!id) return false; const f = await drive.get(id, "id,trashed").catch(() => null); return !!(f && !f.trashed); }
/** CRM folder id: which = "" (root) | "clients" | "schools" | "inbox". Found by name once, created if missing. */
export async function crmFolder(which: "" | "clients" | "schools" | "inbox" = ""): Promise<string> {
  const ids = await folderIds(), k = which || "root";
  if (ids[k] && await live(ids[k])) return ids[k];
  let id = "";
  if (!which) {
    const hit = await drive.list("'root' in parents and name = '" + dq(CRM_NAMES.root) + "' and mimeType = '" + GFOLDER + "' and trashed = false", "id", 1);
    id = hit[0] ? hit[0].id : (await drive.createFolder(CRM_NAMES.root, "root")).id;
  } else id = (await drive.childFolder(await crmFolder(""), CRM_NAMES[which])).id;
  const now = await folderIds(); now[k] = id; await setSetting("drive:folders", now);
  return id;
}
export async function mktFolder(): Promise<string> {
  const ids = await folderIds();
  if (ids.mkt && await live(ids.mkt)) return ids.mkt;
  const hit = await drive.list("name = '" + dq(MKT_FOLDER_NAME) + "' and mimeType = '" + GFOLDER + "' and trashed = false", "id", 1);
  if (!hit[0]) return "";
  const now = await folderIds(); now.mkt = hit[0].id; await setSetting("drive:folders", now);
  return hit[0].id;
}
export const folderUrl = (id: string) => id ? "https://drive.google.com/drive/folders/" + id : "";

/* ── Calendar: the next 8 days ── */
export function events(force = false) {
  return cached("cache:events", 2 * 60000, async () => {
    const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const from = new Date(ymd + "T00:00:00+05:30");                               // midnight India time today
    const to = new Date(from.getTime() + 8 * 86400000);
    return (await calendar.listEvents(from.toISOString(), to.toISOString())).filter((ev) => ev.start && ev.start.dateTime && ev.status !== "cancelled").map((ev) => ({
      id: ev.id, title: ev.summary || "(no title)", start: new Date(ev.start.dateTime).toISOString(), end: new Date(ev.end.dateTime).toISOString(), meet: ev.hangoutLink || "",
      guests: (ev.attendees || []).filter((a: any) => !a.self).map((a: any) => a.email),
    }));
  }, [] as any[], force);
}

/* ── Gemini meeting notes ("… - Notes by Gemini") ── */
export function transcriptList(force = false) {
  return cached("cache:transcripts", 15 * 60000, async () => {
    const files = await drive.list("name contains 'Notes by Gemini' and mimeType = '" + GDOC + "' and trashed = false", "id,name,createdTime,webViewLink", 800);
    const list = files.map((f) => {
      const title = String(f.name), m = title.match(/^(.*?)\s*-?\s*(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})\b/);
      const when = m ? new Date(m[2] + "-" + m[3] + "-" + m[4] + "T" + m[5] + ":" + m[6] + ":00+05:30").toISOString() : new Date(f.createdTime).toISOString();
      const meeting = m ? m[1].replace(/\s*-\s*$/, "").trim() : title.replace(/\s*-\s*Notes by Gemini$/, "");
      return { id: f.id, title, meeting, when, url: f.webViewLink || "https://docs.google.com/document/d/" + f.id + "/edit" };
    });
    list.sort((a, b) => a.when < b.when ? 1 : -1);
    return list;
  }, [] as any[], force);
}

/* ── Marketing content library (folder tree, 3 levels) and post thumbnails ── */
export function library(force = false) {
  return cached("cache:library", 10 * 60000, async () => {
    const root = await mktFolder(); if (!root) return null;
    const groups: any[] = []; let count = 0;
    const walk = async (id: string, path: string, depth: number) => {
      const kids = await drive.list("'" + dq(id) + "' in parents and trashed = false", "id,name,mimeType,webViewLink,modifiedTime", 1000);
      const files = kids.filter((x) => x.mimeType !== GFOLDER).slice(0, Math.max(0, 600 - count)).map((f) => ({ id: f.id, name: f.name, url: f.webViewLink, mime: f.mimeType, updated: f.modifiedTime }));
      count += files.length;
      files.sort((a, b) => a.name < b.name ? -1 : 1);
      if (files.length || depth === 1) groups.push({ name: path, url: folderUrl(id), depth, files });
      if (depth >= 3) return;
      const subs = kids.filter((x) => x.mimeType === GFOLDER).sort((a, b) => a.name < b.name ? -1 : 1);
      for (const x of subs) await walk(x.id, path ? path + " / " + x.name : x.name, depth + 1);
    };
    await walk(root, "", 0);
    return { url: folderUrl(root), groups: groups.filter((g) => g.name).concat(groups.filter((g) => !g.name).map((g) => ({ ...g, name: "Main folder" }))) };
  }, null as any, force);
}
export function thumbs(force = false) {
  return cached("cache:thumbs", 30 * 60000, async () => {
    const lib: any = await library(); if (!lib) return {};
    const ids = (lib.groups || []).filter((g: any) => String(g.name).indexOf("06 Ready to Post") === 0).map((g: any) => (String(g.url || "").match(/folders\/([\w-]+)/) || [])[1]).filter(Boolean);
    const out: Record<string, string> = {};
    const lists = await Promise.all(ids.map((id: string) => drive.list("'" + dq(id) + "' in parents and trashed = false", "id,thumbnailLink", 500).catch(() => [])));
    lists.flat().forEach((f: any) => { if (f.thumbnailLink) out[f.id] = String(f.thumbnailLink).replace(/=s\d+$/, "=s600"); });
    return out;
  }, {} as Record<string, string>, force);
}
