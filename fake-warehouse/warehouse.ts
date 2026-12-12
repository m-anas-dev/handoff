// A pretend warehouse for the demo. It runs as its own server with its own
// database, so Handoff has to talk to it over HTTP like it would to a real one.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";

import { controlPage } from "./page.ts";

export const MODES = {
  normal: "Working normally",
  down: "Down",
  slow: "Slow: saves the order but answers too late",
} as const;
export type Mode = keyof typeof MODES;

// Two of these use the same SKU as the Shopify test store. The others don't,
// which is what makes real orders get stuck.
export const PRODUCTS: Record<string, string> = {
  "sku-managed-1": "Multi-managed Snowboard",
  "sku-untracked-1": "Inventory Not Tracked Snowboard",
  "BOARD-3P-01": "3p Fulfilled Snowboard",
  "BOARD-LIQ-01": "Collection Snowboard: Liquid",
  "BOARD-OXY-01": "Collection Snowboard: Oxygen",
};

export type SavedOrder = {
  id: number;
  reference: string;
  number: string;
  body: string;
  received_at: string;
};

type Incoming = {
  reference?: string;
  number?: string;
  shipTo?: Record<string, string | null>;
  items?: { sku: string; quantity: number }[];
};

export function createWarehouse({
  file = ":memory:",
  key = "demo-key",
  slowMs = 12_000,
} = {}) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY,
    reference TEXT NOT NULL UNIQUE,
    number TEXT NOT NULL,
    body TEXT NOT NULL,
    received_at TEXT NOT NULL
  )`);

  let mode: Mode = "normal";
  const orders = () =>
    db.prepare("SELECT * FROM orders ORDER BY id DESC").all() as unknown as SavedOrder[];

  // Returns the status code and body the warehouse answers with.
  function receive(order: Incoming): [number, object] {
    if (!order.reference || !order.number || !order.items?.length) {
      return [400, { code: "bad_request" }];
    }

    // Seen this reference before: hand back the order we already have.
    const existing = db
      .prepare("SELECT id FROM orders WHERE reference = ?")
      .get(order.reference);
    if (existing) return [200, { id: `WH-${existing.id}`, alreadyReceived: true }];

    const unknown = order.items.find((i) => !Object.hasOwn(PRODUCTS, i.sku));
    if (unknown) return [422, { code: "unknown_sku", sku: unknown.sku }];

    for (const field of ["name", "address1", "city", "zip"]) {
      if (!order.shipTo?.[field]?.trim()) return [422, { code: "missing_address", field }];
    }

    const sameNumber = db.prepare("SELECT id FROM orders WHERE number = ?").get(order.number);
    if (sameNumber) return [409, { code: "duplicate_number", number: order.number }];

    const { lastInsertRowid } = db
      .prepare("INSERT INTO orders (reference, number, body, received_at) VALUES (?, ?, ?, ?)")
      .run(order.reference, order.number, JSON.stringify(order), new Date().toISOString());
    return [201, { id: `WH-${lastInsertRowid}` }];
  }

  // Someone at the warehouse typing in an order themselves, which is how a
  // number can be taken before Handoff sends the real order.
  function addByHand(number: string) {
    const body = { items: [], shipTo: { name: "Added by hand", city: "" } };
    db.prepare(
      "INSERT OR IGNORE INTO orders (reference, number, body, received_at) VALUES (?, ?, ?, ?)",
    ).run(`by-hand-${number}`, number, JSON.stringify(body), new Date().toISOString());
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const json = (status: number, body: object) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    if (req.url === "/" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(controlPage(mode, orders()));
    }
    if (req.url === "/mode" && req.method === "POST") {
      const next = new URLSearchParams(await read(req)).get("mode") ?? "";
      if (next in MODES) mode = next as Mode;
      return res.writeHead(303, { location: "/" }).end();
    }
    if (req.url === "/by-hand" && req.method === "POST") {
      const number = new URLSearchParams(await read(req)).get("number")?.replace("#", "").trim();
      if (number) addByHand(number);
      return res.writeHead(303, { location: "/" }).end();
    }

    const route = `${req.method} ${req.url}`;
    if (route !== "POST /orders" && route !== "GET /products") {
      return json(404, { code: "not_found" });
    }
    if (mode === "down") return json(503, { code: "unavailable" });
    if (req.headers.authorization !== `Bearer ${key}`) return json(401, { code: "bad_key" });

    if (route === "GET /products") {
      return json(200, Object.entries(PRODUCTS).map(([sku, title]) => ({ sku, title })));
    }

    let order: Incoming;
    try {
      order = JSON.parse(await read(req));
    } catch {
      return json(400, { code: "bad_request" });
    }
    const [status, body] = receive(order);
    if (mode === "slow") await new Promise((done) => setTimeout(done, slowMs));
    return json(status, body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  return { server, orders, addByHand, setMode: (next: Mode) => void (mode = next) };
}

async function read(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}
