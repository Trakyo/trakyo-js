import { Trakyo, TrakyoAPIError } from "trakyo";

export async function POST(req: Request) {
  const { email, trakyoId } = (await req.json()) as { email?: string; trakyoId?: string | null };
  if (!email) return Response.json({ error: "email is required" }, { status: 400 });

  // Save the user in your own database first; use your user id as external_id.
  const userId = `user_${crypto.randomUUID()}`;

  try {
    const trakyo = new Trakyo(); // reads TRAKYO_API_KEY
    const conversion = await trakyo.conversions.create({
      identity: { email, external_id: userId, ...(trakyoId ? { trakyo_id: trakyoId } : {}) },
      event: { kind: "signup", external_id: `signup_${userId}` },
    });
    return Response.json({ ok: true, attribution: conversion.attribution });
  } catch (e) {
    // Never fail a signup because reporting it did.
    console.error("trakyo:", e instanceof TrakyoAPIError ? `${e.code} ${e.requestId}` : e);
    return Response.json({ ok: true });
  }
}
