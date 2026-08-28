# Security

The local transcriber listens only on `127.0.0.1:8765`. It pairs with one Chrome extension origin and requires a random local token on protected endpoints. Do not expose this service through a proxy or firewall rule.

Never commit API keys, Whisper models, captured audio, runtime state, or pairing tokens.
