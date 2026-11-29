# local-private-space

This is one of the local landing pages for a first proof-of-concept to share ideas concepts files or content secure independent and confidential.

# Local Private Space

A small private room for family and friends (2 to 10 people).
A visitor types a name and requests access. The moderator receives an
email with a link to approve or deny. Approved people see who is online,
with live join and leave messages.

## Requirements

- Node.js 20.6 or newer
- An email account with SMTP access (used to notify the moderator)

## Setup

    npm install
    copy .env.example .env

Edit `.env` and fill in your own SMTP details and moderator address.
Never commit the `.env` file. It contains your password.

## Run

    node --env-file=.env server.js

Then open http://localhost:3000

To approve requests from another device on the same network, set
BASE_URL in `.env` to your computer's network address, for example
http://192.168.1.25:3000

## How it works

- Visitor requests access, the server emails the moderator a link.
- The moderator opens the link and clicks Approve or Deny.
- Approved visitors enter the room automatically and see who is online.
- Approval links expire after 15 minutes. Requests are rate limited
  to 5 per IP address per 10 minutes. Maximum 10 people in the room.

## Current limitations

- Everything is stored in memory. Restarting the server wipes pending
  requests, approvals and presence, so everyone needs re-approval.
- Closing a tab is not the same as pressing Leave. Closing keeps the
  approval in the browser cookie for 24 hours. Leave cancels it.
- Names are self-typed and not verified. Suitable for trusted groups only.
- HTTPS is not set up yet. Do not expose this to the internet as it is.

## Licence

MIT
