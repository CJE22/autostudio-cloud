import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { addLotPhoto } from "@/lib/photo/library";

export const dynamic = "force-dynamic";

/** Adds ONE dealer-lot library photo that the browser downloaded from Wikimedia Commons (their servers rate-limit
 *  server-side downloads). Only files listed in fixtures/dealer-lot-set.json are accepted, and only if the bytes match
 *  the SHA-1 Commons publishes; source, author and licence are stored with the untouched original. */
export async function POST(req: Request) {
  const form = await req.formData();
  const title = String(form.get("title") ?? ""), file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "no file" }, { status: 400 });
  try {
    const r = await addLotPhoto(await db(), title, Buffer.from(await file.arrayBuffer()));
    return NextResponse.json(r);
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 }); }
}
