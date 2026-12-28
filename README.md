# Handoff

[![CI](https://github.com/m-anas-dev/handoff/actions/workflows/ci.yml/badge.svg)](https://github.com/m-anas-dev/handoff/actions/workflows/ci.yml)

Handoff is a Shopify app that sends new orders to a warehouse. If an order gets stuck, it shows why in plain English, and you can fix it and send it again without leaving the app.

This is a demo project. The warehouse is a small test API that lives in this repo, and the customers in the screenshots are made up.

[Watch the demo video](https://youtu.be/W1r6UCZqp_E)

![The Home page lists three stuck orders, each with its reason and a Fix button](docs/1-home.png)

## What it does

- Sends each new order to the warehouse, usually within a few seconds.
- Shows stuck orders with the reason: an unknown or missing SKU, an incomplete address, or an order number the warehouse already has.
- Lets you fix the problem on the order page and resend.
- Remembers SKU matches, so the same product doesn't get stuck twice.
- Tries again by itself when the warehouse doesn't answer: five tries over about 80 minutes, then it asks for help.
- Keeps a history for every order.

![The order page for an order with no ZIP code](docs/2-fix-order.png)

## How it works

1. Shopify sends an `orders/create` webhook. The app saves the order and answers right away.
2. A background worker picks up saved orders every three seconds and sends them to the warehouse API.
3. Every order has a reference that never changes. The warehouse uses it to recognize an order it already has, so a retry after a timeout doesn't create a second one.
4. Webhooks can get lost, so the app also asks Shopify for recent orders every 15 minutes.

The main code is in [`app/handoff`](app/handoff), and the test warehouse is in [`fake-warehouse`](fake-warehouse).

## Design decisions

- **Claim before sending.** A worker claims an order with one conditional update, from waiting or retrying to sending. If two workers reach the same order together, only one update matches.
- **A reference that never changes.** The warehouse uses it to recognise an order it already has, which is what makes a retry after a timeout safe.
- **Save first, send later.** The webhook only stores the order, so Shopify gets a quick answer even when the warehouse is slow. The 15-minute check covers webhooks that never arrive.
- **Retry only what a retry can fix.** Timeouts, server errors and rate limits are retried with growing waits. A bad API key, an unknown SKU or a missing address goes straight to a person.
- **A simple worker.** It runs inside the app process, which is enough for a demo. A real deployment would move it to a separate job runner.

## Run it

You need Node.js 24.5 or later, a Shopify Partner account and a development store.

```bash
npm install
npm run config:link   # connect it to your own Shopify app
npm run warehouse     # in one terminal
npm run dev           # in another
```

The app reads names and addresses from orders. In the Dev Dashboard, request access to protected customer data for your app, including the name and address fields.

Open http://localhost:4010 to switch the test warehouse to "Down" or "Slow" and see how the app handles it.

## Tests

```bash
npm test
```

The tests send orders to the real test warehouse over HTTP. They cover timeouts, retries, duplicate orders and each kind of fix.

## Before using it with a real store

- Replace `app/handoff/warehouse.server.ts` with your warehouse's API.
- Encrypt the warehouse API key. It's stored as plain text here.
- Move from SQLite to a database that suits your hosting, such as PostgreSQL.

## Built with

React Router, TypeScript, Prisma, Polaris web components and the GraphQL Admin API. It started from Shopify's React Router app template.
