import SmsModuleService from "./service"
import { Module } from "@medusajs/framework/utils"

export const SMS_MODULE = "sms"

export default Module(SMS_MODULE, {
  service: SmsModuleService,
})
