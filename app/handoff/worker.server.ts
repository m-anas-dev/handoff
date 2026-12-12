import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { checkForMissedOrders } from "./import.server";
import { sendDueOrders } from "./send.server";

const CHECK_EVERY_MS = 15 * 60_000;

declare global {
  // eslint-disable-next-line no-var
  var handoffWorker: NodeJS.Timeout | undefined;
}

/**
 * Runs in the background every few seconds. Everything it needs is in the
 * database, so it picks up where it left off after a restart.
 */
export function startWorker() {
  clearInterval(global.handoffWorker); // The dev server reloads this file
  let busy = false;
  global.handoffWorker = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDueOrders();
      await checkShops();
    } catch (error) {
      console.error("Handoff worker:", error);
    } finally {
      busy = false;
    }
  }, 3_000);
}

async function checkShops() {
  const shops = await db.shop.findMany({
    where: { lastCheckedAt: { lt: new Date(Date.now() - CHECK_EVERY_MS) } },
  });
  for (const { shop } of shops) {
    // No session means the app was removed or hasn't been opened since.
    if (!(await db.session.findFirst({ where: { shop, isOnline: false } }))) continue;
    try {
      const { admin } = await unauthenticated.admin(shop);
      await checkForMissedOrders(admin, shop);
    } catch (error) {
      console.error(`Checking ${shop} for missed orders failed:`, error);
    }
  }
}
