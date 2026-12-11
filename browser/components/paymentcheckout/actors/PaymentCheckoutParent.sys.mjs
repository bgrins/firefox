/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PaymentCheckout:
    "moz-src:///browser/components/paymentcheckout/PaymentCheckout.sys.mjs",
});

/**
 * Forwards provider messages to PaymentCheckout, which validates them.
 */
export class PaymentCheckoutParent extends JSWindowActorParent {
  receiveMessage(message) {
    switch (message.name) {
      case "PaymentCheckout:FromProvider":
        lazy.PaymentCheckout.handleProviderMessage(this, message.data);
        break;
      case "PaymentCheckout:ContentSize":
        lazy.PaymentCheckout.handleContentSize(this, message.data.height);
        break;
    }
  }
}
