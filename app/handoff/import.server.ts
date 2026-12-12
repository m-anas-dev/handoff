import db from "../db.server";
import type { Item, ShipTo } from "./warehouse.server";

type Admin = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

type ShopifyOrder = {
  id: string;
  name: string;
  createdAt: string;
  cancelledAt: string | null;
  shippingAddress: ShipTo | null;
  lineItems: {
    nodes: {
      name: string;
      sku: string | null;
      currentQuantity: number;
      requiresShipping: boolean;
    }[];
  };
};

const ORDER_FIELDS = `#graphql
  fragment HandoffOrder on Order {
    id
    name
    createdAt
    cancelledAt
    shippingAddress { name address1 address2 city provinceCode zip countryCodeV2 }
    lineItems(first: 250) {
      nodes { name sku currentQuantity requiresShipping }
    }
  }`;

/** Saves one order. Called when Shopify tells us about it. */
export async function importOrder(admin: Admin, shop: string, shopifyId: string) {
  const response = await admin.graphql(
    `${ORDER_FIELDS}
    query OrderForHandoff($id: ID!) { order(id: $id) { ...HandoffOrder } }`,
    { variables: { id: shopifyId } },
  );
  const { data } = await response.json();
  if (data?.order) await saveOrder(shop, data.order);
}

/** Looks for orders Shopify didn't tell us about, since webhooks can get lost. */
export async function checkForMissedOrders(admin: Admin, shop: string) {
  const checkedAt = new Date();
  const { startedAt, lastCheckedAt } = await db.shop.upsert({
    where: { shop },
    create: { shop },
    update: {},
  });
  // Overlap with the previous check, because Shopify's search lags a little.
  const since = lastCheckedAt
    ? new Date(Math.max(startedAt.getTime(), lastCheckedAt.getTime() - 10 * 60_000))
    : startedAt;

  let after: string | null = null;
  do {
    const response: Response = await admin.graphql(
      `${ORDER_FIELDS}
      query RecentOrdersForHandoff($query: String!, $after: String) {
        orders(first: 25, after: $after, query: $query, sortKey: CREATED_AT) {
          nodes { ...HandoffOrder }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { variables: { query: `created_at:>='${since.toISOString()}'`, after } },
    );
    const { data } = await response.json();
    for (const order of data.orders.nodes) await saveOrder(shop, order);
    after = data.orders.pageInfo.hasNextPage ? data.orders.pageInfo.endCursor : null;
  } while (after);

  await db.shop.update({ where: { shop }, data: { lastCheckedAt: checkedAt } });
}

export async function saveOrder(shop: string, order: ShopifyOrder) {
  if (order.cancelledAt) return;
  const items: Item[] = order.lineItems.nodes
    .filter((item) => item.requiresShipping && item.currentQuantity > 0)
    .map(({ name, sku, currentQuantity }) => ({ title: name, sku, quantity: currentQuantity }));
  if (items.length === 0) return; // Nothing for the warehouse to ship

  // Shopify can report the same order twice. The second time changes nothing.
  await db.order.upsert({
    where: { shop_shopifyId: { shop, shopifyId: order.id } },
    update: {},
    create: {
      shop,
      shopifyId: order.id,
      name: order.name,
      customer: order.shippingAddress?.name ?? "",
      shipTo: JSON.stringify(order.shippingAddress ?? {}),
      items: JSON.stringify(items),
      reference: `HF-${order.id.split("/").pop()}`,
      placedAt: new Date(order.createdAt),
      events: { create: { text: "Order received from your store" } },
    },
  });
}
