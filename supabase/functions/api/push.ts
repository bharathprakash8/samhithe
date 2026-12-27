// Phone and computer notifications (Web Push, free, no outside service). The keys are made on first use and kept in the locked settings table.
import { db, q, getSetting, setSetting } from "./core.ts";

const te = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; a.forEach((x) => { o.set(x, i); i += x.length; }); return o; };
const EC = { name: "ECDSA", namedCurve: "P-256" }, DH = { name: "ECDH", namedCurve: "P-256" };

async function vapid(): Promise<{ pub: string; jwk: JsonWebKey }> {
  const cur = await getSetting<any>("vapid", null); if (cur && cur.pub) return cur;
  const k = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]) as CryptoKeyPair;
  const v = { pub: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))), jwk: await crypto.subtle.exportKey("jwk", k.privateKey) };
  await db.from("app_settings").upsert({ key: "vapid", value: v }, { onConflict: "key", ignoreDuplicates: true });
  return await getSetting<any>("vapid", v);
}
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, k, len * 8));
}
/** Encrypts a message for one device (RFC 8291, aes128gcm). */
export async function encrypt(text: string, p256dh: string, auth: string) {
  const ua = unb64u(p256dh), me = await crypto.subtle.generateKey(DH, true, ["deriveBits"]) as CryptoKeyPair, mine = new Uint8Array(await crypto.subtle.exportKey("raw", me.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", ua, DH, false, []) }, me.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), shared, cat(te.encode("WebPush: info\0"), ua, mine), 32), salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource }, key, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, body);
}
/** Only the browsers' own push services, so a made-up address can't make this server call somewhere else. */
export const pushHostOk = (u: string) => { try { const x = new URL(u); return x.protocol === "https:" && !x.port && /^(fcm\.googleapis\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com|([\w-]+\.)*push\.apple\.com)$/.test(x.hostname); } catch (_) { return false; } };

async function sendOne(d: any, text: string) {
  const v = await vapid(), key = await crypto.subtle.importKey("jwk", v.jwk, EC, false, ["sign"]);
  const jwt = b64u(te.encode('{"typ":"JWT","alg":"ES256"}')) + "." + b64u(te.encode(JSON.stringify({ aud: new URL(d.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:nidhi@samhithe.in" })));
  const sig = b64u(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(jwt))));
  const r = await fetch(d.endpoint, { method: "POST", signal: AbortSignal.timeout(6000), body: await encrypt(text, d.p256dh, d.auth) as BodyInit,
    headers: { TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: "vapid t=" + jwt + "." + sig + ", k=" + v.pub } });
  await r.body?.cancel();
  if (r.status === 404 || r.status === 410) await db.from("push_devices").delete().eq("endpoint", d.endpoint);   // the person turned it off
  return r.ok;
}
/** Tells people on every device they switched on. Never throws. Returns how many devices were reached. */
export async function notify(who: string[], m: { title: string; body: string; url: string; tag?: string }) {
  try {
    if (!who.length) return 0;
    const devs = await q<any[]>(db.from("push_devices").select("*").in("username", [...new Set(who)]));
    const r = await Promise.allSettled(devs.map((d) => sendOne(d, JSON.stringify(m)))); return r.filter((x) => x.status === "fulfilled" && x.value).length;
  } catch (e) { console.warn("push skipped: " + e); return 0; }
}
export async function admins() {
  return (await q<any[]>(db.from("staff_users").select("username,role,active").eq("active", true))).filter((u) => String(u.role).trim().toLowerCase() === "admin").map((u) => u.username as string);
}
export async function pushKey(_b: any, s: any) {
  const n = await q<any[]>(db.from("push_devices").select("username").eq("username", s.u)); return { ok: true, key: (await vapid()).pub, devices: n.length };
}
export async function pushOn(b: any, s: any) {
  const e = String(b.endpoint || ""), p = String(b.p256dh || ""), a = String(b.auth || "");
  if (e.length > 1000 || !pushHostOk(e) || !/^[\w-]{87}$/.test(p) || !/^[\w-]{22}$/.test(a)) return { ok: false, message: "This browser's notifications aren't supported." };
  await q(db.from("push_devices").upsert({ endpoint: e, username: s.u, p256dh: p, auth: a }, { onConflict: "endpoint" }));
  const n = b.test ? await notify([s.u], { title: "Notifications are on", body: "You'll hear from Samhithe Admin on this device.", url: "#emails", tag: "test" }) : 1;
  return { ok: true, reached: n };
}
export async function pushOff(b: any, s: any) { await q(db.from("push_devices").delete().eq("endpoint", String(b.endpoint || "")).eq("username", s.u)); return { ok: true }; }
