import { test } from "node:test";
import assert from "node:assert/strict";
import { valid, run } from "./engine.js";
import puppeteer from "puppeteer-core";
test("reject unsafe destinations", () => {
  for (let s of [
    "http://localhost",
    "http://[::1]",
    "http://127.1",
    "http://0x7f000001",
    "https://169.254.169.254",
    "http://metadata.google.internal",
    "http://192.168.10.2",
    "http://10.1.1.1",
    "http://172.17.1.1",
    "https://a.com:8080",
    "file:///tmp",
    "javascript:alert(1)",
    "https://example.com@127.0.0.1",
    "http://a.local",
  ])
    assert.ok(!valid(s), s);
  assert.equal(valid("https://example.com/"), "example.com");
});
test("rate limit stops operation", async () => {
  let events = [];
  await run(
    { url: "https://example.com/", source: "ru", target: "en", format: "a4" },
    () =>
      puppeteer.launch({
        executablePath: "/usr/bin/chromium",
        args: ["--no-sandbox"],
      }),
    async () => {
      throw Error("429");
    },
    (x) => events.push(x),
    new AbortController().signal,
    "<p>Проверка квоты</p>",
  );
  assert.match(events.at(-1).error, /лимит/);
  assert.ok(!events.some((x) => x.pdf));
});
