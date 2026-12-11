/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A merchant that only uses the standard Payment Request API.

const DEFAULT_PMI = "https://tessera.localhost/pay";
const UNIT_PRICE = 40;
const SHIPPING = 2;
const params = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
let orderNumber = 0;
let quantity = 1;

$("pmi").value = params.get("pmi") || DEFAULT_PMI;

const usd = value =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
    value
  );

function log(...args) {
  const line = args
    .map(a => (typeof a == "string" ? a : JSON.stringify(a, null, 2)))
    .join(" ");
  $("log").textContent += `${line}\n`;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}

function createRequest({
  requestPayerEmail = false,
  requestPayerName = false,
} = {}) {
  orderNumber++;
  const subtotal = UNIT_PRICE * quantity;
  return new PaymentRequest(
    [
      {
        supportedMethods: $("pmi").value,
        data: {
          sessionId: `checkout_session_${orderNumber}`,
          merchantId: "demo_merchant",
        },
      },
    ],
    {
      id: `order-${orderNumber}`,
      displayItems: [
        {
          label:
            quantity > 1
              ? `Stoneware Pour-Over Set × ${quantity}`
              : "Stoneware Pour-Over Set",
          amount: { currency: "USD", value: subtotal.toFixed(2) },
        },
        {
          label: "Shipping",
          amount: { currency: "USD", value: SHIPPING.toFixed(2) },
        },
      ],
      total: {
        label: "Total",
        amount: { currency: "USD", value: (subtotal + SHIPPING).toFixed(2) },
      },
    },
    { requestPayerEmail, requestPayerName }
  );
}

/**
 * Runs one checkout. Resolves with a summary of what happened so tests can
 * assert on it.
 *
 * @param {object} options
 * @param {boolean} [options.retry]
 * @param {boolean} [options.abort]
 * @param {boolean} [options.fail]
 * @param {boolean} [options.payer] Request the payer's name and email.
 * @param {boolean} [options.navigate]
 * @param {number} [options.completeDelay] Milliseconds to wait before
 *   calling complete(), as if verifying the payment server-side.
 */
async function pay(options = {}) {
  const result = { events: [] };
  const note = (event, extra) => {
    result.events.push(event);
    log(event, extra ?? "");
  };
  const request = createRequest({
    requestPayerEmail: !!options.payer,
    requestPayerName: !!options.payer,
  });
  window.currentRequest = request;
  if (options.abort) {
    setTimeout(() => {
      request.abort().then(
        () => note("abort() resolved"),
        e => note(`abort() rejected: ${e.name}`)
      );
    }, 3000);
  }
  if (options.navigate) {
    setTimeout(() => (location.href = "about:blank"), 3000);
  }
  try {
    note("show() called");
    const response = await request.show();
    result.methodName = response.methodName;
    result.details = response.details;
    result.payerEmail = response.payerEmail;
    result.payerName = response.payerName;
    note("show() resolved", {
      methodName: response.methodName,
      details: response.details,
      payerName: response.payerName,
      payerEmail: response.payerEmail,
    });
    if (options.retry) {
      note("retry() called");
      await response.retry({
        error:
          "This card doesn't support this type of purchase. Try a different card.",
        paymentMethod: { code: "card_not_supported" },
      });
      result.retryDetails = response.details;
      note("retry() resolved", { details: response.details });
    }
    const status = options.fail ? "fail" : "success";
    if (options.completeDelay) {
      await new Promise(resolve => setTimeout(resolve, options.completeDelay));
    }
    await response.complete(status);
    note(`complete("${status}") resolved`);
    result.outcome = "completed";
    if (!options.fail) {
      showConfirmation(response, result.retryDetails ?? result.details);
    } else {
      toast("We couldn't place your order. You have not been charged.");
    }
  } catch (e) {
    result.outcome = "rejected";
    result.errorName = e.name;
    note(`rejected: ${e.name}: ${e.message}`);
    toast(
      e.name == "AbortError"
        ? "Checkout cancelled"
        : "That payment method isn't available right now"
    );
  }
  return result;
}

function showConfirmation(response, details) {
  const subtotal = UNIT_PRICE * quantity;
  const meta = details?.providerMetadata ?? {};
  const brand =
    { visa: "Visa", mastercard: "Mastercard", amex: "Amex" }[meta.brand] ??
    "Card";
  const firstName = response.payerName?.split(" ")[0];
  $("order-number").textContent = `Order FW-${10400 + orderNumber}`;
  $("confirm-title").textContent = firstName
    ? `Thank you, ${firstName}!`
    : "Thank you for your order";
  $("confirm-lede").textContent = response.payerEmail
    ? `A receipt is on its way to ${response.payerEmail}.`
    : "Your order is confirmed and will ship in 1–2 business days.";
  $("confirm-variant").textContent =
    `${$("glaze-name").textContent} · Qty ${quantity}`;
  $("confirm-subtotal").textContent = usd(subtotal);
  $("confirm-total").textContent = usd(subtotal + SHIPPING);
  $("confirm-payment").textContent = meta.last4
    ? `Tessera · ${brand} •••• ${meta.last4}`
    : "Tessera";
  $("confirm-reference").textContent = details?.paymentReference ?? "";
  $("product-view").hidden = true;
  $("confirmation-view").hidden = false;
  $("cart-count").textContent = "0";
  window.scrollTo(0, 0);
}

function optionsFromForm() {
  return {
    retry: $("opt-retry").checked,
    abort: $("opt-abort").checked,
    fail: $("opt-fail").checked,
    payer: $("opt-payer").checked,
    navigate: $("opt-navigate").checked,
    completeDelay: $("opt-delay").checked ? 2500 : 0,
  };
}

function setQuantity(value) {
  quantity = Math.min(9, Math.max(1, value));
  $("qty").textContent = quantity;
  $("price").textContent = usd(UNIT_PRICE * quantity);
}

$("buy").addEventListener("click", () => {
  window.lastPayment = pay(optionsFromForm());
});

for (const button of document.querySelectorAll(".wallet[data-wallet]")) {
  button.addEventListener("click", () =>
    toast(`${button.dataset.wallet} isn't part of this demo`)
  );
}

for (const swatch of document.querySelectorAll(".swatch")) {
  swatch.addEventListener("click", () => {
    document.querySelector(".swatch.active").classList.remove("active");
    swatch.classList.add("active");
    $("glaze-name").textContent = swatch.dataset.name;
  });
}

$("qty-minus").addEventListener("click", () => setQuantity(quantity - 1));
$("qty-plus").addEventListener("click", () => setQuantity(quantity + 1));

$("add-to-cart").addEventListener("click", () => {
  $("cart-count").textContent = Number($("cart-count").textContent) + quantity;
  toast("Added to cart");
});

$("continue-shopping").addEventListener("click", () => {
  $("confirmation-view").hidden = true;
  $("product-view").hidden = false;
});

$("can-make").addEventListener("click", async () => {
  try {
    log(`canMakePayment(): ${await createRequest().canMakePayment()}`);
  } catch (e) {
    log(`canMakePayment() threw ${e.name}: ${e.message}`);
  }
});

$("clear").addEventListener("click", () => ($("log").textContent = ""));

window.pay = pay;
window.createRequest = createRequest;
