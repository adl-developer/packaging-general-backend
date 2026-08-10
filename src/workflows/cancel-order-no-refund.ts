import {
  MedusaError,
  OrderWorkflowEvents,
  PaymentCollectionStatus,
  deepFlatMap,
} from "@medusajs/framework/utils"
import {
  WorkflowResponse,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import {
  cancelOrdersStep,
  cancelPaymentStep,
  deleteReservationsByLineItemsStep,
  emitEventStep,
  updatePaymentCollectionStep,
  useQueryGraphStep,
} from "@medusajs/medusa/core-flows"

/**
 * Cancel an order WITHOUT touching captured money.
 *
 * ⚠ WHY THIS EXISTS — do not "simplify" it back to `cancelOrderWorkflow`.
 *
 * Medusa's own `cancelOrderWorkflow` runs `refundCapturedPaymentsWorkflow` as
 * an internal step, which refunds `captures − refunds` on EVERY captured
 * payment. That makes the refund a side effect of cancelling rather than a
 * decision, and it is wrong for two of the three choices the operator is
 * given in the Cancel Order dialog:
 *
 *   full refund     → our route refunds first, leaving 0 outstanding, so
 *                     Medusa's step would be a no-op. Only this case is safe.
 *   partial refund  → Medusa would top the refund up to the FULL amount,
 *                     silently overriding the amount the operator chose.
 *   no refund       → Medusa would refund everything anyway.
 *
 * In both broken cases the extra money moves with no `order_activity` row
 * recording it, so the audit trail would disagree with Paystack.
 *
 * This workflow is `cancelOrderWorkflow` with that one step removed. Every
 * other step is Medusa's own, imported rather than reimplemented, so an
 * upgrade that changes cancellation semantics still reaches us:
 *
 *   - reservations for the order's line items are deleted (stock released)
 *   - UNCAPTURED payments are cancelled (no money has moved on those)
 *   - `order.canceled` is emitted, which is what drives the customer's
 *     cancellation email + SMS (see `subscribers/order-status-*`)
 *   - payment collections are marked canceled
 *   - the order itself is cancelled
 *
 * Credit lines are deliberately NOT created here. `refundPaymentWorkflow` —
 * the workflow the /cancel route uses to move the money — already runs
 * `createOrderRefundCreditLinesWorkflow` internally for the amount it
 * refunded, so creating them here too would double-count the refund in the
 * order summary.
 *
 * Validation mirrors `cancelValidateOrder`: a completed order and an order
 * with live fulfillments are both refused. It is re-implemented rather than
 * imported because Medusa's version also throws on an already-cancelled
 * order, and the callers here treat "already cancelled" as success.
 */
export const cancelOrderNoRefundWorkflowId = "pg-cancel-order-no-refund"

type CancelOrderNoRefundInput = {
  order_id: string
  canceled_by?: string
}

export const cancelOrderNoRefundWorkflow = createWorkflow(
  cancelOrderNoRefundWorkflowId,
  (input: CancelOrderNoRefundInput) => {
    const orderQuery = useQueryGraphStep({
      entity: "order",
      fields: [
        "id",
        "status",
        "items.id",
        "fulfillments.canceled_at",
        "payment_collections.id",
        "payment_collections.payments.id",
        "payment_collections.payments.captures.id",
      ],
      filters: { id: input.order_id },
      options: { throwIfKeyNotFound: true },
    }).config({ name: "get-order" })

    const order = transform(
      { orderQuery },
      ({ orderQuery }) => orderQuery.data[0]
    )

    // Same refusals as Medusa's `cancelValidateOrder`, minus the
    // already-cancelled check (callers short-circuit on that before reaching
    // here, and re-throwing would turn a harmless retry into an error).
    const validated = transform({ order }, ({ order }) => {
      if (order.status === "completed") {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Cannot cancel a completed order. Please use the return process to handle refunds or exchanges."
        )
      }
      if (order.fulfillments?.some((f: any) => !f?.canceled_at)) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "All fulfillments must be canceled before canceling an order"
        )
      }
      return true
    })

    // Payments with no captures never moved money, so cancelling them is not a
    // refund. Captured ones are left ALONE — that is the whole point of this
    // workflow; the /cancel route has already refunded whatever was intended.
    const uncapturedPaymentIds = transform({ order, validated }, ({ order }) => {
      const payments = deepFlatMap(
        order,
        "payment_collections.payments",
        ({ payments }: any) => payments
      )
      return payments
        .filter((p: any) => !p?.captures?.length)
        .map((p: any) => p.id)
    })

    const lineItemIds = transform({ order }, ({ order }) =>
      (order.items ?? []).map((i: any) => i.id)
    )

    deleteReservationsByLineItemsStep(lineItemIds)
    cancelPaymentStep({ paymentIds: uncapturedPaymentIds })
    emitEventStep({
      eventName: OrderWorkflowEvents.CANCELED,
      data: { id: order.id },
    })

    const paymentCollectionIds = transform({ order }, ({ order }) =>
      (order.payment_collections ?? []).map((pc: any) => pc.id)
    )

    when({ paymentCollectionIds }, ({ paymentCollectionIds }) => {
      return !!paymentCollectionIds?.length
    }).then(() => {
      updatePaymentCollectionStep({
        selector: { id: paymentCollectionIds },
        update: { status: PaymentCollectionStatus.CANCELED },
      })
    })

    cancelOrdersStep({ orderIds: [order.id] })

    return new WorkflowResponse(void 0)
  }
)

export default cancelOrderNoRefundWorkflow
