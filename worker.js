import puppeteer from "@cloudflare/puppeteer";
import { run } from "./engine.js";
export default {
  async fetch(req, env, ctx) {
    const fail = (error, status = 400) => Response.json({ error }, { status });
    if (
      new URL(req.url).pathname != "/api" ||
      req.method !== "POST" ||
      req.headers.get("origin") !== new URL(req.url).origin ||
      req.headers.get("content-type") !== "application/json"
    )
      return fail("Запрос отклонён", 403);
    if (!(Number(req.headers.get("content-length") || 9999) <= 4096))
      return fail("Слишком большой запрос", 413);
    let o = await req.json().catch(() => null);
    if (!o || typeof o.url !== "string") return fail("Проверьте ссылку");
    if (
      !(
        await env.LIMITER.limit({
          key: req.headers.get("cf-connecting-ip") || "unknown",
        })
      ).success
    )
      return fail("Слишком много запросов. Подождите минуту.", 429);
    let a = new AbortController();
    req.signal.addEventListener("abort", () => a.abort());
    let stream = new ReadableStream({
      start(controller) {
        const send = (data) => {
          if (!a.signal.aborted)
            controller.enqueue(
              new TextEncoder().encode(JSON.stringify(data) + "\n"),
            );
        };
        ctx.waitUntil(
          run(
            o,
            () => puppeteer.launch(env.BROWSER),
            (data) => env.AI.run("@cf/meta/m2m100-1.2b", data),
            send,
            a.signal,
          ).finally(() => {
            if (!a.signal.aborted) controller.close();
          }),
        );
      },
      cancel() {
        a.abort();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
