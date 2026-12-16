# Trip money

A free phone app for tracking and splitting trip spending between two people. It works offline and saves everything to a Google Sheet.

- **Add:** log an amount in MAD, EUR, USD or CAD. It converts to CAD. Adding where you are is optional; the app remembers your last place and its currency.
- **Tally:** every shared expense plus your own, grouped by day.
- **Summary:** who owes whom, and spending by category (and by place, if you add places).
- **My budget:** private to whoever is signed in. Shows how much you can spend today, which goes up or down with your spending.

Hosting is free (GitHub Pages and Google Apps Script). There are no accounts to pay for.

## How it fits together

```
Phone app (GitHub Pages)  ──  saves on the phone first, works offline
        │  when online
        ▼
Connector (Google Apps Script, runs as you)  ──  checks the PIN, returns only rows you may see
        │
        ▼
Google Sheet "Trip money 2027"  ──  Transactions, People, Rates, Summary
```

## Setup (about 15 minutes, once)

### 1. Add the connector to the Google Sheet

1. Open the Google Sheet **Trip money 2027**.
2. Choose **Extensions > Apps Script**. Delete what's in the editor, paste in everything from [`apps-script/Code.gs`](apps-script/Code.gs), and click **Save**.
3. Click **Deploy > New deployment**. Click the gear next to "Select type" and choose **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
4. Click **Deploy**, then **Authorize access**, and allow it with your Google account. Google warns that the app isn't verified because you wrote it yourself. Click **Advanced > Go to project (unsafe)**.
5. Copy the **Web app URL**. It ends in `/exec`. This is the connector link. Send it to Brett privately, and don't post it anywhere public.

"Anyone" only means the link works without a Google login. Each person still needs their own PIN, and the connector only returns rows that person is part of.

### 2. Turn on GitHub Pages

GitHub Pages is free for public repositories. The code holds no data or links, so making it public is safe. The connector link and your PIN stay on your phone.

1. In this repo, go to **Settings > General > Danger Zone > Change visibility** and make it **Public**.
2. Go to **Settings > Pages**. Under "Build and deployment", choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
3. After a minute or two, the app is live at `https://rap292.github.io/trip-money/`.

### 3. Install it on both phones

1. Open `https://rap292.github.io/trip-money/` on your phone while online.
   - **Android:** use Chrome, tap the ⋮ menu, then **Install app** (or **Add to Home screen**).
   - **iPhone:** use Safari, tap **Share > Add to Home Screen**.
2. Open it from the home screen. Paste the connector link, type your name exactly as it is on the People tab, and choose a PIN. Your first sign-in sets your PIN.
3. Test offline before you fly: turn on airplane mode, add an expense, then turn airplane mode off. The top button should go from "1 waiting" to "Synced", and the row should show up in the sheet. Delete it afterward.

## Everyday use

- Open the app from the home screen. It works with no signal and syncs when it can. The button at the top shows how many entries are waiting.
- **Android:** entries added offline also go up in the background as soon as the phone has signal again, even with the app closed. (iPhone can't do this; open the app on wifi instead.)
- **Who it's for:** use *Both* for shared costs, which split 50/50. Use *your name only* for personal costs.
- **Paying back:** on Summary, tap **Record that it's paid back** after you settle up.
- **Refunds:** tap **Refund** at the top of the Add page. It takes the amount off your spending.
- **Cash:** log what you buy with cash, not the ATM withdrawal itself, or it counts twice. Log ATM fees under Other.
- **Editing:** tap any entry on Tally to change or delete it.
- **Your budget:** set it on the My budget page under **Edit my budget**. Only you can see it.
- **Rates:** change them on the sheet's **Rates** tab. Include your card's foreign-transaction fee (most Canadian cards charge 2.5%), so mid-market × 1.025. New entries use the new rate. Old entries keep the rate they were saved with.

## How the daily budget works

```
today's allowance = (trip budget − what you spent before today) ÷ days left, including today
```

Spend less today and tomorrow's allowance goes up. Spend more and it goes down. Your spending counts half of every shared cost, plus anything just for you. Paybacks don't count.

## Privacy

- The connector only sends a person the shared rows and the rows they're part of. Brett never receives your personal costs or your budget, and you never receive his.
- You own the Google Sheet, so the sheet itself shows every row. Don't share the sheet with Brett. He only needs the connector link.
- PINs are stored as a one-way hash in the People tab. To reset a PIN, clear that person's **PIN hash** cell. Their next sign-in sets a new one.

## Changing the connector code later

In Apps Script, use **Deploy > Manage deployments**, click the pencil, and set Version to **New version**. That keeps the same link. A brand-new deployment gets a new link.
