import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { readFile } from "node:fs/promises";
import { createChallengeDemo } from "../../../infra/dev/challenge-demo.ts";

test("recovered four-store demo serves pages/photos/current agents and keeps management outside the demo", async t => {
  const previous = { ...process.env };
  Object.assign(process.env, { NODE_ENV: "development", DEMO_MODE: "true", APP_ORIGIN: "https://shop.example", AGENT_PARENT_URL: "https://guide.example" });
  const server = await createChallengeDemo();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); process.env = previous; });
  const port = (server.address() as { port: number }).port;
  const call = (path: string, data?: unknown, origin = "https://shop.example") => new Promise<{ status: number; headers: Record<string, any>; body: Buffer; json: any }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method: data === undefined ? "GET" : "POST", headers: { Host: "shop.example", Origin: origin, "Accept-Language": "ja", ...(data === undefined ? {} : { "Content-Type": "application/json" }) } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", bytes => chunks.push(bytes));
      res.on("end", () => { const body = Buffer.concat(chunks); resolve({ status: res.statusCode!, headers: res.headers, body, json: res.headers["content-type"]?.includes("application/json") ? JSON.parse(body.toString()) : undefined }); });
    });
    req.on("error", reject); req.end(data === undefined ? undefined : JSON.stringify(data));
  });
  assert.deepEqual((await call("/healthz")).json, { ok: true, shops: ["akari", "trattoria-sole", "kanton-ryu", "komado"] });
  const storefronts = {
    akari: { name: "炉端 灯", englishName: "Robata Akari", heading: "炭火のコースと一品", detail: "同じ厨房でえびを扱います。" },
    "trattoria-sole": { name: "トラットリア ソーレ", englishName: "Trattoria Sole", heading: "薪窯から、テーブルへ", detail: "小麦粉・トマト・モッツァレラ・バジル" },
    "kanton-ryu": { name: "広東 龍", englishName: "Cantonese Ryu", heading: "円卓を囲むコース", detail: "4〜16名様" },
    komado: { name: "こまど", englishName: "Komado Ceramics &amp; Stationery", heading: "店頭に並ぶもの", detail: "土曜 12:00〜21:00" },
  };
  for (const [slug, { name, englishName, heading, detail }] of Object.entries(storefronts)) {
    const page = await call(`/s/${slug}/`);
    const html = page.body.toString();
    assert.equal(page.status, 200);
    for (const text of [name, heading, detail, "架空"]) assert.ok(html.includes(text), `${slug}: ${text}`);
    const enHome = (await call(`/s/${slug}/?lang=en`)).body.toString();
    assert.match(enHome, /<html[^>]* lang="en"/);
    assert.ok(enHome.includes(`<h1>${englishName}</h1>`));
    assert.ok(!enHome.includes(heading));
    for (const category of ["blogs", "announcements"]) {
      const titles = [];
      for (const language of ["ja", "en"]) {
        const archive = await call(`/s/${slug}/${category}?lang=${language}`);
        assert.equal(archive.status, 200);
        const link = archive.body.toString().match(new RegExp(`href="(/s/${slug}/${category}/[a-z0-9-]+\\?lang=${language})">([^<]+)</a>`));
        assert.ok(link, `article in ${slug}/${category} (${language})`);
        const article = await call(link[1]);
        assert.equal(article.status, 200);
        assert.ok(article.body.toString().includes(`<h1>${link[2]}</h1>`));
        titles.push(link[2]);
      }
      assert.notEqual(titles[0], titles[1]);
    }
    const photo = await call(`/s/${slug}/demo-photo.webp`);
    assert.equal(photo.status, 200); assert.equal(photo.headers["content-type"], "image/webp");
    assert.deepEqual(photo.body, await readFile(new URL(`../../../infra/dev/challenge-assets/${slug}.webp`, import.meta.url)));
    const manifest = await call(`/s/${slug}/agent/agent-manifest.json`);
    assert.equal(manifest.status, 200); assert.ok(manifest.json.allowed_peers.includes("https://shop.example"));
    const rpc = (method: string, params?: unknown) => call(`/s/${slug}/agent/mcp`, { jsonrpc: "2.0", id: 1, method, params });
    assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "demo-recovery-test", version: "1" }, capabilities: {} })).status, 200);
    const tools = (await rpc("tools/list")).json.result.tools;
    assert.ok(tools.length > 0); assert.ok(tools.every((tool: any) => tool.annotations?.readOnlyHint === true));
    const info = (await rpc("tools/call", { name: "get_shop_info", arguments: {} })).json;
    assert.ok(JSON.stringify(info).includes(name));
    assert.match(html, /id="assistant-toggle"/);
    assert.match((await call(`/s/${slug}/agent/site.js`)).body.toString(), /voice-bridge/);
    assert.equal((await call(`/s/${slug}/agent/voice-bridge.js`)).status, 200);
    if (slug === "komado") {
      assert.doesNotMatch(html, /id="reserve-form"/);
      assert.equal(manifest.json.networks[0].name, "shop_guide");
      assert.deepEqual(info.result.structuredContent.products, ["作家の器", "手帳", "紙雑貨", "贈り物用の文具"]);
      assert.equal((await call(`/s/${slug}/agent/shop_guide.network.json`)).status, 200);
    }
    if (slug !== "komado") {
      for (const path of ["", "/reserve", "/announcements"]) {
        const response = path ? await call(`/s/${slug}${path}`) : page;
        assert.equal(response.status, 200);
        const nav = response.body.toString().match(/<nav class="public-nav">([\s\S]*?)<\/nav>/)![1];
        const selected = [...nav.matchAll(/<a aria-current="page" href="([^"]+)"/g)].map(match => match[1]);
        assert.deepEqual(selected, [`/s/${slug}${path}?lang=ja`]);
      }
      assert.ok(!html.includes('a[href*="/reserve"]'), "the reservation link must not be highlighted on every page");
      assert.match((await call(`/s/${slug}/agent/site.js`)).body.toString(), /voice-bridge/);
      assert.equal((await call(`/s/${slug}/agent/voice-bridge.js`)).status, 200);
      assert.equal((await call(`/s/${slug}/agent/voice-turn.js`)).status, 200);
      const state = (await call(`/api/public/${slug}`)).json;
      assert.equal(state.config.seating.confirmationCall, false);
      const translated = (await call(`/api/public/${slug}?lang=en`)).json.config;
      assert.equal(translated.name, englishName);
      assert.deepEqual(translated.menus.map((menu: { id: string }) => menu.id), state.config.menus.map((menu: { id: string }) => menu.id));
      for (const menu of translated.menus) assert.doesNotMatch([menu.name, ...menu.ingredients, menu.allergenNote].join(" "), /[ぁ-ヿ一-龯]/u);
    }
  }
  for (const path of ["/", "/api/shops", "/api/workspace", "/api/ai/config", "/s/num05/", "/s/akari-other/"]) assert.equal((await call(path)).status, 404, path);
  for (const path of ["/api/demo-login", "/api/ai/session", "/phone/incoming", "/api/shops/anything/plan"]) assert.equal((await call(path, {})).status, 404, path);
  assert.equal((await call("/api/public/akari/bookings", {}, "https://evil.example")).status, 403);
  const unknown = await call("/s/komado/agent/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "purchase", arguments: {} } });
  assert.equal(unknown.json.error.code, -32602);
});

test("demo startup refuses accidental production or missing explicit origins", async () => {
  const previous = { ...process.env };
  try {
    Object.assign(process.env, { DEMO_MODE: "true", NODE_ENV: "production" });
    await assert.rejects(createChallengeDemo(), /isolated/);
    process.env.NODE_ENV = "development"; delete process.env.AGENT_PARENT_URL;
    await assert.rejects(createChallengeDemo(), /explicit/);
  } finally { process.env = previous; }
});
