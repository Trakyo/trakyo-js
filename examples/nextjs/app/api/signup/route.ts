import { Trakyo, TrakyoAPIError } from "trakyo";

export async function POST(req: Request) {
  const { email, trakyoId } = (await req.json()) as { email?: string; trakyoId?: string | null };
  if (!email) return Response.json({ error: "email is required" }, { status: 400 });

  // An event id that stays the same when the form is sent twice, so a double submit counts once.
  // Once you save the user, also send your user id as identity.external_id: renewals and churn
  // reported later from your billing webhooks then attribute to this same visit.
  const signupId = `signup_${email.trim().toLowerCase()}`;

  try {
    const trakyo = new Trakyo(); // reads TRAKYO_API_KEY
    const conversion = await trakyo.conversions.create({
      identity: { email, ...(trakyoId ? { trakyo_id: trakyoId } : {}) },
      event: { kind: "signup", external_id: signupId },
    });
    return Response.json({ ok: true, attribution: conversion.attribution });
  } catch (e) {
    // Never fail a signup because reporting it did.
    console.error("trakyo:", e instanceof TrakyoAPIError ? `${e.code} ${e.requestId}` : e);
    return Response.json({ ok: true });
  }
}
