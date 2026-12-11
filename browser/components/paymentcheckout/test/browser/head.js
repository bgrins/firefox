/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { PaymentCheckout, CheckoutState } = ChromeUtils.importESModule(
  "moz-src:///browser/components/paymentcheckout/PaymentCheckout.sys.mjs"
);

const PMI = "https://tessera.localhost/pay";
const SERVER_PATH = "/browser/browser/components/paymentcheckout/test/server";
// The storyboard swaps these for the demo server's hosts.
let MERCHANT_URL = `https://example.com${SERVER_PATH}/merchant/index.html`;
let PROVIDER_ORIGIN = "https://example.org";
let PROVIDER_URL = `${PROVIDER_ORIGIN}${SERVER_PATH}/tessera/checkout.html`;
let PROVIDER_SITE = "example.org";
let POST_MESSAGE_URL =
  "https://example.net/browser/browser/components/paymentcheckout/test/browser/post_message.html";

/**
 * Clears Tessera's accounts, cookies and remembered devices.
 */
async function resetProvider() {
  await new Promise(resolve =>
    Services.clearData.deleteDataFromSite(
      PROVIDER_SITE,
      {},
      true,
      Ci.nsIClearDataService.CLEAR_ALL,
      resolve
    )
  );
}

add_setup(resetProvider);
registerCleanupFunction(resetProvider);

function currentSession() {
  let [session] = PaymentCheckout.sessions.values();
  return session ?? null;
}

/**
 * Starts merchant checkout with the given merchant.js options and waits for
 * the provider page to be ready.
 *
 * @param {MozBrowser} merchantBrowser
 * @param {object} [options] Options for pay() in merchant.js.
 */
async function startCheckout(merchantBrowser, options = {}) {
  await SpecialPowers.spawn(merchantBrowser, [options], opts => {
    let win = content.wrappedJSObject;
    win.lastPayment = win.pay(Cu.cloneInto(opts, content));
  });
  let session;
  await TestUtils.waitForCondition(() => {
    session = currentSession();
    return session?.browser;
  }, "Checkout surface opened");
  await waitForProviderScreen(session.browser, ["email", "add-card", "review"]);
  return session;
}

function getPaymentResult(merchantBrowser) {
  return SpecialPowers.spawn(merchantBrowser, [], async () => {
    let result = await content.wrappedJSObject.lastPayment;
    return JSON.parse(JSON.stringify(result));
  });
}

async function waitForProviderScreen(browser, screens) {
  await TestUtils.waitForCondition(
    () =>
      browser.browsingContext?.currentWindowGlobal?.documentPrincipal
        .originNoSuffix == PROVIDER_ORIGIN &&
      browser.currentURI.spec.startsWith(PROVIDER_URL),
    "Provider page loaded"
  );
  return SpecialPowers.spawn(browser, [screens], async expected => {
    await ContentTaskUtils.waitForCondition(
      () => expected.includes(content.document.body.dataset.screen),
      `Provider shows one of ${expected}`
    );
    return content.document.body.dataset.screen;
  });
}

/**
 * Fills a provider form field the way typing would.
 *
 * @param {MozBrowser} browser
 * @param {object} values Map of element id to value.
 */
function providerFill(browser, values) {
  return SpecialPowers.spawn(browser, [values], fields => {
    for (let [id, value] of Object.entries(fields)) {
      let input = content.document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new content.Event("input", { bubbles: true }));
    }
  });
}

/**
 * Drives Tessera from wherever it starts to the wallet: email lookup,
 * account creation, the one-time code and adding a test card, as needed.
 *
 * @param {MozBrowser} browser
 * @param {object} [options]
 * @param {string} [options.email]
 * @returns {Promise<string>} The screen the provider started on.
 */
async function signInIfNeeded(browser, { email = "pat@rivera.test" } = {}) {
  let first = await waitForProviderScreen(browser, [
    "email",
    "add-card",
    "review",
  ]);
  let screen = first;
  if (screen == "email") {
    await providerFill(browser, { email });
    await providerClick(browser, "email-continue");
    screen = await waitForProviderScreen(browser, ["signup", "verify"]);
  }
  if (screen == "signup") {
    await providerFill(browser, { phone: "4155550123", name: "Pat Rivera" });
    await providerClick(browser, "signup-continue");
    screen = await waitForProviderScreen(browser, ["verify"]);
  }
  if (screen == "verify") {
    await enterCode(browser, "000000");
    screen = await waitForProviderScreen(browser, ["add-card", "review"]);
  }
  if (screen == "add-card") {
    await providerFill(browser, {
      "card-number": "4242 4242 4242 4242",
      "card-exp": "12 / 30",
      "card-cvc": "123",
      "addr-line": "500 Howard Street",
      "addr-city": "San Francisco",
      "addr-zip": "94105",
    });
    await providerClick(browser, "card-save");
    await waitForProviderScreen(browser, ["review"]);
  }
  return first;
}

function enterCode(browser, code) {
  return SpecialPowers.spawn(browser, [code], digits => {
    let inputs = content.document.querySelectorAll(".otp-digit");
    for (let [i, input] of inputs.entries()) {
      input.value = digits[i];
      input.dispatchEvent(new content.Event("input", { bubbles: true }));
    }
  });
}

/**
 * Picks a simulated outcome in Tessera's sandbox controls and clicks Pay.
 *
 * @param {MozBrowser} browser
 * @param {object} [options]
 * @param {string} [options.scenario] Value of the scenario select.
 */
async function providerPay(browser, { scenario = "approve" } = {}) {
  await signInIfNeeded(browser);
  await SpecialPowers.spawn(browser, [scenario], scenarioValue => {
    let doc = content.document;
    doc.getElementById("scenario").value = scenarioValue;
    doc.getElementById("pay").click();
  });
}

function providerStatus(browser) {
  return SpecialPowers.spawn(
    browser,
    [],
    () => content.document.getElementById("status").textContent
  );
}

function providerClick(browser, id) {
  return SpecialPowers.spawn(browser, [id], buttonId => {
    content.document.getElementById(buttonId).click();
  });
}

async function waitForSessionEnd(session) {
  await TestUtils.waitForCondition(
    () => !PaymentCheckout.sessions.has(session.internalId),
    "Checkout session finished"
  );
}
