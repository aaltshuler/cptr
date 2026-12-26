import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cachedCount, countReader } from "../src/counts.js";
import type { Page, PageRequest, Reply } from "../src/notebook.js";

const book = {
  asin: "B000000001",
  annotationDays: ["2026-12-24"],
  title: "private title",
  author: "private author",
};
const key = "kindle.count.v1." + book.asin;
const now = Date.parse("2026-12-26T12:00:00Z");
const empty = {
  kind: "book",
  rows: [],
  expected: 0,
  next: "",
  limit: "",
  limitWarning: false,
} satisfies Page;
const row = {
  id: "private-id",
  highlight: true,
  note: true,
  location: true,
  color: false,
  page: false,
};
const first = {
  ...empty,
  rows: [row],
  expected: null,
  next: "private-token",
  limit: "private-limit",
};

function fixture(
  t: TestContext,
  reply: (request: PageRequest) => Reply = () => ({ page: empty }),
) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const storage = new Map<string, string>();
  const messages: unknown[] = [];
  const runtime = {
    async sendMessage(message: { request: PageRequest }) {
      messages.push(message);
      t.mock.timers.tick(400);
      return reply(message.request);
    },
  };
  for (const [name, value] of Object.entries({
    localStorage: {
      getItem: storage.get.bind(storage),
      setItem: storage.set.bind(storage),
    },
    chrome: { runtime },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const stop = new AbortController();
  return { storage, messages, stop, read: countReader(stop.signal) };
}

test("only fresh counts from the same book and annotation day are reusable", (t) => {
  const { storage } = fixture(t);
  const valid = { day: book.annotationDays[0], checkedAt: now, count: 3 };
  assert.equal(cachedCount(book), undefined);
  storage.set(key, "{");
  assert.equal(cachedCount(book), undefined);
  for (const change of [
    { day: "2026-12-23" },
    { checkedAt: now + 1 },
    { checkedAt: String(now) },
    { count: -1 },
    { count: 1.5 },
    { count: "3" },
    { count: 2 ** 53 },
  ]) {
    storage.set(key, JSON.stringify({ ...valid, ...change }));
    assert.equal(cachedCount(book), undefined);
  }
  storage.set(key, JSON.stringify(valid));
  assert.equal(cachedCount({ ...book, asin: "B000000002" }), undefined);
  assert.equal(cachedCount({ asin: book.asin }), undefined);
  t.mock.timers.tick(30 * 86_400_000 - 1);
  assert.equal(cachedCount(book), 3);
  t.mock.timers.tick(1);
  assert.equal(cachedCount(book), undefined);
});

test("verified zero is cached only for books with a valid day", async (t) => {
  const { read, storage } = fixture(t);
  for (const annotationDays of [
    undefined,
    [],
    ["2026-02-29"],
    ["2026-01-01", "bad"],
  ]) {
    assert.equal(await read({ ...book, annotationDays }), 0);
    assert.equal(storage.size, 0);
  }
  assert.equal(await read(book), 0);
  assert.equal(cachedCount(book), 0);
});

test("a duplicate edition requires the same complete set of shelf dates", async (t) => {
  const { read } = fixture(t);
  const edition = { ...book, annotationDays: ["2026-01-10", "2026-12-24"] };
  await read(edition);
  assert.equal(cachedCount(edition), 0);
  assert.equal(cachedCount(book), undefined);
  assert.equal(
    cachedCount({ ...edition, annotationDays: ["2026-01-11", "2026-12-24"] }),
    undefined,
  );
});

test("unavailable or blocked storage leaves verified counts usable in the tab", async (t) => {
  const { read } = fixture(t);
  Reflect.deleteProperty(globalThis, "localStorage");
  assert.equal(cachedCount(book), undefined);
  assert.equal(await read(book), 0);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("blocked");
    },
  });
  assert.equal(cachedCount(book), undefined);
  assert.equal(await read(book), 0);
});

test("only the final count, day and check time are stored after a complete diagnostic read", async (t) => {
  const last = {
    ...empty,
    rows: [{ ...row, id: "note", highlight: false }],
    expected: 1,
  };
  const { read, storage, messages } = fixture(t, ({ token }) => {
    assert.equal(storage.size, 0);
    return { page: token ? last : first };
  });
  assert.equal(await read(book), 1);
  const request = { kind: "book", asin: book.asin };
  assert.deepEqual(messages, [
    { action: "read", request },
    {
      action: "read",
      request: { ...request, token: first.next, limit: first.limit },
    },
  ]);
  assert.deepEqual([...storage.keys()], [key]);
  assert.deepEqual(JSON.parse(storage.get(key)!), {
    day: book.annotationDays[0],
    checkedAt: Date.now(),
    count: 1,
  });
});

test("stopping on the last page discards the result and prevents further requests", async (t) => {
  const { read, storage, messages, stop } = fixture(t, ({ token }) => {
    if (!token) return { page: first };
    stop.abort();
    return { page: { ...empty, expected: 1 } };
  });
  await assert.rejects(read(book), { name: "AbortError" });
  await assert.rejects(read(book), { name: "AbortError" });
  assert.equal(messages.length, 2);
  assert.equal(storage.size, 0);
});

test("a failed continuation never caches a partial count", async (t) => {
  const { read, storage } = fixture(t, ({ token }) =>
    token ? { error: "Sign in" } : { page: first },
  );
  await assert.rejects(read(book), /Sign in/);
  assert.equal(storage.size, 0);
});
