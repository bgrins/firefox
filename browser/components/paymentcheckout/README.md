# Payment checkout handler (prototype)

A shop calls the standard Payment Request API with a configured payment
method. Firefox opens the payment provider's hosted checkout page in a card
over the shop's tab and turns the provider's result into a `PaymentResponse`.

Tessera is a mock provider and Fernwood is a demo shop. Both live in
`test/server/`.

## Code

| Path | What it is |
| --- | --- |
| `dom/payments/` | Small changes: the `dom.payments.checkout.enabled` pref relaxes the region and locale checks, and `canMakePayment()`/`show()` accept the configured method. |
| `PaymentCheckout.sys.mjs` | Implements `nsIPaymentUIService`. Holds the per-request state machine and validates provider messages. |
| `PaymentCheckoutIndicator.sys.mjs` | The "Tessera checkout" pill in the address bar and its doorhangers. |
| `actors/` | `PaymentCheckout` JSWindowActor: the bridge between the provider page and the controller. It also reports the page height so the card can fit it. |
| `content/` | The chrome document for the tab-modal card. |
| `test/browser/` | Browser tests, plus the storyboard capture. |
| `test/server/` | Fernwood, Tessera, a look-alike page, and `serve.py`. |

## Running the demo

```
./mach build
uv run browser/components/paymentcheckout/test/server/serve.py
```

`serve.py` prints a `./mach run --setpref …` command that sets the
`dom.payments.checkout.*` prefs and opens the shop. Add `?sandbox` to the
checkout URL pref to show Tessera's sandbox controls, such as declines and
slow approval.

## Tests and storyboard

```
./mach test browser/components/paymentcheckout/test/browser/
uv run browser/components/paymentcheckout/test/storyboard.py
```

The storyboard script writes screenshots, videos and an `index.html` to
`storyboard/`, which git ignores. Recording the videos needs `ffmpeg`.

## Provider protocol

The provider page posts messages to its own window, for example
`postMessage({ type, requestId, … }, location.origin)`. The types are
`payment-ready`, `payment-resolve`, `payment-cancel` and `payment-reject`.

Firefox replies with `paymentcheckout` events on the window. The types are
`payment-request`, `payment-update` and `payment-complete`.

Firefox only accepts a message when all of these hold:

- it comes from the top-level document of the checkout browser;
- the sender is on an allowed origin;
- its `requestId` matches the per-checkout token;
- the request's current state allows it.

## Known gaps

- One provider, configured by prefs. No payment method manifest is fetched.
- Shipping address, shipping option and `paymentmethodchange` aren't
  supported.
- "Remember" only records the choice. It doesn't grant storage access or link
  accounts.
- The surface and its strings use preview Fluent strings and haven't had UX,
  accessibility or security review.
