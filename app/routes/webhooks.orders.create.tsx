import type { ActionFunctionArgs } from "react-router";

import { importOrder } from "../handoff/import.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, payload, shop } = await authenticate.webhook(request);

  // An error status makes Shopify send the webhook again later.
  if (!admin) return new Response("Open the app once to connect it", { status: 503 });

  // Only save the order here. The worker sends it, so Shopify gets a quick
  // answer even when the warehouse is slow.
  await importOrder(admin, shop, payload.admin_graphql_api_id);
  return new Response();
};
