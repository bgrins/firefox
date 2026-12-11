# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Browser-owned frame around a payment provider's checkout page.

# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-dialog-title = { $provider } checkout

# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-provider = { $provider } checkout

payment-checkout-close =
    .title = Cancel checkout
    .aria-label = Cancel checkout

# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-unauthorized-origin = This page is not part of { $provider }. { -brand-product-name } will not accept payment results from it.

## Address bar indicator shown on the merchant's tab during checkout.

# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-button =
    .tooltiptext = Checking out with { $provider }
    .aria-label = Checking out with { $provider }
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-title = Checking out with { $provider }
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-status-in-progress = Waiting for you to finish in { $provider }
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-status-approved = { $provider } approved the payment
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-status-retrying = The site asked you to try again in { $provider }
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-shared-heading = Shared with { $provider }
payment-checkout-indicator-shared-site = Site
payment-checkout-indicator-shared-total = Total
payment-checkout-indicator-shared-items = Items
payment-checkout-indicator-shared-order = Order
payment-checkout-indicator-shared-method = Payment details
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-indicator-not-shared = { -brand-product-name } doesn’t share your browsing history or other site data. { $provider } sees only what’s listed here.
payment-checkout-indicator-cancel = Cancel checkout

## Offered after a successful checkout.

# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-remember-title = Remember { $provider } as a payment method?
# Variables:
#   $provider (String) - Configured name of the payment provider.
payment-checkout-remember-point-recognize = { $provider } can recognize you when a site shows it inside the page
payment-checkout-remember-accept = Remember
payment-checkout-remember-decline = Not now
