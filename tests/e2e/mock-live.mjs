// Stand-in for Photoroom's live API in end-to-end tests (127.0.0.1 only). Works on the synthetic black car that the
// test uploads: returns the car's own pixels + a floor shadow, transparent or on #EEEEEE. Records every request.
import http from "node:http";
import sharp from "sharp";
const [port] = process.argv.slice(2);
let available = 10; const calls = [];
const inCar = (x, y) => (x >= 250 && x <= 950 && y >= 300 && y <= 540) || [400, 820].some((cx) => (x - cx) ** 2 + (y - 590) ** 2 < 70 ** 2);
http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks);
    if (req.url === "/calls") { res.end(JSON.stringify(calls)); return; }
    if (req.url === "/v2/account") { calls.push({ url: req.url, key: req.headers["x-api-key"] }); res.end(JSON.stringify({ plan: "free_trial", images: { available, subscription: 10 } })); return; }
    if (req.url !== "/v2/edit") { res.writeHead(404); res.end(); return; }
    const form = await new Request("http://x/", { method: "POST", headers: { "content-type": req.headers["content-type"] }, body }).formData();
    calls.push({ url: req.url, key: req.headers["x-api-key"], fields: [...form.keys()], headers: Object.keys(req.headers).filter((h) => h.startsWith("pr-")) });
    available -= 1;
    const img = Buffer.from(await form.get("imageFile").arrayBuffer());
    const { data, info } = await sharp(img).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = info.width, H = info.height, out = Buffer.alloc(W * H * 4), native = form.has("background.color");
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = Math.floor(i / W);
      if (inCar(x, y)) { out[i * 4] = data[i * 3]; out[i * 4 + 1] = data[i * 3 + 1]; out[i * 4 + 2] = data[i * 3 + 2]; out[i * 4 + 3] = 255; }
      else if (y > 540 && y < 680 && x > 200 && x < 1000) out[i * 4 + 3] = 110;
      if (native) { const a = out[i * 4 + 3] / 255; for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(out[i * 4 + c] * a + 238 * (1 - a)); out[i * 4 + 3] = 255; }
    }
    const png = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
    res.writeHead(200, { "content-type": "image/png" }); res.end(png);
  });
}).listen(Number(port), "127.0.0.1");
