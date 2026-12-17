// Local stand-in for Photoroom during end-to-end tests: returns a pre-made mask for known test photos (by sha256).
// Masks come from the original AutoStudio lab cache (BiRefNet), NOT from Photoroom - only the plumbing is tested.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
const [port, mapFile] = process.argv.slice(2);
const map = JSON.parse(fs.readFileSync(mapFile, "utf8")); // sha256 -> mask path
const calls = [];
http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (req.url === "/calls") { res.end(JSON.stringify(calls)); return; }
    calls.push({ url: req.url, key: req.headers["x-api-key"] ?? "", bytes: body.length });
    // find the image part: hash every known original against the body
    const hit = Object.entries(map).find(([, v]) => body.includes(fs.readFileSync(v.original).subarray(0, 4096)));
    if (!hit) { res.writeHead(400); res.end("unknown image"); return; }
    if (req.url.startsWith("/v1/segment")) {
      res.writeHead(200, { "content-type": "image/png", "x-uncertainty-score": "0.08" });
      res.end(fs.readFileSync(hit[1].mask));
    } else { res.writeHead(404); res.end(); }
  });
}).listen(Number(port), "127.0.0.1");
