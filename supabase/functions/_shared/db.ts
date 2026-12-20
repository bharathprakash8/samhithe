// Service-role database client shared by all Samhithe Edge Functions. Tables use RLS with no public policies,
// so only these server functions can read or write them.
import { createClient } from "npm:@supabase/supabase-js@2";

export const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

export async function q<T = any>(p: PromiseLike<{ data: T | null; error: any }>): Promise<T> {
  const { data, error } = await p; if (error) throw new Error(error.message); return data as T;
}
export async function getSetting<T = any>(key: string, d: T): Promise<T> {
  const r = await q<any[]>(db.from("app_settings").select("value").eq("key", key).limit(1));
  return r.length ? r[0].value as T : d;
}
export async function setSetting(key: string, value: unknown) {
  await q(db.from("app_settings").upsert({ key, value, updated_at: new Date().toISOString() }));
}
export async function delSetting(key: string) { await db.from("app_settings").delete().eq("key", key); }
