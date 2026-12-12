import { useEffect } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { saveMatch } from "../handoff/fix.server";
import { listSkus } from "../handoff/lists.server";
import { useLiveUpdates } from "../handoff/status";
import { getConnection, getProducts, type WarehouseProduct } from "../handoff/warehouse.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [skus, products] = await Promise.all([
    listSkus(session.shop),
    getConnection(session.shop).then(getProducts),
  ]);
  return { skus, products };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const storeSku = String(form.get("storeSku") ?? "");
  // Only products on this page can be matched.
  if (!(await listSkus(session.shop)).some((sku) => sku.storeSku === storeSku)) {
    return { error: "This product no longer needs a match", released: 0 };
  }
  return saveMatch(session.shop, storeSku, String(form.get("warehouseSku") ?? ""));
};

type Sku = ReturnType<typeof useLoaderData<typeof loader>>["skus"][number];

export default function SkuMatching() {
  const { skus, products } = useLoaderData<typeof loader>();
  const unmatched = skus.filter((sku) => sku.stuckOrders > 0).length;
  useLiveUpdates();

  return (
    <s-page heading="SKU matching">
      {!products && (
        <s-banner tone="warning" heading="The warehouse isn't answering">
          <s-paragraph>You can change matches when it&apos;s back.</s-paragraph>
        </s-banner>
      )}
      {skus.length === 0 ? (
        <s-section heading="Nothing to match">
          <s-paragraph>
            So far, the warehouse knows every product in your orders. If it doesn&apos;t recognize
            one, you can match it here.
          </s-paragraph>
        </s-section>
      ) : (
        <s-section padding="none" accessibilityLabel="Products and their matches">
          <s-box padding="base">
            <s-paragraph>
              These products have a different SKU at your warehouse.{" "}
              {unmatched === 0
                ? "They all have a match."
                : unmatched === 1
                  ? "1 product still needs a match."
                  : `${unmatched} products still need a match.`}
            </s-paragraph>
          </s-box>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Product</s-table-header>
              <s-table-header>Store SKU</s-table-header>
              <s-table-header>Warehouse product</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {skus.map((sku) => (
                <MatchRow key={sku.storeSku} sku={sku} products={products} />
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-page>
  );
}

function MatchRow({ sku, products }: { sku: Sku; products: WarehouseProduct[] | null }) {
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();

  useEffect(() => {
    if (!fetcher.data || fetcher.data.error) return;
    const { released } = fetcher.data;
    shopify.toast.show(
      released === 0
        ? "Match saved"
        : `Match saved. Sending ${released === 1 ? "1 order" : `${released} orders`}`,
    );
  }, [fetcher.data, shopify]);

  return (
    <s-table-row>
      <s-table-cell>{sku.title}</s-table-cell>
      <s-table-cell>{sku.hasSku ? sku.storeSku : "No SKU"}</s-table-cell>
      <s-table-cell>
        <s-select
          label={`Warehouse product for ${sku.title}`}
          labelAccessibilityVisibility="exclusive"
          placeholder="Choose a warehouse product"
          value={sku.warehouseSku}
          disabled={!products || fetcher.state !== "idle" || undefined}
          error={
            fetcher.data?.error ??
            (sku.stuckOrders > 0
              ? `Holding up ${sku.stuckOrders === 1 ? "1 order" : `${sku.stuckOrders} orders`}`
              : undefined)
          }
          onChange={(event) =>
            fetcher.submit(
              { storeSku: sku.storeSku, warehouseSku: event.currentTarget.value },
              { method: "post" },
            )
          }
        >
          {(products ?? [{ sku: sku.warehouseSku, title: sku.warehouseSku }]).map((product) => (
            <s-option key={product.sku} value={product.sku}>
              {product.title} ({product.sku})
            </s-option>
          ))}
        </s-select>
      </s-table-cell>
    </s-table-row>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
