/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const PROVIDER_MESSAGE_TYPES = new Set([
  "payment-ready",
  "payment-resolve",
  "payment-cancel",
  "payment-reject",
]);

// Event dispatched on the provider window for browser-to-provider messages.
const TO_PROVIDER_EVENT = "paymentcheckout";

/**
 * Runs in the provider's top-level document inside the checkout browser. The
 * provider talks to Firefox by posting a message to its own window:
 *
 *   window.postMessage({ type: "payment-resolve", ... }, location.origin);
 *
 * and receives messages as "paymentcheckout" CustomEvents on its window.
 * Origin and browsing context checks are repeated in the parent, which is the
 * only side that can be trusted.
 */
export class PaymentCheckoutChild extends JSWindowActorChild {
  #resizeObserver = null;
  #lastHeight = 0;

  handleEvent(event) {
    if (event.type == "DOMContentLoaded") {
      this.#observeContentSize();
      return;
    }
    if (event.type != "message" || !event.isTrusted) {
      return;
    }
    let win = this.contentWindow;
    if (
      this.browsingContext.parent ||
      event.target !== win ||
      event.source !== win ||
      event.origin !== this.document.nodePrincipal.originNoSuffix
    ) {
      return;
    }
    let message;
    try {
      message = JSON.parse(JSON.stringify(Cu.waiveXrays(event.data)));
    } catch {
      return;
    }
    if (
      !message ||
      typeof message != "object" ||
      !PROVIDER_MESSAGE_TYPES.has(message.type)
    ) {
      return;
    }
    this.sendAsyncMessage("PaymentCheckout:FromProvider", message);
  }

  /**
   * Reports the height of the provider document so the browser can size the
   * checkout surface to fit and avoid scrollbars. The page never asks for a
   * size; the browser measures it.
   */
  #observeContentSize() {
    if (this.browsingContext.parent || this.#resizeObserver) {
      return;
    }
    let root = this.document.documentElement;
    this.#resizeObserver = new this.contentWindow.ResizeObserver(() => {
      let height = Math.ceil(root.getBoundingClientRect().height);
      if (height && height != this.#lastHeight) {
        this.#lastHeight = height;
        this.sendAsyncMessage("PaymentCheckout:ContentSize", { height });
      }
    });
    this.#resizeObserver.observe(root);
  }

  didDestroy() {
    this.#resizeObserver?.disconnect();
  }

  receiveMessage(message) {
    if (message.name != "PaymentCheckout:ToProvider") {
      return;
    }
    let win = this.contentWindow;
    win.dispatchEvent(
      new win.CustomEvent(TO_PROVIDER_EVENT, {
        detail: Cu.cloneInto(message.data, win),
      })
    );
  }
}
