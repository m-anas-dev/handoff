import db from "../db.server";
import type { Problem } from "./problems";

export type ShipTo = Record<
  "name" | "address1" | "address2" | "city" | "provinceCode" | "zip" | "countryCodeV2",
  string | null
>;
export type Item = { title: string; sku: string | null; quantity: number };

export type Result =
  | { outcome: "sent"; warehouseId: string }
  // Worth trying again later: the warehouse is down, slow or busy.
  | { outcome: "retry" }
  // Trying again won't help until a person fixes something.
  | { outcome: "stuck"; problem: Problem; detail: string | null };

export type WarehouseProduct = { sku: string; title: string };

const TIMEOUT_MS = 8_000;

export type Connection = { url: string; key: string };

export async function getConnection(shop: string): Promise<Connection> {
  const settings = await db.shop.findUnique({ where: { shop } });
  return {
    url: settings?.warehouseUrl ?? process.env.WAREHOUSE_URL ?? "http://localhost:4010",
    key: settings?.warehouseKey ?? process.env.WAREHOUSE_KEY ?? "demo-key",
  };
}

function callWarehouse(
  { url, key }: Connection,
  path: string,
  { timeout = TIMEOUT_MS, ...init }: RequestInit & { timeout?: number } = {},
) {
  return fetch(url + path, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(timeout),
  });
}

/** The products the warehouse knows, or null when it can't tell us right now. */
export async function getProducts(connection: Connection): Promise<WarehouseProduct[] | null> {
  try {
    const response = await callWarehouse(connection, "/products");
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export type Health = "connected" | "bad_key" | "no_answer";

/** Asks for the product list, because that needs a working address and key. */
export async function checkConnection(connection: Connection): Promise<Health> {
  try {
    const response = await callWarehouse(connection, "/products", { timeout: 3_000 });
    if (response.status === 401 || response.status === 403) return "bad_key";
    return response.ok && Array.isArray(await response.json()) ? "connected" : "no_answer";
  } catch {
    return "no_answer";
  }
}

export async function postOrder(
  connection: Connection,
  order: { reference: string; number: string; shipTo: ShipTo; items: Item[] },
): Promise<Result> {
  let status: number;
  let body: { id?: string; code?: string; sku?: string; field?: string };
  try {
    const response = await callWarehouse(connection, "/orders", {
      method: "POST",
      body: JSON.stringify(order),
    });
    status = response.status;
    if (status >= 500 || status === 429) return { outcome: "retry" };
    body = await response.json();
  } catch {
    // No connection, no answer in time, or an answer we can't read. The order
    // may have arrived anyway, which is why every order carries a reference.
    return { outcome: "retry" };
  }

  if (status < 300) {
    return body.id ? { outcome: "sent", warehouseId: body.id } : { outcome: "retry" };
  }
  if (status === 401 || status === 403) return stuck("bad_key");
  if (body.code === "unknown_sku") return stuck("unknown_sku", body.sku);
  if (body.code === "missing_address") return stuck("missing_address", body.field);
  if (body.code === "duplicate_number") return stuck("duplicate_number");
  return stuck("refused", body.code);
}

function stuck(problem: Problem, detail?: string): Result {
  return { outcome: "stuck", problem, detail: detail ?? null };
}
