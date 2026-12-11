/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_successful_checkout_and_session_persistence() {
  await resetProvider();
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser, { payer: true });
    let providerBrowser = session.browser;
    let providerBC = providerBrowser.browsingContext;

    Assert.equal(session.state, CheckoutState.CHECKOUT_OPEN);
    Assert.ok(!providerBC.parent, "Provider runs in a top-level context");
    Assert.ok(!providerBC.opener, "Provider has no opener");
    Assert.notEqual(
      providerBC.group.id,
      merchantBrowser.browsingContext.group.id,
      "Provider and merchant do not share a browsing context group"
    );
    Assert.equal(
      providerBC.currentWindowGlobal.documentPrincipal.originNoSuffix,
      PROVIDER_ORIGIN
    );
    Assert.ok(
      providerBrowser.isRemoteBrowser &&
        providerBrowser.remoteType.startsWith("web"),
      "Provider page is unprivileged remote web content"
    );
    let params = new URL(providerBrowser.currentURI.spec).searchParams;
    Assert.equal(params.get("requestId"), session.token);
    Assert.equal(params.get("merchantOrigin"), "https://example.com");
    Assert.equal(params.get("sessionId"), "checkout_session_1");

    let screen = await signInIfNeeded(providerBrowser);
    Assert.equal(screen, "email", "First checkout asks for an email");
    await providerPay(providerBrowser);

    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "completed");
    Assert.equal(result.methodName, PMI);
    Assert.equal(result.details.sessionId, "checkout_session_1");
    Assert.stringMatches(result.details.paymentReference, /^tsr_/);
    Assert.equal(result.details.providerMetadata.merchantId, "demo_merchant");
    Assert.equal(result.payerEmail, "pat@rivera.test");
    await waitForSessionEnd(session);
    Assert.equal(session.state, CheckoutState.COMPLETED);
    Assert.ok(!session.dialog, "Checkout surface closed after complete()");

    session = await startCheckout(merchantBrowser);
    screen = await waitForProviderScreen(session.browser, ["email", "review"]);
    Assert.equal(
      screen,
      "review",
      "The remembered device skips sign-in on the next checkout"
    );
    await providerPay(session.browser);
    result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.outcome, "completed");
    // The DOM returns "" rather than null for unrequested payer fields.
    Assert.ok(!result.payerEmail, "Payer email was not requested");
  });
});

add_task(async function test_can_make_payment_does_not_reveal_sign_in() {
  let canMakePayment = (browser, pmi) =>
    SpecialPowers.spawn(browser, [pmi], async method => {
      let request = new content.PaymentRequest([{ supportedMethods: method }], {
        total: { label: "T", amount: { currency: "USD", value: "1.00" } },
      });
      return request.canMakePayment();
    });

  await BrowserTestUtils.withNewTab(MERCHANT_URL, async browser => {
    await resetProvider();
    Assert.ok(await canMakePayment(browser, PMI), "Signed out");
    Assert.ok(
      !(await canMakePayment(browser, "https://other.example/pay")),
      "Unconfigured method"
    );

    let session = await startCheckout(browser);
    await providerPay(session.browser);
    await getPaymentResult(browser);
    Assert.ok(await canMakePayment(browser, PMI), "Signed in");
  });
});
