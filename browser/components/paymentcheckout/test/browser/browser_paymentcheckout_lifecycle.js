/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_recoverable_errors_keep_checkout_open() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    let browser = session.browser;

    await providerPay(browser, { scenario: "decline" });
    await TestUtils.waitForCondition(
      async () => (await providerStatus(browser)).includes("declined"),
      "Provider shows the decline"
    );
    Assert.equal(session.state, CheckoutState.CHECKOUT_OPEN, "After decline");

    await providerPay(browser, { scenario: "network" });
    await TestUtils.waitForCondition(
      async () => (await providerStatus(browser)).includes("reach your bank"),
      "Provider shows the network error"
    );
    Assert.equal(session.state, CheckoutState.CHECKOUT_OPEN, "After network");

    await providerPay(browser, { scenario: "auth" });
    await waitForProviderScreen(browser, ["auth"]);
    await SpecialPowers.spawn(browser, [], () => {
      content.document.getElementById("auth-code").value = "111111";
      content.document.getElementById("auth-submit").click();
    });
    await TestUtils.waitForCondition(
      async () => (await providerStatus(browser)).includes("incorrect"),
      "Provider shows the authentication failure"
    );
    Assert.equal(session.state, CheckoutState.CHECKOUT_OPEN, "After bad code");
    Assert.ok(session.dialog, "Checkout surface is still open");

    await SpecialPowers.spawn(browser, [], () => {
      content.document.getElementById("auth-code").value = "000000";
      content.document.getElementById("auth-submit").click();
    });
    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "completed");
    Assert.ok(result.details.providerMetadata.authenticated);
    Assert.equal(result.details.providerMetadata.attempts, 3);
  });
});

add_task(async function test_dismissal_rejects_show() {
  let cases = [
    {
      name: "provider cancel button",
      dismiss: session => providerClick(session.browser, "cancel"),
      state: CheckoutState.ABORTED,
    },
    {
      name: "browser close button",
      dismiss: session =>
        session.browser.ownerDocument.getElementById("checkout-close").click(),
      state: CheckoutState.ABORTED,
    },
    {
      name: "unrecoverable provider error",
      dismiss: session => providerPay(session.browser, { scenario: "fatal" }),
      state: CheckoutState.FAILED,
    },
    {
      name: "merchant abort()",
      dismiss: (session, merchantBrowser) =>
        SpecialPowers.spawn(merchantBrowser, [], () =>
          content.wrappedJSObject.currentRequest.abort()
        ),
      state: CheckoutState.ABORTED,
    },
  ];
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    for (let { name, dismiss, state } of cases) {
      info(name);
      let session = await startCheckout(merchantBrowser);
      await signInIfNeeded(session.browser);
      await dismiss(session, merchantBrowser);
      let result = await getPaymentResult(merchantBrowser);
      Assert.equal(result.outcome, "rejected", name);
      Assert.equal(result.errorName, "AbortError", name);
      await waitForSessionEnd(session);
      Assert.equal(session.state, state, name);
      Assert.ok(!session.dialog, `${name} closed the checkout surface`);
    }
  });
});

add_task(async function test_retry() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser, { retry: true });
    await providerPay(session.browser);

    await TestUtils.waitForCondition(
      () => session.state == CheckoutState.RETRYING,
      "Merchant called retry()"
    );
    await waitForProviderScreen(session.browser, ["review"]);
    let banner = await SpecialPowers.spawn(session.browser, [], () => {
      let el = content.document.getElementById("retry-banner");
      return el.hidden ? null : { text: el.textContent, code: el.dataset.code };
    });
    Assert.stringContains(banner.text, "type of purchase", "retry() error");
    Assert.equal(banner.code, "card_not_supported", "retry() paymentMethod");

    await providerPay(session.browser);
    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "completed");
    Assert.ok(result.retryDetails.paymentReference);
    Assert.notEqual(
      result.retryDetails.paymentReference,
      result.details.paymentReference,
      "retry() resolved with the second provider response"
    );
    Assert.equal(session.state, CheckoutState.COMPLETED);
  });
});

add_task(async function test_duplicate_completion_is_ignored() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    let rejected = TestUtils.topicObserved(
      "payment-checkout-message-rejected",
      (subject, reason) => reason == "payment-resolve in state responded"
    );
    await providerPay(session.browser, { scenario: "duplicate" });
    await rejected;
    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "completed");
    Assert.deepEqual(result.events, [
      "show() called",
      "show() resolved",
      'complete("success") resolved',
    ]);
  });
});

add_task(async function test_merchant_navigation_cleans_up() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    BrowserTestUtils.startLoadingURIString(merchantBrowser, "about:blank");
    await BrowserTestUtils.browserLoaded(merchantBrowser, false, "about:blank");
    await waitForSessionEnd(session);
    Assert.equal(session.state, CheckoutState.ABORTED);
    Assert.ok(!session.dialog, "Checkout surface closed");
  });
});
