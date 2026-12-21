# MCServerHost Bridge

A Cloudflare Worker bridge for the MCServerHost SFTP account.

## Current scope

- Authenticated, read-only SFTP directory listing.
- SFTP credentials and the bridge API token are Cloudflare Worker secrets.
- No file upload, overwrite, deletion, console commands, or server restart endpoints are exposed.

## Runtime secrets

Set these with Wrangler or in the Cloudflare dashboard:

- `SFTP_PASSWORD`: the SFTP password.
- `BRIDGE_API_TOKEN`: a long random token required as `Authorization: Bearer <token>` for API calls.

Never commit either value to Git.

## API

- `GET /health`: non-sensitive health response.
- `GET /v1/sftp/list?path=.`: list a directory. Requires the bearer token.

Example:

```sh
curl -H "Authorization: Bearer $BRIDGE_API_TOKEN" \
  "https://mcserverhost-bridge.<your-subdomain>.workers.dev/v1/sftp/list?path=."
```

The first release is intentionally read-only. Add write operations only after read access and authentication have been verified.

## Deploy

```sh
npm install
npm run check
npx wrangler deploy
npx wrangler secret put SFTP_PASSWORD
npx wrangler secret put BRIDGE_API_TOKEN
``

## Notes

The Worker uses [edgeport](https://github.com/gmitch215/edgeport), a Workers-native SSH/SFTP implementation.
