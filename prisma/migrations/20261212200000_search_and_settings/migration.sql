-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Order" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "shopifyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customer" TEXT NOT NULL DEFAULT '',
    "shipTo" TEXT NOT NULL,
    "items" TEXT NOT NULL,
    "number" TEXT,
    "reference" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "problem" TEXT,
    "problemDetail" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" DATETIME DEFAULT CURRENT_TIMESTAMP,
    "warehouseId" TEXT,
    "placedAt" DATETIME NOT NULL,
    "sentAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Order" ("attempts", "id", "items", "name", "nextTryAt", "number", "placedAt", "problem", "problemDetail", "reference", "shipTo", "shop", "shopifyId", "status", "updatedAt", "warehouseId") SELECT "attempts", "id", "items", "name", "nextTryAt", "number", "placedAt", "problem", "problemDetail", "reference", "shipTo", "shop", "shopifyId", "status", "updatedAt", "warehouseId" FROM "Order";
DROP TABLE "Order";
ALTER TABLE "new_Order" RENAME TO "Order";
CREATE UNIQUE INDEX "Order_reference_key" ON "Order"("reference");
CREATE INDEX "Order_status_nextTryAt_idx" ON "Order"("status", "nextTryAt");
CREATE UNIQUE INDEX "Order_shop_shopifyId_key" ON "Order"("shop", "shopifyId");
CREATE TABLE "new_Shop" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckedAt" DATETIME,
    "warehouseUrl" TEXT,
    "warehouseKey" TEXT,
    "autoRetry" BOOLEAN NOT NULL DEFAULT true
);
INSERT INTO "new_Shop" ("lastCheckedAt", "shop", "startedAt") SELECT "lastCheckedAt", "shop", "startedAt" FROM "Shop";
DROP TABLE "Shop";
ALTER TABLE "new_Shop" RENAME TO "Shop";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;


-- Fill the new columns for orders we already have
UPDATE "Order" SET "customer" = COALESCE(json_extract("shipTo", '$.name'), '');
UPDATE "Order" SET "sentAt" = "updatedAt" WHERE "status" = 'sent';
