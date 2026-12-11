/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { E10SUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/E10SUtils.sys.mjs"
);

/**
 * @typedef {object} CheckoutDialogArguments
 * @property {string} providerName Shown in the browser-owned header.
 * @property {string} merchantOrigin Top-level origin of the merchant.
 * @property {string[]} allowedOrigins Origins the bridge accepts.
 * @property {string} checkoutURL Provider page to load.
 * @property {{userContextId: number, privateBrowsingId: number}} originAttributes
 *   Copied from the merchant tab.
 * @property {(browser: MozBrowser) => void} onBrowserCreated
 *   Called once the provider browser is in the document.
 * @property {() => void} onCrashed Called if the provider process crashes.
 */

/** @type {CheckoutDialogArguments} */
const args = window.arguments[0];

function setL10n(id, l10nId, l10nArgs) {
  document.l10n.setAttributes(document.getElementById(id), l10nId, l10nArgs);
}

function createCheckoutBrowser() {
  const { originAttributes } = args;
  const browser = document.createXULElement("browser");
  browser.id = "checkout-browser";
  browser.setAttribute("type", "content");
  browser.setAttribute("remote", "true");
  browser.setAttribute("maychangeremoteness", "true");
  browser.setAttribute("messagemanagergroup", "payment-checkout");
  browser.setAttribute("disableglobalhistory", "true");
  browser.setAttribute("nodefaultsrc", "true");
  // The initial load switches to the right isolated process.
  browser.setAttribute("remoteType", E10SUtils.DEFAULT_REMOTE_TYPE);
  if (originAttributes.userContextId) {
    browser.setAttribute("usercontextid", originAttributes.userContextId);
  }
  return browser;
}

function updateOrigin(uri) {
  if (uri.spec == "about:blank") {
    return;
  }
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    uri,
    {}
  );
  const authorized = args.allowedOrigins.includes(principal.originNoSuffix);
  const originLabel = document.getElementById("checkout-origin");
  originLabel.textContent = principal.isContentPrincipal
    ? principal.hostPort
    : uri.spec;
  originLabel.classList.toggle("unauthorized", !authorized);
  document.getElementById("checkout-warning").hidden = authorized;
}

/**
 * Turns the SubDialog into a transparent, full-size layer that dims the
 * merchant page, so the card floats over the tab.
 */
function styleDialogHost() {
  const frame = window.docShell.chromeEventHandler;
  const box = frame.closest(".dialogBox");
  box?.classList.add("spotlightBox");
  box?.style.setProperty("outline", "none");
  const overlay = frame.closest(".dialogOverlay");
  overlay?.style.setProperty("background-color", "rgb(0 0 0 / 0.42)");
}

const MIN_CARD_HEIGHT = 160;

/**
 * Sizes the card to the provider document so it only scrolls when the
 * window is too short to show everything.
 *
 * @param {number} height Provider document height in CSS pixels.
 */
function setCardHeight(height) {
  const container = document.getElementById("checkout-browser-container");
  container.style.setProperty(
    "--content-height",
    `${Math.max(MIN_CARD_HEIGHT, Math.ceil(height))}px`
  );
}

// Held at module scope because progress listeners are weakly referenced.
const progressListener = {
  QueryInterface: ChromeUtils.generateQI([
    "nsIWebProgressListener",
    "nsISupportsWeakReference",
  ]),
  onLocationChange(webProgress, request, uri) {
    if (webProgress.isTopLevel) {
      updateOrigin(uri);
    }
  },
};

async function init() {
  styleDialogHost();
  setL10n("checkout-provider", "payment-checkout-provider", {
    provider: args.providerName,
  });
  setL10n("checkout-warning", "payment-checkout-unauthorized-origin", {
    provider: args.providerName,
  });
  document.l10n.setAttributes(
    document.querySelector("title"),
    "payment-checkout-dialog-title",
    { provider: args.providerName }
  );
  document
    .getElementById("checkout-close")
    .addEventListener("click", () => window.close());

  const browser = createCheckoutBrowser();
  document.getElementById("checkout-browser-container").append(browser);
  args.onBrowserCreated(browser, setCardHeight);

  browser.addEventListener("oop-browser-crashed", () => args.onCrashed());
  browser.addProgressListener(
    progressListener,
    Ci.nsIWebProgress.NOTIFY_LOCATION
  );

  updateOrigin(Services.io.newURI(args.checkoutURL));
  // <browser> finishes constructing only once the document has loaded.
  if (document.readyState != "complete") {
    await new Promise(resolve =>
      window.addEventListener("load", resolve, { once: true })
    );
  }
  browser.loadURI(Services.io.newURI(args.checkoutURL), {
    triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal(
      args.originAttributes
    ),
  });
  document.subDialogSetDefaultFocus = () => browser.focus();
}

init();
