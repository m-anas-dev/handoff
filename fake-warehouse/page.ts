import { MODES, type Mode, type SavedOrder } from "./warehouse.ts";

const escape = (text: unknown) =>
  String(text ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function controlPage(mode: Mode, orders: SavedOrder[]) {
  const options = Object.entries(MODES)
    .map(
      ([value, label]) =>
        `<label><input type="radio" name="mode" value="${value}"${value === mode ? " checked" : ""} onchange="this.form.submit()"> ${escape(label)}</label>`,
    )
    .join("");

  const rows = orders
    .map((order) => {
      const { items, shipTo } = JSON.parse(order.body);
      const products = items.map((i: { sku: string; quantity: number }) => `${i.quantity} × ${i.sku}`);
      return `<tr><td>WH-${order.id}</td><td>${escape(order.number)}</td><td>${escape(products.join(", ") || "None")}</td><td>${escape([shipTo.name, shipTo.city].filter(Boolean).join(", "))}</td><td>${escape(new Date(order.received_at).toLocaleTimeString("en-US"))}</td></tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test warehouse</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 820px; margin: 40px auto; padding: 0 20px; color: #1d2433; }
  h1 { font-size: 26px; margin: 0; } h2 { font-size: 18px; margin: 32px 0 8px; }
  p { margin: 4px 0 0; color: #566074; }
  fieldset { border: 0; padding: 0; margin: 24px 0 0; } legend { font-weight: 600; padding: 0; }
  label { display: block; padding: 5px 0; cursor: pointer; }
  form.hand { margin-top: 28px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  form.hand label { padding: 0; } form.hand input { font: inherit; width: 110px; padding: 5px 8px; } form.hand button { font: inherit; padding: 5px 12px; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 9px 12px 9px 0; border-bottom: 1px solid #dde1e8; }
  th { font-size: 14px; color: #566074; }
</style>
</head>
<body>
<h1>Test warehouse</h1>
<p>A pretend warehouse for trying out Handoff.</p>
<form method="post" action="/mode"><fieldset><legend>How should it behave?</legend>${options}</fieldset></form>
<h2>Orders received: ${orders.length}</h2>
${rows ? `<table><thead><tr><th>Warehouse ID</th><th>Order</th><th>Items</th><th>Ship to</th><th>Received</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>Nothing yet.</p>"}
<form class="hand" method="post" action="/by-hand"><label for="number">Add an order by hand, number</label><input id="number" name="number" required placeholder="1005"><button>Add</button></form>
<script>setInterval(() => { if (!document.hidden && !document.querySelector("#number").value) location.reload(); }, 5000);</script>
</body>
</html>`;
}
