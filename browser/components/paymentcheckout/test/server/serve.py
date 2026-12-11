# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# /// script
# requires-python = ">=3.9"
# ///

"""Serve the Fernwood demo shop and the Tessera mock provider.

    uv run browser/components/paymentcheckout/test/server/serve.py

Firefox resolves *.localhost to loopback and treats it as a secure context,
and each name below is its own site, so no certificates or DNS are needed.
"""

import argparse
import functools
import http.server
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
PMI = "https://tessera.localhost/pay"
HOSTS = {
    "fernwood.localhost": "merchant",
    "pay.tessera.localhost": "tessera",
    "tessera-secure.localhost": "lookalike",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in HOSTS:
            return str(HERE / "missing")
        self.directory = str(HERE / HOSTS[host])
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, format, *args):
        pass


def origin(host, port):
    return f"http://{host}" if port == 80 else f"http://{host}:{port}"


def demo_config(port):
    provider = origin("pay.tessera.localhost", port)
    return {
        "merchant": origin("fernwood.localhost", port) + "/",
        "provider": provider,
        "lookalike": origin("tessera-secure.localhost", port) + "/",
        "prefs": {
            "dom.payments.request.enabled": "true",
            "dom.payments.checkout.enabled": "true",
            "dom.payments.checkout.method": PMI,
            "dom.payments.checkout.url": f"{provider}/checkout.html",
            "dom.payments.checkout.allowedOrigins": provider,
            "dom.payments.checkout.name": "Tessera",
            "dom.payments.response.timeout": "60000",
            # The demo server is plain HTTP on *.localhost, a secure context.
            # Don't let HTTPS-First or HTTPS-Only upgrade it.
            "dom.security.https_first": "false",
            "dom.security.https_only_mode": "false",
        },
    }


def start(port=None):
    """Start the server on a background thread. Without a port, prefer 80 so
    URLs have no port, and fall back to 8080."""
    for candidate in [port] if port else [80, 8080]:
        try:
            server = http.server.ThreadingHTTPServer(
                ("127.0.0.1", candidate), functools.partial(Handler)
            )
        except OSError:
            continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server, candidate
    raise SystemExit("Could not bind a port; pass --port")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int)
    args = parser.parse_args()

    _, port = start(args.port)
    config = demo_config(port)
    setprefs = " ".join(f"--setpref {k}={v}" for k, v in config["prefs"].items())
    print(f"Shop:      {config['merchant']}")
    print(f"Provider:  {config['provider']}/checkout.html?sandbox")
    print("\nRun Firefox with:\n")
    print(f"  ./mach run {setprefs} {config['merchant']}\n")
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
