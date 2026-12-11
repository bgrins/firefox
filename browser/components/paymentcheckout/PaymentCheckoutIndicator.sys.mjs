/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const STYLESHEET = "chrome://browser/content/paymentcheckout/indicator.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const styledWindows = new WeakSet();

/**
 * A "Checking out" pill in the merchant window's address bar, with a panel
 * that says which provider is handling the checkout and what Firefox shared
 * with it. Lives as long as the checkout session.
 */
export class CheckoutIndicator {
  #win;
  #browser;
  #button;
  #panel;
  #details;
  #actions;
  #rememberPanel = null;
  #lastClosed = 0;

  /**
   * @param {Window} win Browser window containing the merchant tab.
   * @param {MozBrowser} browser The merchant tab's browser.
   * @param {object} details
   * @param {string} details.providerName
   * @param {string} details.providerOrigin
   * @param {object} details.shared What Firefox sent to the provider.
   * @param {object} actions
   * @param {() => void} actions.cancel Cancels the checkout.
   */
  constructor(win, browser, details, actions) {
    this.#win = win;
    this.#browser = browser;
    this.#details = details;
    this.#actions = actions;
    if (!styledWindows.has(win)) {
      win.windowUtils.loadSheetUsingURIString(
        STYLESHEET,
        win.windowUtils.AUTHOR_SHEET
      );
      styledWindows.add(win);
    }
    win.MozXULElement.insertFTLIfNeeded("preview/paymentCheckout.ftl");
    this.#button = this.#createButton();
    this.#panel = this.#createPanel();
    win.gBrowser.tabContainer.addEventListener("TabSelect", this);
    win.gBrowser.getTabForBrowser(browser)?.addEventListener("TabClose", this);
    this.setStatus("in-progress");
    this.#updateVisibility();
  }

  get button() {
    return this.#button;
  }

  get panel() {
    return this.#panel;
  }

  handleEvent(event) {
    switch (event.type) {
      case "TabSelect":
        this.#updateVisibility();
        break;
      case "TabClose":
        this.destroy();
        break;
      case "click":
      case "keypress":
        if (event.type == "click" || event.key == "Enter" || event.key == " ") {
          this.togglePanel();
        }
        break;
    }
  }

  /**
   * @param {"in-progress"|"approved"|"retrying"} status
   */
  setStatus(status) {
    this.#button.dataset.status = status;
    let statusEl = this.#panel.querySelector(".pc-status");
    statusEl.dataset.status = status;
    this.#win.document.l10n.setAttributes(
      statusEl.querySelector(".pc-status-text"),
      `payment-checkout-indicator-status-${status}`,
      { provider: this.#details.providerName }
    );
  }

  togglePanel() {
    // Clicking the pill while the panel is open light-dismisses it first.
    if (this.#isOpen(this.#panel) || Date.now() - this.#lastClosed < 300) {
      this.#close(this.#panel);
      return;
    }
    this.#open(this.#panel);
  }

  #isOpen(popover) {
    return !!popover?.matches(":popover-open");
  }

  #close(popover) {
    if (this.#isOpen(popover)) {
      popover.hidePopover();
    }
  }

  /**
   * Shows a doorhanger under the pill. Doorhangers are HTML popovers in the
   * window's top layer rather than XUL panels, so they show up in window
   * snapshots used for screenshots.
   *
   * @param {HTMLElement} popover
   */
  #open(popover) {
    popover.showPopover();
    let anchor = this.#button.getBoundingClientRect();
    let width = popover.offsetWidth;
    let left = Math.max(8, anchor.right + 12 - width);
    popover.style.left = `${left}px`;
    popover.style.top = `${anchor.bottom + 10}px`;
    popover.style.setProperty(
      "--arrow-left",
      `${anchor.left + anchor.width / 2 - left}px`
    );
  }

  #makePopover(id, role) {
    let popover = this.#html("div", "pc-popover");
    popover.id = id;
    popover.setAttribute("popover", "auto");
    popover.setAttribute("role", role);
    popover.addEventListener("toggle", event => {
      if (event.newState == "open") {
        this.#button.setAttribute("open", "true");
      } else {
        this.#button.removeAttribute("open");
        this.#lastClosed = Date.now();
      }
    });
    this.#win.document.documentElement.append(popover);
    return popover;
  }

  destroy() {
    if (!this.#button.isConnected) {
      return;
    }
    this.#win.gBrowser.tabContainer.removeEventListener("TabSelect", this);
    this.#win.gBrowser
      .getTabForBrowser(this.#browser)
      ?.removeEventListener("TabClose", this);
    for (let panel of [this.#panel, this.#rememberPanel]) {
      this.#close(panel);
      panel?.remove();
    }
    this.#button.remove();
  }

  get rememberPanel() {
    return this.#rememberPanel;
  }

  /**
   * After a successful checkout, asks whether to remember the provider as a
   * payment method. The indicator goes away once the shopper answers.
   *
   * @param {object} callbacks
   * @param {() => void} callbacks.onRemember
   */
  offerRemember({ onRemember }) {
    this.#close(this.#panel);
    this.setStatus("approved");
    this.#rememberPanel = this.#createRememberPanel(onRemember);
    this.#rememberPanel.addEventListener(
      "toggle",
      event => {
        if (event.newState == "closed") {
          this.destroy();
        }
      },
      { once: false }
    );
    this.#open(this.#rememberPanel);
  }

  #createRememberPanel(onRemember) {
    let { providerName } = this.#details;
    let panel = this.#makePopover(
      "payment-checkout-remember-panel",
      "alertdialog"
    );

    let root = this.#html("div", "pc-panel pc-remember");
    let art = this.#html("div", "pc-remember-art", root);
    let logo = this.#html("img", "pc-remember-firefox", art);
    logo.src = "chrome://browser/content/paymentcheckout/firefox-logo.svg";
    logo.alt = "";
    this.#html("span", "pc-remember-link", art);
    let mark = this.#html("span", "pc-mark", art);
    mark.textContent = providerName.charAt(0).toUpperCase();

    this.#l10n(
      this.#html("h2", "pc-remember-title", root),
      "payment-checkout-remember-title",
      { provider: providerName }
    );
    let points = this.#html("ul", "pc-remember-points", root);
    this.#l10n(
      this.#html("li", "", points),
      "payment-checkout-remember-point-recognize",
      { provider: providerName }
    );

    let footer = this.#html("div", "pc-footer", root);
    let decline = this.#html("button", "pc-button pc-quiet", footer);
    this.#l10n(decline, "payment-checkout-remember-decline");
    decline.addEventListener("click", () => this.#close(panel));
    let accept = this.#html("button", "pc-button pc-primary", footer);
    accept.id = "payment-checkout-remember-accept";
    this.#l10n(accept, "payment-checkout-remember-accept");
    accept.addEventListener("click", () => {
      onRemember();
      this.#close(panel);
    });

    panel.append(root);
    return panel;
  }

  #updateVisibility() {
    this.#button.hidden = this.#win.gBrowser.selectedBrowser != this.#browser;
    if (this.#button.hidden) {
      this.#close(this.#panel);
    }
  }

  #html(tag, className, parent) {
    let el = this.#win.document.createElementNS(HTML_NS, tag);
    if (className) {
      el.className = className;
    }
    parent?.append(el);
    return el;
  }

  #l10n(el, id, args) {
    this.#win.document.l10n.setAttributes(el, id, args);
    return el;
  }

  #createButton() {
    let doc = this.#win.document;
    let button = doc.createXULElement("hbox");
    button.id = "payment-checkout-button";
    button.className = "urlbar-page-action";
    button.setAttribute("role", "button");
    button.setAttribute("tabindex", "0");
    button.setAttribute("aria-haspopup", "dialog");
    this.#l10n(button, "payment-checkout-indicator-button", {
      provider: this.#details.providerName,
    });
    let logo = this.#html("img", "pc-logo", button);
    logo.src = "chrome://browser/content/paymentcheckout/firefox-logo.svg";
    logo.alt = "";
    let label = this.#html("span", "pc-button-label", button);
    this.#l10n(label, "payment-checkout-provider", {
      provider: this.#details.providerName,
    });
    this.#html("span", "pc-pulse", button);
    button.addEventListener("click", this);
    button.addEventListener("keypress", this);
    let anchor = doc.getElementById("star-button-box");
    anchor.before(button);
    return button;
  }

  #createPanel() {
    let { providerName, providerOrigin, shared } = this.#details;
    let panel = this.#makePopover("payment-checkout-panel", "dialog");

    let root = this.#html("div", "pc-panel");
    let header = this.#html("div", "pc-header", root);
    let mark = this.#html("span", "pc-mark", header);
    mark.textContent = providerName.charAt(0).toUpperCase();
    let titles = this.#html("div", "pc-titles", header);
    this.#l10n(
      this.#html("div", "pc-title", titles),
      "payment-checkout-indicator-title",
      { provider: providerName }
    );
    let origin = this.#html("div", "pc-origin", titles);
    origin.textContent = Services.io.newURI(providerOrigin).hostPort;

    let status = this.#html("div", "pc-status", root);
    this.#html("span", "pc-status-dot", status);
    this.#html("span", "pc-status-text", status);

    this.#l10n(
      this.#html("h3", "pc-section-title", root),
      "payment-checkout-indicator-shared-heading",
      { provider: providerName }
    );
    let list = this.#html("dl", "pc-shared", root);
    let row = (id, value) => {
      let item = this.#html("div", "pc-row", list);
      this.#l10n(this.#html("dt", "", item), id);
      this.#html("dd", "", item).textContent = value;
    };
    row("payment-checkout-indicator-shared-site", shared.site);
    row("payment-checkout-indicator-shared-total", shared.total);
    row("payment-checkout-indicator-shared-items", shared.items);
    if (shared.orderId) {
      row("payment-checkout-indicator-shared-order", shared.orderId);
    }
    if (shared.methodFields) {
      row("payment-checkout-indicator-shared-method", shared.methodFields);
    }
    this.#l10n(
      this.#html("p", "pc-fine", root),
      "payment-checkout-indicator-not-shared",
      { provider: providerName }
    );

    let footer = this.#html("div", "pc-footer", root);
    let cancel = this.#html("button", "pc-button pc-danger", footer);
    this.#l10n(cancel, "payment-checkout-indicator-cancel");
    cancel.addEventListener("click", () => {
      this.#close(panel);
      this.#actions.cancel();
    });

    panel.append(root);
    return panel;
  }
}
