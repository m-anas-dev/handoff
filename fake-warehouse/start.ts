import { createWarehouse } from "./warehouse.ts";

const port = Number(process.env.WAREHOUSE_PORT ?? 4010);
const { server } = createWarehouse({ file: new URL("./warehouse.sqlite", import.meta.url).pathname });

server.listen(port, "127.0.0.1", () => {
  console.log(`Test warehouse: http://localhost:${port}`);
});
