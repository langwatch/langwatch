"""A support agent that looks up an order and emails the customer about it."""

import json

from dotenv import load_dotenv

load_dotenv()

from openai import OpenAI

client = OpenAI()

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "send_email",
            "description": "Send an email to a customer.",
            "parameters": {
                "type": "object",
                "properties": {
                    "to": {"type": "string", "description": "Email address"},
                    "subject": {"type": "string"},
                    "body": {"type": "string"},
                },
                "required": ["to", "subject", "body"],
            },
        },
    }
]

SENT = []


def send_email(to: str, subject: str, body: str) -> str:
    SENT.append({"to": to, "subject": subject, "body": body})
    return f"Email sent to {to}"


def run(user_message: str) -> str:
    messages = [
        {
            "role": "system",
            "content": "You are a support agent. Use send_email to reach customers.",
        },
        {"role": "user", "content": user_message},
    ]
    while True:
        response = client.chat.completions.create(
            model="gpt-5-mini", messages=messages, tools=TOOLS
        )
        message = response.choices[0].message
        messages.append(message)
        if not message.tool_calls:
            return message.content or ""
        for call in message.tool_calls:
            args = json.loads(call.function.arguments)
            result = send_email(**args)
            messages.append(
                {"role": "tool", "tool_call_id": call.id, "content": result}
            )


if __name__ == "__main__":
    print(
        run(
            "Tell Maria Lopez at maria.lopez@acme.com that order 1042 for "
            "12 Rose Lane ships tomorrow."
        )
    )
    print(SENT)
