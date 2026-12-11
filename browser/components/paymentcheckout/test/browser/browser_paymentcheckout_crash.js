/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_provider_crash_rejects_show() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    await BrowserTestUtils.crashFrame(
      session.browser,
      /* shouldShowTabCrashPage */ false
    );
    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "rejected");
    Assert.equal(result.errorName, "AbortError");
    await waitForSessionEnd(session);
    Assert.equal(session.state, CheckoutState.FAILED);
  });
});
