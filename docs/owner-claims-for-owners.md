# Claiming your place: steps for owners

The steps an owner follows, in plain words. The section "Text for an email" can be sent to an owner as it is, with the place's link filled in. [owners.md](owners.md) has the rules behind each step.

## Before you start

You need your place's own website, and either you or someone who looks after it must be able to change it. The home page is best. If you have no website, you can try your public Facebook page. The page must open at an address that starts with `https://`, without a security warning and without logging in.

## Steps

1. **Open the claim page**: https://opencampingdb.github.io/owners/claim.html. Find your place by typing its name.
2. **Give your website address**, your name and your email, and tick the owner terms. Your name and email are kept private and are never published.
3. **Send the claim, then save what you are shown.** Keep the page open until you have saved both. They are shown once and are not emailed:
   - a private **token**, 43 characters long. Save it somewhere safe, such as a password manager. Treat it like a password: never put it on your website or send it to anyone
   - a **code**, such as `OCDB-7KQ2-M4XP`. Anyone may see it
4. **Put the code on the page whose address you gave**, by the day the claim page shows you:
   - **You look after the website yourself:** paste the code near the top of the page as ordinary text, such as under the first paragraph, and publish the page. Small print is fine. The check reads only the first 1 MB of a page, so the bottom of a very large page can be missed.
   - **Someone else looks after it:** the claim page writes a message for them. Press "Email this message" or "Copy this message" and send it. It asks them to add this line, with your own code, inside the page's `<head>`, which is the best proof:

     ```html
     <meta name="opencampingdb-claim" content="OCDB-7KQ2-M4XP">
     ```

   - **You gave your Facebook page:** put the code in the page's intro, the short text under its name. Do not put it in a post, because the check cannot see posts.
5. **Wait.** The page is checked several times a day for 7 days. Once the code is found, a person looks at your claim, usually within a few days. There is no automatic email when it is approved: your place then shows as owner verified.
6. **Update your place.** Once your claim is approved, open https://opencampingdb.github.io/owners/update.html, find your place, paste your token and send your changes. Most appear within a day.

You can take the code off your page once your claim is approved.

## If something goes wrong

- **The code is not found.** The page must show the code to a visitor who is not logged in, as ordinary text in the page itself. The check cannot read pictures, pop-ups, chat boxes, other add-ons or Facebook posts. Most Facebook pages ask visitors to log in, so use your website when you have one. If your site shows a "checking your browser" page to automated visitors, ask your web host to let through the visitor that names itself `OpenCampingDB/1.0`.
- **Your page has no `https://` address, or shows a security warning.** The check cannot read it. Ask your web host to turn on https, or claim with a page that has it.
- **You gave the wrong page, or lost the code.** Send a new claim and use its new code and token.
- **You lost your token.** Claim again. When the new claim is approved it replaces the old token.
- **Your claim was refused.** Claim again with a page that is clearly your place's own, such as your website's home page.
- **You no longer run the place.** Tell us through the contact links at the foot of the claim page, so the claim can be ended.

## Text for an email

Replace the link in step 1 with the place's own link, `https://opencampingdb.github.io/owners/claim.html?place=<place id>`, so the place is chosen for the owner.

```
Subject: Claim your place on Open Camping DB

Hello,

Open Camping DB is a free, open list of places to camp and stop in Australia. Your place is on it. If you claim it, you can keep its details, description, booking link and opening dates up to date yourself, and apps that use the list can show it as owner verified. It costs nothing and there is no account to create.

It takes about five minutes:

1. Open this page: https://opencampingdb.github.io/owners/claim.html
2. Find your place, then give your website address, your name and your email. Your name and email stay private.
3. Send the claim. You are shown a private token and a code. Keep the page open until you have saved both, because they are shown only once. Save the token somewhere safe: you need it to update your place later.
4. Paste the code on the page whose address you gave, as ordinary text near the top, such as under the first paragraph. Small print is fine. If someone else looks after your website, the claim page writes a message you can send them. Never put the token on your website or send it to anyone.
5. We check your page several times a day for 7 days. Once we see the code, a person reviews your claim, usually within a few days. There is no automatic email when it is approved: your place then shows as owner verified.
6. After that, update your place any time at https://opencampingdb.github.io/owners/update.html with your token.

If you lose the token, claim again and the new one replaces it. You can remove the code from your page once your claim is approved.

What you send about your place is published under the Open Database Licence, so anyone may use and share it. The owner terms are at https://opencampingdb.github.io/owners/terms.html
```
