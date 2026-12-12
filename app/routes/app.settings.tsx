import { useEffect, useRef } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";

import db from "../db.server";
import { saveConnection, setAutoRetry, testConnection } from "../handoff/settings.server";
import { getConnection } from "../handoff/warehouse.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const { shop } = session;
  const settings = await db.shop.upsert({ where: { shop }, create: { shop }, update: {} });
  // The key itself never leaves the server.
  return { url: (await getConnection(shop)).url, autoRetry: settings.autoRetry };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (intent === "retry") {
    await setAutoRetry(session.shop, form.get("autoRetry") === "on");
    return { intent, errors: {} };
  }
  const input = { url: String(form.get("url") ?? ""), key: String(form.get("key") ?? "") };
  const run = intent === "save" ? saveConnection : testConnection;
  return { intent, ...(await run(session.shop, input)) };
};

const RESULT = {
  connected: { tone: "success", heading: "Connected. The warehouse answered" },
  bad_key: { tone: "critical", heading: "The warehouse didn't accept this API key" },
  no_answer: { tone: "critical", heading: "The warehouse didn't answer at this address" },
} as const;

export default function Settings() {
  const { url, autoRetry } = useLoaderData<typeof loader>();
  const connection = useFetcher<typeof action>();
  const retry = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (connection.data?.intent === "save" && connection.data.health) {
      shopify.toast.show("Connection saved");
    }
  }, [connection.data, shopify]);
  useEffect(() => {
    if (retry.data) shopify.toast.show("Setting saved");
  }, [retry.data, shopify]);

  const submit = (intent: "save" | "test") => {
    const data = new FormData(form.current!);
    data.set("intent", intent);
    connection.submit(data, { method: "post" });
  };
  const running = connection.state === "idle" ? null : connection.formData?.get("intent");
  const errors: { url?: string } = connection.data?.errors ?? {};
  const health = connection.data && "health" in connection.data ? connection.data.health : null;

  return (
    <s-page heading="Settings">
      <s-section heading="Warehouse connection">
        <form
          ref={form}
          onSubmit={(event) => {
            event.preventDefault();
            submit("save");
          }}
        >
          <s-stack gap="base">
            <s-paragraph>Your warehouse can give you both of these.</s-paragraph>
            <s-url-field name="url" label="API address" defaultValue={url} error={errors.url} />
            <s-password-field
              name="key"
              label="API key"
              autocomplete="off"
              details="For safety we don't show the saved key. Leave this empty to keep it."
            />
            <s-stack direction="inline" gap="small-200">
              <s-button type="submit" variant="primary" loading={running === "save" || undefined}>
                Save
              </s-button>
              <s-button onClick={() => submit("test")} loading={running === "test" || undefined}>
                Test connection
              </s-button>
            </s-stack>
            {health && !running && (
              <s-banner tone={RESULT[health].tone} heading={RESULT[health].heading} />
            )}
          </s-stack>
        </form>
      </s-section>

      <s-section heading="When the warehouse doesn't answer">
        <s-checkbox
          label="Try again automatically"
          details="Up to 5 times, waiting longer each time. After that, the order moves to Needs attention."
          defaultChecked={autoRetry}
          onChange={(event) =>
            retry.submit(
              { intent: "retry", autoRetry: event.currentTarget.checked ? "on" : "off" },
              { method: "post" },
            )
          }
        />
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
