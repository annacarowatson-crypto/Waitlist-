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
  // the visible page says sold out (e.g. the colour in the link is gone), trust that over the shop-wide data
  if (!sized && /\b(out of stock|sold out|currently unavailable|uitverkocht|niet (meer )?op voorraad|ausverkauft|nicht (mehr )?verfügbar|agotado|épuisé|esaurito)\b/i.test(text)) stock = "out";
  if (stock !== "out" && /\b(only \d+ left|low (in )?stock|few left|almost gone|selling fast|last (one|few))\b/i.test(text)) stock = "low";
  if (sized) stock = sized;
  return { price, stock };
}

// Cheaper elsewhere: search Google Shopping (via SerpApi) every few days per item
const SERP = process.env.SERPAPI_KEY, SERPER = process.env.SERPER_KEY;
let serperOut = false;
function money(s) {
  let t = String(s || "").replace(/[^0-9.,]/g, "");
  const d = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
  if (d >= 0 && t.length - d - 1 !== 3) t = t.slice(0, d).replace(/[.,]/g, "") + "." + t.slice(d + 1);
  else t = t.replace(/[.,]/g, "");
  return parseFloat(t);
}
const GL = { GBP: ["uk", "en", "google.co.uk"], EUR: ["nl", "nl", "google.nl"], USD: ["us", "en", "google.com"], AUD: ["au", "en", "google.com.au"], CAD: ["ca", "en", "google.ca"] };
const STOP = new Set("the a an and or with for in of to by de het een en met voor van dames heren women men womens mens".split(" "));
const words = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length > 1 && !STOP.has(w));
function sameProduct(want, title) {
  const a = words(want), b = new Set(words(title));
  if (!a.length) return false;
  return a.filter(w => b.has(w)).length / a.length >= 0.6;
}
async function cheaperElsewhere(it, cur) {
  const [gl, hl, dom] = GL[cur] || GL.GBP;
  const store = (it.store || "").toLowerCase();
  const q = [it.store && !/\./.test(it.store) ? it.store : "", it.name].filter(Boolean).join(" ").slice(0, 120);
  let list = null;
  // Serper first (2,500 free searches), then SerpApi (250 free a month)
  if (SERPER && !serperOut) {
    const r = await fetch("https://google.serper.dev/shopping", { method: "POST", headers: { "X-API-KEY": SERPER, "content-type": "application/json" }, body: JSON.stringify({ q, gl, hl }), signal: AbortSignal.timeout(30000) });
    if (r.ok) list = ((await r.json()).shopping || []).map(x => ({ title: x.title, source: x.source, extracted_price: money(x.price), product_link: x.link }));
    else { serperOut = true; console.log("serper unavailable", r.status); }
  }
  if (!list && SERP) {
    const r = await fetch(`https://serpapi.com/search.json?engine=google_shopping&q=${encodeURIComponent(q)}&gl=${gl}&hl=${hl}&google_domain=${dom}&api_key=${SERP}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error("serpapi " + r.status);
    list = (await r.json()).shopping_results || [];
  }
  if (!list) throw new Error("no search service available");
  console.log(`shopping search: ${list.length} results via ${SERPER && !serperOut && list ? "serper" : "serpapi"}`);
  return list
    .filter(x => typeof x.extracted_price === "number" && x.extracted_price < it.price * 0.97 && x.extracted_price > it.price * 0.4)
    .filter(x => sameProduct(it.name, x.title) && String(x.source || "").toLowerCase() !== store)
    .sort((a, b) => a.extracted_price - b.extracted_price).slice(0, 3)
    .map(x => ({ source: String(x.source || "").slice(0, 40), price: x.extracted_price, title: String(x.title || "").slice(0, 100), link: /^https:\/\//.test(x.product_link || "") ? x.product_link : null }));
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
  if (!SERP && !SERPER) console.log("no shopping search key set");
  if ((SERP || SERPER) && n.name && n.price != null && (process.env.FORCE_DEALS === "1" || !it.dealAt || Date.now() - it.dealAt > 3 * 864e5)) {
    try {
      const curCode = Object.keys(CUR).find(k => CUR[k] === sym) || "GBP";
      const deals = await cheaperElsewhere(n, curCode);
      n.deals = deals; n.dealAt = Date.now(); console.log(`cheaper elsewhere: ${deals.length}`);
      const best = deals[0], prev = (it.deals || [])[0];
      if (best && (!prev || best.price < prev.price || best.source !== prev.source))
        (news[row.user_id] ||= []).push(`${name} is ${sym}${best.price} at ${best.source} (you're watching it at ${sym}${n.price})`);
    } catch (e) { console.log("deal search failed", e.message); }
  }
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
