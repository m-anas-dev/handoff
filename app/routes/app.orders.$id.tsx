import type {
  ActionFunctionArgs,
  FetcherWithComponents,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import {
  fixAddress,
  fixDuplicate,
  fixSku,
  nextNumber,
  stuckOnSameSku,
  tryNow,
  type Errors,
} from "../handoff/fix.server";
import { describeProblem } from "../handoff/problems";
import { orderNumber } from "../handoff/send.server";
import { StatusBadge, Time, useLiveUpdates } from "../handoff/status";
import { getConnection, getProducts, type Item, type ShipTo } from "../handoff/warehouse.server";
import { authenticate } from "../shopify.server";

async function findOrder(shop: string, id?: string) {
  const order = await db.order.findFirst({ where: { id, shop } });
  if (!id || !order) throw new Response("We couldn't find that order", { status: 404 });
  return order;
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const order = await findOrder(session.shop, params.id);
  const stuckOnSku =
    order.status === "attention" &&
    (order.problem === "unknown_sku" || order.problem === "missing_sku");

  return {
    name: order.name,
    number: orderNumber(order),
    nextNumber: nextNumber(order),
    status: order.status,
    problem: order.problem,
    problemDetail: order.problemDetail,
    title: describeProblem(order.problem, order.problemDetail),
    attempts: order.attempts,
    nextTryAt: order.nextTryAt?.toISOString() ?? null,
    warehouseId: order.warehouseId,
    placedAt: order.placedAt.toISOString(),
    items: JSON.parse(order.items) as Item[],
    shipTo: JSON.parse(order.shipTo) as Partial<ShipTo>,
    events: (
      await db.orderEvent.findMany({ where: { orderId: order.id }, orderBy: { id: "desc" } })
    ).map(({ id, at, text }) => ({ id, at: at.toISOString(), text })),
    products: stuckOnSku ? await getProducts(await getConnection(session.shop)) : null,
    alsoStuck: (await stuckOnSameSku(order)).map(({ name }) => name),
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const order = await findOrder(session.shop, params.id);
  const form = Object.fromEntries(await request.formData()) as Record<string, string>;

  let errors: Errors | null = { form: "Unknown action" };
  if (form.fix === "sku") errors = await fixSku(order, form.sku ?? "");
  if (form.fix === "address") errors = await fixAddress(order, form);
  if (form.fix === "duplicate") errors = await fixDuplicate(order, form.answer ?? "");
  if (form.fix === "again") errors = await tryNow(order);
  return { errors: errors ?? ({} as Errors) };
};

type Order = ReturnType<typeof useLoaderData<typeof loader>>;

export default function OrderPage() {
  const order = useLoaderData<typeof loader>();
  // A fetcher, because live updates would wipe the errors of a normal form.
  const fetcher = useFetcher<typeof action>();
  const errors: Errors = fetcher.data?.errors ?? {};
  useLiveUpdates(3);
  const { shipTo } = order;

  return (
    <s-page heading={order.name}>
      <s-link slot="breadcrumb-actions" href="/app/orders">
        Orders
      </s-link>
      <StatusBadge slot="accessory" status={order.status} />

      {errors.form && <s-banner tone="warning" heading={errors.form} />}
      <NextStep order={order} errors={errors} fetcher={fetcher} />

      <s-section heading="History">
        <s-stack gap="base">
          {order.events.map((event) => (
            <s-stack key={event.id} gap="none">
              <s-text>{event.text}</s-text>
              <s-text color="subdued">
                <Time at={event.at} />
              </s-text>
            </s-stack>
          ))}
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Items">
        <s-stack gap="base">
          {order.items.map((item, index) => (
            <s-stack key={index} gap="none">
              <s-text>
                {item.quantity} × {item.title}
              </s-text>
              <s-text color="subdued">{item.sku ? `SKU: ${item.sku}` : "No SKU"}</s-text>
            </s-stack>
          ))}
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Ship to">
        <s-stack gap="none">
          {!shipTo.address1 && <s-text color="subdued">No shipping address</s-text>}
          {[
            shipTo.name,
            shipTo.address1,
            shipTo.address2,
            [shipTo.city, shipTo.provinceCode, shipTo.zip].filter(Boolean).join(", "),
            shipTo.countryCodeV2,
          ]
            .filter(Boolean)
            .map((line, index) => (
              <s-text key={index}>{line}</s-text>
            ))}
        </s-stack>
      </s-section>
    </s-page>
  );
}

// The one thing that matters about this order right now, and what to do.
function NextStep({
  order,
  errors,
  fetcher,
}: {
  order: Order;
  errors: Errors;
  fetcher: FetcherWithComponents<unknown>;
}) {
  if (order.status === "sent") {
    return (
      <s-banner tone="success" heading="The warehouse has this order">
        {order.warehouseId && <s-paragraph>Their ID is {order.warehouseId}.</s-paragraph>}
      </s-banner>
    );
  }
  if (order.status === "sending" || order.status === "waiting") {
    return (
      <s-banner tone="info" heading="Sending to the warehouse">
        <s-paragraph>This usually takes a few seconds.</s-paragraph>
      </s-banner>
    );
  }
  if (order.status === "retrying") {
    return (
      <s-section heading="The warehouse isn't answering right now">
        <Fix name="again" button="Try again now" fetcher={fetcher}>
          <s-paragraph>
            {order.attempts === 1 ? "We've tried once" : `We've tried ${order.attempts} times`} and
            will try again {order.nextTryAt && <Time at={order.nextTryAt} />}. You don&apos;t need
            to do anything.
          </s-paragraph>
        </Fix>
      </s-section>
    );
  }

  const { problem, problemDetail, shipTo } = order;

  if (problem === "unknown_sku" || problem === "missing_sku") {
    return (
      <s-section heading={order.title}>
        {order.products ? (
          <Fix
            name="sku"
            button={
              order.alsoStuck.length
                ? `Save match and send ${order.alsoStuck.length + 1} orders`
                : "Save match and send order"
            }
            fetcher={fetcher}
          >
            <s-paragraph>
              Choose the matching warehouse product and we&apos;ll send this order again. We&apos;ll
              remember it for future orders.
            </s-paragraph>
            <s-select
              name="sku"
              label={`Warehouse product for ${problemDetail}`}
              placeholder="Choose a warehouse product"
              error={errors.sku}
            >
              {order.products.map((product) => (
                <s-option key={product.sku} value={product.sku}>
                  {product.title} ({product.sku})
                </s-option>
              ))}
            </s-select>
            {order.alsoStuck.length > 0 && (
              <s-paragraph>
                This also fixes {order.alsoStuck.join(", ")}, stuck for the same reason.
              </s-paragraph>
            )}
          </Fix>
        ) : (
          <s-paragraph>
            The warehouse isn&apos;t answering, so we can&apos;t show its products. This page will
            update when it&apos;s back.
          </s-paragraph>
        )}
      </s-section>
    );
  }

  if (problem === "missing_address") {
    return (
      <s-section heading={order.title}>
        <Fix name="address" button="Save address and send order" fetcher={fetcher}>
          <s-paragraph>
            The warehouse can&apos;t ship without it. Check with the customer if you&apos;re not
            sure. The order in your store stays the same.
          </s-paragraph>
          <s-text-field name="name" label="Name" defaultValue={shipTo.name ?? ""} error={errors.name} />
          <s-text-field
            name="address1"
            label="Street"
            defaultValue={shipTo.address1 ?? ""}
            error={errors.address1}
          />
          <s-text-field
            name="address2"
            label="Apartment or suite (optional)"
            defaultValue={shipTo.address2 ?? ""}
          />
          <s-text-field name="city" label="City" defaultValue={shipTo.city ?? ""} error={errors.city} />
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <s-text-field name="provinceCode" label="State" defaultValue={shipTo.provinceCode ?? ""} />
            <s-text-field name="zip" label="ZIP code" defaultValue={shipTo.zip ?? ""} error={errors.zip} />
          </s-grid>
          {!shipTo.countryCodeV2 && (
            <s-text-field name="countryCodeV2" label="Country code" error={errors.countryCodeV2} />
          )}
        </Fix>
      </s-section>
    );
  }

  if (problem === "duplicate_number") {
    return (
      <s-section heading={`The warehouse already has an order numbered ${order.number}`}>
        <Fix name="duplicate" button="Continue" fetcher={fetcher}>
          <s-paragraph>
            Someone may have added it by hand. Check with the warehouse first, so the customer
            doesn&apos;t get two parcels.
          </s-paragraph>
          <s-choice-list name="answer" label="Is it the same order?" error={errors.answer}>
            <s-choice value="same">
              Yes, it&apos;s the same order
              <s-text slot="details">Mark it as sent. Nothing goes to the warehouse.</s-text>
            </s-choice>
            <s-choice value="different">
              No, it&apos;s a different order
              <s-text slot="details">Send this one with the number {order.nextNumber}.</s-text>
            </s-choice>
          </s-choice-list>
        </Fix>
      </s-section>
    );
  }

  return (
    <s-section heading={order.title}>
      <Fix name="again" button="Try again now" fetcher={fetcher}>
        <s-paragraph>
          {problem === "no_answer" &&
            `We tried ${order.attempts === 1 ? "once" : `${order.attempts} times`}. Check that the warehouse's system is up, then try again.`}
          {problem === "bad_key" && "Ask the warehouse for a working API key, then try again."}
          {problem === "refused" && "It didn't say why. Contact the warehouse, then try again."}
        </s-paragraph>
      </Fix>
    </s-section>
  );
}

function Fix(props: {
  name: string;
  button: string;
  fetcher: FetcherWithComponents<unknown>;
  children: React.ReactNode;
}) {
  const { Form, state } = props.fetcher;
  return (
    <Form method="post">
      <input type="hidden" name="fix" value={props.name} />
      <s-stack gap="base">
        {props.children}
        <s-stack direction="inline">
          <s-button type="submit" variant="primary" loading={state !== "idle" || undefined}>
            {props.button}
          </s-button>
        </s-stack>
      </s-stack>
    </Form>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
