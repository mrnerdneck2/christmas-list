# Family Wishlist

Family Christmas lists where the person receiving never sees who is buying what.

- Families with an invite link or 8-character code
- Lists with link, photo, price, priority, quantity and notes
- Paste a store link to fill in name, photo and price (when the store allows it)
- Claim a gift, or chip in on a group gift
- Secret suggestions on someone else's list
- Shopping page with everything you've claimed and a running total

## The secrecy rule

The server never sends a list owner any claim, chip-in or suggestion data about
their own list. It is filtered in `server.js` (`ownerView`, `editableItem`,
`claimableItem`), not hidden in the page. `npm test` checks it.

## Run it locally

    npm install
    # set DATABASE_URL and TOKEN_SECRET (see .env.example), then:
    DATABASE_URL=... TOKEN_SECRET=... npm start

Tables are created on first start. They are all prefixed `wl_`, so the app can
share a Supabase project with other things, though its own project is cleaner.

## Deploy on Railway

1. Push this folder to a new GitHub repo (`node_modules` is git-ignored; keep it that way).
2. Railway: New Project > Deploy from GitHub repo.
3. Add variables `DATABASE_URL` and `TOKEN_SECRET`. Railway sets `PORT`.
4. Set the healthcheck path to `/health`.

## Tests

    DATABASE_URL=postgres://...throwaway-db... npm test

Use a throwaway database: the tests create and remove test accounts.

## Notes

- Photos are shrunk in the browser and stored in Postgres (`wl_photos`), so there is no storage bucket to configure.
- Organizers can make a 7-day one-tap sign-in link for anyone who forgets their password (More > People).
- Group gifts track who pledged how much. No money moves through the app.
