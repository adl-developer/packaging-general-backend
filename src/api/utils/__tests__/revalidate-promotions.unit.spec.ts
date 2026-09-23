import { EventEmitter } from "events"
import {
  revalidatePromotionsAfterWrite,
  revalidatePromotionsMiddlewares,
} from "../revalidate-promotions"

function fakeRes(statusCode: number) {
  const res = new EventEmitter() as EventEmitter & { statusCode: number }
  res.statusCode = statusCode
  return res
}

function run(method: string, statusCode: number) {
  const notify = jest.fn().mockResolvedValue(undefined)
  const next = jest.fn()
  const res = fakeRes(statusCode)
  revalidatePromotionsAfterWrite(notify)({ method } as any, res as any, next)
  return { notify, next, res }
}

describe("revalidatePromotionsAfterWrite", () => {
  it("drops the storefront promotions cache after a successful write", () => {
    const { notify, next, res } = run("POST", 200)
    expect(next).toHaveBeenCalledTimes(1)
    // Nothing until the response has actually gone out.
    expect(notify).not.toHaveBeenCalled()
    res.emit("finish")
    expect(notify).toHaveBeenCalledWith(["pg-promotions"])
  })

  it("covers deletes too (a deleted promo code must leave the bar)", () => {
    const { notify, res } = run("DELETE", 200)
    res.emit("finish")
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it("does nothing when the write was refused", () => {
    const { notify, res } = run("POST", 400)
    res.emit("finish")
    expect(notify).not.toHaveBeenCalled()
  })

  it("ignores reads", () => {
    const { notify, next, res } = run("GET", 200)
    res.emit("finish")
    expect(next).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it("never lets a failing notifier escape", async () => {
    const notify = jest.fn().mockRejectedValue(new Error("down"))
    const res = fakeRes(200)
    revalidatePromotionsAfterWrite(notify)({ method: "POST" } as any, res as any, jest.fn())
    expect(() => res.emit("finish")).not.toThrow()
    await new Promise((r) => setImmediate(r))
  })

  it("is mounted on the banner (store) and promotion write routes", () => {
    const matchers = revalidatePromotionsMiddlewares.map((m) => m.matcher)
    expect(matchers).toEqual(
      expect.arrayContaining([
        "/admin/stores/*",
        "/admin/promotions",
        "/admin/promotions/*",
        "/admin/campaigns",
        "/admin/campaigns/*",
      ])
    )
  })
})
