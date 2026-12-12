import db from "../db.server";
import { checkConnection, getConnection, type Connection, type Health } from "./warehouse.server";

type Input = { url: string; key: string };
type Outcome = { errors: Partial<Input>; health?: Health };

/** An empty key means "keep the one we have", since we never show it again. */
async function read(shop: string, input: Input): Promise<Connection | { error: string }> {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    return { error: "Enter a full address, like https://warehouse.example/api" };
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    return { error: "Use an address that starts with https://" };
  }
  const saved = await getConnection(shop);
  return { url: url.href.replace(/\/+$/, ""), key: input.key.trim() || saved.key };
}

export async function testConnection(shop: string, input: Input): Promise<Outcome> {
  const connection = await read(shop, input);
  if ("error" in connection) return { errors: { url: connection.error } };
  return { errors: {}, health: await checkConnection(connection) };
}

export async function saveConnection(shop: string, input: Input): Promise<Outcome> {
  const connection = await read(shop, input);
  if ("error" in connection) return { errors: { url: connection.error } };
  await db.shop.update({
    where: { shop },
    data: { warehouseUrl: connection.url, warehouseKey: connection.key },
  });
  return { errors: {}, health: await checkConnection(connection) };
}

export const setAutoRetry = (shop: string, autoRetry: boolean) =>
  db.shop.update({ where: { shop }, data: { autoRetry } });
