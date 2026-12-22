import { it } from "vitest"; import fs from "node:fs";
import { openDb } from "@/lib/db"; import { migrate } from "@/lib/db/migrate";
it("business queries run", async () => { const db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  const src = fs.readFileSync("src/app/business/page.tsx", "utf8");
  const qs = [...src.matchAll(/d\.query<[^>]*>\(\s*[`"]([\s\S]*?)[`"]\s*\)/g)].map((m) => m[1]);
  for (const q of qs) await db.query(q); if (qs.length < 8) throw new Error("queries not found"); });
