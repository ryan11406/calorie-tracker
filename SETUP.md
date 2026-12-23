# Setup

Do the parts in order. Never paste a key into a chat or into this repo. Menu names can differ slightly.

## 1. Turn on the website
1. Open https://github.com/ryan11406/calorie-tracker/settings/pages
2. Under **Build and deployment**, choose **Deploy from a branch**, then `main` and `/ (root)`. Tap **Save**.
3. Wait a few minutes. On your iPhone open https://ryan11406.github.io/calorie-tracker/ in Safari.
4. Tap **Share**, then **Add to Home Screen**. Use the Home Screen app from now on.

## 2. Deploy the helper
1. Go to https://dash.cloudflare.com, then **Workers & Pages** > **Create application**.
2. Choose to import a GitHub repository. Allow Cloudflare to see only `calorie-tracker`.
3. Project name: `calorie-helper` (exactly). Open advanced settings and set the root directory (or path) to `helper`. Leave the deploy command as `npx wrangler deploy`.
4. Tap **Deploy**. Copy the address, like `https://calorie-helper.yourname.workers.dev`.

## 3. Lock it to you
1. In the Home Screen app, tap **Make a new code** (it is copied).
2. Cloudflare > `calorie-helper` > **Settings** > **Variables and Secrets** > **Add**. Type: **Secret**. Name: `ACCESS_CODE`. Paste, then **Deploy**.
3. In the app, enter the helper address and tap **Save and test**. You can now test barcodes.

To get the code from your phone to your PC, use a password manager or your Apple Passwords app. Don't email it to yourself.

Every key below is added the same way, as a **Secret**.

## 4. Gemini (food photos)
1. Open https://aistudio.google.com/apikey and create an API key in a new project.
2. **Do not add billing** to that project. That keeps it free.
3. Add secret `GEMINI_API_KEY`.

## 5. FatSecret (restaurants)
1. Register at https://platform.fatsecret.com/register and choose the free **Basic** edition. Read its terms.
2. Find the **OAuth 1.0** Consumer Key and Consumer Secret (not the OAuth 2.0 secret).
3. Add secrets `FATSECRET_KEY` and `FATSECRET_SECRET`.

## 6. Fitbit, through Google
First, open the Google Health app on your iPhone, check your Fitbit Air syncs, and note which personal Google account it uses.

1. At https://console.cloud.google.com, signed in to that account, create a new project.
2. **APIs & Services** > **Library** > search **Google Health API** > **Enable**.
3. **Google Auth Platform** > **Branding**: app name `Plate`, your email for both contacts.
4. **Audience**: user type **External**. Then tap **Publish app** so it says **In production**.
5. **Data Access** > **Add or remove scopes**, and add these three:
   - `.../auth/googlehealth.activity_and_fitness.readonly`
   - `.../auth/googlehealth.health_metrics_and_measurements.readonly`
   - `.../auth/googlehealth.sleep.readonly`
6. **Clients** > **Create client** > **Web application**. Under Authorized redirect URIs add your helper address followed by `/auth/callback`.
7. Add secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
8. In the app, tap **Sign in with Google**, then **Copy sign-in link**, and paste it into Safari.
9. On the "Google hasn't verified this app" screen, tap **Advanced**, then continue. Allow all three.
10. Return to the app and tap **Sync now**.

## 7. Geoapify (restaurants near you)
Near me works without this, using a free volunteer-run map server that is often busy. A free key makes it dependable.

1. Sign up at https://myprojects.geoapify.com. No card is needed.
2. Create a project, open **API Keys**, and copy the key.
3. Add secret `GEOAPIFY_KEY`.
