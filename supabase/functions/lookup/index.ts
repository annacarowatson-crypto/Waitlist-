// Wait List: reads a product page and returns its name, price, photo and stock.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });

function products(n: any, out: any[] = []): any[] {
  if (!n || typeof n !== "object") return out;
  if (Array.isArray(n)) { n.forEach((x) => products(x, out)); return out; }
  const t = [].concat(n["@type"] || []).map(String);
  if (t.some((x) => /Product/i.test(x)) || n.offers) out.push(n);
  for (const k of ["@graph", "mainEntity", "itemListElement", "hasVariant"]) if (n[k]) products(n[k], out);
  return out;
}
const num = (v: unknown) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return isFinite(n) && n > 0 ? n : null; };
const meta = (h: string, k: string) => {
  const a = h.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${k}["'][^>]*content=["']([^"']+)["']`, "i"))
    || h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${k}["']`, "i"));
  return a ? a[1] : null;
};
const decode = (s: string | null) => s ? s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim() : null;

const KEY = Deno.env.get("SCRAPER_KEY");
const hasProduct = (h: string) => /application\/ld\+json[\s\S]{0,4000}?(Product|offers)/i.test(h) || /product:price:amount|og:price:amount/i.test(h);
async function getHtml(url: string): Promise<string> {
  let h = "";
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "en-GB,en;q=0.9", accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(10000) });
    if (r.ok) h = await r.text();
  } catch { /* blocked or slow */ }
  if (hasProduct(h) || !KEY) return h;
  for (const extra of ["", "&premium=true"]) {
    try {
      const r = await fetch(`https://api.scraperapi.com/?api_key=${KEY}&url=${encodeURIComponent(url)}${extra}`, { signal: AbortSignal.timeout(60000) });
      if (r.ok) { const t = await r.text(); if (hasProduct(t)) return t; h ||= t; }
    } catch { /* try next */ }
  }
  return h;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const { url } = await req.json();
    const u = new URL(url);
    if (u.protocol !== "https:" || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(u.hostname)) return json({ error: "bad url" }, 400);
    const h = (await getHtml(u.href)).slice(0, 3_000_000);
    if (!h) return json({ error: "couldn't load page" }, 200);
    const sizes = new Map<string, string>();
    const stockOf = (a: string | null) => a ? (/OutOfStock|SoldOut|Discontinued/i.test(a) ? "out" : /LimitedAvailability/i.test(a) ? "low" : "in") : "in";
    let name: string | null = null, price: number | null = null, currency: string | null = null, image: string | null = null, avail: string | null = null, brand: string | null = null;
    for (const m of h.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        for (const p of products(JSON.parse(m[1].trim()))) {
          const sz = p.size ? String(p.size.name ?? p.size) : null;
          if (sz && sz.length < 20) { const o = [].concat(p.offers || [])[0] as any; sizes.set(sz, stockOf(o?.availability ? String(o.availability) : null)); }
          if (sz && p.isVariantOf) continue;
          name ??= p.name ? String(p.name) : null;
          brand ??= p.brand ? String(p.brand.name ?? p.brand) : null;
          const img = [].concat(p.image || [])[0] as any; image ??= img ? String(img.url ?? img) : null;
          for (const o of [].concat(p.offers || []).flatMap((o: any) => (o && o.offers ? [].concat(o.offers) : [o]))) {
            if (!o) continue;
            const osz = o.size ?? o.itemOffered?.size;
            if (osz && String(osz.name ?? osz).length < 20) sizes.set(String(osz.name ?? osz), stockOf(o.availability ? String(o.availability) : null));
            const v = num(o.price ?? o.lowPrice ?? [].concat(o.priceSpecification || [])[0]?.price);
            if (v != null && (price == null || v < price)) { price = v; currency = o.priceCurrency ?? currency; }
            avail ??= o.availability ? String(o.availability) : null;
          }
        }
      } catch { /* skip bad JSON */ }
    }
    price ??= num(meta(h, "product:price:amount") ?? meta(h, "og:price:amount") ?? meta(h, "price"));
    currency ??= meta(h, "product:price:currency") ?? meta(h, "og:price:currency") ?? meta(h, "priceCurrency");
    name ??= decode(meta(h, "og:title")) ?? decode((h.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] ?? null);
    image ??= meta(h, "og:image");
    if (image) { try { image = new URL(decode(image)!, u.href).href; } catch { image = null; } }
    const store = decode(meta(h, "og:site_name")) ?? brand ?? u.hostname.replace(/^www\./, "");
    const text = h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
    let stock: string | null = avail ? (/OutOfStock|SoldOut|Discontinued/i.test(avail) ? "out" : /LimitedAvailability/i.test(avail) ? "low" : /InStock|PreOrder|OnlineOnly/i.test(avail) ? "in" : null) : null;
    if (!sizes.size && /\b(out of stock|sold out|currently unavailable|uitverkocht|niet (meer )?op voorraad|ausverkauft|nicht (mehr )?verfügbar|agotado|épuisé|esaurito)\b/i.test(text)) stock = "out";
    if (stock !== "out" && /\b(only \d+ left|low (in )?stock|few left|almost gone|selling fast|last (one|few))\b/i.test(text)) stock = "low";
    const urlSize = u.searchParams.get("size") ?? u.searchParams.get("Size") ?? null;
    return json({ name: name?.slice(0, 120) ?? null, price, currency, image, store, stock, sizes: [...sizes].slice(0, 30).map(([size, stock]) => ({ size, stock })), urlSize });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 200);
  }
});
