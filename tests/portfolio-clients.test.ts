import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
import { addToPortfolio, portfolioCandidates } from "@/lib/portfolio";
import { clientList, clientWorkspace } from "@/lib/clients";

let db: Db; let client: string; let dealer: string;
const photo = async (basis: string, clientId: string | null, tag: string) => (await db.query<{ id: string }>(
  "INSERT INTO photos (client_id, original_path, original_name, sha256, authorization_basis, tags, shot_type, shot_type_source) VALUES ($1, 'originals/x.jpg', 'x.jpg', md5(random()::text), $2, $3, 'exterior', 'manual') RETURNING id", [clientId, basis, [tag]]))[0].id;
const version = async (photoId: string, sandbox: boolean, review = "approved", provider = "photoroom-native") => (await db.query<{ id: string }>(
  "INSERT INTO photo_versions (photo_id, kind, path, provider, sandbox, review) VALUES ($1, 'composite', 'results/x.jpg', $2, $3, $4) RETURNING id", [photoId, provider, sandbox, review]))[0].id;

beforeAll(async () => {
  db = await openDb({ embeddedDir: ":memory:" }); await migrate(db);
  dealer = (await db.query<{ id: string }>("INSERT INTO dealerships (name, domain, stage) VALUES ('Lot A', 'lota.test', 'client') RETURNING id"))[0].id;
  client = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id, status) VALUES ($1, 'active') RETURNING id", [dealer]))[0].id;
});
afterAll(async () => { await db.close(); });

describe("portfolio", () => {
  it("offers only approved, unwatermarked results; dealer photos need a publishing permission", async () => {
    const own = await photo("own_photos", null, "gallery:own"); const ownV = await version(own, false);
    const sb = await photo("own_photos", null, "gallery:sb"); await version(sb, true);
    const pend = await photo("own_photos", null, "gallery:p"); await version(pend, false, "pending");
    const orig = await photo("own_photos", null, "gallery:o"); await version(orig, false, "approved", "original-unchanged");
    const dl = await photo("dealer_written_permission", client, "gallery:dl"); const dlV = await version(dl, false);
    const c = await portfolioCandidates(db);
    expect(c.map((x) => x.version_id).sort()).toEqual([ownV, dlV].sort());
    expect(c.find((x) => x.version_id === dlV)?.publishable).toBe(false);
    await expect(addToPortfolio(db, dlV, { vehicle_type: "suv", view: "exterior", caption: null })).rejects.toThrow(/publishing permission/);
    await db.query("INSERT INTO permissions (dealership_id, scope, granted, evidence) VALUES ($1, 'publishing', true, 'email 22 Dec')", [dealer]);
    await addToPortfolio(db, dlV, { vehicle_type: "suv", view: "exterior", caption: "Lot A SUV" });
    await addToPortfolio(db, ownV, { vehicle_type: "sedan", view: "exterior", caption: null });
    expect((await portfolioCandidates(db)).length).toBe(0);
  });
});

describe("clients", () => {
  it("counts photos waiting to be processed and never counts processed ones again", async () => {
    const a = await photo("dealer_provided_folder", client, "gallery:new-car");
    await photo("dealer_provided_folder", client, "gallery:new-car");
    await version(a, true, "pending");
    const l = (await clientList(db)).find((x) => x.id === client)!;
    expect(l.waiting).toBe(1);
    const w = await clientWorkspace(db, client);
    expect(w?.galleries.find((g) => g.tag === "gallery:new-car")).toMatchObject({ photos: 2, processed: 1, waiting: 1 });
  });
});
