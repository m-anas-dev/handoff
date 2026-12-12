import type { Order } from "@prisma/client";

import db from "../db.server";
import { describeProblem, type Problem } from "./problems";
import { getConnection, postOrder, type Item, type Result, type ShipTo } from "./warehouse.server";

// Wait longer after each failed try: 1 minute, 5 minutes, 15 minutes, 1 hour.
// When the fifth try fails too, a person has to look at it.
const WAITS_IN_MINUTES = [1, 5, 15, 60];
const MINUTE = 60_000;

export async function sendOrder(id: string) {
  // Claim the order. If two senders get here together, only one update matches.
  const claim = await db.order.updateMany({
    where: { id, status: { in: ["waiting", "retrying"] } },
    data: { status: "sending", attempts: { increment: 1 }, nextTryAt: null },
  });
  if (claim.count === 0) return;

  const order = await db.order.findUniqueOrThrow({ where: { id } });
  const result = await post(order);

  if (result.outcome === "sent") {
    return save(id, `Sent to the warehouse as ${result.warehouseId}`, {
      status: "sent",
      warehouseId: result.warehouseId,
      sentAt: new Date(),
      problem: null,
      problemDetail: null,
    });
  }

  if (result.outcome === "stuck") return needsAttention(id, result.problem, result.detail);

  const settings = await db.shop.findUnique({ where: { shop: order.shop } });
  const wait = settings?.autoRetry === false ? undefined : WAITS_IN_MINUTES[order.attempts - 1];
  if (!wait) return needsAttention(id, "no_answer", null);
  return save(
    id,
    `The warehouse didn't answer. Trying again in ${wait === 60 ? "1 hour" : wait === 1 ? "1 minute" : `${wait} minutes`}`,
    {
      status: "retrying",
      problem: "no_answer",
      problemDetail: null,
      nextTryAt: new Date(Date.now() + wait * MINUTE),
    },
  );
}

async function post(order: Order): Promise<Result> {
  const matches = await db.skuMatch.findMany({ where: { shop: order.shop } });
  const items = (JSON.parse(order.items) as Item[]).map((item) => ({
    ...item,
    storeSku: storeSku(item),
    sku: matches.find((m) => m.storeSku === storeSku(item))?.warehouseSku ?? item.sku,
  }));

  const withoutSku = items.find((item) => !item.sku);
  if (withoutSku) return { outcome: "stuck", problem: "missing_sku", detail: withoutSku.title };

  const shipTo: ShipTo = JSON.parse(order.shipTo);
  if (!shipTo.address1) return { outcome: "stuck", problem: "missing_address", detail: null };

  const result = await postOrder(await getConnection(order.shop), {
    reference: order.reference,
    number: orderNumber(order),
    shipTo,
    items: items.map(({ title, sku, quantity }) => ({ title, sku, quantity })),
  });

  // The warehouse names its own SKU. The store owner knows theirs.
  if (result.outcome === "stuck" && result.problem === "unknown_sku") {
    const item = items.find(({ sku }) => sku === result.detail);
    return { ...result, detail: item?.storeSku ?? result.detail };
  }
  return result;
}

/** What identifies a product in the store. Some products have no SKU. */
export const storeSku = (item: Item) => item.sku || item.title;

export const orderNumber = (order: Pick<Order, "name" | "number">) =>
  order.number ?? order.name.replace("#", "");

/** Sends every order whose turn has come. */
export async function sendDueOrders(now = new Date()) {
  // If the app stopped in the middle of a send, put that order back in line.
  // Sending it again is safe: the warehouse knows the reference.
  await db.order.updateMany({
    where: { status: "sending", updatedAt: { lt: new Date(now.getTime() - MINUTE) } },
    data: { status: "waiting", nextTryAt: now },
  });

  const due = await db.order.findMany({
    where: { status: { in: ["waiting", "retrying"] }, nextTryAt: { lte: now } },
    orderBy: { placedAt: "asc" },
    select: { id: true },
  });
  for (const { id } of due) await sendOrder(id);
}

function needsAttention(id: string, problem: Problem, detail: string | null) {
  return save(id, describeProblem(problem, detail), {
    status: "attention",
    problem,
    problemDetail: detail,
  });
}

async function save(
  id: string,
  event: string,
  data: {
    status: string;
    problem: string | null;
    problemDetail: string | null;
    warehouseId?: string;
    sentAt?: Date;
    nextTryAt?: Date;
  },
) {
  await db.order.update({ where: { id }, data: { ...data, events: { create: { text: event } } } });
}
