# Podcast video bot (Cloudflare Workers)

Telegram bot that sends your own video episodes to users from a private storage group, with no re-upload and no server.

- Post a video in the storage group (bot must be admin): it is registered as an episode, caption = title.
- Users press /start and tap an episode: the bot copies the video from the group (copyMessage).
- Owner/admin panel (/panel): rename, delete, reorder episodes, edit welcome text, list users. Owner also manages admins.

Setup: create a KV namespace, fill `wrangler.toml`, set secrets `BOT_TOKEN` and `WEBHOOK_SECRET`, deploy, then call setWebhook with the same secret_token and allowed_updates message, edited_message, channel_post, edited_channel_post, callback_query.
