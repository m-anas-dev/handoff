// These run against the real test warehouse over HTTP, with a throwaway database.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { createWarehouse } from "../fake-warehouse/warehouse.ts";

const { dir, url } = vi.hoisted(() => ({ dir: { path: "" }, url: { db: "" } }));
vi.mock("../app/db.server", () => ({ default: new PrismaClient({ datasourceUrl: url.db }) }));

const SHOP = "test.myshopify.com";
let db: PrismaClient;
let send: typeof import("../app/handoff/send.server");
let fix: typeof import("../app/handoff/fix.server");
let lists: typeof import("../app/handoff/lists.server");
let settings: typeof import("../app/handoff/settings.server");
let importer: typeof import("../app/handoff/import.server");
let warehouse: ReturnType<typeof createWarehouse>;

beforeAll(async () => {
  dir.path = mkdtempSync(join(tmpdir(), "handoff-"));
  url.db = `file:${join(dir.path, "test.sqlite")}`;
  db = (await import("../app/db.server")).default;
  for (const name of readdirSync("prisma/migrations").sort()) {
    if (name.endsWith(".toml")) continue;
    const sql = readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8");
    for (const statement of sql.split(";")) {
      if (statement.trim()) await db.$executeRawUnsafe(statement);
    }
  }
  send = await import("../app/handoff/send.server");
  fix = await import("../app/handoff/fix.server");
  lists = await import("../app/handoff/lists.server");
  settings = await import("../app/handoff/settings.server");
  importer = await import("../app/handoff/import.server");
});

afterAll(async () => {
  await db.$disconnect();
  rmSync(dir.path, { recursive: true });
});

beforeEach(async () => {
  await db.order.deleteMany();
  await db.skuMatch.deleteMany();
  await db.shop.deleteMany();
  await db.shop.create({ data: { shop: SHOP } });
  warehouse?.server.closeAllConnections();
  warehouse?.server.close();
  warehouse = createWarehouse({ slowMs: 9_000 });
  await new Promise<void>((ready) => warehouse.server.listen(0, "127.0.0.1", ready));
  process.env.WAREHOUSE_URL = `http://127.0.0.1:${(warehouse.server.address() as AddressInfo).port}`;
});

function shopifyOrder(number: number, change: { sku?: string | null; zip?: string | null } = {}) {
  return {
    id: `gid://shopify/Order/${number}`,
    name: `#${number}`,
    createdAt: new Date().toISOString(),
    cancelledAt: null,
    shippingAddress: {
      name: "Maya Ellison",
      address1: "48 Alder Street",
      address2: null,
      city: "Portland",
      provinceCode: "OR",
      zip: "97205",
      countryCodeV2: "US",
      ...("zip" in change ? { zip: change.zip! } : {}),
    },
    lineItems: {
      nodes: [
        {
          name: "Snowboard",
          sku: "sku" in change ? change.sku! : "sku-managed-1",
          currentQuantity: 1,
          requiresShipping: true,
        },
      ],
    },
  };
}

const add = async (...args: Parameters<typeof shopifyOrder>) => {
  await importer.saveOrder(SHOP, shopifyOrder(...args));
  return db.order.findFirstOrThrow({ where: { name: `#${args[0]}` } });
};
const reload = (id: string) => db.order.findUniqueOrThrow({ where: { id } });
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

test("a new order reaches the warehouse", async () => {
  const { id } = await add(1);
  await send.sendDueOrders();
  expect(await reload(id)).toMatchObject({ status: "sent", warehouseId: "WH-1", attempts: 1 });
  expect(warehouse.orders()).toHaveLength(1);
});

test("the same order reported twice by Shopify is saved and sent once", async () => {
  await add(1);
  await send.sendDueOrders();
  await add(1);
  await send.sendDueOrders();
  expect(await db.order.count()).toBe(1);
  expect(warehouse.orders()).toHaveLength(1);
});

test("two senders at the same moment make one request", async () => {
  const { id } = await add(1);
  await Promise.all([send.sendOrder(id), send.sendOrder(id)]);
  expect((await reload(id)).attempts).toBe(1);
  expect(warehouse.orders()).toHaveLength(1);
});

test("when the warehouse's answer is lost, trying again doesn't create a second order", async () => {
  const { id } = await add(1);
  warehouse.setMode("slow");
  await send.sendDueOrders();
  expect((await reload(id)).status).toBe("retrying");
  expect(warehouse.orders()).toHaveLength(1); // It did arrive

  warehouse.setMode("normal");
  await send.sendDueOrders(later(2));
  expect(await reload(id)).toMatchObject({ status: "sent", warehouseId: "WH-1", attempts: 2 });
  expect(warehouse.orders()).toHaveLength(1);
});

test("while the warehouse is down it waits longer each time, then asks for help", async () => {
  const { id } = await add(1);
  warehouse.setMode("down");
  for (const wait of [1, 5, 15, 60]) {
    await db.order.update({ where: { id }, data: { nextTryAt: new Date() } });
    await send.sendDueOrders();
    const order = await reload(id);
    expect(order.status).toBe("retrying");
    expect(Math.round((order.nextTryAt!.getTime() - Date.now()) / 60_000)).toBe(wait);
  }
  await send.sendDueOrders(later(61));
  expect(await reload(id)).toMatchObject({ status: "attention", problem: "no_answer", attempts: 5 });
});

test("an order is not tried again before its time", async () => {
  const { id } = await add(1);
  warehouse.setMode("down");
  await send.sendDueOrders();
  await send.sendDueOrders();
  expect((await reload(id)).attempts).toBe(1);
});

test.each([
  ["an unknown SKU", { sku: "nope" }, "unknown_sku", "nope"],
  ["no SKU", { sku: null }, "missing_sku", "Snowboard"],
  ["a missing ZIP code", { zip: null }, "missing_address", "zip"],
])("%s goes straight to a person", async (_, change, problem, problemDetail) => {
  const { id } = await add(1, change);
  await send.sendDueOrders();
  await send.sendDueOrders(later(120));
  expect(await reload(id)).toMatchObject({ status: "attention", problem, problemDetail, attempts: 1 });
  expect(warehouse.orders()).toHaveLength(0);
});

test("an order left half-sent by a crash is picked up again", async () => {
  const { id } = await add(1);
  await db.order.update({ where: { id }, data: { status: "sending", nextTryAt: null } });
  await send.sendDueOrders(later(2));
  expect((await reload(id)).status).toBe("sent");
});

const received = () => warehouse.orders().map((order) => JSON.parse(order.body));

test("matching a SKU sends every order stuck on it, and later ones need no help", async () => {
  const first = await add(1, { sku: "sku-hosted-1" });
  const second = await add(2, { sku: "sku-hosted-1" });
  const other = await add(3, { sku: "nope" });
  await send.sendDueOrders();

  const stuck = await reload(first.id);
  expect((await fix.stuckOnSameSku(stuck)).map(({ name }) => name)).toEqual(["#2"]);
  expect(await fix.fixSku(stuck, "")).toHaveProperty("sku");
  expect(await fix.fixSku(stuck, "not-a-product")).toHaveProperty("sku");
  expect(await fix.fixSku(stuck, "BOARD-3P-01")).toBeNull();
  await send.sendDueOrders();

  expect((await reload(first.id)).status).toBe("sent");
  expect((await reload(second.id)).status).toBe("sent");
  expect((await reload(other.id)).status).toBe("attention");

  const { id } = await add(4, { sku: "sku-hosted-1" });
  await send.sendDueOrders();
  expect((await reload(id)).status).toBe("sent");
  expect(received().every((order) => order.items[0].sku === "BOARD-3P-01")).toBe(true);
});

test("a product without a SKU can be matched too", async () => {
  const { id } = await add(1, { sku: null });
  await send.sendDueOrders();
  expect(await fix.fixSku(await reload(id), "BOARD-LIQ-01")).toBeNull();
  expect((await reload(id)).status).toBe("sent");
});

test("a corrected address is checked, then sent", async () => {
  const { id } = await add(1, { zip: null });
  await send.sendDueOrders();
  expect(await fix.fixAddress(await reload(id), { zip: "" })).toEqual({ zip: "Enter the ZIP code" });
  expect(await fix.fixAddress(await reload(id), { zip: "123" })).toEqual({
    zip: "Enter a 5-digit ZIP code",
  });
  expect(await fix.fixAddress(await reload(id), { zip: "97205" })).toBeNull();
  expect((await reload(id)).status).toBe("sent");
  expect(received()[0].shipTo).toMatchObject({ zip: "97205", city: "Portland" });
});

test("a taken number: the same order is marked sent, nothing goes out", async () => {
  warehouse.addByHand("1");
  const { id } = await add(1);
  await send.sendDueOrders();
  expect(await reload(id)).toMatchObject({ status: "attention", problem: "duplicate_number" });
  expect(await fix.fixDuplicate(await reload(id), "")).toHaveProperty("answer");
  expect(await fix.fixDuplicate(await reload(id), "same")).toBeNull();
  expect((await reload(id)).status).toBe("sent");
  expect(warehouse.orders()).toHaveLength(1);
});

test("a taken number: a different order goes out with the next free one", async () => {
  warehouse.addByHand("1");
  warehouse.addByHand("1-2");
  const { id } = await add(1);
  await send.sendDueOrders();
  await fix.fixDuplicate(await reload(id), "different");
  expect((await reload(id)).problem).toBe("duplicate_number");
  await fix.fixDuplicate(await reload(id), "different");
  expect((await reload(id)).status).toBe("sent");
  expect(received()[0].number).toBe("1-3");
});

test("trying again now sends a waiting order, but never one that was already sent", async () => {
  const { id } = await add(1);
  warehouse.setMode("down");
  await send.sendDueOrders();
  warehouse.setMode("normal");
  expect(await fix.tryNow(await reload(id))).toBeNull();
  expect((await reload(id)).status).toBe("sent");

  expect(await fix.tryNow(await reload(id))).toHaveProperty("form");
  expect(warehouse.orders()).toHaveLength(1);
});

test("an order with no address at all says so", async () => {
  await importer.saveOrder(SHOP, { ...shopifyOrder(1), shippingAddress: null });
  await send.sendDueOrders();
  const { id } = await db.order.findFirstOrThrow();
  expect(await reload(id)).toMatchObject({ problem: "missing_address", problemDetail: null });
  const address = { name: "Maya Ellison", address1: "48 Alder Street", city: "Portland", zip: "97205" };
  expect(await fix.fixAddress(await reload(id), address)).toHaveProperty("countryCodeV2");
  expect(await fix.fixAddress(await reload(id), { ...address, countryCodeV2: "us" })).toBeNull();
  expect((await reload(id)).status).toBe("sent");
});

test("orders can be filtered, searched and paged, and stay within their store", async () => {
  for (let number = 1; number <= 27; number++) await add(number);
  await importer.saveOrder("other.myshopify.com", shopifyOrder(99));
  await db.order.updateMany({ where: { name: "#5" }, data: { customer: "Theo Marsh", status: "sent" } });

  const first = await lists.listOrders(SHOP, "all", "", 1);
  const second = await lists.listOrders(SHOP, "all", "", 2);
  expect([first.orders.length, first.hasMore]).toEqual([25, true]);
  expect([second.orders.length, second.hasMore]).toEqual([2, false]);

  const names = async (...args: ["all" | "sent" | "attention", string]) =>
    (await lists.listOrders(SHOP, ...args, 1)).orders.map(({ name }) => name);
  expect(await names("all", "theo")).toEqual(["#5"]);
  expect(await names("all", "#27")).toEqual(["#27"]);
  expect(await names("all", "#99")).toEqual([]);
  expect(await names("sent", "")).toEqual(["#5"]);
  expect(await lists.countOrders(SHOP)).toMatchObject({ all: 27, sent: 1, progress: 26, attention: 0 });
});

test("the SKU page lists what needs a match first, and saving one frees its orders", async () => {
  await db.skuMatch.create({ data: { shop: SHOP, storeSku: "old", warehouseSku: "BOARD-OXY-01" } });
  await add(1, { sku: "sku-hosted-1" });
  await add(2, { sku: "sku-hosted-1" });
  await send.sendDueOrders();
  expect(await lists.listSkus(SHOP)).toMatchObject([
    { storeSku: "sku-hosted-1", title: "Snowboard", warehouseSku: "", stuckOrders: 2 },
    { storeSku: "old", warehouseSku: "BOARD-OXY-01", stuckOrders: 0 },
  ]);

  expect(await fix.saveMatch(SHOP, "sku-hosted-1", "BOARD-3P-01")).toEqual({ error: null, released: 2 });
  await send.sendDueOrders();
  expect(warehouse.orders()).toHaveLength(2);
});

test("a wrong API key stops orders, and a working one lets them all go", async () => {
  const url = process.env.WAREHOUSE_URL!;
  expect(await settings.saveConnection(SHOP, { url, key: "wrong" })).toMatchObject({ health: "bad_key" });
  await add(1);
  await add(2);
  await add(3, { sku: "nope" });
  await send.sendDueOrders();
  expect(await db.order.count({ where: { problem: "bad_key" } })).toBe(3);

  // Testing a connection doesn't save it. Saving without a key keeps the old one.
  expect(await settings.testConnection(SHOP, { url, key: "demo-key" })).toMatchObject({ health: "connected" });
  expect(await settings.saveConnection(SHOP, { url, key: "" })).toMatchObject({ health: "bad_key" });
  expect(await settings.saveConnection(SHOP, { url, key: "demo-key" })).toMatchObject({ health: "connected" });

  expect(await fix.tryAllNow(SHOP)).toBe(3);
  await send.sendDueOrders();
  expect(warehouse.orders()).toHaveLength(2);
  // The third one is stuck for another reason, so trying again leaves it alone.
  expect(await fix.countHeldUp(SHOP)).toBe(0);
});

test.each(["warehouse", "http://warehouse.example", "file:///etc/passwd"])(
  "%s is not accepted as an API address",
  async (url) => {
    expect((await settings.saveConnection(SHOP, { url, key: "x" })).errors.url).toBeTruthy();
    expect((await db.shop.findUniqueOrThrow({ where: { shop: SHOP } })).warehouseUrl).toBeNull();
  },
);

test("with automatic retries off, the first failure goes to a person", async () => {
  await settings.setAutoRetry(SHOP, false);
  const { id } = await add(1);
  warehouse.setMode("down");
  await send.sendDueOrders();
  expect(await reload(id)).toMatchObject({ status: "attention", problem: "no_answer", attempts: 1 });
});
