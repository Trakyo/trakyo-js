"use client";
import { getTrakyoId } from "@trakyo/analytics";
import { useState } from "react";

export default function Home() {
  const [status, setStatus] = useState("");

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("email");
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, trakyoId: await getTrakyoId(3000) }),
    });
    setStatus(res.ok ? "Signed up." : "Something went wrong.");
  }

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 420, margin: "80px auto" }}>
      <h1>Join the waitlist</h1>
      <form onSubmit={onSubmit}>
        <input name="email" type="email" required placeholder="you@company.com" />
        <button type="submit">Sign up</button>
      </form>
      <p>{status}</p>
    </main>
  );
}
