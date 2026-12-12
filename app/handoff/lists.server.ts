// What the Home, Orders and SKU matching pages show.
import type { Order, Prisma } from "@prisma/client";

import db from "../db.server";
import { describeProblem } from "./problems";
import { storeSku } from "./send.server";
import type { Item } from "./warehouse.server";

export const PAGE_SIZE = 25;

export const VIEWS = {
  attention: ["attention"],
  progress: ["waiting", "sending", "retrying"],
  sent: ["sent"],
  all: ["attention", "waiting", "sending", "retrying", "sent"],
};
export type View = keyof typeof VIEWS;

export const isView = (value: string | null): value is View =>
  value !== null && Object.hasOwn(VIEWS, value);

export async function listOrders(shop: string, view: View, search: string, page: number) {
  const where: Prisma.OrderWhereInput = {
    shop,
    status: { in: VIEWS[view] },
    ...(search && { OR: [{ name: { contains: search } }, { customer: { contains: search } }] }),
  };
  const orders = await db.order.findMany({
    where,
    orderBy: [{ placedAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE + 1, // One extra tells us whether there's a next page
  });
  return { orders: orders.slice(0, PAGE_SIZE).map(toRow), hasMore: orders.length > PAGE_SIZE };
}

export async function countOrders(shop: string) {
  const groups = await db.order.groupBy({ by: ["status"], where: { shop }, _count: true });
  const count = (statuses: string[]) =>
    groups.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count, 0);
  return {
    attention: count(VIEWS.attention),
    progress: count(VIEWS.progress),
    sent: count(VIEWS.sent),
    all: count(VIEWS.all),
    retrying: count(["retrying"]),
  };
}

export const countSentLately = (shop: string) =>
  db.order.count({
    where: { shop, status: "sent", sentAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
  });

export function toRow(order: Order) {
  return {
    id: order.id,
    name: order.name,
    customer: order.customer || "No name",
    placedAt: order.placedAt.toISOString(),
    status: order.status,
    note:
      order.status === "sent"
        ? order.warehouseId
          ? `Warehouse ID ${order.warehouseId}`
          : "Already at the warehouse"
        : order.problem
          ? describeProblem(order.problem, order.problemDetail)
          : "On its way to the warehouse",
    nextTryAt: order.status === "retrying" ? (order.nextTryAt?.toISOString() ?? null) : null,
  };
}

/** Products that need a match first, then the ones that have one. */
export async function listSkus(shop: string) {
  const stuck = await db.order.groupBy({
    by: ["problemDetail"],
    where: { shop, status: "attention", problem: { in: ["unknown_sku", "missing_sku"] } },
    _count: true,
  });
  const matches = await db.skuMatch.findMany({ where: { shop }, orderBy: { storeSku: "asc" } });

  // We don't ask Shopify for permission to read products, so titles come from
  // recent orders.
  const recent = await db.order.findMany({
    where: { shop },
    orderBy: { placedAt: "desc" },
    take: 250,
    select: { items: true },
  });
  const items = recent.flatMap(({ items }) => JSON.parse(items) as Item[]);
  const row = (sku: string, warehouseSku: string, stuckOrders: number) => {
    const item = items.find((i) => storeSku(i) === sku);
    return {
      storeSku: sku,
      title: item?.title ?? sku,
      hasSku: item ? Boolean(item.sku) : true,
      warehouseSku,
      stuckOrders,
    };
  };

  const stuckSkus = new Map(stuck.map((s) => [s.problemDetail ?? "", s._count]));
  const matched = new Map(matches.map((m) => [m.storeSku, m.warehouseSku]));
  return [
    ...[...stuckSkus].map(([sku, count]) => row(sku, matched.get(sku) ?? "", count)),
    ...matches
      .filter((m) => !stuckSkus.has(m.storeSku))
      .map((m) => row(m.storeSku, m.warehouseSku, 0)),
  ];
}
