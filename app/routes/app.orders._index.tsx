import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { countHeldUp, tryAllNow } from "../handoff/fix.server";
import { countOrders, isView, listOrders, type View } from "../handoff/lists.server";
import { StatusBadge, Time, useLiveUpdates } from "../handoff/status";
import { authenticate } from "../shopify.server";

const TABS: [View, string][] = [
  ["attention", "Needs attention"],
  ["progress", "In progress"],
  ["sent", "Sent"],
  ["all", "All"],
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const params = new URL(request.url).searchParams;
  const requested = params.get("view");
  const view: View = isView(requested) ? requested : "all";
  const search = params.get("q")?.trim() ?? "";
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);

  const [list, counts, heldUp] = await Promise.all([
    listOrders(session.shop, view, search, page),
    countOrders(session.shop),
    countHeldUp(session.shop),
  ]);
  return { ...list, counts, heldUp, view, search, page };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return { queued: await tryAllNow(session.shop) };
};

export default function Orders() {
  const { orders, hasMore, counts, heldUp, view, search, page } = useLoaderData<typeof loader>();
  const [, setParams] = useSearchParams();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const typing = useRef<ReturnType<typeof setTimeout>>();
  useLiveUpdates();

  const queued = fetcher.data?.queued;
  useEffect(() => {
    if (queued) shopify.toast.show(queued === 1 ? "Sending 1 order" : `Sending ${queued} orders`);
  }, [fetcher.data, queued, shopify]);

  // Keeps Shopify's own parameters in the address and replaces ours.
  const show = (change: { view?: View; q?: string; page?: number }) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("page");
        for (const [name, value] of Object.entries(change)) {
          if (value) next.set(name, String(value));
          else next.delete(name);
        }
        return next;
      },
      { replace: true },
    );

  return (
    <s-page heading="Orders">
      {heldUp > 0 && (
        <s-button
          slot="primary-action"
          variant="primary"
          loading={fetcher.state !== "idle" || undefined}
          onClick={() => fetcher.submit(null, { method: "post" })}
        >
          {heldUp === 1 ? "Try 1 order again now" : `Try ${heldUp} orders again now`}
        </s-button>
      )}

      <s-section padding="none" accessibilityLabel="Orders">
        <s-box padding="base">
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200">
              {TABS.map(([key, label]) => (
                <s-button
                  key={key}
                  variant={key === view ? "secondary" : "tertiary"}
                  accessibilityLabel={`${label}, ${counts[key]}${key === view ? ", selected" : ""}`}
                  onClick={() => show({ view: key })}
                >
                  {label} {counts[key]}
                </s-button>
              ))}
            </s-stack>
            <s-search-field
              label="Search order or customer"
              labelAccessibilityVisibility="exclusive"
              placeholder="Search order or customer"
              defaultValue={search}
              onInput={(event) => {
                const { value } = event.currentTarget;
                clearTimeout(typing.current);
                typing.current = setTimeout(() => show({ q: value }), 300);
              }}
            />
          </s-stack>
        </s-box>

        {orders.length === 0 ? (
          <s-box padding="base">
            <s-heading>{search ? `No orders match "${search}"` : "No orders here"}</s-heading>
            <s-paragraph>
              {search
                ? "Try the order number or the customer's name."
                : view === "attention"
                  ? "Every order has what the warehouse needs."
                  : "New orders will show up as they come in."}
            </s-paragraph>
          </s-box>
        ) : (
          <s-table
            paginate={page > 1 || hasMore}
            hasPreviousPage={page > 1}
            hasNextPage={hasMore}
            onPreviousPage={() => show({ page: page - 1 })}
            onNextPage={() => show({ page: page + 1 })}
          >
            <s-table-header-row>
              <s-table-header listSlot="primary">Order</s-table-header>
              <s-table-header>Customer</s-table-header>
              <s-table-header>Placed</s-table-header>
              <s-table-header listSlot="inline">Status</s-table-header>
              <s-table-header>What&apos;s happening</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {orders.map((order) => (
                <s-table-row key={order.id}>
                  <s-table-cell>
                    <s-link href={`/app/orders/${order.id}`}>{order.name}</s-link>
                  </s-table-cell>
                  <s-table-cell>{order.customer}</s-table-cell>
                  <s-table-cell>
                    <Time at={order.placedAt} />
                  </s-table-cell>
                  <s-table-cell>
                    <StatusBadge status={order.status} />
                  </s-table-cell>
                  <s-table-cell>
                    {order.note}
                    {order.nextTryAt && (
                      <>
                        . Next try <Time at={order.nextTryAt} />
                      </>
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
