# local-private-space

This is one of the local landing pages for a first proof-of-concept to share ideas concepts files or content secure independent and confidential.

## What it does

A small private room for family and friends (2 to 10 people).
A visitor types a name and requests access. The moderator approves or
denies through a link. Approved people see who is online, with live
join and leave messages.

## Run it

    npm install
    node server.js

Then open http://localhost:3000

## Current limitations

- Everything is stored in memory. Restarting the server wipes pending
  requests, approvals and presence, so everyone needs re-approval.
- Closing a tab is not the same as pressing Leave. Closing keeps the
  approval in the browser cookie for 24 hours. Leave cancels it.
- The approval link uses localhost, so approving from another device
  does not work yet. A BASE_URL setting will fix this.
- Not yet implemented: email notification to the moderator, and
  rate limiting per IP address.
- Names are self-typed and not verified. Suitable for trusted groups only.
- HTTPS is not set up yet. Do not expose this to the internet as it is.
