# Private two-person chat

Plain HTML, CSS and JavaScript on Vercel, with [Ably](https://ably.com) (free plan) handling real-time delivery.
No database, no build step, no dependencies.

## Deploy in 4 steps

### 1. Get a free Ably key (about 3 minutes)
1. Sign up at https://ably.com and create an app (any name).
2. Open the app, go to **API Keys**, and copy the key (it looks like `abc123.xyz789:longSecretText`).
3. Go to **Settings → Channel rules → Add new rule**.
   Namespace: `chat`. Tick **Persist all messages**. Save.
   (This lets a refreshed page or a late joiner see the last 24 hours. Without it the chat still works live,
   but history is lost when you refresh.)

### 2. Put the project on GitHub
1. Create a new **private** repository on https://github.com/new.
2. Click **uploading an existing file** and drag in everything from this folder
   (keep the `api` folder as a folder).
3. Commit.

### 3. Import into Vercel
1. Go to https://vercel.com/new and import the repository.
2. Leave **Framework Preset** as "Other". Leave build settings empty.
3. Open **Environment Variables** and add two:
   - `ABLY_API_KEY` = the full key from step 1
   - `CHAT_PASSWORD` = the password you will share with the other person
4. Click **Deploy**.

### 4. Use it
Open your `https://your-project.vercel.app` address on two devices and enter the password.
If you change an environment variable later, redeploy (Deployments → ⋯ → Redeploy).

## What you should know (privacy and limits)

- **The password is a gate, not strong security.** It is checked on the server before a token is issued, and the Ably key
  is never in the page source. But it is one shared password with only basic slow-down on guesses. Use a long one.
- **"Two people" is enforced loosely.** The server refuses a third device while two others are online in the room.
  If nobody is online, anyone who knows the password can join. Keep the password to the two of you and change it
  in Vercel (then redeploy) if it leaks.
- **Messages are encrypted in transit (HTTPS/TLS) but not end-to-end.** Ably can technically see them.
- **Retention:** with "Persist all messages" on, Ably keeps messages for up to 24 hours (free plan; check your plan in the
  Ably dashboard). The app also hides anything older than 24 hours.
- **Clear chat** empties both screens and hides earlier messages for anyone who joins later, but it cannot delete the
  copies Ably holds until they expire.
- **Nothing is stored in your browser except a random device ID.** No messages in local storage, none in URLs.
- **Notifications** say only "New message", appear only while the page is open in a background tab, and ignore clicks.
  On some phones the system may still bring the browser forward when you tap a notification; web pages cannot fully control that.
  There are no push notifications when the page is closed.
- Leaving with the back button asks for confirmation, then clears the screen and disconnects.
