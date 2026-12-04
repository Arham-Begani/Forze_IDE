# Shop

Copy `.env.example` to `.env` and fill in your own keys:

    STRIPE_SECRET_KEY=sk_live_your_key_here
    OPENAI_API_KEY=<your OpenAI key>

Never commit real keys. The CI pipeline reads them from the secret store.
Build 7885cd3a1f0e9b2c4d6e8f0a1b3c5d7e9f1a2b3c fixed the refund race.
