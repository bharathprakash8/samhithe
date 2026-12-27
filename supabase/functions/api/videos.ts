// Videos ready for posting: the finished Samhithe videos in Drive (Videos Repository), with a caption and where each was posted.
// Staff need no Drive access: videoFile streams the file through this server, only for videos on this list and only to signed-in roles
// with "Ready to post". What the team saves (caption, plan date, posted links) is kept per video in app_settings "video:<code>".
import { db, q, getSetting, setSetting, audit, todayIST } from "./core.ts";
import * as U from "./util.ts";
import { can } from "./auth.ts";
import { cached, folderUrl, mktFolder } from "./gcache.ts";
import { drive, dq, gfetch, GFOLDER } from "../_shared/gapi.ts";
import { defaultCaption, safetyLine } from "./video-captions.ts";

export const CHANNELS = ["Instagram", "Facebook", "WhatsApp", "YouTube", "LinkedIn"];
const SERIES: Record<string, string> = { new: "New styles", reel: "Animated reels", try: "Try this tonight" };
const FOLDER = "Videos Repository", KEY = "video:";
type Video = { code: string; series: string; no: number; title: string; topic: string; id: string; size: number; updated: string; thumb: string; secs: number; file: string };

/** "Samhithe Reel 02 - The wrong cup (1).mp4" → reel-02 "The wrong cup". Style and voice samples return null. */
export function parseVideo(name: string, top: string): { code: string; series: string; no: number; title: string } | null {
  const n = name.replace(/\.[a-z0-9]+$/i, "").replace(/\s*\(\d+\)$/, "").trim(); let m;
  if ((m = n.match(/Samhithe Reel (\d{1,2}) - (.+)$/))) return { code: "reel-" + m[1].padStart(2, "0"), series: SERIES.reel, no: +m[1], title: m[2] };
  if ((m = n.match(/Samhithe Try This(?: Tonight)? (\d{1,2}) - (.+)$/))) return { code: "try-" + m[1].padStart(2, "0"), series: SERIES.try, no: +m[1], title: m[2].replace(/ v\d+$/, "").replace(/^Ajjis /, "Ajji's ") };
  if (/^10 /.test(top) && (m = n.match(/^(\d{1,2}) (.+)$/))) return { code: "new-" + m[1].padStart(2, "0"), series: SERIES.new, no: +m[1], title: m[2] };
  return null;
}
const topicOf = (folder: string) => folder.replace(/^(\d+|[A-H]) /, "").replace(/ and /g, " & ");
const HOLD = /^HOLD\b/i;

export function videoFiles(force = false): Promise<Video[]> {
  return cached<Video[]>("cache:videos", 20 * 60000, async () => {
    const root = await mktFolder(); if (!root) return [];
    const base = (await drive.list("'" + dq(root) + "' in parents and name = '" + FOLDER + "' and mimeType = '" + GFOLDER + "' and trashed = false", "id", 1))[0];
    if (!base) return [];
    const out: Video[] = [], F = "id,name,mimeType,size,modifiedTime,thumbnailLink,videoMediaMetadata(durationMillis)";
    const read = async (id: string, top: string, folder: string, deeper: boolean): Promise<void> => {
      const kids = await drive.list("'" + dq(id) + "' in parents and trashed = false and (mimeType contains 'video/' or mimeType = '" + GFOLDER + "')", F, 300);
      for (const f of kids) {
        if (f.mimeType === GFOLDER || HOLD.test(f.name)) continue;                                   // a file named HOLD… is not cleared for posting
        const p = parseVideo(String(f.name), top); if (!p) continue;
        out.push({ ...p, topic: topicOf(folder), id: f.id, size: Number(f.size) || 0, updated: f.modifiedTime || "", thumb: String(f.thumbnailLink || "").replace(/=s\d+$/, "=s600"),
          secs: Math.round((Number(f.videoMediaMetadata && f.videoMediaMetadata.durationMillis) || 0) / 1000), file: f.name });
      }
      if (deeper) await Promise.all(kids.filter((x) => x.mimeType === GFOLDER).map((x) => read(x.id, top, x.name, false)));
    };
    const tops = await drive.list("'" + dq(base.id) + "' in parents and mimeType = '" + GFOLDER + "' and trashed = false", "id,name", 50);
    await Promise.all(tops.filter((t) => /^([1-6]|10) /.test(t.name)).map((t) => read(t.id, t.name, t.name, true)));
    const seen = new Map<string, Video>();                                                            // one entry per video, the newest file wins
    out.sort((a, b) => a.updated < b.updated ? 1 : -1).forEach((v) => { if (!seen.has(v.code)) seen.set(v.code, v); });
    const order = ["new", "reel", "try"];
    return [...seen.values()].sort((a, b) => order.indexOf(a.code.split("-")[0]) - order.indexOf(b.code.split("-")[0]) || a.no - b.no);
  }, [], force);
}

type Saved = { caption?: string; captionOk?: string; plan?: string; planChannel?: string; row?: number; posts?: { channel: string; date: string; link: string; by: string }[] };
function view(v: Video, s: Saved) {
  const posts = s.posts || [];
  return { code: v.code, series: v.series, no: v.no, title: v.title, topic: v.topic, size: v.size, secs: v.secs, updated: v.updated, thumb: v.thumb, file: v.file.replace(/\s*\(\d+\)(?=\.)/, ""),
    caption: s.caption || defaultCaption(v.code), edited: !!s.caption, captionOk: s.captionOk || "", safety: safetyLine(v.code),
    plan: s.plan || "", planChannel: s.planChannel || "", posts, status: posts.length ? "Posted" : s.plan ? "Planned" : "To post" };
}
async function savedAll(): Promise<Record<string, Saved>> {
  const rows = await q<any[]>(db.from("app_settings").select("key,value").like("key", KEY + "%")), o: Record<string, Saved> = {};
  rows.forEach((r) => { o[String(r.key).slice(KEY.length)] = r.value || {}; }); return o;
}
export async function videos(b: any, _s: any) {
  const [list, saved] = await Promise.all([videoFiles(!!b.fresh), savedAll()]);
  // A planned video marked as Posted on the Calendar screen counts as posted here too.
  const rows = Object.values(saved).map((x) => x.row).filter(Boolean) as number[];
  const done = rows.length ? await q<any[]>(db.from("content_calendar").select("id,date,live_link").in("id", rows).eq("status", "Posted")) : [];
  Object.values(saved).forEach((x) => {
    const r = done.filter((c) => Number(c.id) === x.row)[0], ch = x.planChannel || "Instagram";
    if (r && !(x.posts || []).some((p) => p.channel === ch)) x.posts = [...(x.posts || []), { channel: ch, date: U.ymdStr(r.date), link: r.live_link || "", by: "Calendar" }];
  });
  return { ok: true, today: todayIST(), channels: CHANNELS, videos: list.map((v) => view(v, saved[v.code] || {})) };
}
const find = async (code: unknown) => (await videoFiles()).filter((v) => v.code === String(code || ""))[0];

/** The video itself, streamed from Drive. Only codes on the list work, so no other Drive file can be read this way. */
export async function videoFile(b: any, s: any): Promise<any> {
  const v = await find(b.code); if (!v) return { ok: false, message: "Video not found. Tap Refresh and try again." };
  const r: Response = await gfetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(v.id) + "?alt=media&supportsAllDrives=true", { raw: true });
  if (b.save) await audit(s.u, "video-download", v.code);
  const h: Record<string, string> = { "Content-Type": "video/mp4", "Cache-Control": "private, no-store" };
  const len = r.headers.get("content-length"); if (len) h["Content-Length"] = len;
  return new Response(r.body, { headers: h });
}

export async function videoSave(b: any, s: any) {
  const v = await find(b.code); if (!v) return { ok: false, message: "Video not found." };
  const key = KEY + v.code, cur = await getSetting<Saved>(key, {}), next: Saved = { ...cur, posts: [...(cur.posts || [])] };
  const cal = async (patch: any) => { if (next.row) await q(db.from("content_calendar").update(patch).eq("id", next.row)); };
  if (b.do === "caption") {
    const t = String(b.caption || "").replace(/\r/g, "").trim().slice(0, 2200), safe = safetyLine(v.code);   // 2,200 is Instagram's limit
    if (t && safe && !t.includes(safe)) return { ok: false, message: "Please keep this safety line in the caption: “" + safe + "”" };
    if (!t || t === defaultCaption(v.code)) delete next.caption; else next.caption = t;
    if ((next.caption || "") !== (cur.caption || "")) delete next.captionOk;                                   // a changed caption needs a fresh OK
  } else if (b.do === "captionOk") {
    if (s.role !== "admin") return { ok: false, message: "Only an admin can approve a caption." };
    if (b.on) next.captionOk = s.name + " · " + todayIST(); else delete next.captionOk;
  } else if (b.do === "plan") {
    if (!can(s, "calendar", "edit")) return { ok: false, message: "Your role can't change the calendar." };
    if (!b.date) {
      if (next.row) await q(db.from("content_calendar").delete().eq("id", next.row).neq("status", "Posted"));
      delete next.plan; delete next.planChannel; delete next.row;
    } else {
      const d = U.ymdOk(b.date), ch = String(b.channel || "Instagram"); if (!d) return { ok: false, message: "Pick a date." };
      if (!CHANNELS.includes(ch)) return { ok: false, message: "Unknown channel." };
      const dow = (new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7, week_of = U.ymdIST(new Date(new Date(d + "T12:00:00Z").getTime() - dow * 86400000));
      const row = { week_of, date: d, channel: ch }; let hit: any[] = [];
      if (next.row) hit = await q<any[]>(db.from("content_calendar").update(row).eq("id", next.row).select("id"));
      if (!hit.length) hit = await q<any[]>(db.from("content_calendar").insert({ ...row, campaign: "Videos", theme: v.topic.slice(0, 60), audience: /teacher/i.test(v.topic) ? "Teachers" : "Parents", format: "Reel video",
        topic: v.title, source: "https://drive.google.com/file/d/" + v.id + "/view#" + v.code, owner: s.u, approval: "Approved", status: "Approved" }).select("id"));
      next.row = Number(hit[0].id); next.plan = d; next.planChannel = ch;
    }
  } else if (b.do === "posted") {
    const ch = String(b.channel || ""), link = String(b.link || "").trim().slice(0, 500), date = U.ymdOk(b.date) || todayIST();
    if (!CHANNELS.includes(ch)) return { ok: false, message: "Choose where it was posted." };
    if (link && !/^https:\/\/[^\s"'<>]+$/i.test(link)) return { ok: false, message: "The link should start with https://" };
    if (date > todayIST()) return { ok: false, message: "That date is in the future. Use Plan instead." };
    next.posts = next.posts!.filter((p) => p.channel !== ch).concat({ channel: ch, date, link, by: s.name });
    if (!next.planChannel || next.planChannel === ch) await cal({ status: "Posted", live_link: link });
  } else if (b.do === "unpost") {
    next.posts = next.posts!.filter((p) => p.channel !== String(b.channel || ""));
    if (next.planChannel === b.channel) await cal({ status: "Approved", live_link: "" });
  } else return { ok: false, message: "Unknown change." };
  await setSetting(key, next); await audit(s.u, "video-" + b.do, v.code);
  return { ok: true, video: view(v, next) };
}
