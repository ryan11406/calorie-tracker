# Plate

A personal calorie and health tracker: a Home Screen web app (this folder, on GitHub Pages) and a small private helper (`helper/`, a Cloudflare Worker).

Status: Phases 1 and 2. Food diary, one search across USDA, Open Food Facts and FatSecret, calories burned and weight from Google Health, targets, weight and trend charts, encrypted backup.

- Setup: [SETUP.md](SETUP.md)
- Tests: `npm test`
- No personal data belongs in this repo. Keys live only in Cloudflare's encrypted secrets.
- Barcode data: [Open Food Facts](https://world.openfoodfacts.org), ODbL. Restaurant search: [Powered by fatsecret](https://platform.fatsecret.com). Nearby places: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Geoapify](https://www.geoapify.com/).
