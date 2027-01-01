// Recording an invoice: a double click, a retry or a resent request with the same form must record ONE invoice;
// a new form (new request id) records a new one. Marking paid twice changes nothing the second time.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-inv-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { addInvoice, markInvoicePaid } from "@/app/business-actions";

let db: Db, client = "";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
beforeAll(async () => {
  db = await getDb();
  const d = (await db.query<{ id: string }>("INSERT INTO dealerships (name, is_test) VALUES ('TEST Invoice Motors', true) RETURNING id"))[0].id;
  client = (await db.query<{ id: string }>("INSERT INTO clients (dealership_id, status) VALUES ($1, 'active') RETURNING id", [d]))[0].id;
});
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

describe("invoice recording", () => {
  it("records one invoice however many times the same form is sent, even at the same moment", async () => {
    const f = { client, amount: "300", description: "SIMULATED January", paid: "no", due: "", request_id: randomUUID() };
    await addInvoice(form(f));
    await addInvoice(form(f));                                   // second click / retry
    await Promise.all([addInvoice(form(f)), addInvoice(form(f)), addInvoice(form(f))]);   // resent in parallel
    expect((await db.query("SELECT 1 FROM invoices WHERE client_id = $1", [client])).length).toBe(1);
    await addInvoice(form({ ...f, request_id: randomUUID() }));  // a new form is a new invoice
    expect((await db.query("SELECT 1 FROM invoices WHERE client_id = $1", [client])).length).toBe(2);
  });
  it("marking paid twice keeps the first payment date", async () => {
    const id = (await db.query<{ id: string }>("SELECT id FROM invoices WHERE client_id = $1 LIMIT 1", [client]))[0].id;
    await markInvoicePaid(form({ id }));
    const first = (await db.query<{ paid_at: string }>("SELECT paid_at::text FROM invoices WHERE id = $1", [id]))[0].paid_at;
    await new Promise((r) => setTimeout(r, 20));
    await markInvoicePaid(form({ id }));
    expect((await db.query<{ paid_at: string }>("SELECT paid_at::text FROM invoices WHERE id = $1", [id]))[0].paid_at).toBe(first);
  });
});
