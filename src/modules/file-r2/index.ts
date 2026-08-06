import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import R2FileProviderService from "./service"

/** Registered as the File module's ONLY provider — `FileProviderService`
 *  throws unless exactly one is present, so this replaces `file-s3` rather
 *  than sitting alongside it. See `service.ts` for why it exists. */
export default ModuleProvider(Modules.FILE, {
  services: [R2FileProviderService],
})
