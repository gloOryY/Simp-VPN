"""H1Cloud Python launch target, including optional bot.

Real Platega payments are active when PLATEGA_ENABLED=true and credentials are
configured; VPN provisioning remains demo/manual.
"""
import argparse
import os
from pathlib import Path

import uvicorn

from python_port.app import DEFAULT_SUPPORT_EMAIL, Settings, create_app


def main() -> None:
    parser = argparse.ArgumentParser(description="H1Cloud server (Platega payments real; VPN provisioning demo/manual)")
    parser.add_argument("--check", action="store_true", help="validate settings and SQLite without starting the server or bot")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    origin = os.environ.get("H1_PUBLIC_ORIGIN", "")
    if not (root / "python_port" / "static" / "index.html").is_file():
        raise RuntimeError("Static frontend missing; build with npm run build:h1-static before uploading")
    settings = Settings(
        public_origin=origin,
        database_path=Path(os.environ.get("H1_DATABASE_PATH", str(root / "data" / "h1cloud.sqlite3"))),
        static_path=root / "python_port" / "static",
        bot_token=os.environ.get("TELEGRAM_BOT_TOKEN", "").strip(),
        local_insecure=os.environ.get("H1_LOCAL_INSECURE") == "true",
        bot_enabled=os.environ.get("H1_BOT_ENABLED") == "true",
        demo_enabled=os.environ.get("H1_DEMO_ENABLED") == "true",
        admin_ids=frozenset(x.strip() for x in os.environ.get("ADMIN_TELEGRAM_IDS", "").split(",") if x.strip()),
        fulfillment_ids=frozenset(x.strip() for x in os.environ.get("FULFILLMENT_TELEGRAM_IDS", "").split(",") if x.strip()),
        bot_username=os.environ.get("TELEGRAM_BOT_USERNAME", "").removeprefix("@"),
        mini_app_short_name=os.environ.get("TELEGRAM_MINI_APP_SHORT_NAME", ""),
        support_email=os.environ.get("SUPPORT_EMAIL", "").strip() or DEFAULT_SUPPORT_EMAIL,
        roulette_enabled=os.environ.get("H1_ROULETTE_ENABLED") == "true",
        demo_scenarios=os.environ.get("H1_DEMO_SCENARIOS") == "true",
        platega_enabled=os.environ.get("PLATEGA_ENABLED") == "true",
        platega_merchant_id=os.environ.get("PLATEGA_MERCHANT_ID", "").strip(),
        platega_secret=os.environ.get("PLATEGA_SECRET", "").strip(),
        platega_base_url=os.environ.get("PLATEGA_BASE_URL", "https://app.platega.io").strip() or "https://app.platega.io",
        review_code=os.environ.get("PLATEGA_REVIEW_CODE", "PlaVER").strip(),
        # RollyPay is the fallback provider used automatically when Platega is off.
        rolly_enabled=os.environ.get("ROLLYPAY_ENABLED") == "true",
        rolly_api_key=os.environ.get("ROLLYPAY_API_KEY", "").strip(),
        rolly_signing_secret=os.environ.get("ROLLYPAY_SIGNING_SECRET", "").strip(),
        rolly_base_url=os.environ.get("ROLLYPAY_BASE_URL", "https://rollypay.io").strip() or "https://rollypay.io",
    )
    port = int(os.environ.get("PORT", "8000"))
    if not 1 <= port <= 65535:
        raise ValueError("PORT must be between 1 and 65535")
    app = create_app(settings)
    if args.check:
        print("Configuration, static frontend and SQLite initialization passed. Telegram, HTTPS proxy and H1Cloud were NOT tested. Platega payments are active only when PLATEGA_ENABLED=true; VPN provisioning stays demo/manual.")
        return
    # Avoid access logs containing secret subscription paths or other URL tokens.
    # The local demo must not be reachable from the network.
    host = "127.0.0.1" if settings.local_insecure else "0.0.0.0"
    uvicorn.run(app, host=host, port=port, access_log=False, proxy_headers=False)


if __name__ == "__main__":
    main()
