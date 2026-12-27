import ip from "npm:ipaddr.js@2.2.0";
const origin = "https://alexasryan.github.io";
const headers = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization,content-type,apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
function reply(status: number, body: object) {
  return Response.json(body, { status, headers });
}
const env = (k: string) => Deno.env.get(k)!;
async function admit(req: Request) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const addr =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
    "shared";
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      key + addr + new Date().toISOString().slice(0, 10),
    ),
  );
  const client_hash = Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const r = await fetch(
    env("SUPABASE_URL") + "/rest/v1/rpc/formatranslate_admit",
    {
      method: "POST",
      headers: {
        apikey: key,
        authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify({ client_hash }),
    },
  );
  if (!r.ok) throw Error("quota");
  return (await r.json()) === true;
}
function validate(u: URL) {
  if (
    !/^https?:$/.test(u.protocol) ||
    u.username ||
    u.password ||
    u.port ||
    u.href.length > 2048 ||
    !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(u.hostname) ||
    /(^|\.)(localhost|internal|local|home|lan|arpa|invalid|test|onion|metadata|nip\.io|sslip\.io|supabase\.co)$/.test(
      u.hostname,
    )
  )
    throw Error("blocked");
}
async function checkDNS(host: string, signal: AbortSignal) {
  const records = (
    await Promise.all(
      ["A", "AAAA"].map(async (type) => {
        const r = await fetch(
          "https://dns.google/resolve?name=" + host + "&type=" + type,
          { signal, redirect: "error" },
        );
        const data = await r.json();
        if (data.Status !== 0) throw Error("dns");
        return (data.Answer || []).filter(
          (x: { type: number }) => x.type === 1 || x.type === 28,
        );
      }),
    )
  ).flat();
  if (
    !records.length ||
    records.some((r) => ip.parse(r.data).range() !== "unicast")
  )
    throw Error("blocked");
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS")
    return new Response(null, { status: 204, headers });
  if (
    req.headers.get("origin") !== origin ||
    req.method !== "POST" ||
    !req.headers.get("content-type")?.startsWith("application/json")
  )
    return reply(403, { error: "origin" });
  if (Number(req.headers.get("content-length") || 9999) > 4096)
    return reply(413, { error: "size" });
  try {
    const { url } = await req.json();
    let u = new URL(url);
    validate(u);
    if (!(await admit(req))) return reply(429, { error: "limit" });
    const signal = AbortSignal.timeout(14000);
    for (let i = 0; i < 5; i++) {
      validate(u);
      await checkDNS(u.hostname, signal);
      const r = await fetch(u, {
        redirect: "manual",
        signal,
        credentials: "omit",
        headers: { Accept: "text/html", "Accept-Language": "ru,en;q=0.7" },
      });
      if (
        [301, 302, 303, 307, 308].includes(r.status) &&
        r.headers.has("location")
      ) {
        await r.body?.cancel();
        u = new URL(r.headers.get("location")!, u);
        continue;
      }
      if (
        !r.ok ||
        !r.body ||
        !/^text\/html\b/i.test(r.headers.get("content-type") || "")
      ) {
        await r.body?.cancel();
        return reply(422, { error: "unavailable" });
      }
      const reader = r.body.getReader(),
        decoder = new TextDecoder();
      let html = "",
        bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 2000000) {
          await reader.cancel();
          return reply(413, { error: "size" });
        }
        html += decoder.decode(value, { stream: true });
      }
      return reply(200, { html: html + decoder.decode() });
    }
    return reply(400, { error: "redirect" });
  } catch (e) {
    let code = e instanceof Error ? e.message : "";
    return reply(400, {
      error: ["blocked", "dns", "quota"].includes(code) ? code : "unavailable",
    });
  }
});
