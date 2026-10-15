import { MedusaService } from "@medusajs/framework/utils"
import StockMovement from "./models/stock-movement"

/**
 * Stock history ("ledger"): one row per change to an inventory level.
 * Writers live in `utils/stock-ledger.ts` (our own routes), the fulfilment
 * subscriber and the hourly reconcile job. Readers: the History API.
 */
class StockLedgerModuleService extends MedusaService({
  StockMovement,
}) {}

export default StockLedgerModuleService
