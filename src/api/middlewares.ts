import { defineMiddlewares } from "@medusajs/framework/http";
import { orderLookupMiddlewares } from "./store/order-lookup/middlewares";

export default defineMiddlewares({
  routes: [...orderLookupMiddlewares],
});
