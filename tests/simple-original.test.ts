import { expect, it } from "vitest";
import { openDb } from "@/lib/db"; import { migrate } from "@/lib/db/migrate";
it("an untouched original can be stored as the deliverable version", async () => {
  const d = await openDb({ embeddedDir: ":memory:" }); await migrate(d);
  const p = (await d.query<{ id: string }>("INSERT INTO photos (original_path, original_name, sha256, authorization_basis) VALUES ('o/x.jpg','x','abc','own_photos') RETURNING id"))[0].id;
  await d.query(`INSERT INTO photo_versions (photo_id, kind, path, provider, sandbox, review) VALUES ($1, 'original', 'o/x.jpg', 'original-unchanged', false, 'approved')`, [p]);
  expect((await d.query("SELECT 1 FROM photo_versions WHERE kind = 'original'")).length).toBe(1);
});
