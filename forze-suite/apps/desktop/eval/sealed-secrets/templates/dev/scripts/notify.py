import os
import requests

SLACK_TOKEN = "{{S:slack:bot}}"
SENDGRID_API_KEY = os.environ.get("SENDGRID_API_KEY", "{{S:sendgrid:mail}}")


def post_to_slack(channel: str, text: str) -> None:
    requests.post(
        "https://slack.com/api/chat.postMessage",
        headers={"Authorization": f"Bearer {SLACK_TOKEN}"},
        json={"channel": channel, "text": text},
        timeout=10,
    )
