import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import { StackedCacheService } from "./service"

export default ModuleProvider(Modules.CACHE, {
  services: [StackedCacheService],
})
