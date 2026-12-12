import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { checkForMissedOrders } from "../handoff/import.server";
import { countOrders, countSentLately, listOrders } from "../handoff/lists.server";
import { Time, useLiveUpdates } from "../handoff/status";
import { checkConnection, getConnection } from "../handoff/warehouse.server";
import { authenticate } from "../shopify.server";

const SHOWN = 5;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const { shop } = session;

  // The first visit connects the store. After that the worker does the checks.
  if (!(await db.shop.findUnique({ where: { shop } }))?.lastCheckedAt) {
    await checkForMissedOrders(admin, shop);
  }

  const [counts, sentLately, attention, settings, health] = await Promise.all([
    countOrders(shop),
    countSentLately(shop),
    listOrders(shop, "attention", "", 1),
    db.shop.findUniqueOrThrow({ where: { shop } }),
    getConnection(shop).then(checkConnection),
  ]);
  return {
    counts,
    sentLately,
    attention: attention.orders.slice(0, SHOWN),
    lastCheckedAt: settings.lastCheckedAt?.toISOString() ?? null,
    health,
  };
};

export default function Home() {
  const { counts, sentLately, attention, lastCheckedAt, health } = useLoaderData<typeof loader>();
  useLiveUpdates();

  return (
    <s-page heading="Home">
      {health !== "connected" && (
        <s-banner
          tone="critical"
          heading={
            health === "bad_key"
              ? "The warehouse didn't accept the API key"
              : "The warehouse isn't answering"
          }
        >
          <s-paragraph>
            {health === "bad_key"
              ? "Orders can't be sent until you enter a working key."
              : "New orders are safe here. They'll go out when the warehouse is back."}
          </s-paragraph>
          <s-button slot="secondary-actions" href="/app/settings">
            Open settings
          </s-button>
        </s-banner>
      )}

      {counts.attention === 0 ? (
        <s-section heading="Nothing needs your help">
          <s-paragraph>
            {counts.all === 0
              ? "New orders go to the warehouse on their own. Orders placed before you installed Handoff are left alone."
              : "If an order gets stuck, you'll see it here with the reason."}
          </s-paragraph>
        </s-section>
      ) : (
        <s-section
          heading={
            counts.attention === 1
              ? "1 order needs your help to reach the warehouse"
              : `${counts.attention} orders need your help to reach the warehouse`
          }
        >
          <s-stack gap="base">
            {attention.map((order) => (
              <s-grid
                key={order.id}
                gridTemplateColumns="1fr auto"
                gap="base"
                alignItems="center"
              >
                <s-stack gap="none">
                  <s-text type="strong">
                    {order.name}: {order.note}
                  </s-text>
                  <s-text color="subdued">
                    {order.customer}, <Time at={order.placedAt} />
                  </s-text>
                </s-stack>
                <s-button href={`/app/orders/${order.id}`} accessibilityLabel={`Fix ${order.name}`}>
                  Fix
                </s-button>
              </s-grid>
            ))}
            {counts.attention > attention.length && (
              <s-link href="/app/orders?view=attention">See all {counts.attention}</s-link>
            )}
          </s-stack>
        </s-section>
      )}

      <s-section accessibilityLabel="Order counts">
        <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="base">
          <Count label="Sent in the last 24 hours" value={sentLately} />
          <Count label="Waiting to send" value={counts.progress - counts.retrying} />
          <Count label="Trying again" value={counts.retrying} />
        </s-grid>
      </s-section>

      {health === "connected" && (
        <s-section heading="Warehouse connected">
          <s-paragraph>
            {lastCheckedAt && (
              <>
                Last checked your store for missed orders <Time at={lastCheckedAt} />.
              </>
            )}
          </s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <s-stack gap="none">
      <s-text color="subdued">{label}</s-text>
      <s-heading>{value}</s-heading>
    </s-stack>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
