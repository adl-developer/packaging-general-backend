import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import YangoFulfillmentProviderService from "./service"

export default ModuleProvider(Modules.FULFILLMENT, {
  services: [YangoFulfillmentProviderService],
})

export { YangoApiError } from "./client"
export {
  CancelRequiresAcknowledgmentError,
  type YangoModuleOptions,
} from "./service"
export { TERMINAL_STATUSES } from "./types"
export type { Claim, ClaimStatus } from "./types"
