// Daily price and stock check for Wait List. Runs on GitHub Actions.
import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";

const { SUPABASE_URL, SUPABASE_SERVICE_KEY, VAPID_PUBLIC, VAPID_PRIVATE } = process.env;
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
webpush.setVapidDetails("mailto:noreply@example.com", VAPID_PUBLIC, VAPID_PRIVATE);

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const CUR = { GBP: "£", USD: "$", EUR: "€", AUD: "A$", CAD: "C$" };

function findProduct(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { node.forEach(n => findProduct(n, out)); return out; }
  const t = [].concat(node["@type"] || []).map(String);
  if (t.some(x => /Product/i.test(x)) || node.offers) out.push(node);
  for (const k of ["@graph", "mainEntity", "itemListElement", "hasVariant"]) if (node[k]) findProduct(node[k], out);
  return out;
}
function offerInfo(p) {
  let offers = [].concat(p.offers || []);
  offers = offers.flatMap(o => o && o.offers ? [].concat(o.offers) : [o]).filter(Boolean);
  let price = null, avail = null;
  for (const o of offers) {
    const v = o.price ?? o.lowPrice ?? (o.priceSpecification && [].concat(o.priceSpecification)[0]?.price);
    const n = v != null ? parseFloat(String(v).replace(/[^0-9.]/g, "")) : NaN;
    if (isFinite(n) && n > 0 && (price == null || n < price)) price = n;
    if (o.availability && !avail) avail = String(o.availability);
  }
  return { price, avail };
}
const stockOf = a => /OutOfStock|SoldOut|Discontinued/i.test(a || "") ? "out" : /LimitedAvailability/i.test(a || "") ? "low" : "in";
function sizeStock(node, want, out = {}) {
  for (const p of findProduct(node)) {
    const sz = p.size ? String(p.size.name ?? p.size) : null;
    if (sz && sz.toLowerCase() === want) out.v = stockOf([].concat(p.offers || [])[0]?.availability);
    for (const o of [].concat(p.offers || [])) { const s = o && (o.size ?? o.itemOffered?.size); if (s && String(s.name ?? s).toLowerCase() === want) out.v = stockOf(o.availability); }
  }
  return out.v ?? null;
}
const KEY = process.env.SCRAPER_KEY;
const hasProduct = h => /application\/ld\+json[\s\S]{0,4000}?(Product|offers)/i.test(h) || /product:price:amount|og:price:amount/i.test(h);
async function getHtml(url) {
  let h = "";
  try { const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-GB,en;q=0.9", accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(15000) }); if (r.ok) h = await r.text(); } catch {}
  if (hasProduct(h) || !KEY) return h;
  for (const extra of ["", "&premium=true"]) {
    try { const r = await fetch(`https://api.scraperapi.com/?api_key=${KEY}&url=${encodeURIComponent(url)}${extra}`, { signal: AbortSignal.timeout(70000) }); if (r.ok) { const t = await r.text(); if (hasProduct(t)) return t; h ||= t; } } catch {}
  }
  if (!h) throw new Error("couldn't load page");
  return h;
}
async function check(url, size) {
  const html = await getHtml(url);
  let price = null, avail = null, sized = null;
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const j = JSON.parse(m[1].trim()); if (size && !sized) sized = sizeStock(j, size.toLowerCase());
      for (const p of findProduct(j)) { const o = offerInfo(p); if (o.price != null && price == null) price = o.price; if (o.avail && !avail) avail = o.avail; } } catch {}
  }
  if (price == null) {
    const m = html.match(/<meta[^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([0-9.,]+)["']/i)
      || html.match(/<meta[^>]+content=["']([0-9.,]+)["'][^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["']/i);
    if (m) price = parseFloat(m[1].replace(/,/g, ""));
  }
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
  let stock = null;
  if (avail) stock = /OutOfStock|SoldOut|Discontinued/i.test(avail) ? "out" : /LimitedAvailability/i.test(avail) ? "low" : /InStock|PreOrder|OnlineOnly/i.test(avail) ? "in" : null;
  if (stock !== "out" && /\b(only \d+ left|low (in )?stock|few left|almost gone|selling fast|last (one|few))\b/i.test(text)) stock = "low";
  if (sized) stock = sized;
  return { price, stock };
}

const { data: rows, error } = await sb.from("items").select("id,user_id,data");
if (error) { console.error(error); process.exit(1); }
const { data: setRows } = await sb.from("settings").select("user_id,data");
const cur = Object.fromEntries((setRows || []).map(r => [r.user_id, CUR[r.data?.currency] || "£"]));
const news = {};
let checked = 0, failed = 0;
for (const row of rows) {
  const it = row.data;
  if (!it || it.status !== "wish" || !/^https:\/\//i.test(it.url || "")) continue;
  const n = { ...it, hist: [...(it.hist || [])], checkedAt: Date.now() };
  const sym = cur[row.user_id] || "£";
  const name = it.name || new URL(it.url).hostname;
  try {
    const r = await check(it.url, it.size); checked++;
    n.checkNote = r.price == null && r.stock == null ? "couldn't read price" : "";
    if (r.price != null && r.price !== it.price) {
      n.hist.push({ t: Date.now(), p: r.price }); n.hist = n.hist.slice(-20);
      if (it.price != null && r.price < it.price && (it.was == null || it.price > it.was)) n.was = it.price;
      if (n.was != null && r.price >= n.was) n.was = null;
      n.price = r.price;
      if (it.price != null && r.price < it.price) {
        const hit = it.target != null && r.price <= it.target && !(it.price <= it.target);
        (news[row.user_id] ||= []).push(hit ? `${name} hit your target: ${sym}${r.price}` : `${name} dropped to ${sym}${r.price} (was ${sym}${it.price})`);
      }
    }
    if (r.stock && r.stock !== it.stock) {
      n.stock = r.stock;
      if (r.stock === "low") (news[row.user_id] ||= []).push(`${name}${it.size ? " (size " + it.size + ")" : ""} is low in stock. Only buy it if it was already top of your list.`);
      if (r.stock === "in" && it.stock === "out") (news[row.user_id] ||= []).push(`${name}${it.size ? " in size " + it.size : ""} is back in stock`);
    }
  } catch (e) { failed++; n.checkNote = "couldn't check"; console.log("skip", it.url, e.message); }
  await sb.from("items").update({ data: n, updated_at: new Date().toISOString() }).eq("id", row.id);
  await new Promise(r => setTimeout(r, 1500));
}
console.log(`checked ${checked}, failed ${failed}`);

for (const [uid, lines] of Object.entries(news)) {
  const { data: subs } = await sb.from("push_subs").select("endpoint,sub").eq("user_id", uid);
  const payload = JSON.stringify({ title: lines.length > 1 ? `${lines.length} updates on your Wait List` : "Wait List", body: lines.join("\n"), url: "./#alerts" });
  for (const s of subs || []) {
    try { await webpush.sendNotification(s.sub, payload); }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint); else console.log("push failed", e.statusCode); }
  }
}
