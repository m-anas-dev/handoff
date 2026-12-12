-- AlterTable
ALTER TABLE "Order" ADD COLUMN "number" TEXT;

-- CreateTable
CREATE TABLE "SkuMatch" (
    "shop" TEXT NOT NULL,
    "storeSku" TEXT NOT NULL,
    "warehouseSku" TEXT NOT NULL,

    PRIMARY KEY ("shop", "storeSku")
);

