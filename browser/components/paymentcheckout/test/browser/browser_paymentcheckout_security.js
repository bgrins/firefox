/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function forgedMessageURL(session, target) {
  let url = new URL(POST_MESSAGE_URL);
  url.searchParams.set("requestId", session.token);
  url.searchParams.set("target", target);
  return url.href;
}

async function assertStillPending(session, merchantBrowser) {
  Assert.equal(session.state, CheckoutState.CHECKOUT_OPEN);
  let settled = await SpecialPowers.spawn(merchantBrowser, [], async () => {
    let marker = {};
    let value = await Promise.race([
      content.wrappedJSObject.lastPayment,
      new Promise(resolve => content.setTimeout(() => resolve(marker), 0)),
    ]);
    return value !== marker;
  });
  Assert.ok(!settled, "show() is still pending");
}

add_task(async function test_cross_origin_subframe_cannot_complete() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    let url = forgedMessageURL(session, "parent");
    // The forged message reaches the provider's window with the subframe as
    // its source, so the child actor drops it before it reaches the parent.
    await SpecialPowers.spawn(session.browser, [url], async src => {
      let frame = content.document.createElement("iframe");
      let loaded = ContentTaskUtils.waitForEvent(frame, "load");
      frame.src = src;
      content.document.body.append(frame);
      await loaded;
    });
    await assertStillPending(session, merchantBrowser);

    await providerClick(session.browser, "cancel");
    await getPaymentResult(merchantBrowser);
  });
});

add_task(async function test_unauthorized_top_level_origin_cannot_complete() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    let browser = session.browser;
    let rejected = TestUtils.topicObserved(
      "payment-checkout-message-rejected",
      (subject, reason) => reason == "message from unauthorized origin"
    );
    BrowserTestUtils.startLoadingURIString(
      browser,
      forgedMessageURL(session, "self")
    );
    await rejected;
    await assertStillPending(session, merchantBrowser);

    let doc = browser.ownerDocument;
    Assert.ok(
      !doc.getElementById("checkout-warning").hidden,
      "Browser UI warns that the page is not the configured provider"
    );
    Assert.equal(
      doc.getElementById("checkout-origin").textContent,
      "example.net"
    );

    doc.getElementById("checkout-close").click();
    let result = await getPaymentResult(merchantBrowser);
    Assert.equal(result.errorName, "AbortError");
  });
});

add_task(async function test_request_id_must_match() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    let rejected = TestUtils.topicObserved(
      "payment-checkout-message-rejected",
      (subject, reason) =>
        reason == "requestId does not match the active request"
    );
    // Post from the page's own script so the window is the message source.
    await SpecialPowers.spawn(session.browser, [], () => {
      let script = content.document.createElement("script");
      script.textContent = `window.postMessage(
        { type: "payment-resolve", requestId: "guess", details: {} },
        location.origin
      );`;
      content.document.body.append(script);
    });
    await rejected;
    await assertStillPending(session, merchantBrowser);

    await providerClick(session.browser, "cancel");
    await getPaymentResult(merchantBrowser);
  });
});

add_task(async function test_merchant_has_no_handle_on_provider() {
  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchantBrowser => {
    let session = await startCheckout(merchantBrowser);
    await signInIfNeeded(session.browser);
    let merchantView = await SpecialPowers.spawn(merchantBrowser, [], () => ({
      frames: content.frames.length,
      opener: !!content.opener,
    }));
    Assert.deepEqual(merchantView, { frames: 0, opener: false });
    let providerHasOpener = await SpecialPowers.spawn(
      session.browser,
      [],
      () => !!content.opener
    );
    Assert.ok(!providerHasOpener, "Provider cannot reach the merchant window");

    let cookies = await SpecialPowers.spawn(
      merchantBrowser,
      [],
      () => content.document.cookie
    );
    Assert.ok(
      !cookies.includes("tessera_"),
      "Provider cookies are not visible to the merchant"
    );

    await providerClick(session.browser, "cancel");
    await getPaymentResult(merchantBrowser);
  });
});

add_task(async function test_provider_inherits_merchant_cookie_jar() {
  let privateWin = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
  });
  let tab = await BrowserTestUtils.openNewForegroundTab(
    privateWin.gBrowser,
    MERCHANT_URL
  );
  let session = await startCheckout(tab.linkedBrowser);
  Assert.equal(
    session.browser.browsingContext.originAttributes.privateBrowsingId,
    1,
    "Checkout from a private window uses the private cookie jar"
  );
  await providerClick(session.browser, "cancel");
  await getPaymentResult(tab.linkedBrowser);
  await BrowserTestUtils.closeWindow(privateWin);

  tab = BrowserTestUtils.addTab(gBrowser, MERCHANT_URL, { userContextId: 2 });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  session = await startCheckout(tab.linkedBrowser);
  Assert.equal(
    session.browser.browsingContext.originAttributes.userContextId,
    2,
    "Checkout from a container tab uses that container's cookie jar"
  );
  await providerClick(session.browser, "cancel");
  await getPaymentResult(tab.linkedBrowser);
  BrowserTestUtils.removeTab(tab);
});
