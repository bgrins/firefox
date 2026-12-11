/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tessera: a mock hosted checkout. It is ordinary web content and talks to
// the browser through the prototype checkout protocol:
//
//   page -> browser: window.postMessage({ type, requestId, ... }, origin)
//   browser -> page: "paymentcheckout" CustomEvent on window
//
// Accounts, devices, cards, declines and verification all live here. The
// browser only sees the final payment-resolve, -cancel or -reject message.
//
// The "backend" is localStorage on the provider origin. Two cookies model the
// sign-in state:
//   tessera_session  signed in for this browser session
//   tessera_device   remembered device: returning visits skip the code

const params = new URLSearchParams(location.search);
const requestId = params.get("requestId");
const merchantOrigin = params.get("merchantOrigin") || "";
const SANDBOX_CODE = "000000";
const NETWORK_LATENCY_MS = 500;
const APPROVAL_LATENCY_MS = 900;

const $ = id => document.getElementById(id);
const $$ = selector => [...document.querySelectorAll(selector)];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let paymentRequest = null;
let pendingEmail = "";
let selectedCardId = null;
let networkErrorShown = false;
let attempts = 0;

if (params.has("sandbox")) {
  document.body.classList.add("sandbox");
}

// Backend

const accounts = {
  all() {
    return JSON.parse(localStorage.getItem("tessera.accounts") || "{}");
  },
  get(email) {
    return this.all()[email.toLowerCase()] ?? null;
  },
  put(account) {
    const all = this.all();
    all[account.email.toLowerCase()] = account;
    localStorage.setItem("tessera.accounts", JSON.stringify(all));
  },
};

function cookie(name) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function setCookie(name, value, maxAge) {
  const secure = location.protocol == "https:" ? "; Secure" : "";
  const age = maxAge === undefined ? "" : `; Max-Age=${maxAge}`;
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/${age}; SameSite=Lax${secure}`;
}

function currentAccount() {
  const email = cookie("tessera_session") || cookie("tessera_device");
  return email ? accounts.get(email) : null;
}

function signIn(account, remember) {
  setCookie("tessera_session", account.email);
  if (remember) {
    setCookie("tessera_device", account.email, 60 * 60 * 24 * 30);
  }
}

function signOut() {
  setCookie("tessera_session", "", 0);
  setCookie("tessera_device", "", 0);
}

// The provider's own record of money movement. Closing the browser surface or
// a merchant calling complete("fail") never rewrites these entries.
function recordTransaction(entry) {
  const ledger = JSON.parse(localStorage.getItem("tessera.ledger") || "[]");
  ledger.push({ ...entry, at: new Date().toISOString() });
  localStorage.setItem("tessera.ledger", JSON.stringify(ledger));
}

// Protocol

function send(message) {
  window.postMessage({ requestId, ...message }, location.origin);
}

window.addEventListener("paymentcheckout", event => {
  const message = event.detail;
  switch (message.type) {
    case "payment-request":
      paymentRequest = message;
      // Firefox draws its own close button around the page.
      $("cancel").hidden = message.browserControls?.includes("close");
      start();
      break;
    case "payment-update":
      paymentRequest = { ...paymentRequest, ...message };
      if (document.body.dataset.screen == "review") {
        renderReview();
      }
      break;
    case "payment-complete":
      showDone(message.status);
      break;
  }
});

// Rendering helpers

function show(screen) {
  for (const section of $$("#sheet > section")) {
    section.hidden = section.id != `screen-${screen}`;
  }
  document.body.dataset.screen = screen;
  $("menu").hidden = !currentAccount() || screen == "loading";
  $("menu-popup").hidden = true;
  const autofocus = {
    email: "email",
    signup: "phone",
    "add-card": "card-number",
    auth: "auth-code",
  }[screen];
  if (autofocus) {
    $(autofocus).focus();
  } else if (screen == "verify") {
    $$(".otp-digit")[0].focus();
  }
}

function setStatus(text) {
  $("status").textContent = text;
  $("status").hidden = !text;
}

function setBusy(button, busy) {
  button.classList.toggle("busy", busy);
  button.disabled = busy;
}

function formatAmount({ currency, value }) {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).format(value);
  } catch {
    return `${value} ${currency}`;
  }
}

function maskPhone(phone) {
  const digits = phone.replace(/\D/g, "");
  return `(•••) ••• ••${digits.slice(-2)}`;
}

function merchantHost() {
  return (
    URL.parse(paymentRequest?.topOrigin || merchantOrigin)?.host ||
    paymentRequest?.topOrigin ||
    ""
  );
}

function fillCommon() {
  for (const el of $$(".merchant-host")) {
    el.textContent = merchantHost();
  }
  const email = currentAccount()?.email || pendingEmail;
  for (const el of $$(".account-email")) {
    el.textContent = email;
  }
}

// Flow

function start() {
  fillCommon();
  setStatus("");
  const account = currentAccount();
  if (!account) {
    show("email");
  } else if (!account.cards.length) {
    show("add-card");
  } else {
    renderReview();
  }
}

$("email-form").addEventListener("submit", async event => {
  event.preventDefault();
  const email = $("email").value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    setStatus("Enter a valid email address.");
    return;
  }
  setStatus("");
  pendingEmail = email;
  setBusy($("email-continue"), true);
  await sleep(NETWORK_LATENCY_MS);
  setBusy($("email-continue"), false);
  fillCommon();
  const account = accounts.get(email);
  if (account) {
    showVerify(account.phone);
  } else {
    show("signup");
  }
});

$("signup-form").addEventListener("submit", async event => {
  event.preventDefault();
  const phone = $("phone").value.trim();
  const name = $("name").value.trim();
  if (phone.replace(/\D/g, "").length < 10 || !name) {
    setStatus("Enter your phone number and full name.");
    return;
  }
  setStatus("");
  setBusy($("signup-continue"), true);
  await sleep(NETWORK_LATENCY_MS);
  setBusy($("signup-continue"), false);
  accounts.put({ email: pendingEmail, name, phone, cards: [] });
  showVerify(phone);
});

function showVerify(phone) {
  for (const el of $$(".masked-phone")) {
    el.textContent = maskPhone(phone);
  }
  for (const input of $$(".otp-digit")) {
    input.value = "";
  }
  $("otp").classList.remove("invalid", "busy");
  show("verify");
}

function otpValue() {
  return $$(".otp-digit")
    .map(input => input.value)
    .join("");
}

async function submitOtp() {
  const otp = $("otp");
  otp.classList.add("busy");
  $("otp-spinner").hidden = false;
  await sleep(NETWORK_LATENCY_MS);
  $("otp-spinner").hidden = true;
  otp.classList.remove("busy");
  if (otpValue() != SANDBOX_CODE) {
    otp.classList.add("invalid");
    setStatus("That code isn't right. Try again.");
    for (const input of $$(".otp-digit")) {
      input.value = "";
    }
    $$(".otp-digit")[0].focus();
    return;
  }
  setStatus("");
  const account = accounts.get(pendingEmail);
  signIn(account, true);
  start();
}

for (const [index, input] of $$(".otp-digit").entries()) {
  input.addEventListener("input", () => {
    $("otp").classList.remove("invalid");
    input.value = input.value.replace(/\D/g, "").slice(-1);
    const next = $$(".otp-digit")[index + 1];
    if (input.value && next) {
      next.focus();
    }
    if (otpValue().length == 6) {
      submitOtp();
    }
  });
  input.addEventListener("keydown", event => {
    const previous = $$(".otp-digit")[index - 1];
    if (event.key == "Backspace" && !input.value && previous) {
      previous.focus();
    }
  });
  input.addEventListener("paste", event => {
    const digits = event.clipboardData.getData("text").replace(/\D/g, "");
    if (digits.length == 6) {
      event.preventDefault();
      $$(".otp-digit").forEach((el, i) => (el.value = digits[i]));
      submitOtp();
    }
  });
}

$("resend").addEventListener("click", () => {
  setStatus("");
  const banner = $("status");
  banner.textContent = `We sent a code to ${pendingEmail}.`;
  banner.hidden = false;
});

for (const button of $$(".not-you")) {
  button.addEventListener("click", () => {
    signOut();
    pendingEmail = "";
    $("email").value = "";
    start();
  });
}

// Cards

function cardBrand(number) {
  if (/^4/.test(number)) {
    return "visa";
  }
  if (/^(5[1-5]|2[2-7])/.test(number)) {
    return "mastercard";
  }
  if (/^3[47]/.test(number)) {
    return "amex";
  }
  return null;
}

const BRAND_LABELS = { visa: "Visa", mastercard: "Mastercard", amex: "Amex" };
const BRAND_IDS = { visa: "visa", mastercard: "mc", amex: "amex" };

$("card-number").addEventListener("input", event => {
  const digits = event.target.value.replace(/\D/g, "").slice(0, 16);
  event.target.value = digits.replace(/(.{4})/g, "$1 ").trim();
  const brand = cardBrand(digits);
  $("card-brand").hidden = !brand;
  $("card-brand").textContent = brand ? BRAND_LABELS[brand].toUpperCase() : "";
});

$("card-exp").addEventListener("input", event => {
  const digits = event.target.value.replace(/\D/g, "").slice(0, 4);
  event.target.value =
    digits.length > 2 ? `${digits.slice(0, 2)} / ${digits.slice(2)}` : digits;
});

$("use-test-card").addEventListener("click", () => {
  const fill = (id, value) => {
    $(id).value = value;
    $(id).dispatchEvent(new Event("input"));
  };
  fill("card-number", "4242424242424242");
  fill("card-exp", "1230");
  fill("card-cvc", "123");
  fill("addr-line", "500 Howard Street");
  fill("addr-city", "San Francisco");
  fill("addr-zip", "94105");
});

$("card-form").addEventListener("submit", async event => {
  event.preventDefault();
  const number = $("card-number").value.replace(/\D/g, "");
  const brand = cardBrand(number);
  if (
    number.length < 15 ||
    !brand ||
    !$("card-exp").value ||
    !$("card-cvc").value
  ) {
    setStatus("Check your card details and try again.");
    return;
  }
  if (!$("addr-line").value || !$("addr-zip").value) {
    setStatus("Enter your billing address.");
    return;
  }
  setStatus("");
  setBusy($("card-save"), true);
  await sleep(NETWORK_LATENCY_MS);
  setBusy($("card-save"), false);
  const account = currentAccount();
  const last4 = number.slice(-4);
  const card = {
    id: `${BRAND_IDS[brand]}-${last4}`,
    brand,
    last4,
    exp: $("card-exp").value.replace(/\s/g, ""),
  };
  account.cards = account.cards.filter(c => c.id != card.id).concat(card);
  account.address = {
    line: $("addr-line").value,
    city: $("addr-city").value,
    zip: $("addr-zip").value,
  };
  accounts.put(account);
  selectedCardId = card.id;
  for (const id of ["card-number", "card-exp", "card-cvc"]) {
    $(id).value = "";
  }
  renderReview();
});

// Wallet

function selectedCard(account) {
  return account.cards.find(c => c.id == selectedCardId) || account.cards[0];
}

function renderCardArt(el, card) {
  el.className = `card-art ${card.brand}`;
  el.dataset.brand = BRAND_LABELS[card.brand].toUpperCase();
}

function renderReview() {
  const account = currentAccount();
  if (!account) {
    start();
    return;
  }
  fillCommon();
  const card = selectedCard(account);
  selectedCardId = card.id;
  $("amount").textContent = formatAmount(paymentRequest.total.amount);
  renderCardArt($("method-art"), card);
  $("method-name").textContent = BRAND_LABELS[card.brand];
  $("method-detail").textContent = `•••• ${card.last4}`;
  $("address-name").textContent = account.name;
  $("address-line").textContent = account.address?.line ?? "";
  $("address-city").textContent = account.address
    ? `${account.address.city} ${account.address.zip}`.trim()
    : "";

  const banner = $("retry-banner");
  if (paymentRequest.retry) {
    const errors = paymentRequest.errors || {};
    banner.textContent = errors.error || "The business asked you to try again.";
    banner.dataset.code = errors.paymentMethod?.code ?? "";
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
  const pay = $("pay");
  pay.classList.remove("busy", "approved");
  pay.disabled = false;
  pay.querySelector(".label").textContent = "Pay";
  delete document.body.dataset.payState;
  show("review");
}

$("method-row").addEventListener("click", () => {
  const account = currentAccount();
  $("method-list").replaceChildren(
    ...account.cards.map(card => {
      const label = document.createElement("label");
      label.className = "method";
      label.classList.toggle("selected", card.id == selectedCardId);
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "instrument";
      radio.value = card.id;
      radio.checked = card.id == selectedCardId;
      radio.addEventListener("change", () => {
        selectedCardId = card.id;
        renderReview();
      });
      const art = document.createElement("span");
      renderCardArt(art, card);
      const text = document.createElement("span");
      text.className = "tile-text";
      text.textContent = `${BRAND_LABELS[card.brand]} •••• ${card.last4}`;
      const exp = document.createElement("span");
      exp.className = "muted small";
      exp.textContent = `Expires ${card.exp}`;
      text.append(exp);
      label.append(radio, art, text);
      return label;
    })
  );
  show("methods");
});

$("methods-back").addEventListener("click", renderReview);
$("add-method").addEventListener("click", () => show("add-card"));
$("address-row").addEventListener("click", () => show("add-card"));

function payerDetails(account) {
  return {
    name: account.name,
    email: account.email,
    phone: `+1${account.phone.replace(/\D/g, "")}`,
  };
}

async function resolvePayment({ authenticated = false } = {}) {
  const account = currentAccount();
  const card = selectedCard(account);
  const pay = $("pay");
  const paymentReference = `tsr_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  recordTransaction({ paymentReference, card: card.id, status: "authorized" });
  if (document.body.dataset.screen != "review") {
    show("review");
  }
  pay.classList.remove("busy");
  pay.classList.add("approved");
  pay.disabled = true;
  document.body.dataset.payState = "approved";
  const message = {
    type: "payment-resolve",
    details: {
      sessionId: paymentRequest.methodData?.sessionId ?? null,
      paymentReference,
      providerMetadata: {
        brand: card.brand,
        last4: card.last4,
        instrument: card.id,
        authenticated,
        attempts,
        merchantId: paymentRequest.methodData?.merchantId ?? null,
      },
    },
    payer: payerDetails(account),
  };
  send(message);
  if ($("scenario").value == "duplicate") {
    send(message);
  }
}

$("pay").addEventListener("click", async () => {
  attempts++;
  setStatus("");
  const pay = $("pay");
  setBusy(pay, true);
  document.body.dataset.payState = "processing";
  const scenario = $("scenario").value;
  await sleep(scenario == "slow" ? 3000 : APPROVAL_LATENCY_MS);
  const card = selectedCard(currentAccount());
  const fail = text => {
    setBusy(pay, false);
    delete document.body.dataset.payState;
    setStatus(text);
  };
  if (scenario == "decline" || card.brand == "mastercard") {
    recordTransaction({ card: card.id, status: "declined" });
    fail("Your card was declined. Try a different payment method.");
    return;
  }
  if (scenario == "network" && !networkErrorShown) {
    networkErrorShown = true;
    fail("We couldn't reach your bank. Check your connection and try again.");
    return;
  }
  if (scenario == "fatal") {
    fail("Something went wrong on our end. Try again later.");
    send({ type: "payment-reject", reason: "provider_unavailable" });
    return;
  }
  if (scenario == "auth") {
    setBusy(pay, false);
    delete document.body.dataset.payState;
    $("auth-amount").textContent = formatAmount(paymentRequest.total.amount);
    $("auth-code").value = "";
    show("auth");
    return;
  }
  resolvePayment();
});

$("auth-form").addEventListener("submit", async event => {
  event.preventDefault();
  setBusy($("auth-submit"), true);
  await sleep(NETWORK_LATENCY_MS);
  setBusy($("auth-submit"), false);
  if ($("auth-code").value != SANDBOX_CODE) {
    setStatus("That code is incorrect. Try again.");
    return;
  }
  setStatus("");
  resolvePayment({ authenticated: true });
});

function showDone(status) {
  const titles = {
    success: "Payment complete",
    fail: "The business couldn't complete your order",
  };
  $("done-title").textContent = titles[status] || "Payment submitted";
  $("done-message").textContent = `Returning to ${merchantHost()}…`;
  show("done");
}

// Header actions

$("cancel").addEventListener("click", () => send({ type: "payment-cancel" }));

$("menu").addEventListener("click", event => {
  event.stopPropagation();
  $("menu-popup").hidden = !$("menu-popup").hidden;
});

document.addEventListener("click", () => ($("menu-popup").hidden = true));

$("sign-out").addEventListener("click", () => {
  signOut();
  pendingEmail = "";
  $("email").value = "";
  start();
});

$("reset-demo").addEventListener("click", () => {
  signOut();
  localStorage.clear();
  pendingEmail = "";
  start();
});

show("loading");
send({ type: "payment-ready" });
