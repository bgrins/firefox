/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Captures a screenshot storyboard of the checkout journeys. Run it with
// test/storyboard.py, which sets MOZ_PAYMENTCHECKOUT_STORYBOARD. Without that
// variable the test does nothing.

const OUTPUT_DIR = Services.env.get("MOZ_PAYMENTCHECKOUT_STORYBOARD");
const DEMO_PORT = Services.env.get("MOZ_PAYMENTCHECKOUT_DEMO_PORT");

/**
 * Points the checkout at test/server/serve.py, which test/storyboard.py
 * starts, so screenshots show the shop's and provider's own domains.
 */
async function useDemoHosts() {
  // The demo server is plain HTTP on *.localhost, which is a secure context.
  let origin = host =>
    // eslint-disable-next-line sdl/no-insecure-url
    DEMO_PORT == "80" ? `http://${host}` : `http://${host}:${DEMO_PORT}`;
  MERCHANT_URL = `${origin("fernwood.localhost")}/`;
  PROVIDER_ORIGIN = origin("pay.tessera.localhost");
  PROVIDER_URL = `${PROVIDER_ORIGIN}/checkout.html`;
  PROVIDER_SITE = "tessera.localhost";
  POST_MESSAGE_URL = `${origin("tessera-secure.localhost")}/`;
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.payments.checkout.url", PROVIDER_URL],
      ["dom.payments.checkout.allowedOrigins", PROVIDER_ORIGIN],
      ["dom.payments.checkout.offerRemember", true],
      ["dom.payments.checkout.rememberedProviders", ""],
      // The demo server is plain HTTP on *.localhost, a secure context.
      ["dom.security.https_first", false],
      ["dom.security.https_first_schemeless", false],
      ["dom.security.https_only_mode", false],
    ],
  });
}
const WINDOW_WIDTH = 1440;
const WINDOW_HEIGHT = 900;

const SECTIONS = [
  {
    id: "first-purchase",
    title: "First purchase",
    summary:
      "A shopper new to Tessera picks it from the shop's express checkout buttons. The shop calls PaymentRequest.show(), Firefox opens Tessera's checkout page, and Tessera creates the account, verifies the phone number and saves a card.",
  },
  {
    id: "returning",
    title: "Returning shopper, remembered device",
    summary:
      "Tessera's page loads as a top-level document, so it has its usual cookies. On a device it remembers, Tessera skips the email and code and opens the wallet.",
  },
  {
    id: "new-device",
    title: "Returning shopper, new device",
    summary:
      "The same shopper in a browser without Tessera's cookies. The account exists, so Tessera asks for the email and a one-time code, then goes to the saved card.",
  },
  {
    id: "errors",
    title: "Errors and retry",
    summary:
      "Tessera handles declines, network errors and bank verification itself. The shop's show() promise stays pending until Tessera sends a result. If the shop calls retry(), Firefox passes the shop's error message to Tessera.",
  },
  {
    id: "trust",
    title: "Trust boundary",
    // Captured for reference, but left out of index.html.
    inIndex: false,
    summary:
      "The Firefox pill above the card is browser UI, outside anything the page can draw. It shows where the checkout really is. Firefox accepts payment results only from the configured Tessera origin, and closing the card rejects show() with AbortError.",
  },
];

const frames = [];
let currentSection = SECTIONS[0].id;
let merchantBrowser = null;

const MERCHANT_CODE = `const request = new PaymentRequest(
  [{
    supportedMethods: "https://tessera.localhost/pay",
    data: { sessionId: "checkout_session_1" },
  }],
  { total: {
      label: "Total",
      amount: { currency: "USD", value: "42.00" },
  } }
);
const response = await request.show();`;

/**
 * Callouts drawn over each frame in index.html. Keys are "section/title".
 * An anchor is "urlbar", "pill", "card", "indicator" or "indicator-panel"
 * for browser UI, or
 * "provider:<selector>" / "merchant:<selector>" for page content.
 */
const NOTES = {
  "first-purchase/Product page": [
    {
      anchor: "merchant:#buy",
      label: "A standard PaymentRequest",
      detail:
        "The Tessera button calls PaymentRequest.show() with Tessera's payment method. No provider SDK or script on the page.",
      code: MERCHANT_CODE,
    },
  ],
  "first-purchase/Email": [
    {
      anchor: "card",
      label: "Tessera's own page",
      detail: () =>
        `Loaded as an independent top-level page from ${new URL(PROVIDER_URL).host}. It runs in its own process with first-party cookies, and the shop has no reference to it.`,
    },
    {
      anchor: "pill",
      side: "left",
      label: "Drawn by Firefox",
      detail:
        "Browser UI above the page, which the page can't draw over. It names the provider and shows the page's real origin.",
    },
  ],
  "first-purchase/Create an account": [
    {
      anchor: "card",
      label: "Sized to fit",
      detail:
        "Firefox measures the provider document and resizes the card, so there are no scrollbars unless the window is too short.",
    },
  ],
  "first-purchase/Verify phone": [
    {
      anchor: "provider:#otp",
      label: "The provider's verification",
      detail:
        "Accounts, devices and codes belong to Tessera. Firefox doesn't see any of it.",
    },
  ],
  "first-purchase/Add a card": [
    {
      anchor: "provider:#card-form",
      label: "Card details stay with Tessera",
      detail: "The shop only receives what Tessera puts in the response.",
    },
  ],
  "first-purchase/Wallet": [
    {
      anchor: "provider:.pay-to",
      label: "Request details from Firefox",
      detail:
        "Firefox sends the shop's origin, total and method data to the page.",
      code: `addEventListener("paymentcheckout", event => {
  const { type, topOrigin, total, methodData } = event.detail;
  // type == "payment-request"
});
postMessage({ type: "payment-ready", requestId }, location.origin);`,
    },
  ],
  "first-purchase/What Firefox shared": [
    {
      anchor: "indicator",
      side: "left",
      label: "Checking out",
      detail:
        "While the checkout is open, the shop's address bar shows who is handling it.",
    },
    {
      anchor: "indicator-panel",
      side: "left",
      label: "What Firefox shared",
      detail:
        "The panel lists exactly what Firefox sent to Tessera from the shop's PaymentRequest, and links to the Tessera account.",
    },
  ],
  "first-purchase/Approved": [
    {
      anchor: "provider:#pay",
      label: "payment-resolve",
      detail: "Tessera hands the result to Firefox.",
      code: `postMessage({
  type: "payment-resolve",
  requestId,
  details: { sessionId, paymentReference, providerMetadata },
  payer: { name, email },
}, location.origin);`,
    },
    {
      anchor: "pill",
      side: "left",
      label: "Checked by Firefox",
      detail:
        "Top-level document, allowed origin, matching request, and a state that allows it. A second resolve is ignored.",
    },
  ],
  "first-purchase/Remember Tessera": [
    {
      anchor: "remember-panel",
      side: "left",
      label: "Optional",
      detail:
        "Remembering Tessera could grant Storage Access to Tessera frames and/or connect the accounts.",
    },
  ],
  "first-purchase/Order confirmed": [
    {
      anchor: "merchant:.confirm-summary",
      label: "A real PaymentResponse",
      detail: "The shop reads Tessera's details and completes the payment.",
      code: `response.methodName;   // "https://tessera.localhost/pay"
response.details;      // { paymentReference: "tsr_…", … }
response.payerEmail;   // "pat@rivera.test"
await response.complete("success");`,
    },
  ],
  "returning/Wallet without sign-in": [
    {
      anchor: "card",
      label: "First-party cookies",
      detail:
        "A top-level load uses Tessera's normal cookie jar, the same as visiting the site directly. Firefox adds nothing to identify the shopper.",
    },
  ],
  "returning/Order confirmed": [
    {
      anchor: "merchant:#confirm-payment",
      label: "Same API, second purchase",
      detail: "Two clicks this time: the Tessera button and Pay.",
    },
  ],
  "new-device/Email again": [
    {
      anchor: "card",
      label: "No Tessera cookies",
      detail:
        "Tessera can't recognize the browser, so it asks who the shopper is.",
    },
  ],
  "errors/Card declined": [
    {
      anchor: "provider:#status",
      label: "Handled by the provider",
      detail:
        "Firefox isn't told about declines. The shop's show() promise is still pending.",
    },
  ],
  "errors/Bank verification": [
    {
      anchor: "provider:.bank",
      label: "Step-up inside the checkout",
      detail: "Tessera can show its own or a bank's verification steps.",
    },
  ],
  "errors/Processing": [
    {
      anchor: "provider:#pay",
      label: "show() is pending",
      detail: "Firefox waits for Tessera without a timeout.",
    },
  ],
  "errors/Shop asks to retry": [
    {
      anchor: "provider:#retry-banner",
      label: "PaymentResponse.retry()",
      detail: "Firefox passes the shop's errors to Tessera.",
      code: `await response.retry({
  error: "This card doesn't support this type of purchase.",
  paymentMethod: { code: "card_not_supported" },
});`,
    },
  ],
  "trust/Off-origin page flagged": [
    {
      anchor: "pill",
      label: "Origin not allowed",
      detail:
        "payment-resolve from tessera-secure.localhost is ignored, and the bar warns the shopper.",
    },
  ],
  "trust/Cancelled": [
    {
      anchor: "merchant:#toast",
      label: "AbortError",
      detail: "The standard result when the user closes the checkout.",
      code: `try {
  await request.show();
} catch (e) {
  e.name; // "AbortError"
}`,
    },
  ],
};

/**
 * Returns an element's rect in the browser window's coordinates, including
 * elements in nested chrome documents such as the checkout dialog.
 *
 * @param {Element} element An element in browser chrome.
 */
function chromeRect(element) {
  let { x, y, width, height } = element
    .getBoxQuads({ relativeTo: document })[0]
    .getBounds();
  return { x, y, w: width, h: height };
}

async function contentRect(browser, selector) {
  let outer = chromeRect(browser);
  let inner = await SpecialPowers.spawn(browser, [selector], sel => {
    let el = content.document.querySelector(sel);
    if (!el || !el.getClientRects().length) {
      return null;
    }
    let r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  return inner && { ...inner, x: inner.x + outer.x, y: inner.y + outer.y };
}

async function resolveAnchor(anchor) {
  let session = currentSession();
  let dialogIds = {
    pill: "checkout-header",
    card: "checkout-card",
  };
  let chromeSelectors = {
    indicator: "#payment-checkout-button",
    "indicator-panel": "#payment-checkout-panel .pc-panel",
    "remember-panel": "#payment-checkout-remember-panel .pc-panel",
  };
  if (anchor in chromeSelectors) {
    let el = document.querySelector(chromeSelectors[anchor]);
    return el?.checkVisibility() ? chromeRect(el) : null;
  }
  if (anchor == "urlbar") {
    return chromeRect(document.getElementById("urlbar"));
  }
  if (anchor in dialogIds) {
    let el = session?.browser?.ownerDocument.getElementById(dialogIds[anchor]);
    return el ? chromeRect(el) : null;
  }
  let [where, selector] = [
    anchor.slice(0, anchor.indexOf(":")),
    anchor.slice(anchor.indexOf(":") + 1),
  ];
  if (where == "provider") {
    return session?.browser ? contentRect(session.browser, selector) : null;
  }
  return contentRect(merchantBrowser, selector);
}

/**
 * Saves a full-window screenshot along with the positions of the elements
 * its notes point at.
 *
 * @param {string} title Short label for the frame.
 * @param {string} caption What the frame shows and why it matters.
 */
async function capture(title, caption) {
  // Let layout, fonts, the dialog's open animation and card resizing settle.
  await new Promise(resolve => requestAnimationFrame(resolve));
  // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
  await new Promise(resolve => setTimeout(resolve, 500));

  let notes = [];
  for (let note of NOTES[`${currentSection}/${title}`] ?? []) {
    let rect = await resolveAnchor(note.anchor);
    if (!rect) {
      info(`No element for ${note.anchor} in ${title}`);
      continue;
    }
    let detail = typeof note.detail == "function" ? note.detail() : note.detail;
    notes.push({ ...note, detail, rect });
  }

  let avoid = null;
  let card = await resolveAnchor("card");
  if (card) {
    let pill = await resolveAnchor("pill");
    let top = Math.min(card.y, pill?.y ?? card.y);
    avoid = { x: card.x, y: top, w: card.w, h: card.y + card.h - top };
  }

  let rect = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  let bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(
    rect,
    Math.min(window.devicePixelRatio, 2),
    "white"
  );
  let canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("bitmaprenderer").transferFromImageBitmap(bitmap);
  let blob = await new Promise(resolve =>
    canvas.toBlob(resolve, "image/webp", 0.92)
  );

  let index = frames.length + 1;
  let slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  let file = `${String(index).padStart(2, "0")}-${slug}.webp`;
  await IOUtils.write(
    PathUtils.join(OUTPUT_DIR, file),
    new Uint8Array(await blob.arrayBuffer())
  );
  frames.push({
    section: currentSection,
    file,
    title,
    caption,
    width: window.innerWidth,
    height: window.innerHeight,
    notes,
    avoid,
  });
  info(`Captured ${file}`);
}

// Video pacing needs real time to pass so viewers can follow along.
// eslint-disable-next-line mozilla/no-arbitrary-setTimeout
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Records the browser window as a sequence of JPEG frames with timestamps,
 * which test/storyboard.py encodes into a video with ffmpeg.
 */
class Recorder {
  #running = false;
  #loop = null;
  #frames = [];
  #ripples = [];
  #dir = null;

  async start(id) {
    this.#dir = PathUtils.join(OUTPUT_DIR, "video", "frames", id);
    await IOUtils.makeDirectory(this.#dir);
    this.#frames = [];
    this.#running = true;
    this.#loop = this.#run();
  }

  /**
   * Draws an expanding ring at a click target for the next few frames.
   *
   * @param {{x: number, y: number, w: number, h: number}} rect
   */
  ripple(rect) {
    this.#ripples.push({
      x: rect.x + rect.w / 2,
      y: rect.y + rect.h / 2,
      start: Date.now(),
    });
  }

  /**
   * Adds a full-frame title card.
   *
   * @param {object} card
   * @param {string} card.kicker
   * @param {string} card.title
   * @param {string} [card.body]
   * @param {number} [card.seconds]
   */
  async titleCard({ kicker, title, body = "", seconds = 2.6 }) {
    let canvas = this.#canvas(window.innerWidth, window.innerHeight);
    let ctx = canvas.getContext("2d");
    let { width, height } = canvas;
    let bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, "#15131f");
    bg.addColorStop(1, "#0d0c12");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    let glow = ctx.createRadialGradient(
      width * 0.2,
      0,
      0,
      width * 0.2,
      0,
      width * 0.7
    );
    glow.addColorStop(0, "rgba(139, 108, 255, 0.35)");
    glow.addColorStop(1, "rgba(139, 108, 255, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.textAlign = "center";
    ctx.fillStyle = "#8b6cff";
    ctx.font = "600 18px system-ui, sans-serif";
    ctx.fillText(kicker.toUpperCase(), width / 2, height / 2 - 70);
    ctx.fillStyle = "#f4f3f8";
    ctx.font = "700 52px system-ui, sans-serif";
    ctx.fillText(title, width / 2, height / 2 - 10);
    ctx.fillStyle = "#a5a3b2";
    ctx.font = "400 21px system-ui, sans-serif";
    let y = height / 2 + 48;
    for (let line of this.#wrap(ctx, body, 820)) {
      ctx.fillText(line, width / 2, y);
      y += 32;
    }
    await this.#write(canvas, seconds);
  }

  async stop() {
    if (!this.#running) {
      return;
    }
    this.#running = false;
    await this.#loop;
    let lines = ["ffconcat version 1.0"];
    for (let [i, frame] of this.#frames.entries()) {
      let next = this.#frames[i + 1];
      let duration = frame.duration ?? (next ? (next.t - frame.t) / 1000 : 0.5);
      lines.push(`file '${frame.file}'`, `duration ${duration.toFixed(3)}`);
    }
    let last = this.#frames.at(-1);
    if (last) {
      lines.push(`file '${last.file}'`);
    }
    await IOUtils.writeUTF8(
      PathUtils.join(this.#dir, "list.txt"),
      lines.join("\n") + "\n"
    );
  }

  #canvas(width, height) {
    let canvas = document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  #wrap(ctx, text, maxWidth) {
    let lines = [];
    let line = "";
    for (let word of text.split(" ")) {
      let next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) {
      lines.push(line);
    }
    return lines;
  }

  async #run() {
    while (this.#running) {
      try {
        await this.#grab();
      } catch (e) {
        // A snapshot can fail mid-navigation; skip that frame.
        info(`Skipped a video frame: ${e}`);
        await sleep(30);
      }
    }
  }

  async #grab() {
    let t = Date.now();
    let rect = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    let bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(
      rect,
      1,
      "white"
    );
    let canvas = this.#canvas(bitmap.width, bitmap.height);
    let ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    this.#ripples = this.#ripples.filter(r => t - r.start < 700);
    for (let r of this.#ripples) {
      let progress = (t - r.start) / 700;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 14 + progress * 30, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(139, 108, 255, ${0.35 * (1 - progress)})`;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = `rgba(139, 108, 255, ${0.9 * (1 - progress)})`;
      ctx.stroke();
    }
    await this.#write(canvas, null, t);
  }

  async #write(canvas, duration, t = Date.now()) {
    let blob = await new Promise(resolve =>
      canvas.toBlob(resolve, "image/jpeg", 0.88)
    );
    let file = `f${String(this.#frames.length).padStart(5, "0")}.jpg`;
    await IOUtils.write(
      PathUtils.join(this.#dir, file),
      new Uint8Array(await blob.arrayBuffer())
    );
    this.#frames.push({ file, t, duration });
  }
}

const recorder = new Recorder();
const recordedSections = [];

/**
 * Starts a new journey: still frames are grouped under it, and it gets its
 * own video, opened by a title card.
 *
 * @param {string} id Section id from SECTIONS.
 */
async function beginSection(id) {
  currentSection = id;
  await recorder.stop();
  let index = SECTIONS.findIndex(s => s.id == id);
  let s = SECTIONS[index];
  await recorder.start(id);
  if (index == 0) {
    await recorder.titleCard({
      kicker: "Firefox prototype",
      title: "Hosted checkout with the Payment Request API",
      body: "Tessera is a mock payment provider and Fernwood is a demo shop.",
      seconds: 3,
    });
  }
  await recorder.titleCard({
    kicker: `Journey ${index + 1}`,
    title: s.title,
    body: s.summary,
    seconds: 4,
  });
  if (s.inIndex !== false) {
    recordedSections.push({ id, title: s.title });
  }
}

/**
 * Clicks an element in a page, showing a ripple in the video.
 *
 * @param {MozBrowser} browser
 * @param {string} id Element id.
 */
async function tap(browser, id) {
  let rect = await contentRect(browser, `#${id}`);
  if (rect) {
    recorder.ripple(rect);
  }
  await sleep(280);
  await SpecialPowers.spawn(browser, [id], elementId => {
    content.document.getElementById(elementId).click();
  });
  await sleep(420);
}

/**
 * Clicks an element in browser chrome, showing a ripple in the video.
 *
 * @param {Element} element
 */
async function tapChrome(element) {
  recorder.ripple(chromeRect(element));
  await sleep(280);
  element.click();
  await sleep(420);
}

/**
 * Types into page fields one character at a time.
 *
 * @param {MozBrowser} browser
 * @param {object} fields Map of element id to text.
 */
async function typeIn(browser, fields) {
  for (let [id, text] of Object.entries(fields)) {
    await SpecialPowers.spawn(browser, [id, text], async (elementId, value) => {
      let input = content.document.getElementById(elementId);
      input.focus();
      input.value = "";
      for (let ch of value) {
        input.value += ch;
        input.dispatchEvent(new content.Event("input", { bubbles: true }));
        await new Promise(resolve => content.setTimeout(resolve, 55));
      }
    });
    await sleep(200);
  }
}

/**
 * Types a one-time code into the provider's digit boxes.
 *
 * @param {MozBrowser} browser
 * @param {string} code
 */
async function typeCode(browser, code) {
  await SpecialPowers.spawn(browser, [code], async digits => {
    let inputs = content.document.querySelectorAll(".otp-digit");
    for (let [i, input] of inputs.entries()) {
      input.focus();
      input.value = digits[i];
      input.dispatchEvent(new content.Event("input", { bubbles: true }));
      await new Promise(resolve => content.setTimeout(resolve, 140));
    }
  });
}

async function clickMerchantBuy(merchant) {
  await tap(merchant, "buy");
  let session;
  await TestUtils.waitForCondition(() => {
    session = currentSession();
    return session?.browser;
  }, "Checkout surface opened");
  return session;
}

async function waitForPayState(browser, state) {
  await SpecialPowers.spawn(browser, [state], async expected => {
    await ContentTaskUtils.waitForCondition(
      () => content.document.body.dataset.payState == expected,
      `Pay button is ${expected}`
    );
  });
}

async function waitForStatus(browser, text) {
  await TestUtils.waitForCondition(async () =>
    (await providerStatus(browser)).includes(text)
  );
}

async function setScenario(browser, scenario) {
  await SpecialPowers.spawn(browser, [scenario], value => {
    content.document.getElementById("scenario").value = value;
  });
}

async function setMerchantOptions(merchant, options) {
  await SpecialPowers.spawn(merchant, [options], opts => {
    for (let [id, checked] of Object.entries(opts)) {
      content.document.getElementById(id).checked = checked;
    }
  });
}

async function resetMerchant(merchant) {
  await SpecialPowers.spawn(merchant, [], () => {
    let doc = content.document;
    doc.getElementById("confirmation-view").hidden = true;
    doc.getElementById("product-view").hidden = false;
    doc.getElementById("toast").hidden = true;
    content.scrollTo(0, 0);
  });
}

function escapeHTML(text) {
  return String(text).replace(
    /[&<>"]/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );
}

async function writeIndex() {
  let shown = SECTIONS.filter(s => s.inIndex !== false);
  let shownFrames = frames.filter(f => shown.some(s => s.id == f.section));
  let frameIndex = new Map(shownFrames.map((f, i) => [f, i]));

  let sections = shown
    .map((s, i) => {
      let cards = shownFrames
        .filter(f => f.section == s.id)
        .map(
          f => `
        <figure class="frame">
          <button class="shot" data-index="${frameIndex.get(f)}" aria-label="Open ${escapeHTML(f.title)}">
            <img src="${f.file}" alt="" loading="lazy">
            ${f.notes.length ? `<span class="badge">${f.notes.length} ${f.notes.length == 1 ? "note" : "notes"}</span>` : ""}
          </button>
          <figcaption>
            <span class="step">${String(frameIndex.get(f) + 1).padStart(2, "0")}</span>
            <b>${escapeHTML(f.title)}</b>
            <span>${escapeHTML(f.caption)}</span>
          </figcaption>
        </figure>`
        )
        .join("");
      return `
    <section id="${s.id}">
      <header class="section-head">
        <span class="section-num">${String(i + 1).padStart(2, "0")}</span>
        <div>
          <h2>${escapeHTML(s.title)}</h2>
          <p>${escapeHTML(s.summary)}</p>
          <a class="watch-link" href="video/${s.id}.mp4">Watch this journey</a>
        </div>
      </header>
      <div class="frames">${cards}
      </div>
    </section>`;
    })
    .join("");

  let nav = shown
    .map((s, i) => `<a href="#${s.id}">${i + 1}. ${escapeHTML(s.title)}</a>`)
    .join("");

  // Embedded as JSON so the page works when opened from disk.
  let data = JSON.stringify({
    sections: shown.map(({ id, title, summary }, i) => ({
      id,
      title,
      summary,
      number: i + 1,
    })),
    frames: shownFrames.map(
      ({
        section: sectionId,
        file,
        title,
        caption,
        width,
        height,
        notes,
        avoid,
      }) => ({
        avoid,
        section: sectionId,
        slug: file.replace(/\.webp$/, ""),
        file,
        title,
        caption,
        width,
        height,
        notes: notes.map(({ label, detail, code, side, rect }) => ({
          label,
          detail,
          code,
          side,
          rect,
        })),
      })
    ),
  }).replace(/</g, "\\u003c");

  let html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Firefox hosted checkout prototype: storyboard</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0f0e14;
    --panel: #18171f;
    --line: #2a2933;
    --text: #f4f3f8;
    --muted: #a5a3b2;
    --accent: #8b6cff;
    --callout: #ffcf4a;
    font-family: Inter, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--bg);
    color: var(--text);
  }
  * { box-sizing: border-box; }
  body { margin: 0; }
  a { color: inherit; }
  code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.92em; }
  .hero {
    padding: 72px 48px 40px;
    background:
      radial-gradient(1200px 400px at 10% -10%, rgb(139 108 255 / 0.25), transparent 60%),
      radial-gradient(900px 300px at 90% 0%, rgb(255 113 66 / 0.18), transparent 60%);
    border-bottom: 1px solid var(--line);
  }
  .eyebrow { color: var(--accent); font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; font-size: 12px; margin: 0; }
  h1 { font-size: 44px; line-height: 1.1; letter-spacing: -0.02em; margin: 12px 0 14px; max-width: 18em; }
  .lede { color: var(--muted); font-size: 17px; line-height: 1.6; max-width: 46em; margin: 0; }
  .flow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 28px 0 0; padding: 0; list-style: none; }
  .flow li { padding: 9px 14px; border: 1px solid var(--line); border-radius: 999px; background: rgb(255 255 255 / 0.03); font-size: 13.5px; }
  .flow li span { color: var(--muted); }
  .flow .arrow { border: 0; background: none; padding: 0; color: var(--muted); }
  .walkthrough { margin: 32px 0 0; max-width: 1100px; }
  .walkthrough video { display: block; width: 100%; border-radius: 16px; border: 1px solid var(--line); box-shadow: 0 30px 80px rgb(0 0 0 / 0.45); background: #000; }
  .walkthrough figcaption { margin-top: 10px; color: var(--muted); font-size: 13px; }
  .watch-link { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; padding: 6px 12px; border-radius: 999px; background: var(--panel); border: 1px solid var(--line); color: var(--text); font-size: 13px; text-decoration: none; }
  .watch-link::before { content: "▶"; color: var(--accent); font-size: 10px; }
  .watch-link:hover { border-color: var(--accent); }
  .principles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-top: 28px; max-width: 1100px; }
  .principle { padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); }
  .principle b { display: block; margin-bottom: 4px; }
  .principle span { color: var(--muted); font-size: 14px; line-height: 1.5; }
  nav { position: sticky; top: 0; z-index: 2; display: flex; gap: 6px; overflow-x: auto; padding: 12px 48px; background: rgb(15 14 20 / 0.85); backdrop-filter: blur(14px); border-bottom: 1px solid var(--line); }
  nav a { flex: none; padding: 7px 12px; border-radius: 999px; text-decoration: none; color: var(--muted); font-size: 13.5px; }
  nav a:hover { background: var(--panel); color: var(--text); }
  main { padding: 8px 48px 64px; }
  section { padding-top: 48px; scroll-margin-top: 56px; }
  .section-head { display: flex; gap: 18px; align-items: flex-start; margin-bottom: 22px; max-width: 980px; }
  .section-num { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: var(--panel); border: 1px solid var(--line); color: var(--accent); font-weight: 700; }
  h2 { margin: 2px 0 6px; font-size: 24px; letter-spacing: -0.01em; }
  .section-head p { margin: 0; color: var(--muted); line-height: 1.6; }
  .frames { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 22px; }
  .frame { margin: 0; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--panel); }
  .shot { position: relative; display: block; width: 100%; padding: 0; border: 0; background: #000; cursor: zoom-in; }
  .shot img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; object-position: top; transition: transform 200ms; }
  .shot:hover img { transform: scale(1.015); }
  .badge { position: absolute; top: 10px; right: 10px; padding: 4px 9px; border-radius: 999px; background: var(--callout); color: #2a2000; font-size: 12px; font-weight: 700; box-shadow: 0 4px 12px rgb(0 0 0 / 0.35); }
  figcaption { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; padding: 14px 16px 16px; }
  figcaption .step { grid-row: span 2; color: var(--muted); font-variant-numeric: tabular-nums; font-size: 13px; padding-top: 1px; }
  figcaption b { font-size: 15px; }
  figcaption span:last-child { color: var(--muted); font-size: 13.5px; line-height: 1.5; }
  footer { padding: 24px 48px 72px; color: var(--muted); font-size: 13px; border-top: 1px solid var(--line); }

  /* Lightbox with annotations */
  dialog { width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: rgb(8 8 12); color: var(--text); }
  dialog::backdrop { background: transparent; }
  .lb { display: grid; grid-template-rows: auto 1fr auto; height: 100%; }
  .lb-bar { display: flex; align-items: center; gap: 14px; padding: 14px 20px; }
  .lb-bar b { font-size: 16px; }
  .lb-bar .counter { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 13px; }
  .lb-bar .spacer { flex: 1; }
  .lb-bar button { padding: 7px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel); color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
  .lb-bar button[aria-pressed="true"] { border-color: var(--callout); color: var(--callout); }
  .lb-main { display: grid; place-items: center; min-height: 0; padding: 0 20px; }
  .stage { position: relative; container-type: inline-size; max-width: 100%; max-height: 100%; aspect-ratio: var(--ratio); height: 100%; }
  .stage img { display: block; width: 100%; height: 100%; border-radius: 10px; box-shadow: 0 30px 80px rgb(0 0 0 / 0.5); }
  .stage svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
  .stage .target { fill: none; stroke: var(--callout); stroke-width: 2.5; filter: drop-shadow(0 0 6px rgb(255 207 74 / 0.6)); }
  .stage .arrow { fill: none; stroke: var(--callout); stroke-width: 2.5; stroke-linecap: round; }
  .callout { position: absolute; width: 23cqw; padding: 1cqw 1.1cqw; border-radius: 0.9cqw; background: rgb(20 19 27 / 0.94); border: 1.5px solid var(--callout); box-shadow: 0 1.2cqw 3cqw rgb(0 0 0 / 0.45); font-size: max(10px, 0.95cqw); line-height: 1.45; animation: pop 220ms ease-out backwards; }
  .callout b { display: block; color: var(--callout); font-size: 1.12em; margin-bottom: 0.25em; }
  .callout p { margin: 0; color: #e6e4ee; }
  .callout pre { margin: 0.6em 0 0; padding: 0.6em 0.7em; border-radius: 0.5cqw; background: #0b0a10; color: #cfe3ff; font-size: 0.88em; line-height: 1.45; overflow: hidden; white-space: pre; }
  .callout.has-code { width: max-content; min-width: 23cqw; max-width: 44cqw; }
  .callout.has-code p { max-width: 34cqw; }
  .callout.has-code pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  .stage.plain .callout, .stage.plain svg { display: none; }
  @keyframes pop { from { opacity: 0; transform: translateY(4px) scale(0.98); } }
  .interstitial { display: none; text-align: center; max-width: 760px; animation: fade 300ms ease-out; }
  .lb.journey .interstitial { display: block; }
  .lb.journey .stage, .lb.journey .lb-caption { display: none; }
  .interstitial .num { display: inline-grid; place-items: center; width: 64px; height: 64px; border-radius: 18px; background: var(--panel); border: 1px solid var(--line); color: var(--accent); font-size: 26px; font-weight: 700; }
  .interstitial .kicker { margin: 22px 0 6px; color: var(--accent); font-size: 13px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; }
  .interstitial h2 { margin: 0 0 14px; font-size: 46px; letter-spacing: -0.02em; }
  .interstitial p { margin: 0; color: var(--muted); font-size: 18px; line-height: 1.6; }
  .interstitial .count { margin-top: 26px; color: var(--muted); font-size: 13px; }
  @keyframes fade { from { opacity: 0; transform: translateY(8px); } }
  .lb-caption { box-sizing: content-box; height: 4.5em; overflow: hidden; padding: 12px 20px 18px; color: #d8d6e0; text-align: center; line-height: 1.5; max-width: 90ch; margin: 0 auto; }
  .hint { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); margin: 0; padding: 6px 12px; border-radius: 999px; background: rgb(255 255 255 / 0.08); color: var(--muted); font-size: 12px; backdrop-filter: blur(10px); }
  kbd { padding: 1px 6px; border: 1px solid var(--line); border-radius: 5px; font: inherit; font-size: 11px; }
  @media (max-width: 800px) {
    .hero, main, nav, footer { padding-left: 20px; padding-right: 20px; }
    .principles { grid-template-columns: 1fr; }
    .frames { grid-template-columns: 1fr; }
    h1 { font-size: 32px; }
  }
</style>
<body>
  <header class="hero">
    <p class="eyebrow">Firefox prototype</p>
    <h1>Hosted checkout with the Payment Request API</h1>
    <p class="lede">Firefox ships a first-party integration with a payment provider. When a shop calls <code>PaymentRequest.show()</code> with the provider's payment method, Firefox opens the provider's checkout page over the shop and returns the result as a <code>PaymentResponse</code>. The integration isn't specific to one provider: adding another means configuring its payment method, checkout URL and allowed origins. Tessera is a mock provider and Fernwood is a demo shop.</p>
    <ul class="flow">
      <li><b>Shop</b> <span>PaymentRequest.show()</span></li><li class="arrow">→</li>
      <li><b>Firefox</b> <span>opens provider page, validates messages</span></li><li class="arrow">→</li>
      <li><b>Tessera</b> <span>sign-in, card, verification</span></li><li class="arrow">→</li>
      <li><b>Firefox</b> <span>PaymentResponse</span></li><li class="arrow">→</li>
      <li><b>Shop</b> <span>complete()</span></li>
    </ul>
    <figure class="walkthrough">
      <video src="video/walkthrough.mp4" controls playsinline preload="metadata" poster="${shownFrames[0]?.file ?? ""}"></video>
      <figcaption>The full walkthrough, recorded from Firefox. Each journey is also available on its own below.</figcaption>
    </figure>
    <div class="principles">
      <div class="principle"><b>The shop uses the standard API</b><span>The shop calls PaymentRequest, then retry() or complete() on the response. It never gets a reference to the provider's page.</span></div>
      <div class="principle"><b>Firefox loads the window</b><span>Firefox opens the provider's page, shows its origin above the card, and accepts a result only from the provider's configured origin.</span></div>
      <div class="principle"><b>The provider owns the checkout journey</b><span>Sign-in, saved cards, declines and verification happen in the provider's own page, with its usual cookies.</span></div>
    </div>
  </header>
  <nav>${nav}</nav>
  <main>${sections}
  </main>
  <footer>Captured ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from ${escapeHTML(Services.appinfo.name)} ${escapeHTML(Services.appinfo.version)} (build ${escapeHTML(Services.appinfo.appBuildID)}) at ${WINDOW_WIDTH}×${WINDOW_HEIGHT}. Generated by browser_paymentcheckout_storyboard.js.</footer>
  <p class="hint">Click a frame, then <kbd>←</kbd> <kbd>→</kbd> to step through and <kbd>N</kbd> to toggle notes</p>

  <dialog id="lightbox">
    <div class="lb" id="lb">
      <div class="lb-bar">
        <b id="lb-title"></b><span class="counter" id="lb-counter"></span>
        <span class="spacer"></span>
        <button id="lb-notes" aria-pressed="true">Notes</button>
        <button id="lb-prev" aria-label="Previous">←</button>
        <button id="lb-next" aria-label="Next">→</button>
        <button id="lb-close">Close</button>
      </div>
      <div class="lb-main">
        <div class="stage" id="stage"><img id="lb-img" alt=""><svg id="lb-svg"></svg></div>
        <div class="interstitial" id="lb-journey">
          <span class="num" id="lb-journey-num"></span>
          <p class="kicker">Journey</p>
          <h2 id="lb-journey-title"></h2>
          <p id="lb-journey-summary"></p>
          <p class="count" id="lb-journey-count"></p>
        </div>
      </div>
      <p class="lb-caption" id="lb-caption"></p>
    </div>
  </dialog>

  <script type="application/json" id="frames">${data}</script>
  <script>
    const DATA = JSON.parse(document.getElementById("frames").textContent);
    const FRAMES = DATA.frames;
    // The lightbox steps through slides: a title slide before each journey,
    // then its frames. Each slide has a hash so it can be linked to.
    const SLIDES = [];
    for (const section of DATA.sections) {
      const frames = FRAMES.filter(f => f.section == section.id);
      SLIDES.push({ kind: "journey", section, frames, hash: section.id });
      for (const frame of frames) {
        SLIDES.push({ kind: "frame", section, frame, hash: section.id + "/" + frame.slug });
      }
    }
    const box = document.getElementById("lightbox");
    const stage = document.getElementById("stage");
    const img = document.getElementById("lb-img");
    const svg = document.getElementById("lb-svg");
    const SVG_NS = "http://www.w3.org/2000/svg";
    let current = -1;
    let showNotes = true;

    function el(tag, attrs, parent) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      parent.append(node);
      return node;
    }

    // Lays out callouts beside their targets in image coordinates, then
    // draws a highlight around each target and an arrow to it.
    function annotate(frame) {
      for (const c of stage.querySelectorAll(".callout")) c.remove();
      svg.replaceChildren();
      svg.setAttribute("viewBox", "0 0 " + frame.width + " " + frame.height);
      const defs = el("defs", {}, svg);
      const marker = el("marker", { id: "head", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, defs);
      el("path", { d: "M0 0 L10 5 L0 10 z", fill: "#ffcf4a" }, marker);

      const scale = stage.clientWidth / frame.width;
      const placed = [];
      frame.notes.forEach((note, i) => {
        const t = note.rect;
        const callout = document.createElement("div");
        callout.className = note.code ? "callout has-code" : "callout";
        callout.style.animationDelay = (120 + i * 140) + "ms";
        const title = document.createElement("b");
        title.textContent = note.label;
        const body = document.createElement("p");
        body.textContent = note.detail;
        callout.append(title, body);
        if (note.code) {
          const pre = document.createElement("pre");
          pre.textContent = note.code;
          callout.append(pre);
        }
        stage.append(callout);

        // Targets inside the checkout card get their callout beside the card,
        // not on top of it.
        const a = frame.avoid;
        const inside = a && t.x >= a.x - 1 && t.x + t.w <= a.x + a.w + 1 && t.y >= a.y - 1 && t.y + t.h <= a.y + a.h + 1;
        const region = inside ? { x: a.x, w: a.w } : { x: t.x, w: t.w };
        const gap = 56;
        const margin = 16;
        const spaceRight = frame.width - margin - (region.x + region.w + gap);
        const spaceLeft = region.x - gap - margin;
        let side = note.side || (region.x + region.w / 2 < frame.width * 0.55 ? "right" : "left");
        if ((side == "right" ? spaceRight : spaceLeft) < 220) {
          side = side == "right" ? "left" : "right";
        }
        const space = side == "right" ? spaceRight : spaceLeft;
        callout.style.maxWidth = Math.max(space, 200) / frame.width * 100 + "cqw";
        const w = callout.offsetWidth / scale;
        const h = callout.offsetHeight / scale;
        let x = side == "right" ? region.x + region.w + gap : region.x - gap - w;
        x = Math.min(Math.max(margin, x), frame.width - margin - w);
        let y = Math.min(Math.max(12, t.y + t.h / 2 - h / 2), frame.height - 12 - h);
        for (const p of placed) {
          const overlapX = x < p.x + p.w && p.x < x + w;
          if (overlapX && y < p.y + p.h + 14 && p.y < y + h + 14) {
            y = p.y + p.h + 14;
          }
        }
        placed.push({ x, y, w, h });
        callout.style.left = (x / frame.width) * 100 + "%";
        callout.style.top = (y / frame.height) * 100 + "%";

        el("rect", { class: "target", x: t.x - 5, y: t.y - 5, width: t.w + 10, height: t.h + 10, rx: 10 }, svg);
        const startX = side == "right" ? x : x + w;
        const startY = y + Math.min(h / 2, 40);
        const endX = side == "right" ? t.x + t.w + 8 : t.x - 8;
        const endY = t.y + t.h / 2;
        const bend = (endX - startX) * 0.5;
        el("path", {
          class: "arrow",
          d: "M" + startX + " " + startY + " C" + (startX + bend) + " " + startY + " " + (endX - bend) + " " + endY + " " + endX + " " + endY,
          "marker-end": "url(#head)",
        }, svg);
      });
    }

    const lb = document.getElementById("lb");
    function setHash(hash) {
      history.replaceState(null, "", "#" + hash);
    }

    function open(index) {
      current = (index + SLIDES.length) % SLIDES.length;
      const slide = SLIDES[current];
      setHash(slide.hash);
      lb.classList.toggle("journey", slide.kind == "journey");
      let position = "Journey " + slide.section.number;
      if (slide.kind == "frame") {
        const steps = FRAMES.filter(f => f.section == slide.section.id);
        position += ", step " + (steps.indexOf(slide.frame) + 1) + " of " + steps.length;
      }
      document.getElementById("lb-counter").textContent = position;
      if (!box.open) box.showModal();
      if (slide.kind == "journey") {
        document.getElementById("lb-title").textContent = slide.section.title;
        document.getElementById("lb-journey-num").textContent = String(slide.section.number).padStart(2, "0");
        document.getElementById("lb-journey-title").textContent = slide.section.title;
        document.getElementById("lb-journey-summary").textContent = slide.section.summary;
        document.getElementById("lb-journey-count").textContent = slide.frames.length + " frames  ·  press → to start";
        return;
      }
      const frame = slide.frame;
      stage.style.setProperty("--ratio", frame.width + " / " + frame.height);
      document.getElementById("lb-title").textContent = frame.title;
      document.getElementById("lb-caption").textContent = frame.caption;
      img.onload = () => annotate(frame);
      img.src = frame.file;
      if (img.complete) annotate(frame);
    }

    function slideFor(hash) {
      return SLIDES.findIndex(s => s.hash == decodeURIComponent(hash));
    }

    function toggleNotes() {
      showNotes = !showNotes;
      stage.classList.toggle("plain", !showNotes);
      document.getElementById("lb-notes").setAttribute("aria-pressed", showNotes);
    }

    for (const shot of document.querySelectorAll(".shot")) {
      shot.addEventListener("click", () => {
        const frame = FRAMES[Number(shot.dataset.index)];
        open(slideFor(frame.section + "/" + frame.slug));
      });
    }
    box.addEventListener("close", () => {
      const slide = SLIDES[current];
      if (slide) {
        setHash(slide.section.id);
      }
    });
    const initial = slideFor(location.hash.slice(1));
    if (initial >= 0 && SLIDES[initial].kind == "frame") {
      open(initial);
    }
    document.getElementById("lb-prev").onclick = () => open(current - 1);
    document.getElementById("lb-next").onclick = () => open(current + 1);
    document.getElementById("lb-close").onclick = () => box.close();
    document.getElementById("lb-notes").onclick = toggleNotes;
    window.addEventListener("resize", () => {
      if (box.open && SLIDES[current].kind == "frame") annotate(SLIDES[current].frame);
    });
    document.addEventListener("keydown", event => {
      if (event.key == "ArrowRight" || event.key == "ArrowLeft") {
        event.preventDefault();
        open(current + (event.key == "ArrowRight" ? 1 : -1));
      } else if (event.key == "Enter" && !box.open) {
        open(Math.max(current, 0));
      } else if (event.key == "n" || event.key == "N") {
        toggleNotes();
      }
    });
  </script>
</body>
</html>
`;
  await IOUtils.writeUTF8(PathUtils.join(OUTPUT_DIR, "index.html"), html);
  await IOUtils.writeJSON(PathUtils.join(OUTPUT_DIR, "frames.json"), frames);
}

add_task(async function storyboard() {
  if (!OUTPUT_DIR) {
    Assert.ok(true, "MOZ_PAYMENTCHECKOUT_STORYBOARD is unset; nothing to do");
    return;
  }
  // Paced interactions for the video take a few minutes.
  requestLongerTimeout(10);
  Assert.ok(
    PathUtils.isAbsolute(OUTPUT_DIR),
    "MOZ_PAYMENTCHECKOUT_STORYBOARD is an absolute output directory"
  );
  await IOUtils.remove(OUTPUT_DIR, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(OUTPUT_DIR);
  await useDemoHosts();
  await resetProvider();

  if (
    window.outerWidth != WINDOW_WIDTH ||
    window.outerHeight != WINDOW_HEIGHT
  ) {
    let resized = BrowserTestUtils.waitForEvent(window, "resize");
    window.resizeTo(WINDOW_WIDTH, WINDOW_HEIGHT);
    await resized;
  }

  await BrowserTestUtils.withNewTab(MERCHANT_URL, async merchant => {
    merchantBrowser = merchant;
    // The delay keeps the approved state on screen, as when a shop verifies
    // the payment server-side before calling complete().
    await setMerchantOptions(merchant, {
      "opt-payer": true,
      "opt-delay": true,
    });

    await beginSection("first-purchase");
    await capture(
      "Product page",
      "The shop's express checkout buttons. Only Tessera works in this demo; the others are placeholders."
    );

    let session = await clickMerchantBuy(merchant);
    await waitForProviderScreen(session.browser, ["email"]);
    await capture(
      "Email",
      "Firefox dims the shop and opens Tessera's page in a card. The dark strip at the top of the card is Firefox UI and shows the page's origin."
    );

    await typeIn(session.browser, { email: "pat@rivera.test" });
    await tap(session.browser, "email-continue");
    await waitForProviderScreen(session.browser, ["signup"]);
    await typeIn(session.browser, {
      phone: "(415) 555-0123",
      name: "Pat Rivera",
    });
    await capture(
      "Create an account",
      "Tessera has no account for this email and offers to create one. Firefox resizes the card to fit Tessera's page."
    );

    await tap(session.browser, "signup-continue");
    await waitForProviderScreen(session.browser, ["verify"]);
    await capture(
      "Verify phone",
      "Tessera confirms the phone number with a one-time code. In sandbox mode the code is 000000."
    );

    await typeCode(session.browser, "000000");
    await waitForProviderScreen(session.browser, ["add-card"]);
    await typeIn(session.browser, {
      "card-number": "4242 4242 4242 4242",
      "card-exp": "12 / 30",
      "card-cvc": "123",
      "addr-line": "500 Howard Street",
      "addr-city": "San Francisco",
      "addr-zip": "94105",
    });
    await capture(
      "Add a card",
      "The card is saved to the Tessera account. The shop doesn't receive the card number."
    );

    await tap(session.browser, "card-save");
    await waitForProviderScreen(session.browser, ["review"]);
    await capture(
      "Wallet",
      "Tessera shows the shop's origin and the total, both passed by Firefox from the PaymentRequest."
    );

    let indicator = document.getElementById("payment-checkout-button");
    let panel = document.getElementById("payment-checkout-panel");
    await tapChrome(indicator);
    await TestUtils.waitForCondition(() => panel.matches(":popover-open"));
    await capture(
      "What Firefox shared",
      "The Checking out pill in the address bar opens a panel showing who handles the checkout and what Firefox shared with them."
    );
    panel.hidePopover();

    await tap(session.browser, "pay");
    await waitForPayState(session.browser, "approved");
    await capture(
      "Approved",
      "Tessera sends payment-resolve. Firefox checks the sender and resolves show() with a PaymentResponse. The card stays open until the shop calls complete()."
    );

    await waitForSessionEnd(session);
    await TestUtils.waitForCondition(() =>
      document
        .getElementById("payment-checkout-remember-panel")
        ?.matches(":popover-open")
    );
    await capture(
      "Remember Tessera",
      "After a successful checkout, Firefox offers to remember Tessera as a payment method. The card details stay with Tessera; Firefox only remembers the provider."
    );
    await tapChrome(
      document.getElementById("payment-checkout-remember-accept")
    );
    await capture(
      "Order confirmed",
      'The shop calls complete("success") and Firefox closes the card. The order page uses the payment reference, card details and payer email from the PaymentResponse.'
    );

    await beginSection("returning");
    await resetMerchant(merchant);
    session = await clickMerchantBuy(merchant);
    await waitForProviderScreen(session.browser, ["review"]);
    await capture(
      "Wallet without sign-in",
      "Tessera recognizes its own cookie and opens the wallet. Firefox sends the same request data as on the first visit."
    );
    await tap(session.browser, "pay");
    await waitForSessionEnd(session);
    await capture(
      "Order confirmed",
      "The second purchase takes two clicks: the Tessera button and Pay."
    );

    await beginSection("new-device");
    await resetMerchant(merchant);
    // A new device has no Tessera cookies. The account itself is stored by
    // Tessera's mock backend and stays.
    Services.cookies.removeCookiesFromExactHost(
      new URL(PROVIDER_ORIGIN).hostname,
      "{}"
    );
    session = await clickMerchantBuy(merchant);
    await waitForProviderScreen(session.browser, ["email"]);
    await typeIn(session.browser, { email: "pat@rivera.test" });
    await capture(
      "Email again",
      "Without its cookies, Tessera asks for the email."
    );
    await tap(session.browser, "email-continue");
    await waitForProviderScreen(session.browser, ["verify"]);
    await SpecialPowers.spawn(session.browser, [], () => {
      let digits = content.document.querySelectorAll(".otp-digit");
      for (let [i, d] of [...digits].slice(0, 3).entries()) {
        d.value = "0";
        if (i == 2) {
          digits[3].focus();
        }
      }
    });
    await capture(
      "Verify",
      "Tessera finds the account and asks for a code. There's no setup step this time."
    );
    await typeCode(session.browser, "000000");
    await waitForProviderScreen(session.browser, ["review"]);
    await capture(
      "Wallet",
      "After verification Tessera shows the saved card and billing address."
    );

    await beginSection("errors");
    await setScenario(session.browser, "decline");
    await tap(session.browser, "pay");
    await waitForStatus(session.browser, "declined");
    await capture(
      "Card declined",
      "Tessera shows the decline and the card stays open. The shop's show() promise is still pending."
    );

    await setScenario(session.browser, "network");
    await tap(session.browser, "pay");
    await waitForStatus(session.browser, "reach your bank");
    await capture(
      "Network error",
      "Tessera shows the error; Firefox and the shop aren't told."
    );

    await setScenario(session.browser, "auth");
    await tap(session.browser, "pay");
    await waitForProviderScreen(session.browser, ["auth"]);
    await capture(
      "Bank verification",
      "A bank step-up, similar to 3-D Secure, shown by Tessera."
    );

    await setScenario(session.browser, "slow");
    await SpecialPowers.spawn(session.browser, [], () =>
      content.wrappedJSObject.renderReview()
    );
    await waitForProviderScreen(session.browser, ["review"]);
    await tap(session.browser, "pay");
    await waitForPayState(session.browser, "processing");
    await capture(
      "Processing",
      "The Pay button shows progress while Tessera waits for approval."
    );
    await waitForSessionEnd(session);
    await resetMerchant(merchant);

    await setMerchantOptions(merchant, { "opt-retry": true });
    session = await clickMerchantBuy(merchant);
    await waitForProviderScreen(session.browser, ["review"]);
    await tap(session.browser, "pay");
    await TestUtils.waitForCondition(
      () => session.state == CheckoutState.RETRYING
    );
    await waitForProviderScreen(session.browser, ["review"]);
    await capture(
      "Shop asks to retry",
      "The shop called retry() on the first response. Firefox passes the shop's message to Tessera, which asks the shopper to try again."
    );
    await tap(session.browser, "pay");
    await waitForSessionEnd(session);
    await setMerchantOptions(merchant, { "opt-retry": false });
    await resetMerchant(merchant);

    await beginSection("trust");
    session = await clickMerchantBuy(merchant);
    await waitForProviderScreen(session.browser, ["review"]);
    BrowserTestUtils.startLoadingURIString(
      session.browser,
      `${POST_MESSAGE_URL}?requestId=${session.token}`
    );
    await TestUtils.waitForCondition(
      () => session.browser.currentURI.host == "tessera-secure.localhost"
    );
    await capture(
      "Off-origin page flagged",
      "The checkout navigated to a look-alike site, tessera-secure.localhost, which tries to post a payment result. The Firefox pill turns red and warns the shopper, and Firefox ignores the message because the page isn't on Tessera's configured origin."
    );
    await tapChrome(
      session.browser.ownerDocument.getElementById("checkout-close")
    );
    await waitForSessionEnd(session);
    await capture(
      "Cancelled",
      "Closing the card rejects show() with AbortError. The shop shows its own message."
    );
  });

  await recorder.stop();
  await IOUtils.writeJSON(
    PathUtils.join(OUTPUT_DIR, "video", "manifest.json"),
    recordedSections
  );
  await writeIndex();
  info(`Storyboard written to ${PathUtils.join(OUTPUT_DIR, "index.html")}`);
});
