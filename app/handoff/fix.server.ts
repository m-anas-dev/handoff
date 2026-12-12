// What a store owner can do about an order that is stuck. Each fix puts the
// order back in line and tries it straight away.
import type { Order } from "@prisma/client";

import db from "../db.server";
import { orderNumber, sendOrder } from "./send.server";
import { getConnection, getProducts, type ShipTo } from "./warehouse.server";

export type Errors = Record<string, string>;

const STUCK_ON_SKU = ["unknown_sku", "missing_sku"];

export async function fixSku(order: Order, warehouseSku: string): Promise<Errors | null> {
  const { shop, problem, problemDetail: storeSku } = order;
  if (!STUCK_ON_SKU.includes(problem ?? "") || !storeSku) return alreadyChanged;

  const { error } = await saveMatch(shop, storeSku, warehouseSku);
  if (error) return { sku: error };
  await sendOrder(order.id); // The worker picks up any others
  return null;
}

/** Remembers a match and puts every order that was stuck on it back in line. */
export async function saveMatch(shop: string, storeSku: string, warehouseSku: string) {
  const failed = (error: string) => ({ error, released: 0 });
  if (!warehouseSku) return failed("Choose a warehouse product");
  const products = await getProducts(await getConnection(shop));
  if (!products) return failed("The warehouse isn't answering. Try again in a minute");
  if (!products.some((p) => p.sku === warehouseSku)) {
    return failed("The warehouse no longer has this product. Choose another one");
  }

  await db.skuMatch.upsert({
    where: { shop_storeSku: { shop, storeSku } },
    create: { shop, storeSku, warehouseSku },
    update: { warehouseSku },
  });

  const stuck = await db.order.findMany({
    where: { shop, status: "attention", problem: { in: STUCK_ON_SKU }, problemDetail: storeSku },
    select: { id: true },
  });
  for (const { id } of stuck) {
    await backInLine(id, `You matched ${storeSku} to ${warehouseSku}`);
  }
  return { error: null, released: stuck.length };
}

export async function stuckOnSameSku(order: Order) {
  if (order.status !== "attention" || !STUCK_ON_SKU.includes(order.problem ?? "")) return [];
  return db.order.findMany({
    where: {
      shop: order.shop,
      id: { not: order.id },
      status: "attention",
      problem: { in: STUCK_ON_SKU },
      problemDetail: order.problemDetail,
    },
    select: { id: true, name: true },
    orderBy: { placedAt: "asc" },
  });
}

export async function fixAddress(
  order: Order,
  input: Partial<Record<keyof ShipTo, string>>,
): Promise<Errors | null> {
  if (order.problem !== "missing_address") return alreadyChanged;
  const before: Partial<ShipTo> = JSON.parse(order.shipTo);
  const value = (field: keyof ShipTo) => (input[field] ?? before[field] ?? "").trim();
  const country = value("countryCodeV2").toUpperCase();

  const errors: Errors = {};
  if (!value("name")) errors.name = "Enter the customer's name";
  if (!value("address1")) errors.address1 = "Enter the street address";
  if (!value("city")) errors.city = "Enter the city";
  if (!/^[A-Z]{2}$/.test(country)) errors.countryCodeV2 = "Enter a 2-letter code, like US";
  if (!value("zip")) errors.zip = "Enter the ZIP code";
  else if (country === "US" && !/^\d{5}(-\d{4})?$/.test(value("zip"))) {
    errors.zip = "Enter a 5-digit ZIP code";
  }
  if (Object.keys(errors).length) return errors;

  const shipTo: ShipTo = {
    name: value("name"),
    address1: value("address1"),
    address2: value("address2") || null,
    city: value("city"),
    provinceCode: value("provinceCode") || null,
    zip: value("zip"),
    countryCodeV2: country,
  };
  const changed = await backInLine(order.id, "You changed the address", {
    shipTo: JSON.stringify(shipTo),
    customer: value("name"),
  });
  if (!changed) return alreadyChanged;
  await sendOrder(order.id);
  return null;
}

export async function fixDuplicate(order: Order, answer: string): Promise<Errors | null> {
  if (order.status !== "attention" || order.problem !== "duplicate_number") return alreadyChanged;

  if (answer === "same") {
    await db.order.update({
      where: { id: order.id },
      data: {
        status: "sent",
        sentAt: new Date(),
        problem: null,
        problemDetail: null,
        events: { create: { text: "You marked this order as sent. The warehouse already had it" } },
      },
    });
    return null;
  }
  if (answer === "different") {
    const number = nextNumber(order);
    await backInLine(order.id, `You changed the number to ${number}`, { number });
    await sendOrder(order.id);
    return null;
  }
  return { answer: "Choose one to continue" };
}

/** 1039 becomes 1039-2, then 1039-3 if that one is taken too. */
export function nextNumber(order: Pick<Order, "name" | "number">) {
  const [base, suffix] = orderNumber(order).split(/-(\d+)$/);
  return `${base}-${suffix ? Number(suffix) + 1 : 2}`;
}

export async function tryNow(order: Order): Promise<Errors | null> {
  if (!(await backInLine(order.id, "You asked to try again"))) return alreadyChanged;
  await sendOrder(order.id);
  return null;
}

// Orders that only failed because of the connection, not the order itself.
const heldUp = (shop: string) => ({
  shop,
  OR: [
    { status: "retrying" },
    { status: "attention", problem: { in: ["no_answer", "bad_key"] } },
  ],
});

export const countHeldUp = (shop: string) => db.order.count({ where: heldUp(shop) });

/** For when the warehouse is back. The worker sends them one after another. */
export async function tryAllNow(shop: string) {
  const orders = await db.order.findMany({ where: heldUp(shop), select: { id: true } });
  for (const { id } of orders) await backInLine(id, "You asked to try again");
  return orders.length;
}

const alreadyChanged: Errors = { form: "This order has changed since you opened it" };

// Starts the count of tries over. Does nothing if the order is being sent or
// has been sent in the meantime.
async function backInLine(id: string, event: string, data: { shipTo?: string; customer?: string; number?: string } = {}) {
  const { count } = await db.order.updateMany({
    where: { id, status: { in: ["attention", "retrying", "waiting"] } },
    data: {
      ...data,
      status: "waiting",
      problem: null,
      problemDetail: null,
      attempts: 0,
      nextTryAt: new Date(),
    },
  });
  if (count) await db.orderEvent.create({ data: { orderId: id, text: event } });
  return count > 0;
}
