import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { useEffect } from "react"
import { useNavigate } from "react-router-dom"

/**
 * Make the custom Dashboard the admin's landing page.
 *
 * Medusa has no "default route" setting — after login it always redirects
 * / → the orders list. This invisible widget sits on that list and, the FIRST
 * time it renders in a browser session, forwards to /dashboard. The
 * sessionStorage flag makes every later visit to Orders behave normally
 * (including page reloads while on Orders, since the flag is set per tab
 * session, and deep links after the first landing).
 */
const LANDED_KEY = "pg-dashboard-landed"

const DashboardRedirectWidget = () => {
  const navigate = useNavigate()

  useEffect(() => {
    if (sessionStorage.getItem(LANDED_KEY)) {
      return
    }
    sessionStorage.setItem(LANDED_KEY, "1")
    navigate("/dashboard", { replace: true })
  }, [navigate])

  return null
}

export const config = defineWidgetConfig({
  zone: "order.list.before",
})

export default DashboardRedirectWidget
