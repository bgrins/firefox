/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Prototype payment handler that delegates the checkout experience of a single
 * configured URL-based payment method to a web page hosted by the payment
 * provider. Firefox owns the interaction lifecycle; the provider page owns the
 * checkout UI and the financial transaction. See README.md.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  CheckoutIndicator:
    "moz-src:///browser/components/paymentcheckout/PaymentCheckoutIndicator.sys.mjs",
});

XPCOMUtils.defineLazyServiceGetter(
  lazy,
  "paymentSrv",
  "@mozilla.org/dom/payments/payment-request-service;1",
  Ci.nsIPaymentRequestService
);

XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "enabled",
  "dom.payments.checkout.enabled",
  false
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "configuredMethod",
  "dom.payments.checkout.method",
  ""
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "configuredURL",
  "dom.payments.checkout.url",
  ""
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "configuredOrigins",
  "dom.payments.checkout.allowedOrigins",
  ""
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "offerRemember",
  "dom.payments.checkout.offerRemember",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "configuredName",
  "dom.payments.checkout.name",
  ""
);

ChromeUtils.defineLazyGetter(lazy, "console", () =>
  console.createInstance({
    prefix: "PaymentCheckout",
    maxLogLevelPref: "dom.payments.checkout.loglevel",
  })
);

const REMEMBERED_PROVIDERS_PREF = "dom.payments.checkout.rememberedProviders";

export const CHECKOUT_DIALOG_URL =
  "chrome://browser/content/paymentcheckout/checkout.html";

/**
 * Browser interaction states. These deliberately say nothing about the
 * financial transaction, which only the provider knows about.
 */
export const CheckoutState = Object.freeze({
  CREATED: "created",
  CHECKOUT_OPEN: "checkout-open",
  RESPONDED: "responded",
  RETRYING: "retrying",
  COMPLETED: "completed",
  ABORTED: "aborted",
  FAILED: "failed",
});

// Upper bound on the provider's payment-resolve details, as serialized JSON.
// Payment responses are small; this stops the response from being used as a
// bulk channel back to the merchant.
const MAX_DETAILS_LENGTH = 16 * 1024;

const TERMINAL_STATES = new Set([
  CheckoutState.COMPLETED,
  CheckoutState.ABORTED,
  CheckoutState.FAILED,
]);

// States in which the merchant's show() or retry() promise is pending.
const PENDING_STATES = new Set([
  CheckoutState.CHECKOUT_OPEN,
  CheckoutState.RETRYING,
]);

/**
 * Reads and validates the provider configuration.
 *
 * @returns {?{method: string, url: URL, allowedOrigins: string[], name: string}}
 */
export function getProviderConfig() {
  if (!lazy.enabled || !lazy.configuredMethod || !lazy.configuredURL) {
    return null;
  }
  let url = URL.parse(lazy.configuredURL);
  if (!url) {
    lazy.console.error("dom.payments.checkout.url is not a valid URL");
    return null;
  }
  let allowedOrigins = lazy.configuredOrigins
    .split(",")
    .map(o => o.trim())
    .filter(Boolean)
    .map(o => URL.parse(o)?.origin)
    .filter(o => o && o != "null");
  if (!allowedOrigins.length) {
    allowedOrigins = [url.origin];
  }
  if (!allowedOrigins.includes(url.origin)) {
    lazy.console.error("Checkout URL origin is not an allowed origin");
    return null;
  }
  for (let origin of allowedOrigins) {
    let principal =
      Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
    if (!principal.isOriginPotentiallyTrustworthy) {
      lazy.console.error(`Provider origin ${origin} is not a secure context`);
      return null;
    }
  }
  return {
    method: lazy.configuredMethod,
    url,
    allowedOrigins,
    name: lazy.configuredName || url.host,
  };
}

function jsonClone(value) {
  if (value === undefined || value === null) {
    return null;
  }
  return JSON.parse(JSON.stringify(value));
}

function serializeItem(item) {
  if (!item) {
    return null;
  }
  return {
    label: item.label,
    amount: { currency: item.amount.currency, value: item.amount.value },
    pending: item.pending,
  };
}

function* iterate(array, iface) {
  if (array) {
    yield* array.enumerate(iface);
  }
}

/**
 * Browser-side state for one PaymentRequest.show() call.
 */
class CheckoutSession {
  /** @type {string} Gecko-internal id of the nsIPaymentRequest. */
  internalId;
  /** @type {string} Random id shared with the provider page. */
  token = crypto.randomUUID();
  state = CheckoutState.CREATED;
  /** @type {?object} SubDialog hosting the provider browser. */
  dialog = null;
  /** @type {?MozBrowser} Browser running the provider page. */
  browser = null;
  /** @type {?MozBrowser} Merchant tab's browser. */
  merchantBrowser = null;
  /** @type {?object} Address bar indicator for this checkout. */
  indicator = null;
  offerRemember = false;
  /** @type {?Window} Browser window containing the merchant tab. */
  merchantWindow = null;
  merchantOrigin = "";
  config = null;
  methodData = null;

  constructor(internalId) {
    this.internalId = internalId;
  }

  get request() {
    return lazy.paymentSrv.getPaymentRequestById(this.internalId);
  }
}

/**
 * Owns all checkout sessions and the transitions between their states.
 */
class PaymentCheckoutController {
  /** @type {Map<string, CheckoutSession>} */
  #sessions = new Map();

  get sessions() {
    return this.#sessions;
  }

  getSessionForBrowser(browser) {
    for (let session of this.#sessions.values()) {
      if (session.browser && session.browser === browser) {
        return session;
      }
    }
    return null;
  }

  #transition(session, to) {
    lazy.console.debug(`${session.internalId}: ${session.state} -> ${to}`);
    session.state = to;
    let indicatorStatus = {
      [CheckoutState.CHECKOUT_OPEN]: "in-progress",
      [CheckoutState.RESPONDED]: "approved",
      [CheckoutState.RETRYING]: "retrying",
    }[to];
    if (indicatorStatus) {
      session.indicator?.setStatus(indicatorStatus);
    }
    if (TERMINAL_STATES.has(to)) {
      if (session.offerRemember) {
        session.indicator?.offerRemember({
          onRemember: () => this.#rememberProvider(session),
        });
      } else {
        session.indicator?.destroy();
      }
      session.indicator = null;
      this.#sessions.delete(session.internalId);
      Services.obs.notifyObservers(null, "payment-checkout-finished", to);
    }
  }

  // nsIPaymentUIService

  showPayment(requestId) {
    let session = new CheckoutSession(requestId);
    this.#sessions.set(requestId, session);

    let request = session.request;
    let config = getProviderConfig();
    let method = config
      ? Array.from(
          iterate(request.paymentMethods, Ci.nsIPaymentMethodData)
        ).find(m => m.supportedMethods == config.method)
      : null;
    [session.merchantWindow, session.merchantBrowser] =
      this.#findMerchantBrowser(request.topOuterWindowId);
    if (!method || !session.merchantBrowser) {
      lazy.console.warn("No usable checkout handler for this request");
      this.#respondShow(
        session,
        Ci.nsIPaymentActionResponse.PAYMENT_NOTSUPPORTED
      );
      this.#transition(session, CheckoutState.FAILED);
      return;
    }
    session.config = config;
    session.methodData = jsonClone(method.data);
    session.merchantOrigin = request.topLevelPrincipal.originNoSuffix;
    this.#transition(session, CheckoutState.CHECKOUT_OPEN);
    this.#createIndicator(session);
    this.#openDialog(session);
  }

  #createIndicator(session) {
    let description = this.#describeRequest(session);
    let { currency, value } = description.total.amount;
    let total;
    try {
      total = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
      }).format(value);
    } catch {
      total = `${value} ${currency}`;
    }
    let methodFields = Object.keys(session.methodData ?? {}).join(", ");
    session.indicator = new lazy.CheckoutIndicator(
      session.merchantWindow,
      session.merchantBrowser,
      {
        providerName: session.config.name,
        providerOrigin: session.config.url.origin,
        shared: {
          site: Services.io.newURI(session.merchantOrigin).hostPort,
          total,
          items: description.displayItems.map(i => i.label).join(", "),
          orderId: description.paymentRequestId,
          methodFields,
        },
      },
      {
        cancel: () => {
          if (PENDING_STATES.has(session.state)) {
            this.#rejectShow(session, CheckoutState.ABORTED);
          }
        },
      }
    );
  }

  abortPayment(requestId) {
    let session = this.#sessions.get(requestId);
    let succeeded = !!session && PENDING_STATES.has(session.state);
    let response = Cc[
      "@mozilla.org/dom/payments/payment-abort-action-response;1"
    ].createInstance(Ci.nsIPaymentAbortActionResponse);
    response.init(
      requestId,
      succeeded
        ? Ci.nsIPaymentActionResponse.ABORT_SUCCEEDED
        : Ci.nsIPaymentActionResponse.ABORT_FAILED
    );
    if (succeeded) {
      this.#transition(session, CheckoutState.ABORTED);
      this.#closeDialog(session);
    }
    this.#respond(response);
  }

  completePayment(requestId) {
    let session = this.#sessions.get(requestId);
    if (session) {
      let status = session.request?.completeStatus ?? "unknown";
      this.#sendToProvider(session, { type: "payment-complete", status });
      session.offerRemember =
        status == "success" &&
        lazy.offerRemember &&
        !this.#rememberedProviders().includes(session.config.url.origin);
      this.#transition(session, CheckoutState.COMPLETED);
      this.#closeDialog(session);
    }
    let response = Cc[
      "@mozilla.org/dom/payments/payment-complete-action-response;1"
    ].createInstance(Ci.nsIPaymentCompleteActionResponse);
    response.init(requestId, Ci.nsIPaymentActionResponse.COMPLETE_SUCCEEDED);
    this.#respond(response);
  }

  updatePayment(requestId) {
    let session = this.#sessions.get(requestId);
    if (!session) {
      return;
    }
    if (session.state == CheckoutState.RESPONDED) {
      // PaymentResponse.retry() is delivered to the UI as an update.
      this.#transition(session, CheckoutState.RETRYING);
      if (session.dialog) {
        this.#sendToProvider(session, this.#describeRequest(session));
      } else {
        this.#openDialog(session);
      }
      return;
    }
    if (PENDING_STATES.has(session.state)) {
      this.#sendToProvider(
        session,
        this.#describeRequest(session, "payment-update")
      );
    }
  }

  closePayment(requestId) {
    let session = this.#sessions.get(requestId);
    if (!session) {
      return;
    }
    // The merchant document went away before complete(). Nothing can be
    // settled any more, whatever the provider did with the money.
    this.#transition(session, CheckoutState.ABORTED);
    this.#closeDialog(session);
  }

  // Provider bridge

  /**
   * Resizes the checkout surface to the provider document's height. Size
   * reports carry no payment data, so any origin may send them, but only the
   * top-level document of an active checkout browser is listened to.
   *
   * @param {JSWindowActorParent} actor
   * @param {number} height CSS pixel height of the provider document.
   */
  handleContentSize(actor, height) {
    let browsingContext = actor.browsingContext;
    if (browsingContext.parent || !Number.isFinite(height)) {
      return;
    }
    let session = this.getSessionForBrowser(browsingContext.embedderElement);
    session?.setSurfaceHeight?.(height);
  }

  /**
   * Handles a validated message from PaymentCheckoutParent.
   *
   * @param {JSWindowActorParent} actor
   * @param {object} message
   * @returns {boolean} Whether the message was accepted.
   */
  handleProviderMessage(actor, message) {
    let browsingContext = actor.browsingContext;
    if (browsingContext.parent) {
      return this.#reject("message from a subframe");
    }
    let session = this.getSessionForBrowser(browsingContext.embedderElement);
    if (!session) {
      return this.#reject("message from an unrelated browsing context");
    }
    let principal = actor.manager.documentPrincipal;
    if (
      !principal.isContentPrincipal ||
      !session.config.allowedOrigins.includes(principal.originNoSuffix)
    ) {
      return this.#reject(`message from unauthorized origin`);
    }
    if (message.requestId !== session.token) {
      return this.#reject("requestId does not match the active request");
    }

    switch (message.type) {
      case "payment-ready":
        if (TERMINAL_STATES.has(session.state)) {
          return this.#reject("payment-ready after settlement");
        }
        actor.sendAsyncMessage(
          "PaymentCheckout:ToProvider",
          this.#describeRequest(session)
        );
        return true;
      case "payment-resolve":
        if (!PENDING_STATES.has(session.state)) {
          return this.#reject(`payment-resolve in state ${session.state}`);
        }
        return this.#acceptResponse(session, message);
      case "payment-cancel":
      case "payment-reject":
        if (!PENDING_STATES.has(session.state)) {
          return this.#reject(`${message.type} in state ${session.state}`);
        }
        this.#rejectShow(
          session,
          message.type == "payment-cancel"
            ? CheckoutState.ABORTED
            : CheckoutState.FAILED
        );
        return true;
    }
    return this.#reject(`unknown message type ${message.type}`);
  }

  #reject(reason) {
    lazy.console.warn(`Ignoring provider message: ${reason}`);
    Services.obs.notifyObservers(
      null,
      "payment-checkout-message-rejected",
      reason
    );
    return false;
  }

  #acceptResponse(session, message) {
    let details = message.details;
    if (!details || typeof details != "object" || Array.isArray(details)) {
      return this.#reject("payment-resolve without a details object");
    }
    if (JSON.stringify(details).length > MAX_DETAILS_LENGTH) {
      return this.#reject("payment-resolve details are too large");
    }
    let options = session.request.paymentOptions;
    let payer = message.payer ?? {};
    let pick = (requested, value) =>
      requested && typeof value == "string" ? value : "";
    let data = Cc[
      "@mozilla.org/dom/payments/general-response-data;1"
    ].createInstance(Ci.nsIGeneralResponseData);
    data.initData(details);
    let response = Cc[
      "@mozilla.org/dom/payments/payment-show-action-response;1"
    ].createInstance(Ci.nsIPaymentShowActionResponse);
    response.init(
      session.internalId,
      Ci.nsIPaymentActionResponse.PAYMENT_ACCEPTED,
      session.config.method,
      data,
      pick(options.requestPayerName, payer.name),
      pick(options.requestPayerEmail, payer.email),
      pick(options.requestPayerPhone, payer.phone)
    );
    // Transition first so a re-entrant duplicate message is ignored.
    this.#transition(session, CheckoutState.RESPONDED);
    this.#respond(response);
    return true;
  }

  /**
   * Rejects the pending show() or retry() promise with an AbortError. The
   * existing DOM code maps PAYMENT_REJECTED to AbortError, which matches what
   * the Payment Handler spec does when the handler aborts or fails.
   *
   * @param {CheckoutSession} session
   * @param {string} state One of the terminal CheckoutState values.
   */
  #rejectShow(session, state) {
    this.#transition(session, state);
    this.#closeDialog(session);
    this.#respondShow(session, Ci.nsIPaymentActionResponse.PAYMENT_REJECTED);
  }

  #respondShow(session, status) {
    let response = Cc[
      "@mozilla.org/dom/payments/payment-show-action-response;1"
    ].createInstance(Ci.nsIPaymentShowActionResponse);
    response.init(session.internalId, status, "", null, "", "", "");
    this.#respond(response);
  }

  #respond(response) {
    try {
      lazy.paymentSrv.respondPayment(
        response.QueryInterface(Ci.nsIPaymentActionResponse)
      );
    } catch (e) {
      // The request may already be gone, e.g. after the merchant navigated.
      lazy.console.debug("respondPayment failed", e);
    }
  }

  #describeRequest(session, type = "payment-request") {
    let request = session.request;
    let details = request.paymentDetails;
    let options = request.paymentOptions;
    let modifiers = Array.from(
      iterate(details.modifiers, Ci.nsIPaymentDetailsModifier)
    )
      .filter(m => m.supportedMethods == session.config.method)
      .map(m => ({
        total: serializeItem(m.total),
        additionalDisplayItems: Array.from(
          iterate(m.additionalDisplayItems, Ci.nsIPaymentItem),
          serializeItem
        ),
        data: jsonClone(m.data),
      }));
    let description = {
      type,
      requestId: session.token,
      paymentRequestId: details.id,
      topOrigin: session.merchantOrigin,
      methodName: session.config.method,
      methodData: session.methodData,
      total: serializeItem(details.totalItem),
      displayItems: Array.from(
        iterate(details.displayItems, Ci.nsIPaymentItem),
        serializeItem
      ),
      modifiers,
      paymentOptions: {
        requestPayerName: options.requestPayerName,
        requestPayerEmail: options.requestPayerEmail,
        requestPayerPhone: options.requestPayerPhone,
      },
      retry: session.state == CheckoutState.RETRYING,
      // Browser UI the provider page doesn't need to duplicate.
      browserControls: ["close"],
    };
    if (description.retry) {
      description.errors = {
        error: details.error,
        paymentMethod: jsonClone(details.paymentMethodErrors),
        payer: jsonClone(details.payerErrors),
      };
    }
    return description;
  }

  #sendToProvider(session, message) {
    let wgp = session.browser?.browsingContext?.currentWindowGlobal;
    if (
      !wgp ||
      !session.config.allowedOrigins.includes(
        wgp.documentPrincipal.originNoSuffix
      )
    ) {
      return;
    }
    try {
      wgp
        .getActor("PaymentCheckout")
        .sendAsyncMessage("PaymentCheckout:ToProvider", message);
    } catch (e) {
      lazy.console.debug("Could not reach provider page", e);
    }
  }

  // Checkout surface

  #findMerchantBrowser(topOuterWindowId) {
    for (let win of lazy.BrowserWindowTracker.orderedWindows) {
      for (let browser of win.gBrowser.browsers) {
        if (
          browser.browsingContext?.currentWindowGlobal?.outerWindowId ==
          topOuterWindowId
        ) {
          return [win, browser];
        }
      }
    }
    return [null, null];
  }

  #checkoutURL(session) {
    let url = new URL(session.config.url);
    url.searchParams.set("requestId", session.token);
    url.searchParams.set("merchantOrigin", session.merchantOrigin);
    let sessionId = session.methodData?.sessionId;
    if (typeof sessionId == "string") {
      url.searchParams.set("sessionId", sessionId);
    }
    return url.href;
  }

  #openDialog(session) {
    let merchantBrowser = session.merchantBrowser;
    let win = session.merchantWindow;
    let { userContextId, privateBrowsingId } =
      merchantBrowser.browsingContext.originAttributes;
    let args = {
      providerName: session.config.name,
      merchantOrigin: session.merchantOrigin,
      allowedOrigins: session.config.allowedOrigins,
      checkoutURL: this.#checkoutURL(session),
      originAttributes: { userContextId, privateBrowsingId },
      onBrowserCreated: (browser, setSurfaceHeight) => {
        session.browser = browser;
        session.setSurfaceHeight = setSurfaceHeight;
      },
      onCrashed: () => this.#onSurfaceGone(session, CheckoutState.FAILED),
    };
    let { dialog, closedPromise } = win.gBrowser
      .getTabDialogBox(merchantBrowser)
      .open(
        CHECKOUT_DIALOG_URL,
        {
          features: "resizable=no",
          allowDuplicateDialogs: false,
          sizeTo: "available",
        },
        args
      );
    if (!dialog) {
      this.#rejectShow(session, CheckoutState.FAILED);
      return;
    }
    session.dialog = dialog;
    closedPromise.then(() => {
      if (session.dialog === dialog) {
        session.dialog = null;
        session.browser = null;
        this.#onSurfaceGone(session, CheckoutState.ABORTED);
      }
    });
  }

  /**
   * The checkout surface closed without the provider settling the request,
   * e.g. the user dismissed it or the provider process crashed.
   *
   * @param {CheckoutSession} session
   * @param {string} state Terminal CheckoutState if show() was pending.
   */
  #onSurfaceGone(session, state) {
    if (PENDING_STATES.has(session.state)) {
      this.#rejectShow(session, state);
    } else {
      this.#closeDialog(session);
    }
  }

  #rememberedProviders() {
    return Services.prefs
      .getStringPref(REMEMBERED_PROVIDERS_PREF, "")
      .split(",")
      .filter(Boolean);
  }

  /**
   * Prototype: only records the choice. A real version would grant the
   * provider storage access in third-party contexts and/or link the
   * provider account to the Firefox profile.
   *
   * @param {CheckoutSession} session
   */
  #rememberProvider(session) {
    let origins = new Set(this.#rememberedProviders());
    origins.add(session.config.url.origin);
    Services.prefs.setStringPref(
      REMEMBERED_PROVIDERS_PREF,
      [...origins].join(",")
    );
  }

  #closeDialog(session) {
    let dialog = session.dialog;
    session.dialog = null;
    session.browser = null;
    dialog?.abort();
  }
}

export const PaymentCheckout = new PaymentCheckoutController();

/**
 * nsIPaymentUIService implementation registered for desktop.
 */
export class PaymentCheckoutUIService {
  QueryInterface = ChromeUtils.generateQI(["nsIPaymentUIService"]);

  showPayment(requestId) {
    PaymentCheckout.showPayment(requestId);
  }

  abortPayment(requestId) {
    PaymentCheckout.abortPayment(requestId);
  }

  completePayment(requestId) {
    PaymentCheckout.completePayment(requestId);
  }

  updatePayment(requestId) {
    PaymentCheckout.updatePayment(requestId);
  }

  closePayment(requestId) {
    PaymentCheckout.closePayment(requestId);
  }
}
